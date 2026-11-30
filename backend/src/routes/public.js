import { Router } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { computeQuote, QuoteError } from '../pricing.js';
import { getCatalog, getActiveQuestions, getVariant, getSettings } from '../db.js';

export const DISCLAIMER = '此為線上預估價格，實際收購價以門市檢測結果為準。';
const PHONE_RE = /^(09\d{8}|0[2-8]\d{7,8})$/;

// 極簡記憶體限流（正式環境改用 Redis / 反向代理）
function rateLimit({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip;
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    arr.push(now);
    hits.set(key, arr);
    if (arr.length > max) return res.status(429).json({ error: { code: 'RATE_LIMITED', message: '操作太頻繁，請稍後再試' } });
    next();
  };
}

export function publicRoutes(db) {
  const r = Router();

  r.get('/catalog', (req, res) => {
    const models = getCatalog(db);
    // 公開端不揭露扣價規則，只給題目與選項
    const questions = getActiveQuestions(db).map((q) => ({
      key: q.key,
      title: q.title,
      help: q.help || null,
      options: q.options.map((o) => ({ id: o.id, label: o.label })),
    }));
    const body = { models, questions, disclaimer: DISCLAIMER };
    const etag = '"' + createHash('sha1').update(JSON.stringify(body)).digest('base64url') + '"';
    // no-cache：每次都用 ETag 向伺服器驗證（未變更回 304），確保後台改價後 App 立即看到新價格
    res.set('ETag', etag).set('Cache-Control', 'no-cache');
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.json({ ...body, version: etag.slice(1, -1) });
  });

  r.post('/quotes', (req, res) => {
    const { variant_id, answers, platform } = req.body || {};
    const variant = getVariant(db, Number(variant_id));
    try {
      const result = computeQuote({ variant, questions: getActiveQuestions(db), answers, settings: getSettings(db) });
      const id = randomUUID();
      db.prepare(`INSERT INTO quotes (id, variant_id, answers_json, breakdown_json, price_low, price_high, accepted, platform)
        VALUES (?,?,?,?,?,?,?,?)`).run(id, variant.id, JSON.stringify(answers), JSON.stringify(result), result.price_low, result.price_high, result.accepted ? 1 : 0, String(platform || 'unknown').slice(0, 20));
      res.status(201).json(present(id, variant, result));
    } catch (e) {
      if (e instanceof QuoteError) return res.status(e.code === 'VARIANT_NOT_FOUND' ? 404 : 422).json({ error: { code: e.code, message: e.message } });
      throw e;
    }
  });

  r.get('/quotes/:id', (req, res) => {
    const q = db.prepare(`SELECT q.*, v.storage_gb, m.name AS model_name FROM quotes q
      JOIN variants v ON v.id = q.variant_id JOIN models m ON m.id = v.model_id WHERE q.id = ?`).get(req.params.id);
    if (!q) return res.status(404).json({ error: { code: 'NOT_FOUND', message: '找不到估價紀錄' } });
    res.json({ ...present(q.id, q, JSON.parse(q.breakdown_json)), created_at: q.created_at });
  });

  r.post('/leads', rateLimit({ windowMs: 60_000, max: 5 }), (req, res) => {
    const { quote_id, name, phone, contact_time, note } = req.body || {};
    const errors = {};
    const cleanPhone = String(phone || '').replace(/[\s-]/g, '');
    if (!name || String(name).trim().length < 1 || String(name).length > 50) errors.name = '請填寫姓名';
    if (!PHONE_RE.test(cleanPhone)) errors.phone = '電話格式不正確';
    const quote = db.prepare('SELECT id, accepted FROM quotes WHERE id = ?').get(String(quote_id || ''));
    if (!quote) errors.quote_id = '找不到估價紀錄';
    else if (!quote.accepted) errors.quote_id = '此估價結果無法收購';
    if (Object.keys(errors).length) return res.status(422).json({ error: { code: 'VALIDATION', message: Object.values(errors)[0], fields: errors } });

    const { lastInsertRowid } = db.prepare('INSERT INTO leads (quote_id, name, phone, contact_time, note) VALUES (?,?,?,?,?)')
      .run(quote.id, String(name).trim(), cleanPhone, contact_time ? String(contact_time).slice(0, 50) : null, note ? String(note).slice(0, 500) : null);
    res.status(201).json({ id: Number(lastInsertRowid), message: '已收到您的預約，專人將盡快與您聯繫' });
  });

  return r;
}

function present(id, variant, result) {
  return {
    id,
    model_name: variant.model_name,
    storage_gb: variant.storage_gb,
    accepted: result.accepted,
    reasons: result.reasons,
    price_low: result.price_low,
    price_high: result.price_high,
    answers: result.lines.map((l) => ({ question: l.question, title: l.title, label: l.label, deducted: l.deduct_value > 0 })),
    disclaimer: DISCLAIMER,
  };
}
