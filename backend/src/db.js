import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { MODELS, QUESTIONS, SETTINGS } from './seed-data.js';
import { DEFAULT_SETTINGS } from './pricing.js';

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export function openDb(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// ---------- 密碼 ----------
export function hashPassword(pw) {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
export function verifyPassword(pw, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(pw, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(expected, actual);
}

// ---------- 種子資料 ----------
export function seed(db, { adminUser = 'admin', adminPassword = 'admin1234' } = {}) {
  const has = db.prepare('SELECT COUNT(*) c FROM models').get().c;
  if (has) return false;
  tx(db, () => {
    const insModel = db.prepare('INSERT INTO models (name, series, release_year, sort_order) VALUES (?,?,?,?)');
    const insVar = db.prepare('INSERT INTO variants (model_id, storage_gb, base_price) VALUES (?,?,?)');
    MODELS.forEach(([name, series, year, prices], i) => {
      const { lastInsertRowid: mid } = insModel.run(name, series, year, i);
      for (const [gb, price] of Object.entries(prices)) insVar.run(mid, Number(gb), price);
    });
    const insQ = db.prepare('INSERT INTO questions (key, title, help, sort_order) VALUES (?,?,?,?)');
    const insO = db.prepare('INSERT INTO options (question_id, label, deduct_type, deduct_value, reject, reject_reason, sort_order) VALUES (?,?,?,?,?,?,?)');
    QUESTIONS.forEach(([key, title, help, opts], i) => {
      const { lastInsertRowid: qid } = insQ.run(key, title, help, i);
      opts.forEach(([label, type, value, reject = 0, reason = null], j) => insO.run(qid, label, type, value, reject, reason, j));
    });
    const insS = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?,?)');
    for (const [k, v] of Object.entries(SETTINGS)) insS.run(k, String(v));
    db.prepare('INSERT INTO admin_users (username, password_hash, role) VALUES (?,?,?)').run(adminUser, hashPassword(adminPassword), 'admin');
  });
  return true;
}

// ---------- 查詢 ----------
export function getSettings(db) {
  const out = { ...DEFAULT_SETTINGS };
  for (const { key, value } of db.prepare('SELECT key, value FROM settings').all()) out[key] = Number(value);
  return out;
}

export function getActiveQuestions(db) {
  const qs = db.prepare('SELECT id, key, title, help FROM questions WHERE active = 1 ORDER BY sort_order, id').all();
  const opts = db.prepare('SELECT id, question_id, label, deduct_type, deduct_value, reject, reject_reason FROM options ORDER BY sort_order, id').all();
  return qs.map((q) => ({ ...q, options: opts.filter((o) => o.question_id === q.id) }));
}

export function getCatalog(db) {
  const models = db.prepare('SELECT id, name, series, release_year FROM models WHERE active = 1 ORDER BY sort_order, id').all();
  const variants = db.prepare('SELECT id, model_id, storage_gb, base_price FROM variants WHERE active = 1 ORDER BY storage_gb').all();
  return models
    .map((m) => ({ ...m, variants: variants.filter((v) => v.model_id === m.id).map(({ id, storage_gb, base_price }) => ({ id, storage_gb, max_price: base_price })) }))
    .filter((m) => m.variants.length > 0);
}

export function getVariant(db, id) {
  return db.prepare(`SELECT v.id, v.storage_gb, v.base_price, m.name AS model_name
    FROM variants v JOIN models m ON m.id = v.model_id
    WHERE v.id = ? AND v.active = 1 AND m.active = 1`).get(id);
}

export function audit(db, username, action, entity, entityId, before, after) {
  db.prepare('INSERT INTO audit_log (username, action, entity, entity_id, before_json, after_json) VALUES (?,?,?,?,?,?)')
    .run(username, action, entity, entityId == null ? null : String(entityId), before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null);
}
