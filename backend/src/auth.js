import { randomBytes, createHash } from 'node:crypto';
import { verifyPassword } from './db.js';

const TTL_MS = 12 * 60 * 60 * 1000;
const sha = (t) => createHash('sha256').update(t).digest('hex');

// 登入失敗鎖定：同帳號 15 分鐘內失敗 5 次即鎖定
const failures = new Map();
const LOCK_WINDOW = 15 * 60 * 1000;
const LOCK_MAX = 5;

export function login(db, username, password) {
  const key = String(username || '').toLowerCase();
  const now = Date.now();
  const recent = (failures.get(key) || []).filter((t) => now - t < LOCK_WINDOW);
  if (recent.length >= LOCK_MAX) return { error: 'LOCKED' };

  const user = db.prepare('SELECT id, username, password_hash, role FROM admin_users WHERE username = ?').get(String(username || ''));
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
    recent.push(now);
    failures.set(key, recent);
    return { error: 'INVALID' };
  }
  failures.delete(key);
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)').run(sha(token), user.id, now + TTL_MS);
  return { token, user: { id: user.id, username: user.username, role: user.role } };
}

export function logout(db, token) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
}

export function requireAuth(db) {
  return (req, res, next) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!m) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: '請先登入' } });
    const row = db.prepare(`SELECT u.id, u.username, u.role FROM sessions s JOIN admin_users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha(m[1]), Date.now());
    if (!row) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: '登入已過期，請重新登入' } });
    req.user = row;
    req.token = m[1];
    next();
  };
}

export const requireRole = (role) => (req, res, next) =>
  req.user.role === role ? next() : res.status(403).json({ error: { code: 'FORBIDDEN', message: '權限不足' } });
