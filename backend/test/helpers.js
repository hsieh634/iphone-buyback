import { openDb, seed } from '../src/db.js';
import { createApp } from '../src/app.js';

export async function startServer() {
  const db = openDb();
  seed(db, { adminUser: 'admin', adminPassword: 'admin1234' });
  const server = createApp(db).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { body, token, headers = {}, raw } = {}) => {
    const h = { ...headers };
    if (body !== undefined && !raw) h['content-type'] = 'application/json';
    if (token) h.authorization = `Bearer ${token}`;
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { db, base, call, close: () => new Promise((r) => server.close(r)) };
}

export const perfectAnswers = (catalog) => Object.fromEntries(catalog.questions.map((q) => [q.key, q.options[0].id]));
