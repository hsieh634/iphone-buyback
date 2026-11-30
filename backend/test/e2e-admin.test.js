// 管理後台 E2E（Playwright + Chromium）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer, perfectAnswers } from './helpers.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SHOTS = process.env.SHOT_DIR;

let s, browser, page;
const consoleErrors = [];
before(async () => {
  s = await startServer();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && consoleErrors.push(m.text()));
  page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? (page.nextPrompt ?? '') : undefined));
});
after(async () => { await browser?.close(); await s?.close(); });

const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/admin-${name}.png`, fullPage: false });
const expectToast = (text) => page.waitForSelector(`#toast.show:has-text("${text}")`, { timeout: 5000 });
const price = (name, gbVal) => s.db.prepare('SELECT v.base_price p FROM variants v JOIN models m ON m.id = v.model_id WHERE m.name = ? AND v.storage_gb = ?').get(name, gbVal).p;

test('登入失敗顯示錯誤，成功後進入總覽', async () => {
  await page.goto(`${s.base}/admin/`);
  await page.fill('input[name=username]', 'admin');
  await page.fill('input[name=password]', 'wrong');
  await page.click('button[type=submit]');
  await page.waitForSelector('#login-error:has-text("帳號或密碼錯誤")');
  await page.fill('input[name=password]', 'admin1234');
  await page.click('button[type=submit]');
  await page.waitForSelector('h1:has-text("總覽")');
  assert.equal(await page.locator('[data-stat="上架機型"]').textContent(), '29');
  await shot('dashboard');
});

test('機型與價格：修改價格並儲存', async () => {
  await page.click('a[data-tab=prices]');
  await page.waitForSelector('#price-table');
  await page.selectOption('#f-series', 'iPhone 11');
  const input = page.getByLabel('iPhone 11 64GB 價格', { exact: true });
  await input.fill('3700');
  assert.equal(await page.locator('#dirty-count').textContent(), '1 筆未儲存');
  await shot('prices');
  await page.click('#save-prices');
  await expectToast('已儲存 1 筆');
  assert.equal(price('iPhone 11', 64), 3700);
});

test('機型與價格：新增機型、下架容量', async () => {
  await page.click('#add-model-btn');
  await page.fill('#add-model input[name=name]', 'iPhone 18 Pro');
  await page.fill('#add-model input[name=series]', 'iPhone 18');
  await page.fill('#add-model textarea', '256,38000\n512,42000');
  await page.click('#add-model button[type=submit]');
  await expectToast('已新增 iPhone 18 Pro');
  assert.equal(price('iPhone 18 Pro', 512), 42000);

  await page.fill('#f-q', 'iphone 18 pro');
  await page.locator('tr:not(.model-head) button[data-toggle-variant]').first().click();
  await page.waitForSelector('tr.inactive:not(.model-head)');
  const v = s.db.prepare("SELECT v.active FROM variants v JOIN models m ON m.id=v.model_id WHERE m.name='iPhone 18 Pro' AND v.storage_gb=256").get();
  assert.equal(v.active, 0);
});

test('批次調價：預覽 → 套用', async () => {
  const before12 = price('iPhone 12', 128);
  await page.click('a[data-tab=bulk]');
  await page.selectOption('#b-series', 'iPhone 12');
  await page.fill('#b-value', '-10');
  await page.click('#b-preview');
  await page.waitForSelector('#b-result h2:has-text("預覽")');
  assert.equal(price('iPhone 12', 128), before12, '預覽不可寫入');
  await shot('bulk');
  await page.click('#b-apply');
  await page.waitForSelector('#b-result h2:has-text("已套用")');
  assert.equal(price('iPhone 12', 128), Math.round((before12 * 0.9) / 100) * 100);
});

test('CSV：匯入預覽 → 確認匯入；錯誤列會顯示', async () => {
  await page.click('a[data-tab=csv]');
  const id = s.db.prepare("SELECT v.id FROM variants v JOIN models m ON m.id=v.model_id WHERE m.name='iPhone 13 mini' AND v.storage_gb=128").get().id;
  await page.setInputFiles('#csv-file', { name: 'p.csv', mimeType: 'text/csv', buffer: Buffer.from(`variant_id,base_price\n${id},5555\n`) });
  await page.click('#csv-preview');
  await page.waitForSelector('#csv-result:has-text("1 筆將變更")');
  await page.click('#csv-apply');
  await page.waitForSelector('#csv-result:has-text("已匯入")');
  assert.equal(price('iPhone 13 mini', 128), 5555);

  await page.setInputFiles('#csv-file', { name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('variant_id,base_price\n999999,1\n') });
  await page.click('#csv-preview');
  await page.waitForSelector('#csv-result .error:has-text("第 2 列")');
});

test('扣價規則：修改螢幕破裂扣價並儲存', async () => {
  await page.click('a[data-tab=rules]');
  const input = page.getByLabel('螢幕狀況 破裂、亮點、色偏或觸控異常 扣價');
  await input.fill('40');
  await input.locator('xpath=ancestor::tr').locator('button').click();
  await expectToast('已儲存選項');
  assert.equal(s.db.prepare("SELECT deduct_value d FROM options WHERE label LIKE '破裂%'").get().d, 40);
  await shot('rules');
});

test('估價試算', async () => {
  await page.click('a[data-tab=simulate]');
  const opt = await page.locator('#s-variant option', { hasText: 'iPhone 15 Pro 256GB' }).getAttribute('value');
  await page.selectOption('#s-variant', opt);
  await page.locator('select[data-q=screen]').selectOption({ index: 3 });
  await page.click('#s-run');
  // 19000 * 0.6 = 11400，區間 -5% = 10830 → 10800
  assert.equal(await page.locator('#s-price').textContent(), 'NT$10,800 ~ NT$11,400');
  await page.locator('select[data-q=icloud]').selectOption({ index: 1 });
  await page.click('#s-run');
  await page.waitForSelector('#s-card:has-text("不收購")');
  await shot('simulate');
});

test('預約名單：顯示並更新狀態；異動紀錄可看到操作', async () => {
  const cat = (await s.call('GET', '/api/v1/catalog')).json;
  const q = (await s.call('POST', '/api/v1/quotes', { body: { variant_id: cat.models[1].variants[0].id, answers: perfectAnswers(cat), platform: 'ios' } })).json;
  const lead = (await s.call('POST', '/api/v1/leads', { body: { quote_id: q.id, name: '<b>林</b>先生', phone: '0933111222', note: '下午可' } })).json;
  await page.click('a[data-tab=leads]');
  await page.waitForSelector(`select[data-lead="${lead.id}"]`);
  assert.ok(await page.locator('td', { hasText: '<b>林</b>先生' }).count(), 'HTML 應被跳脫而非渲染');
  await page.selectOption(`select[data-lead="${lead.id}"]`, 'contacted');
  await expectToast('已更新狀態');
  assert.equal(s.db.prepare('SELECT status FROM leads WHERE id = ?').get(lead.id).status, 'contacted');

  await page.click('a[data-tab=quotes]');
  await page.waitForSelector('text=可收購');
  await page.click('a[data-tab=audit]');
  for (const t of ['批次調價', 'CSV 匯入', '扣價選項']) await page.waitForSelector(`td:has-text("${t}")`);
  await shot('audit');
});

test('登出後回到登入頁，且沒有前端錯誤', async () => {
  await page.click('#logout');
  await page.waitForSelector('#login-view:not([hidden])');
  assert.deepEqual(consoleErrors, []);
});
