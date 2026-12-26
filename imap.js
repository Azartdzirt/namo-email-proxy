'use strict';

const crypto = require('crypto');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const { resolveTarget } = require('./connect');
const { BadRequest, integer } = require('./validate');

const MAX_LIMIT = 500;
// Больше этого из одного письма не скачиваем: текст идёт раньше вложений,
// а гигантские письма не должны съедать память сервиса.
const MAX_MESSAGE_BYTES = 10 * 1024 * 1024;
// Меньше, чем proxy_read_timeout (120 с) в nginx
const DEADLINE_MS = Number(process.env.IMAP_DEADLINE_MS) || 90000;

async function fetchInbox({ host, port, username, password, limit, since, beforeUid }) {
  const imapPort = integer(port, 'imapPort', { fallback: 993, min: 1, max: 65535 });
  const count = integer(limit, 'limit', { fallback: 50, min: 1, max: MAX_LIMIT });
  const before = integer(beforeUid, 'beforeUid', { fallback: Infinity, min: 1, max: 4294967295 });
  const sinceDate = since && new Date(since);
  if (sinceDate && Number.isNaN(sinceDate.getTime())) throw new BadRequest('since должен быть датой ISO');

  const target = await resolveTarget(host);
  const client = new ImapFlow({
    host: target.address,
    port: imapPort,
    secure: imapPort !== 143,
    // На порту 143 шифрование обязательно включается через STARTTLS
    doSTARTTLS: imapPort === 143 ? true : undefined,
    servername: target.servername,
    tls: { rejectUnauthorized: target.rejectUnauthorized },
    auth: { user: username, pass: password },
    logger: false,
    disableAutoIdle: true,
    // Не даём чужому серверу занять память огромным ответом
    maxLiteralSize: 2 * MAX_MESSAGE_BYTES,
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });

  let timer;
  const failure = new Promise((_, reject) => {
    // Без обработчика 'error' обрыв связи уронил бы весь процесс
    client.on('error', reject);
    client.on('close', () => reject(new Error('IMAP connection closed unexpectedly')));
    timer = setTimeout(() => reject(new Error('IMAP timeout')), DEADLINE_MS);
  });
  failure.catch(() => {});

  try {
    const work = readInbox(client, { username, host, count, before, sinceDate });
    work.catch(() => {});
    return await Promise.race([work, failure]);
  } finally {
    clearTimeout(timer);
    client.close();
  }
}

async function readInbox(client, { username, host, count, before, sinceDate }) {
  await client.connect();
  const mailbox = await client.mailboxOpen('INBOX', { readOnly: true });
  const uidValidity = String(mailbox.uidValidity);
  if (!mailbox.exists) return { emails: [], hasMore: false, uidValidity };

  const query = sinceDate ? { since: sinceDate } : { all: true };
  const found = await client.search(query, { uid: true });
  if (!found) throw new Error('IMAP search failed');
  const uids = found.filter((uid) => uid < before).sort((a, b) => a - b);
  const wanted = uids.slice(-count);

  const emails = [];
  if (wanted.length) {
    const fields = { uid: true, size: true, internalDate: true, source: { maxLength: MAX_MESSAGE_BYTES } };
    for await (const message of client.fetch(wanted, fields, { uid: true })) {
      if (!message.source) continue; // письмо удалили во время чтения
      const parsed = await simpleParser(message.source);
      emails.push(formatEmail(parsed, message, `${username}@${host}/${uidValidity}/${message.uid}`));
    }
  }
  emails.sort((a, b) => a.uid - b.uid);
  // hasMore: есть более старые письма, их можно дочитать с beforeUid = uid первого письма
  return { emails, hasMore: uids.length > wanted.length, uidValidity };
}

function formatEmail(parsed, message, uniqueKey) {
  const addressText = (value) => [].concat(value || []).map((item) => item.text).join(', ');
  const date = [parsed.date, message.internalDate && new Date(message.internalDate)]
    .find((item) => item && !Number.isNaN(item.getTime())) || new Date();

  return {
    uid: message.uid,
    from: addressText(parsed.from),
    to: addressText(parsed.to),
    subject: parsed.subject || '(без темы)',
    date: date.toISOString(),
    // Без Message-ID — постоянный идентификатор, иначе CRM получала бы дубли
    messageId: parsed.messageId
      || `no-id-${crypto.createHash('sha256').update(uniqueKey).digest('hex').slice(0, 32)}`,
    html: parsed.html || '',
    text: parsed.text || '',
    attachments: parsed.attachments.map((item) => ({
      filename: item.filename || null,
      contentType: item.contentType,
      size: item.size,
    })),
    // Письмо больше MAX_MESSAGE_BYTES, прочитано только начало
    truncated: message.size > MAX_MESSAGE_BYTES,
  };
}

module.exports = { fetchInbox };
