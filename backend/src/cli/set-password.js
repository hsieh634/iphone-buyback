// 建立或重設後台帳號密碼
// 用法：node src/cli/set-password.js <帳號> <新密碼> [admin|editor]
import { openDb, hashPassword } from '../db.js';

const [username, password, role] = process.argv.slice(2);
if (!username || !password) {
  console.error('用法：node src/cli/set-password.js <帳號> <新密碼> [admin|editor]');
  process.exit(2);
}
if (password.length < 10) {
  console.error('密碼至少 10 個字元');
  process.exit(2);
}
if (role && !['admin', 'editor'].includes(role)) {
  console.error('角色只能是 admin 或 editor');
  process.exit(2);
}

const db = openDb(process.env.DB_FILE || 'buyback.db');
const existing = db.prepare('SELECT id FROM admin_users WHERE username = ?').get(username);
if (existing) {
  db.prepare('UPDATE admin_users SET password_hash = ?, role = COALESCE(?, role) WHERE id = ?').run(hashPassword(password), role || null, existing.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id); // 讓舊登入失效
  console.log(`已重設 ${username} 的密碼，舊的登入已全部登出`);
} else {
  db.prepare('INSERT INTO admin_users (username, password_hash, role) VALUES (?,?,?)').run(username, hashPassword(password), role || 'editor');
  console.log(`已建立帳號 ${username}（${role || 'editor'}）`);
}
db.close();
