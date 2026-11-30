import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, perfectAnswers } from './helpers.js';
import { parseCsv } from '../src/csv.js';
import { hashPassword } from '../src/db.js';

let s;
let token;
before(async () => {
  s = await startServer();
  token = (await s.call('POST', '/api/admin/login', { body: { username: 'admin', password: 'admin1234' } })).json.token;
});
after(() => s.close());

const a = (method, path, opts = {}) => s.call(method, `/api/admin${path}`, { token, ...opts });

test('登入：未登入 401、密碼錯誤 401、登出後 token 失效、連續失敗鎖定', async () => {
  assert.equal((await s.call('GET', '/api/admin/models')).status, 401);
  assert.equal((await s.call('GET', '/api/admin/models', { token: 'garbage' })).status, 401);
  assert.equal((await s.call('POST', '/api/admin/login', { body: { username: 'admin', password: 'nope' } })).status, 401);

  const t2 = (await s.call('POST', '/api/admin/login', { body: { username: 'admin', password: 'admin1234' } })).json.token;
  assert.equal((await s.call('GET', '/api/admin/me', { token: t2 })).json.user.role, 'admin');
  assert.equal((await s.call('POST', '/api/admin/logout', { token: t2 })).status, 204);
  assert.equal((await s.call('GET', '/api/admin/me', { token: t2 })).status, 401);

  s.db.prepare('INSERT INTO admin_users (username, password_hash, role) VALUES (?,?,?)').run('victim', hashPassword('pw-ok'), 'editor');
  for (let i = 0; i < 5; i++) await s.call('POST', '/api/admin/login', { body: { username: 'victim', password: 'x' } });
  const locked = await s.call('POST', '/api/admin/login', { body: { username: 'victim', password: 'pw-ok' } });
  assert.equal(locked.status, 429);
});

test('改單一價格 → 公開估價立即反映，並寫入異動紀錄', async () => {
  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  const v = cat.models.find((m) => m.name === 'iPhone 14').variants[0];
  const upd = await a('PATCH', `/variants/${v.id}`, { body: { base_price: 9999 } });
  assert.equal(upd.status, 200);
  const q = (await s.call('POST', '/api/v1/quotes', { body: { variant_id: v.id, answers: perfectAnswers(cat) } })).json;
  assert.equal(q.price_high, 9900);
  const log = (await a('GET', '/audit?limit=1')).json.entries[0];
  assert.equal(log.entity, 'variant');
  assert.equal(log.before.base_price, v.max_price);
  assert.equal(log.after.base_price, 9999);
  assert.equal((await a('PATCH', `/variants/${v.id}`, { body: { base_price: -1 } })).status, 422);
});

test('下架容量 → 公開 catalog 不顯示、無法估價', async () => {
  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  const m = cat.models.find((x) => x.name === 'iPhone 12');
  const v = m.variants[0];
  await a('PATCH', `/variants/${v.id}`, { body: { active: false } });
  const cat2 = (await s.call('GET', '/api/v1/catalog')).json;
  assert.ok(!cat2.models.find((x) => x.name === 'iPhone 12').variants.some((x) => x.id === v.id));
  assert.equal((await s.call('POST', '/api/v1/quotes', { body: { variant_id: v.id, answers: perfectAnswers(cat) } })).status, 404);
  await a('PATCH', `/variants/${v.id}`, { body: { active: true } });
});

test('新增機型（含容量）→ 出現在 catalog 最前面；重名 409', async () => {
  const res = await a('POST', '/models', { body: { name: 'iPhone 18 Pro', series: 'iPhone 18', release_year: 2026, variants: [{ storage_gb: 256, base_price: 38000 }] } });
  assert.equal(res.status, 201);
  assert.equal(res.json.model.variants.length, 1);
  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  assert.equal(cat.models[0].name, 'iPhone 18 Pro');
  assert.equal((await a('POST', '/models', { body: { name: 'iPhone 18 Pro', series: 'x', release_year: 2026 } })).status, 409);
  const add = await a('POST', `/models/${res.json.model.id}/variants`, { body: { storage_gb: 512, base_price: 42000 } });
  assert.equal(add.status, 201);
  assert.equal((await a('POST', `/models/${res.json.model.id}/variants`, { body: { storage_gb: 512, base_price: 1 } })).status, 409);
  const hide = await a('PATCH', `/models/${res.json.model.id}`, { body: { active: false } });
  assert.equal(hide.json.model.active, 0);
  assert.ok(!(await s.call('GET', '/api/v1/catalog')).json.models.some((m) => m.name === 'iPhone 18 Pro'));
});

test('批次調價：預覽不寫入、套用後寫入，可依系列篩選', async () => {
  const models = (await a('GET', '/models')).json.models.filter((m) => m.series === 'iPhone 13');
  const beforePrices = models.flatMap((m) => m.variants.map((v) => v.base_price));

  const preview = await a('POST', '/prices/bulk-adjust', { body: { series: 'iPhone 13', mode: 'percent', value: -10, dry_run: true } });
  assert.equal(preview.status, 200);
  assert.equal(preview.json.count, beforePrices.length);
  const still = (await a('GET', '/models')).json.models.filter((m) => m.series === 'iPhone 13').flatMap((m) => m.variants.map((v) => v.base_price));
  assert.deepEqual(still, beforePrices);

  const applied = await a('POST', '/prices/bulk-adjust', { body: { series: 'iPhone 13', mode: 'percent', value: -10 } });
  const after = (await a('GET', '/models')).json.models.filter((m) => m.series === 'iPhone 13').flatMap((m) => m.variants.map((v) => v.base_price));
  assert.deepEqual(after, beforePrices.map((p) => Math.round((p * 0.9) / 100) * 100));
  assert.equal(applied.json.changes[0].before, beforePrices[0]);

  // 其他系列不受影響
  const iphone11 = (await a('GET', '/models')).json.models.find((m) => m.name === 'iPhone 11').variants[0].base_price;
  assert.equal(iphone11, 3500);

  assert.equal((await a('POST', '/prices/bulk-adjust', { body: { mode: 'percent', value: -100 } })).status, 422);
  assert.equal((await a('POST', '/prices/bulk-adjust', { body: { mode: 'x', value: 1 } })).status, 422);
});

test('CSV 匯出 → 修改 → 匯入（含預覽與錯誤整批拒絕）', async () => {
  const exp = await a('GET', '/prices/export.csv');
  assert.equal(exp.status, 200);
  assert.match(exp.headers.get('content-type'), /text\/csv/);
  const rows = parseCsv(exp.text);
  assert.ok(rows.length > 50);
  assert.deepEqual(Object.keys(rows[0]).filter((k) => k !== '_line'), ['variant_id', 'series', 'model', 'storage_gb', 'base_price', 'active']);

  const target = rows.find((r) => r.model === 'iPhone 11 Pro Max');
  const edited = exp.text.replace(new RegExp(`^${target.variant_id},(.*?),${target.base_price},1`, 'm'), `${target.variant_id},$1,6100,1`);
  const dry = await a('POST', '/prices/import?dry_run=1', { body: edited, raw: true, headers: { 'content-type': 'text/csv' } });
  assert.equal(dry.status, 200);
  assert.equal(dry.json.count, 1);
  assert.equal(dry.json.changes[0].after, 6100);

  const real = await a('POST', '/prices/import', { body: edited, raw: true, headers: { 'content-type': 'text/csv' } });
  assert.equal(real.json.count, 1);
  assert.equal(s.db.prepare('SELECT base_price FROM variants WHERE id = ?').get(Number(target.variant_id)).base_price, 6100);

  const bad = 'variant_id,base_price\n' + `${target.variant_id},7000\n999999,100\n${target.variant_id},abc\n`;
  const badRes = await a('POST', '/prices/import', { body: bad, raw: true, headers: { 'content-type': 'text/csv' } });
  assert.equal(badRes.status, 422);
  assert.equal(badRes.json.error.rows.length, 2);
  assert.equal(s.db.prepare('SELECT base_price FROM variants WHERE id = ?').get(Number(target.variant_id)).base_price, 6100, '有錯誤時整批不寫入');
});

test('扣價規則調整 → 估價改變；試算不存檔', async () => {
  const qs = (await a('GET', '/questions')).json.questions;
  const screen = qs.find((q) => q.key === 'screen');
  const cracked = screen.options[3];
  assert.equal(cracked.deduct_value, 35);
  const upd = await a('PATCH', `/options/${cracked.id}`, { body: { deduct_value: 50 } });
  assert.equal(upd.json.option.deduct_value, 50);
  assert.equal((await a('PATCH', `/options/${cracked.id}`, { body: { deduct_type: 'percent', deduct_value: 150 } })).status, 422);

  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  const v = cat.models.find((m) => m.name === 'iPhone 15').variants[0]; // 11500
  const answers = perfectAnswers(cat);
  answers.screen = cracked.id;
  const before = s.db.prepare('SELECT COUNT(*) c FROM quotes').get().c;
  const preview = await a('POST', '/preview-quote', { body: { variant_id: v.id, answers } });
  assert.equal(preview.json.price_high, 5700); // 11500*0.5
  assert.equal(s.db.prepare('SELECT COUNT(*) c FROM quotes').get().c, before);

  // 新增選項 & 停用題目
  const added = await a('POST', `/questions/${screen.id}/options`, { body: { label: '有保護貼氣泡', deduct_value: 1 } });
  assert.equal(added.status, 201);
  const acc = qs.find((q) => q.key === 'accessories');
  await a('PATCH', `/questions/${acc.id}`, { body: { active: false } });
  const cat2 = (await s.call('GET', '/api/v1/catalog')).json;
  assert.ok(!cat2.questions.some((q) => q.key === 'accessories'));
  assert.equal(cat2.questions.find((q) => q.key === 'screen').options.length, 5);
  await a('PATCH', `/questions/${acc.id}`, { body: { active: true } });
});

test('系統設定：admin 可改、驗證、editor 不可改', async () => {
  const res = await a('PUT', '/settings', { body: { range_spread: 0.1, min_price: 500 } });
  assert.equal(res.status, 200);
  assert.equal(res.json.settings.range_spread, 0.1);
  assert.equal((await a('PUT', '/settings', { body: { rounding: 7 } })).status, 422);
  s.db.prepare('INSERT INTO admin_users (username, password_hash, role) VALUES (?,?,?)').run('editor1', hashPassword('pw'), 'editor');
  const et = (await s.call('POST', '/api/admin/login', { body: { username: 'editor1', password: 'pw' } })).json.token;
  assert.equal((await s.call('PUT', '/api/admin/settings', { token: et, body: { min_price: 1 } })).status, 403);
  await a('PUT', '/settings', { body: { range_spread: 0.05, min_price: 300 } });
});

test('估價紀錄、預約管理、統計', async () => {
  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  const q = (await s.call('POST', '/api/v1/quotes', { body: { variant_id: cat.models[1].variants[0].id, answers: perfectAnswers(cat), platform: 'ios' } })).json;
  const lead = (await s.call('POST', '/api/v1/leads', { body: { quote_id: q.id, name: '陳小姐', phone: '0922333444' } })).json;

  const quotes = (await a('GET', '/quotes?limit=5')).json.quotes;
  assert.equal(quotes[0].id, q.id);
  assert.equal(quotes[0].platform, 'ios');

  const leads = (await a('GET', '/leads?status=new')).json.leads;
  assert.equal(leads[0].id, lead.id);
  assert.equal(leads[0].model_name, cat.models[1].name);
  assert.equal((await a('PATCH', `/leads/${lead.id}`, { body: { status: 'contacted' } })).json.lead.status, 'contacted');
  assert.equal((await a('PATCH', `/leads/${lead.id}`, { body: { status: 'weird' } })).status, 422);

  const stats = (await a('GET', '/stats')).json;
  assert.ok(stats.quotes_today >= 1);
  assert.ok(stats.top_models.length >= 1);
});
