// 以真實子行程測試 server.js 的正式環境行為與維運指令
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SERVER = new URL('../src/server.js', import.meta.url).pathname;
const CLI = (n) => new URL(`../src/cli/${n}.js`, import.meta.url).pathname;
const NODE_ARGS = ['--no-warnings=ExperimentalWarning'];

function start(env) {
  const child = spawn(process.execPath, [...NODE_ARGS, SERVER], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  return { child, exited, output: () => out };
}

async function waitHealthy(port) {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not become healthy');
}

const dir = mkdtempSync(join(tmpdir(), 'buyback-'));
const port = 3900 + Math.floor(Math.random() * 90);
const dbFile = join(dir, 'prod.db');

test('正式環境首次啟動未設 ADMIN_PASSWORD → 拒絕啟動', async () => {
  const p = start({ NODE_ENV: 'production', DB_FILE: dbFile, PORT: String(port), ADMIN_PASSWORD: '' });
  assert.equal(await p.exited, 1);
  assert.match(p.output(), /ADMIN_PASSWORD/);
  const short = start({ NODE_ENV: 'production', DB_FILE: dbFile, PORT: String(port), ADMIN_PASSWORD: 'short' });
  assert.equal(await short.exited, 1);
});

test('設定密碼後可啟動、以該密碼登入、預設密碼無效；SIGTERM 安全關閉', async () => {
  const p = start({ NODE_ENV: 'production', DB_FILE: dbFile, PORT: String(port), ADMIN_PASSWORD: 'Str0ng-Passw0rd' });
  await waitHealthy(port);
  const login = (pw) => fetch(`http://127.0.0.1:${port}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: pw }) });
  assert.equal((await login('admin1234')).status, 401);
  assert.equal((await login('Str0ng-Passw0rd')).status, 200);
  p.child.kill('SIGTERM');
  assert.equal(await p.exited, 0);
  assert.match(p.output(), /已安全關閉/);
});

test('已有資料時重啟不需密碼、資料保留', async () => {
  const p = start({ NODE_ENV: 'production', DB_FILE: dbFile, PORT: String(port), ADMIN_PASSWORD: '' });
  await waitHealthy(port);
  const cat = await (await fetch(`http://127.0.0.1:${port}/api/v1/catalog`)).json();
  assert.ok(cat.models.length > 20);
  p.child.kill('SIGTERM');
  assert.equal(await p.exited, 0);
});

test('set-password：重設密碼並讓舊登入失效、建立新帳號、拒絕弱密碼', () => {
  const run = (...args) => spawnSync(process.execPath, [...NODE_ARGS, CLI('set-password'), ...args], { env: { ...process.env, DB_FILE: dbFile }, encoding: 'utf8' });
  assert.equal(run('admin', 'short').status, 2);
  assert.equal(run('admin', 'Another-Pass-123').status, 0);
  assert.equal(run('staff1', 'Staff-Pass-12345').status, 0);
  const db = new DatabaseSync(dbFile, { readOnly: true });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sessions').get().c, 0);
  assert.equal(db.prepare("SELECT role FROM admin_users WHERE username='staff1'").get().role, 'editor');
  db.close();
});

test('backup：產生可開啟且完整的備份檔', () => {
  const out = join(dir, 'b', 'snap.db');
  const r = spawnSync(process.execPath, [...NODE_ARGS, CLI('backup'), out], { env: { ...process.env, DB_FILE: dbFile }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(out));
  const b = new DatabaseSync(out, { readOnly: true });
  assert.ok(b.prepare('SELECT COUNT(*) c FROM variants').get().c > 50);
  b.close();
  assert.equal(spawnSync(process.execPath, [...NODE_ARGS, CLI('backup'), out], { env: { ...process.env, DB_FILE: dbFile } }).status, 1, '不可覆蓋既有備份');
  rmSync(dir, { recursive: true, force: true });
});
