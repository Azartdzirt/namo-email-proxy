'use strict';

/**
 * email-proxy — stateless SMTP relay + IMAP reader для Namo CRM.
 *
 * Не хранит аккаунтов, паролей и состояния: CRM передаёт данные ящика в теле
 * каждого запроса. Описание эндпоинтов и переменных окружения — в README.md.
 */

const crypto = require('crypto');
const express = require('express');
const { sendMail, verifySmtp } = require('./smtp');
const { fetchInbox } = require('./imap');
const { BadRequest, requireString, optionalString } = require('./validate');
const { smtpHint, imapHint } = require('./hints');
const { inboxError, sendError } = require('./errors');
const { version } = require('./package.json');

// Совпадает с client_max_body_size в nginx-emailproxy.conf
const BODY_LIMIT = '25mb';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();

// В логах не должно быть адресов клиентов: ошибки почтовых серверов их содержат.
const redact = (value) => String(value).replace(/[^\s<>"',;:]+@[^\s<>"',;:]+/g, '<email>').replace(/[\r\n]+/g, ' ');

function createApp({ secret }) {
  if (!secret) throw new Error('PROXY_SECRET не задан');
  const secretHash = sha256(secret);

  const app = express();
  app.disable('x-powered-by');
  // За nginx на том же сервере настоящий IP приходит в X-Forwarded-For
  app.set('trust proxy', 'loopback');

  app.get('/health', (req, res) => {
    res.json({
      ok: true,
      service: 'namo-email-proxy',
      version,
      mode: 'stateless',
      uptime: Math.floor(process.uptime()),
      time: new Date().toISOString(),
    });
  });

  // Секрет проверяется ДО чтения тела, чтобы чужие запросы не занимали память.
  app.use('/api', (req, res, next) => {
    const given = req.headers['x-proxy-secret'];
    if (!given || !crypto.timingSafeEqual(sha256(given), secretHash)) {
      console.warn(`[auth] Неверный секрет от ${req.ip}`);
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    next();
  });
  app.use('/api', express.json({ limit: BODY_LIMIT }));

  // Общая обёртка: лог, успешный ответ, ошибка с подсказкой.
  // describe переводит ошибку в поля ответа, на которые опирается CRM.
  function handle(name, failStatus, hintFor, action, describe = (err) => ({ error: err.message })) {
    return async (req, res) => {
      const body = req.body || {};
      const host = body.smtpConfig?.host || body.imapHost;
      const prefix = redact(`[${name}] tenant=${body.tenantId || '?'} host=${host || '?'}`);
      try {
        const result = await action(body);
        console.log(`${prefix} ok`);
        res.json({ ok: true, ...result });
      } catch (err) {
        console.error(`${prefix} error: ${redact(err.message)}`);
        const status = err instanceof BadRequest ? 400 : failStatus;
        res.status(status).json({ ok: false, ...describe(err), hint: hintFor(err) });
      }
    };
  }

  app.post('/api/send', handle('send', 500, smtpHint, sendMail, sendError));

  app.post('/api/verify', handle('verify', 400, smtpHint, async (body) => {
    await verifySmtp(body);
    return { message: 'SMTP подключение успешно' };
  }));

  app.post('/api/inbox', handle('inbox', 500, imapHint, (body) => fetchInbox({
    host: requireString(body.imapHost, 'imapHost'),
    port: body.imapPort,
    username: requireString(body.username, 'username'),
    password: requireString(body.password, 'password'),
    limit: body.limit,
    since: optionalString(body.since, 'since'),
    beforeUid: body.beforeUid,
  }), inboxError));

  // Ошибки разбора тела (битый JSON, слишком большое письмо) — тоже в JSON
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || 500;
    const error = status === 413 ? `Письмо слишком большое, максимум ${BODY_LIMIT}`
      : status < 500 ? 'Некорректный запрос: ожидается JSON'
        : 'Внутренняя ошибка';
    if (status >= 500) console.error('[error]', redact(err.message));
    res.status(status).json({ ok: false, error });
  });

  return app;
}

module.exports = { createApp };
