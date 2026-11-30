import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeQuote, adjustPrice, QuoteError } from '../src/pricing.js';
import { openDb, seed, getActiveQuestions, getCatalog, getVariant, getSettings, hashPassword, verifyPassword } from '../src/db.js';

const questions = [
  { key: 'icloud', title: 'iCloud', options: [
    { id: 1, label: '已登出', deduct_type: 'percent', deduct_value: 0, reject: 0 },
    { id: 2, label: '未登出', deduct_type: 'percent', deduct_value: 0, reject: 1, reject_reason: '有啟用鎖定' },
  ] },
  { key: 'screen', title: '螢幕', options: [
    { id: 3, label: '完美', deduct_type: 'percent', deduct_value: 0, reject: 0 },
    { id: 4, label: '破裂', deduct_type: 'percent', deduct_value: 35, reject: 0 },
    { id: 5, label: '全毀', deduct_type: 'percent', deduct_value: 95, reject: 0 },
  ] },
  { key: 'repair', title: '維修', options: [
    { id: 6, label: '無', deduct_type: 'percent', deduct_value: 0, reject: 0 },
    { id: 7, label: '副廠', deduct_type: 'fixed', deduct_value: 500, reject: 0 },
  ] },
];
const variant = { id: 1, base_price: 20000 };

test('完美機 = 基準價，區間下限 = -5%', () => {
  const r = computeQuote({ variant, questions, answers: { icloud: 1, screen: 3, repair: 6 } });
  assert.equal(r.accepted, true);
  assert.equal(r.price_high, 20000);
  assert.equal(r.price_low, 19000);
  assert.equal(r.lines.length, 3);
});

test('百分比 + 固定扣價，並無條件捨去到百元', () => {
  // 20000 * 0.65 - 500 = 12500
  const r = computeQuote({ variant: { id: 1, base_price: 20030 }, questions, answers: { icloud: 1, screen: 4, repair: 7 } });
  // 20030*0.65 = 13019.5 - 500 = 12519.5 → 12500
  assert.equal(r.price_high, 12500);
  assert.equal(r.price_low, 11800); // 12500*0.95=11875 → 11800
  assert.equal(r.percent, 35);
  assert.equal(r.fixed, 500);
});

test('百分比扣價有上限，且不低於最低收購價', () => {
  const r = computeQuote({ variant, questions, answers: { icloud: 1, screen: 5, repair: 7 } });
  assert.equal(r.percent, 90);
  // 20000*0.1-500 = 1500
  assert.equal(r.price_high, 1500);
  const r2 = computeQuote({ variant: { id: 2, base_price: 1000 }, questions, answers: { icloud: 1, screen: 5, repair: 7 } });
  assert.equal(r2.price_high, 300);
  assert.equal(r2.price_low, 300);
});

test('拒收選項 → 不收購並帶原因', () => {
  const r = computeQuote({ variant, questions, answers: { icloud: 2, screen: 3, repair: 6 } });
  assert.equal(r.accepted, false);
  assert.deepEqual(r.reasons, ['有啟用鎖定']);
  assert.equal(r.price_high, 0);
});

test('驗證：缺題、無效選項、未知題目、找不到機型', () => {
  const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof QuoteError); return e.code; } return null; };
  assert.equal(code(() => computeQuote({ variant, questions, answers: { icloud: 1, screen: 3 } })), 'MISSING_ANSWER');
  assert.equal(code(() => computeQuote({ variant, questions, answers: { icloud: 1, screen: 6, repair: 6 } })), 'INVALID_OPTION');
  assert.equal(code(() => computeQuote({ variant, questions, answers: { icloud: 1, screen: 3, repair: 6, x: 1 } })), 'UNKNOWN_QUESTION');
  assert.equal(code(() => computeQuote({ variant: undefined, questions, answers: {} })), 'VARIANT_NOT_FOUND');
});

test('批次調價', () => {
  assert.equal(adjustPrice(10000, 'percent', -5), 9500);
  assert.equal(adjustPrice(10050, 'percent', 3), 10400); // 10351.5 → 四捨五入到百
  assert.equal(adjustPrice(1000, 'fixed', -300), 700);
  assert.equal(adjustPrice(200, 'fixed', -500), 0);
});

test('密碼雜湊', () => {
  const h = hashPassword('s3cret');
  assert.ok(verifyPassword('s3cret', h));
  assert.ok(!verifyPassword('wrong', h));
});

test('DB 種子資料與查詢', () => {
  const db = openDb();
  assert.equal(seed(db), true);
  assert.equal(seed(db), false, '重複執行不應重複寫入');
  const catalog = getCatalog(db);
  assert.ok(catalog.length >= 25);
  assert.ok(catalog.every((m) => m.variants.length > 0));
  const qs = getActiveQuestions(db);
  assert.equal(qs[0].key, 'power');
  assert.ok(qs.every((q) => q.options.length >= 2));
  const v = getVariant(db, catalog[0].variants[0].id);
  assert.match(v.model_name, /iPhone/);
  assert.equal(getSettings(db).rounding, 100);

  // 以真實種子問卷計算一次：每題選第一個選項 = 完美機
  const answers = Object.fromEntries(qs.map((q) => [q.key, q.options[0].id]));
  const r = computeQuote({ variant: v, questions: qs, answers, settings: getSettings(db) });
  assert.equal(r.price_high, v.base_price);
});
