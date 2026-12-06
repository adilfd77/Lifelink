require('dotenv').config();
const { init } = require('./config/firebase');

const PLACEHOLDERS = ['', 'change-me', 'your-project-id', 'your-firebase-project-id'];
for (const k of ['FIREBASE_PROJECT_ID', 'OTP_SECRET']) {
  if (PLACEHOLDERS.includes(process.env[k] || '')) {
    console.error(`Missing ${k}. Copy .env.example to .env and fill it in.`);
    process.exit(1);
  }
}

try {
  init();
} catch (e) {
  console.error(`Firebase could not start: ${e.message}`);
  process.exit(1);
}

const { createApp } = require('./app');

const app = createApp({
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
});

const port = Number(process.env.PORT) || 3000;
// 0.0.0.0 so phones on the same Wi-Fi / the internet can reach the server.
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`LifeLink API listening on :${port}`);
});

// Stray errors must not silently kill a 24/7 server; the process manager
// (pm2 / Docker / systemd) restarts it if it ever really dies.
process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason));
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
  process.exit(1);
});

function shutdown(signal) {
  console.log(`${signal} received, shutting down...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
