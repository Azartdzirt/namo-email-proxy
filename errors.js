'use strict';

// Поля ошибок, на которые опирается CRM. Менять только вместе с ней.

const { BadRequest } = require('./validate');

function inboxError(err) {
  if (err instanceof BadRequest) return { error: err.message };
  if (err.authenticationFailed) {
    return { error: `IMAP_AUTH_FAILED: ${err.responseText || 'Authentication failed'}` };
  }
  // По этому коду CRM переходит на прямое чтение ящика
  return { error: 'IMAP_READ_FAILED' };
}

// Ошибки, после которых письмо точно не ушло: сервер отказал сам
// или до передачи письма дело не дошло.
const NOT_SENT_CODES = ['EAUTH', 'EDNS', 'ENOTFOUND', 'EAI_AGAIN', 'EENVELOPE', 'EMESSAGE', 'ETLS', 'ECONNREFUSED'];
const NOT_SENT_TEXT = /connection timeout|greeting never received|certificate|self-signed|altname|econnrefused|starttls/i;

function sendError(err) {
  const notSent = err instanceof BadRequest || Boolean(err.responseCode)
    || NOT_SENT_CODES.includes(err.code) || NOT_SENT_TEXT.test(err.message);
  return { error: err.message, uncertain: !notSent };
}

module.exports = { inboxError, sendError };
