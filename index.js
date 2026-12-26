'use strict';

const path = require('path');

// .env лежит рядом с кодом; уже заданные переменные окружения важнее
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}

const { createApp } = require('./app');

const PORT = process.env.PORT || 3025;
// На Render слушаем 0.0.0.0, за nginx — BIND_HOST=127.0.0.1
const BIND_HOST = process.env.BIND_HOST || '0.0.0.0';

if (!process.env.PROXY_SECRET) {
  console.error('[FATAL] PROXY_SECRET не задан (переменная окружения или .env) — завершение');
  process.exit(1);
}

createApp({ secret: process.env.PROXY_SECRET }).listen(PORT, BIND_HOST, () => {
  console.log(`email-proxy запущен на ${BIND_HOST}:${PORT}, healthcheck: /health`);
});

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});
