// SQLite 線上備份（服務運行中也可執行），輸出單一一致性檔案
// 用法：node src/cli/backup.js [輸出路徑]   預設：<DB 目錄>/backups/buyback-YYYYMMDD-HHMMSS.db
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const src = resolve(process.env.DB_FILE || 'buyback.db');
if (!existsSync(src)) {
  console.error(`找不到資料庫：${src}`);
  process.exit(1);
}
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const out = resolve(process.argv[2] || join(dirname(src), 'backups', `buyback-${stamp}.db`));
if (existsSync(out)) {
  console.error(`輸出檔已存在：${out}`);
  process.exit(1);
}
mkdirSync(dirname(out), { recursive: true });

const db = new DatabaseSync(src, { readOnly: true });
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
db.close();

// 驗證備份可開啟且完整
const check = new DatabaseSync(out, { readOnly: true });
const ok = check.prepare('PRAGMA integrity_check').get().integrity_check === 'ok';
const variants = check.prepare('SELECT COUNT(*) c FROM variants').get().c;
check.close();
if (!ok) {
  console.error('備份完整性檢查失敗');
  process.exit(1);
}
console.log(`備份完成：${out}（${(statSync(out).size / 1024).toFixed(0)} KB，${variants} 筆價格）`);
