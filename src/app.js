const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { ApiError } = require('./errors');

function createApp({ corsOrigins = [] } = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind a reverse proxy / cloud load balancer
  app.use(helmet());
  app.use(cors(corsOrigins.length ? { origin: corsOrigins } : {}));
  // Document uploads are base64 JSON (up to ~700 KB of file): own, larger limit for that route only.
  app.post('/api/requests/:id/documents', express.json({ limit: '1.3mb' }));
  app.use(express.json({ limit: '50kb' }));
  app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: true, legacyHeaders: false }));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  app.use('/api/auth', require('./routes/auth')());
  app.use('/api/users', require('./routes/users')());
  app.use('/api/donors', require('./routes/donors')());
  app.use('/api/requests', require('./routes/requests')());
  app.use('/api/notifications', require('./routes/notifications')());
  app.use('/api/verifications', require('./routes/verifications')());
  app.use('/api/chat', require('./routes/chat')());
  app.use('/api/admin', require('./routes/admin')());

  app.use((_req, _res, next) => next(new ApiError(404, 'Not found.', 'not-found')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof ApiError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    }
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'validation', message: 'Invalid JSON body.' } });
    }
    console.error(err);
    res.status(500).json({ error: { code: 'internal', message: 'Something went wrong.' } });
  });

  return app;
}

module.exports = { createApp };
