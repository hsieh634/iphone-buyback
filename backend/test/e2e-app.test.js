// 消費者流程（iPhone 尺寸）＋ 跨系統端對端：後台改價 → 前台估價立即反映 → 預約出現在後台
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer } from './helpers.js';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const SHOTS = process.env.SHOT_DIR;

let s, browser, ctx, page;
const errors = [];
before(async () => {
  s = await startServer();
  browser = await chromium.launch();
  ctx = await browser.newContext({ ...devices['iPhone 13'] });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
});
after(async () => { await browser?.close(); await s?.close(); });
const shot = (n) => SHOTS && page.screenshot({ path: `${SHOTS}/app-${n}.png` });

async function answerAll(page, overrides = {}) {
  for (let i = 0; i < 8; i++) {
    const title = await page.locator('.q-title').textContent();
    const idx = Object.entries(overrides).find(([k]) => title.includes(k))?.[1] ?? 0;
    await page.locator('.opt').nth(idx).click();
  }
}

test('搜尋 → 選機型 → 容量 → 8 題 → 確認 → 估價結果', async () => {
  await page.goto(`${s.base}/app/`);
  await page.waitForSelector('h1:has-text("iPhone 回收估價")');
  await shot('1-models');
  await page.fill('#search', '13 mini');
  assert.equal(await page.locator('[data-model]').count(), 1);
  await page.click('[data-model]');
  await page.waitForSelector('.tile');
  await shot('2-storage');
  await page.click('.tile:has-text("128GB")');
  assert.equal(await page.locator('#title').textContent(), '機況 1/8');
  await page.locator('.opt').first().click(); // 開機
  await page.locator('.opt').first().click(); // iCloud
  await shot('3-question');
  // 返回上一題，答案保留
  await page.click('#back');
  assert.equal(await page.locator('.opt.sel').count(), 1);
  await page.locator('.opt').first().click();
  // 螢幕：明顯刮痕(-15%)；電池 85-89%(-3%)；其餘完美
  for (const idx of [2, 0, 1, 0, 0, 0]) await page.locator('.opt').nth(idx).click();
  await page.waitForSelector('#submit');
  await shot('4-review');
  await page.click('#submit');
  await page.waitForSelector('#quote-price');
  // 6000 * (1 - 0.18) = 4920 → 4900；低 = 4655 → 4600
  assert.equal(await page.locator('#quote-price').textContent(), 'NT$4,600 ~ NT$4,900');
  assert.equal(await page.locator('.deducted').count(), 2);
  await shot('5-result');
});

test('預約：前端顯示欄位錯誤 → 修正後送出成功', async () => {
  await page.fill('#l-phone', '123');
  await page.click('#l-send');
  await page.waitForSelector('[data-err="phone"]:has-text("電話格式不正確")');
  assert.match(await page.locator('[data-err="name"]').textContent(), /請填寫姓名/);
  await page.fill('#l-name', '測試者');
  await page.fill('#l-phone', '0912 345 678');
  await page.selectOption('#l-time', '假日');
  await page.click('#l-send');
  await page.waitForSelector('#lead-ok');
  await shot('6-lead');
  const lead = s.db.prepare('SELECT * FROM leads ORDER BY id DESC LIMIT 1').get();
  assert.equal(lead.phone, '0912345678');
  assert.equal(lead.contact_time, '假日');
});

test('iCloud 未登出 → 顯示無法收購且沒有預約表單', async () => {
  await page.click('#restart');
  await page.fill('#search', '16 pro max');
  await page.click('[data-model]');
  await page.click('.tile >> nth=0');
  await answerAll(page, { 'Apple ID': 1 });
  await page.click('#submit');
  await page.waitForSelector('#quote-rejected');
  assert.equal(await page.locator('#lead').count(), 0);
  await shot('7-rejected');
});

test('跨系統 E2E：後台登入改價 → 前台估價立即反映 → 預約出現在後台', async () => {
  const admin = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await admin.goto(`${s.base}/admin/`);
  await admin.fill('input[name=username]', 'admin');
  await admin.fill('input[name=password]', 'admin1234');
  await admin.click('button[type=submit]');
  await admin.click('a[data-tab=prices]');
  await admin.getByLabel('iPhone 15 Pro Max 256GB 價格', { exact: true }).fill('25000');
  await admin.click('#save-prices');
  await admin.waitForSelector('#toast.show:has-text("已儲存 1 筆")');

  await page.goto(`${s.base}/app/`);
  await page.fill('#search', '15 pro max');
  await page.click('[data-model]');
  assert.match(await page.locator('.tile:has-text("256GB")').textContent(), /NT\$25,000/);
  await page.click('.tile:has-text("256GB")');
  await answerAll(page);
  await page.click('#submit');
  assert.equal(await page.locator('#quote-price').textContent(), 'NT$23,700 ~ NT$25,000');
  await page.fill('#l-name', '跨系統測試');
  await page.fill('#l-phone', '0987654321');
  await page.click('#l-send');
  await page.waitForSelector('#lead-ok');

  await admin.click('a[data-tab=leads]');
  await admin.waitForSelector('td:has-text("跨系統測試")');
  assert.ok(await admin.locator('tr:has-text("跨系統測試") >> text=iPhone 15 Pro Max 256GB').count());
  await admin.close();
  assert.deepEqual(errors, []);
});
