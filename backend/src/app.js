import express from 'express';
import { publicRoutes } from './routes/public.js';
import { adminRoutes } from './routes/admin.js';

export function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use(express.text({ type: 'text/csv', limit: '2mb' }));

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    if (req.path.startsWith('/api/')) res.set('Access-Control-Allow-Origin', '*');
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.use('/api/v1', publicRoutes(db));
  app.use('/api/admin', adminRoutes(db));
  app.use('/admin', express.static(new URL('../public/admin', import.meta.url).pathname));
  app.use('/app', express.static(new URL('../public/app', import.meta.url).pathname));
  app.get('/', (req, res) => res.redirect('/app/'));

  app.use('/api', (req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API 不存在' } }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_JSON', message: 'JSON 格式錯誤' } });
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: '伺服器錯誤' } });
  });
  return app;
}
