import { openDb, seed } from './db.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3000);
const DB_FILE = process.env.DB_FILE || 'buyback.db';
const PROD = process.env.NODE_ENV === 'production';

const db = openDb(DB_FILE);
const isEmpty = db.prepare('SELECT COUNT(*) c FROM admin_users').get().c === 0;

if (isEmpty) {
  const password = process.env.ADMIN_PASSWORD;
  // 正式環境第一次啟動必須自訂管理員密碼，避免以預設密碼上線
  if (PROD && (!password || password.length < 10)) {
    console.error('[啟動失敗] 正式環境首次啟動需設定 ADMIN_PASSWORD（至少 10 個字元）');
    db.close();
    process.exit(1);
  }
  seed(db, { adminUser: process.env.ADMIN_USER || 'admin', adminPassword: password || 'admin1234' });
  console.log(password ? '已建立種子資料與管理員帳號' : '已建立種子資料（開發用預設管理員 admin / admin1234）');
}

const server = createApp(db).listen(PORT, () => {
  console.log(`listening on :${PORT}  db=${DB_FILE}  env=${process.env.NODE_ENV || 'development'}`);
  console.log(`API:     http://localhost:${PORT}/api/v1/catalog`);
  console.log(`後台:    http://localhost:${PORT}/admin/`);
  console.log(`App 預覽: http://localhost:${PORT}/app/`);
});

// 安全關機：部署／重啟時先停止接新請求、等進行中請求完成，再關閉資料庫
let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`收到 ${signal}，關閉中…`);
  server.close(() => {
    db.close();
    console.log('已安全關閉');
    process.exit(0);
  });
  server.closeIdleConnections?.();
  setTimeout(() => { console.error('關閉逾時，強制結束'); process.exit(1); }, 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
