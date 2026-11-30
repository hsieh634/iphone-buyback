import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, perfectAnswers } from './helpers.js';

let s;
before(async () => { s = await startServer(); });
after(() => s.close());

test('GET /catalog 回傳機型、容量、問卷，不揭露扣價規則', async () => {
  const { status, json, headers } = await s.call('GET', '/api/v1/catalog');
  assert.equal(status, 200);
  assert.ok(json.models.length > 20);
  assert.ok(json.models[0].variants[0].max_price > 0);
  assert.equal(json.questions.length, 8);
  const opt = json.questions[0].options[0];
  assert.deepEqual(Object.keys(opt).sort(), ['id', 'label']);
  assert.ok(json.disclaimer);
  // ETag / 304
  const etag = headers.get('etag');
  const again = await s.call('GET', '/api/v1/catalog', { headers: { 'if-none-match': etag } });
  assert.equal(again.status, 304);
});

test('POST /quotes 完美機 = 最高價，並可用 id 查回快照', async () => {
  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  const model = cat.models.find((m) => m.name === 'iPhone 15 Pro');
  const v = model.variants.find((x) => x.storage_gb === 256);
  const { status, json } = await s.call('POST', '/api/v1/quotes', { body: { variant_id: v.id, answers: perfectAnswers(cat), platform: 'ios' } });
  assert.equal(status, 201);
  assert.equal(json.accepted, true);
  assert.equal(json.model_name, 'iPhone 15 Pro');
  assert.equal(json.price_high, v.max_price);
  assert.equal(json.price_low, Math.floor((v.max_price * 0.95) / 100) * 100);
  const snap = await s.call('GET', `/api/v1/quotes/${json.id}`);
  assert.equal(snap.status, 200);
  assert.equal(snap.json.price_high, json.price_high);
});

test('POST /quotes 螢幕破裂 + 電池 <80% 正確扣價', async () => {
  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  const v = cat.models.find((m) => m.name === 'iPhone 13').variants.find((x) => x.storage_gb === 128); // 7500
  const answers = perfectAnswers(cat);
  answers.screen = cat.questions.find((q) => q.key === 'screen').options[3].id;   // -35%
  answers.battery = cat.questions.find((q) => q.key === 'battery').options[3].id; // -12%
  const { json } = await s.call('POST', '/api/v1/quotes', { body: { variant_id: v.id, answers } });
  // 7500 * 0.53 = 3975 → 3900
  assert.equal(json.price_high, 3900);
  assert.equal(json.answers.filter((a) => a.deducted).length, 2);
});

test('POST /quotes iCloud 未登出 → 不收購', async () => {
  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  const answers = perfectAnswers(cat);
  answers.icloud = cat.questions.find((q) => q.key === 'icloud').options[1].id;
  const { status, json } = await s.call('POST', '/api/v1/quotes', { body: { variant_id: cat.models[0].variants[0].id, answers } });
  assert.equal(status, 201);
  assert.equal(json.accepted, false);
  assert.match(json.reasons[0], /啟用鎖定/);
});

test('POST /quotes 錯誤處理', async () => {
  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  assert.equal((await s.call('POST', '/api/v1/quotes', { body: { variant_id: 99999, answers: perfectAnswers(cat) } })).status, 404);
  const missing = await s.call('POST', '/api/v1/quotes', { body: { variant_id: cat.models[0].variants[0].id, answers: { power: cat.questions[0].options[0].id } } });
  assert.equal(missing.status, 422);
  assert.equal(missing.json.error.code, 'MISSING_ANSWER');
  const bad = await s.call('POST', '/api/v1/quotes', { body: '{bad', raw: true, headers: { 'content-type': 'application/json' } });
  assert.equal(bad.status, 400);
  assert.equal((await s.call('GET', '/api/v1/nope')).status, 404);
});

test('POST /leads 驗證、建立、拒收估價不可預約、限流', async () => {
  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  const q = (await s.call('POST', '/api/v1/quotes', { body: { variant_id: cat.models[0].variants[0].id, answers: perfectAnswers(cat) } })).json;

  const invalid = await s.call('POST', '/api/v1/leads', { body: { quote_id: q.id, name: '', phone: '123' } });
  assert.equal(invalid.status, 422);
  assert.ok(invalid.json.error.fields.name && invalid.json.error.fields.phone);

  const ok = await s.call('POST', '/api/v1/leads', { body: { quote_id: q.id, name: '王小明', phone: '0912-345-678', contact_time: '平日晚上' } });
  assert.equal(ok.status, 201);
  assert.equal(s.db.prepare('SELECT phone FROM leads WHERE id = ?').get(ok.json.id).phone, '0912345678');

  const answers = perfectAnswers(cat);
  answers.icloud = cat.questions.find((x) => x.key === 'icloud').options[1].id;
  const rejected = (await s.call('POST', '/api/v1/quotes', { body: { variant_id: cat.models[0].variants[0].id, answers } })).json;
  const r2 = await s.call('POST', '/api/v1/leads', { body: { quote_id: rejected.id, name: 'A', phone: '0912345678' } });
  assert.equal(r2.status, 422);

  let last;
  for (let i = 0; i < 5; i++) last = await s.call('POST', '/api/v1/leads', { body: { quote_id: q.id, name: 'B', phone: '0912345678' } });
  assert.equal(last.status, 429);
});
