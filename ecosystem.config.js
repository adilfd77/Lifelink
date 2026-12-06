// pm2 process file: keeps the API running 24/7 and restarts it on crashes.
module.exports = {
  apps: [
    {
      name: 'lifelink-api',
      script: 'src/server.js',
      instances: 1,
      autorestart: true,
      max_memory_restart: '300M',
      env: { NODE_ENV: 'production' },
    },
  ],
};
