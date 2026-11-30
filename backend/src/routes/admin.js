import { Router } from 'express';
import { login, logout, requireAuth, requireRole } from '../auth.js';
import { tx, audit, getSettings, getActiveQuestions, getVariant } from '../db.js';
import { adjustPrice, computeQuote, QuoteError } from '../pricing.js';
import { parseCsv, toCsv } from '../csv.js';

const fail = (res, status, code, message, extra = {}) => res.status(status).json({ error: { code, message, ...extra } });
const isInt = (v, min = 0) => Number.isInteger(v) && v >= min;
const SETTING_RULES = {
  min_price: (v) => isInt(v, 0),
  rounding: (v) => [1, 10, 50, 100, 500, 1000].includes(v),
  range_spread: (v) => typeof v === 'number' && v >= 0 && v <= 0.5,
  max_percent: (v) => typeof v === 'number' && v > 0 && v <= 100,
};

export function adminRoutes(db) {
  const r = Router();

  // ---------- 認證 ----------
  r.post('/login', (req, res) => {
    const result = login(db, req.body?.username, req.body?.password);
    if (result.error === 'LOCKED') return fail(res, 429, 'LOCKED', '登入失敗次數過多，請 15 分鐘後再試');
    if (result.error) return fail(res, 401, 'INVALID_CREDENTIALS', '帳號或密碼錯誤');
    res.json(result);
  });

  r.use(requireAuth(db));
  r.get('/me', (req, res) => res.json({ user: req.user }));
  r.post('/logout', (req, res) => { logout(db, req.token); res.status(204).end(); });

  // ---------- 儀表板 ----------
  r.get('/stats', (req, res) => {
    const one = (sql, ...a) => db.prepare(sql).get(...a);
    res.json({
      models: one('SELECT COUNT(*) c FROM models WHERE active = 1').c,
      variants: one('SELECT COUNT(*) c FROM variants WHERE active = 1').c,
      quotes_today: one("SELECT COUNT(*) c FROM quotes WHERE date(created_at) = date('now')").c,
      quotes_7d: one("SELECT COUNT(*) c FROM quotes WHERE created_at >= datetime('now','-7 days')").c,
      leads_new: one("SELECT COUNT(*) c FROM leads WHERE status = 'new'").c,
      top_models: db.prepare(`SELECT m.name, COUNT(*) c FROM quotes q JOIN variants v ON v.id = q.variant_id JOIN models m ON m.id = v.model_id
        WHERE q.created_at >= datetime('now','-30 days') GROUP BY m.id ORDER BY c DESC LIMIT 5`).all(),
    });
  });

  // ---------- 機型 / 容量 / 價格 ----------
  const loadModels = () => {
    const models = db.prepare('SELECT * FROM models ORDER BY sort_order, id').all();
    const variants = db.prepare('SELECT * FROM variants ORDER BY storage_gb').all();
    return models.map((m) => ({ ...m, variants: variants.filter((v) => v.model_id === m.id) }));
  };
  r.get('/models', (req, res) => res.json({ models: loadModels() }));

  r.post('/models', (req, res) => {
    const { name, series, release_year, variants = [] } = req.body || {};
    if (!name || !series || !isInt(release_year, 2007)) return fail(res, 422, 'VALIDATION', '請填寫機型名稱、系列與年份');
    if (!Array.isArray(variants) || variants.some((v) => !isInt(v.storage_gb, 1) || !isInt(v.base_price, 0))) return fail(res, 422, 'VALIDATION', '容量與價格需為正整數');
    if (db.prepare('SELECT 1 FROM models WHERE name = ?').get(name)) return fail(res, 409, 'DUPLICATE', '機型名稱已存在');
    const id = tx(db, () => {
      // 新機型放最前面
      db.prepare('UPDATE models SET sort_order = sort_order + 1').run();
      const mid = Number(db.prepare('INSERT INTO models (name, series, release_year, sort_order) VALUES (?,?,?,0)').run(name, series, release_year).lastInsertRowid);
      const ins = db.prepare('INSERT INTO variants (model_id, storage_gb, base_price) VALUES (?,?,?)');
      for (const v of variants) ins.run(mid, v.storage_gb, v.base_price);
      audit(db, req.user.username, 'create', 'model', mid, null, { name, series, release_year, variants });
      return mid;
    });
    res.status(201).json({ model: loadModels().find((m) => m.id === id) });
  });

  r.patch('/models/:id', (req, res) => {
    const before = db.prepare('SELECT * FROM models WHERE id = ?').get(req.params.id);
    if (!before) return fail(res, 404, 'NOT_FOUND', '找不到機型');
    const allowed = ['name', 'series', 'release_year', 'sort_order', 'active'];
    const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
    if ('active' in patch) patch.active = patch.active ? 1 : 0;
    if (!Object.keys(patch).length) return fail(res, 422, 'VALIDATION', '沒有可更新的欄位');
    db.prepare(`UPDATE models SET ${Object.keys(patch).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(patch), before.id);
    const after = db.prepare('SELECT * FROM models WHERE id = ?').get(before.id);
    audit(db, req.user.username, 'update', 'model', before.id, before, after);
    res.json({ model: after });
  });

  r.post('/models/:id/variants', (req, res) => {
    const { storage_gb, base_price } = req.body || {};
    if (!db.prepare('SELECT 1 FROM models WHERE id = ?').get(req.params.id)) return fail(res, 404, 'NOT_FOUND', '找不到機型');
    if (!isInt(storage_gb, 1) || !isInt(base_price, 0)) return fail(res, 422, 'VALIDATION', '容量與價格需為正整數');
    if (db.prepare('SELECT 1 FROM variants WHERE model_id = ? AND storage_gb = ?').get(req.params.id, storage_gb)) return fail(res, 409, 'DUPLICATE', '此容量已存在');
    const id = Number(db.prepare('INSERT INTO variants (model_id, storage_gb, base_price) VALUES (?,?,?)').run(req.params.id, storage_gb, base_price).lastInsertRowid);
    const v = db.prepare('SELECT * FROM variants WHERE id = ?').get(id);
    audit(db, req.user.username, 'create', 'variant', id, null, v);
    res.status(201).json({ variant: v });
  });

  r.patch('/variants/:id', (req, res) => {
    const before = db.prepare('SELECT * FROM variants WHERE id = ?').get(req.params.id);
    if (!before) return fail(res, 404, 'NOT_FOUND', '找不到容量');
    const { base_price, active } = req.body || {};
    if (base_price !== undefined && !isInt(base_price, 0)) return fail(res, 422, 'VALIDATION', '價格需為 0 以上整數');
    db.prepare("UPDATE variants SET base_price = ?, active = ?, updated_at = datetime('now') WHERE id = ?")
      .run(base_price ?? before.base_price, active === undefined ? before.active : active ? 1 : 0, before.id);
    const after = db.prepare('SELECT * FROM variants WHERE id = ?').get(before.id);
    audit(db, req.user.username, 'update', 'variant', before.id, before, after);
    res.json({ variant: after });
  });

  r.post('/prices/bulk-adjust', (req, res) => {
    const { series, model_ids, mode, value, dry_run } = req.body || {};
    if (!['percent', 'fixed'].includes(mode) || typeof value !== 'number' || !Number.isFinite(value) || value === 0) return fail(res, 422, 'VALIDATION', '請選擇調整方式並輸入非 0 數值');
    if (mode === 'percent' && (value <= -100 || value > 100)) return fail(res, 422, 'VALIDATION', '百分比需介於 -99 ~ 100');
    let sql = 'SELECT v.id, v.base_price, v.storage_gb, m.name FROM variants v JOIN models m ON m.id = v.model_id WHERE v.active = 1';
    const args = [];
    if (series) { sql += ' AND m.series = ?'; args.push(series); }
    if (Array.isArray(model_ids) && model_ids.length) { sql += ` AND m.id IN (${model_ids.map(() => '?').join(',')})`; args.push(...model_ids.map(Number)); }
    const rows = db.prepare(sql).all(...args);
    const { rounding } = getSettings(db);
    const changes = rows.map((v) => ({ variant_id: v.id, model: v.name, storage_gb: v.storage_gb, before: v.base_price, after: adjustPrice(v.base_price, mode, value, rounding) }))
      .filter((c) => c.before !== c.after);
    if (!dry_run && changes.length) {
      tx(db, () => {
        const upd = db.prepare("UPDATE variants SET base_price = ?, updated_at = datetime('now') WHERE id = ?");
        for (const c of changes) upd.run(c.after, c.variant_id);
        audit(db, req.user.username, 'bulk_adjust', 'variant', null, { series: series || null, model_ids: model_ids || null, mode, value }, { count: changes.length, changes });
      });
    }
    res.json({ dry_run: !!dry_run, count: changes.length, changes });
  });

  r.get('/prices/export.csv', (req, res) => {
    const rows = db.prepare(`SELECT v.id, m.series, m.name, v.storage_gb, v.base_price, v.active FROM variants v
      JOIN models m ON m.id = v.model_id ORDER BY m.sort_order, v.storage_gb`).all();
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="prices.csv"');
    res.send(toCsv(['variant_id', 'series', 'model', 'storage_gb', 'base_price', 'active'], rows.map((r) => [r.id, r.series, r.name, r.storage_gb, r.base_price, r.active])));
  });

  r.post('/prices/import', (req, res) => {
    const text = typeof req.body === 'string' ? req.body : req.body?.csv;
    if (!text) return fail(res, 422, 'VALIDATION', '請上傳 CSV 內容');
    const rows = parseCsv(text);
    const errors = [];
    const changes = [];
    for (const row of rows) {
      const v = db.prepare('SELECT v.*, m.name FROM variants v JOIN models m ON m.id = v.model_id WHERE v.id = ?').get(Number(row.variant_id));
      const price = Number(row.base_price);
      if (!v) { errors.push({ line: row._line, message: `找不到 variant_id ${row.variant_id}` }); continue; }
      if (!Number.isInteger(price) || price < 0) { errors.push({ line: row._line, message: `價格「${row.base_price}」無效` }); continue; }
      const active = row.active === undefined || row.active === '' ? v.active : Number(row.active) ? 1 : 0;
      if (price !== v.base_price || active !== v.active) changes.push({ variant_id: v.id, model: v.name, storage_gb: v.storage_gb, before: v.base_price, after: price, active });
    }
    const dryRun = req.query.dry_run === '1' || req.query.dry_run === 'true';
    if (errors.length) return res.status(422).json({ error: { code: 'CSV_INVALID', message: `CSV 有 ${errors.length} 筆錯誤，未匯入任何資料`, rows: errors } });
    if (!dryRun && changes.length) {
      tx(db, () => {
        const upd = db.prepare("UPDATE variants SET base_price = ?, active = ?, updated_at = datetime('now') WHERE id = ?");
        for (const c of changes) upd.run(c.after, c.active, c.variant_id);
        audit(db, req.user.username, 'csv_import', 'variant', null, null, { count: changes.length, changes });
      });
    }
    res.json({ dry_run: dryRun, rows: rows.length, count: changes.length, changes });
  });

  // ---------- 問卷 / 扣價規則 ----------
  r.get('/questions', (req, res) => {
    const qs = db.prepare('SELECT * FROM questions ORDER BY sort_order, id').all();
    const opts = db.prepare('SELECT * FROM options ORDER BY sort_order, id').all();
    res.json({ questions: qs.map((q) => ({ ...q, options: opts.filter((o) => o.question_id === q.id) })) });
  });

  r.patch('/questions/:id', (req, res) => {
    const before = db.prepare('SELECT * FROM questions WHERE id = ?').get(req.params.id);
    if (!before) return fail(res, 404, 'NOT_FOUND', '找不到題目');
    const b = req.body || {};
    const next = { title: b.title ?? before.title, help: b.help ?? before.help, sort_order: b.sort_order ?? before.sort_order, active: b.active === undefined ? before.active : b.active ? 1 : 0 };
    if (!String(next.title).trim()) return fail(res, 422, 'VALIDATION', '題目不可空白');
    db.prepare('UPDATE questions SET title = ?, help = ?, sort_order = ?, active = ? WHERE id = ?').run(next.title, next.help, next.sort_order, next.active, before.id);
    audit(db, req.user.username, 'update', 'question', before.id, before, next);
    res.json({ question: { ...before, ...next } });
  });

  const validateOption = (o) => {
    if (o.label !== undefined && !String(o.label).trim()) return '選項文字不可空白';
    if (o.deduct_type !== undefined && !['percent', 'fixed'].includes(o.deduct_type)) return '扣價類型錯誤';
    if (o.deduct_value !== undefined && (typeof o.deduct_value !== 'number' || o.deduct_value < 0)) return '扣價值需為 0 以上數字';
    if (o.deduct_type === 'percent' && o.deduct_value > 100) return '百分比扣價不可超過 100';
    return null;
  };

  r.post('/questions/:id/options', (req, res) => {
    const q = db.prepare('SELECT * FROM questions WHERE id = ?').get(req.params.id);
    if (!q) return fail(res, 404, 'NOT_FOUND', '找不到題目');
    const o = { label: '', deduct_type: 'percent', deduct_value: 0, reject: 0, reject_reason: null, ...req.body };
    const err = validateOption(o) || (!o.label ? '選項文字不可空白' : null);
    if (err) return fail(res, 422, 'VALIDATION', err);
    const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) m FROM options WHERE question_id = ?').get(q.id).m;
    const id = Number(db.prepare('INSERT INTO options (question_id, label, deduct_type, deduct_value, reject, reject_reason, sort_order) VALUES (?,?,?,?,?,?,?)')
      .run(q.id, o.label, o.deduct_type, o.deduct_value, o.reject ? 1 : 0, o.reject_reason, max + 1).lastInsertRowid);
    const created = db.prepare('SELECT * FROM options WHERE id = ?').get(id);
    audit(db, req.user.username, 'create', 'option', id, null, created);
    res.status(201).json({ option: created });
  });

  r.patch('/options/:id', (req, res) => {
    const before = db.prepare('SELECT * FROM options WHERE id = ?').get(req.params.id);
    if (!before) return fail(res, 404, 'NOT_FOUND', '找不到選項');
    const b = req.body || {};
    const next = {
      label: b.label ?? before.label,
      deduct_type: b.deduct_type ?? before.deduct_type,
      deduct_value: b.deduct_value ?? before.deduct_value,
      reject: b.reject === undefined ? before.reject : b.reject ? 1 : 0,
      reject_reason: b.reject_reason ?? before.reject_reason,
    };
    const err = validateOption(next);
    if (err) return fail(res, 422, 'VALIDATION', err);
    db.prepare('UPDATE options SET label = ?, deduct_type = ?, deduct_value = ?, reject = ?, reject_reason = ? WHERE id = ?')
      .run(next.label, next.deduct_type, next.deduct_value, next.reject, next.reject_reason, before.id);
    const after = db.prepare('SELECT * FROM options WHERE id = ?').get(before.id);
    audit(db, req.user.username, 'update', 'option', before.id, before, after);
    res.json({ option: after });
  });

  // ---------- 設定 ----------
  r.get('/settings', (req, res) => res.json({ settings: getSettings(db) }));
  r.put('/settings', requireRole('admin'), (req, res) => {
    const before = getSettings(db);
    const entries = Object.entries(req.body || {}).filter(([k]) => k in SETTING_RULES);
    const bad = entries.find(([k, v]) => !SETTING_RULES[k](v));
    if (bad) return fail(res, 422, 'VALIDATION', `設定值無效：${bad[0]}`);
    tx(db, () => { for (const [k, v] of entries) db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?,?)').run(k, String(v)); });
    const after = getSettings(db);
    audit(db, req.user.username, 'update', 'settings', null, before, after);
    res.json({ settings: after });
  });

  // ---------- 試算（不存檔） ----------
  r.post('/preview-quote', (req, res) => {
    const { variant_id, answers } = req.body || {};
    try {
      res.json(computeQuote({ variant: getVariant(db, Number(variant_id)), questions: getActiveQuestions(db), answers, settings: getSettings(db) }));
    } catch (e) {
      if (e instanceof QuoteError) return fail(res, 422, e.code, e.message);
      throw e;
    }
  });

  // ---------- 估價紀錄 / 預約 ----------
  const limit = (q) => Math.min(Math.max(Number(q.limit) || 50, 1), 500);
  r.get('/quotes', (req, res) => {
    res.json({ quotes: db.prepare(`SELECT q.id, q.price_low, q.price_high, q.accepted, q.platform, q.created_at, m.name AS model_name, v.storage_gb
      FROM quotes q JOIN variants v ON v.id = q.variant_id JOIN models m ON m.id = v.model_id ORDER BY q.created_at DESC, q.rowid DESC LIMIT ?`).all(limit(req.query)) });
  });

  r.get('/leads', (req, res) => {
    const status = req.query.status;
    res.json({ leads: db.prepare(`SELECT l.*, q.price_low, q.price_high, m.name AS model_name, v.storage_gb
      FROM leads l JOIN quotes q ON q.id = l.quote_id JOIN variants v ON v.id = q.variant_id JOIN models m ON m.id = v.model_id
      ${status ? 'WHERE l.status = ?' : ''} ORDER BY l.id DESC LIMIT ?`).all(...(status ? [status, limit(req.query)] : [limit(req.query)])) });
  });

  r.patch('/leads/:id', (req, res) => {
    const before = db.prepare('SELECT * FROM leads WHERE id = ?').get(req.params.id);
    if (!before) return fail(res, 404, 'NOT_FOUND', '找不到預約');
    if (!['new', 'contacted', 'done', 'cancelled'].includes(req.body?.status)) return fail(res, 422, 'VALIDATION', '狀態錯誤');
    db.prepare('UPDATE leads SET status = ? WHERE id = ?').run(req.body.status, before.id);
    audit(db, req.user.username, 'update', 'lead', before.id, { status: before.status }, { status: req.body.status });
    res.json({ lead: { ...before, status: req.body.status } });
  });

  r.get('/audit', (req, res) => {
    res.json({ entries: db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit(req.query)).map((e) => ({
      ...e, before: e.before_json ? JSON.parse(e.before_json) : null, after: e.after_json ? JSON.parse(e.after_json) : null, before_json: undefined, after_json: undefined,
    })) });
  });

  return r;
}
