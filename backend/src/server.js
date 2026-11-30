import { openDb, seed } from './db.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3000);
const DB_FILE = process.env.DB_FILE || 'buyback.db';

const db = openDb(DB_FILE);
if (seed(db, { adminUser: process.env.ADMIN_USER || 'admin', adminPassword: process.env.ADMIN_PASSWORD || 'admin1234' })) {
  console.log('已建立種子資料（預設管理員 admin / admin1234，正式環境請設定 ADMIN_PASSWORD）');
}
createApp(db).listen(PORT, () => {
  console.log(`API:     http://localhost:${PORT}/api/v1/catalog`);
  console.log(`後台:    http://localhost:${PORT}/admin/`);
  console.log(`App 預覽: http://localhost:${PORT}/app/`);
});
