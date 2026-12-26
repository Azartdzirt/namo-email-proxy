'use strict';

process.env.IMAP_DEADLINE_MS = '1500';
// localhost: тестовый сертификат принимается; 127.0.0.1: сертификат проверяется строго
process.env.ALLOW_PRIVATE_HOSTS = 'localhost,127.0.0.1';
process.env.INSECURE_TLS_HOSTS = 'localhost';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { createApp } = require('../app');
const { isInternal } = require('../connect');
const { smtpHint, imapHint } = require('../hints');
const { makeCert, smtpServer, imapServer, listen } = require('./fake-servers');

const MB = 1024 * 1024;
const servers = [];
let base; let smtp; let plainSmtp; let imap;
const logs = [];
const original = { log: console.log, warn: console.warn, error: console.error };

before(async () => {
  for (const level of Object.keys(original)) console[level] = (...args) => logs.push(args.join(' '));
  const pair = makeCert();
  smtp = await smtpServer(pair);
  plainSmtp = await smtpServer(pair, { starttls: false });
  const plain = (n) => `Subject: m${n}\r\nFrom: a@b.c\r\n\r\nhi\r\n`;
  imap = await imapServer(pair, [
    plain(1),
    `Message-ID: <real@id>\r\n${plain(2)}`,
    'Subject: big\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=B\r\n\r\n'
      + '--B\r\nContent-Type: text/plain\r\n\r\nbody text\r\n'
      + `--B\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=a.pdf\r\n\r\n${'x'.repeat(12 * MB)}\r\n--B--\r\n`,
    plain(4),
  ]);
  const app = require('http').createServer(createApp({ secret: 's3cret' }));
  base = `http://127.0.0.1:${await listen(app)}`;
  servers.push(app, smtp.server, plainSmtp.server, imap.server);
});
after(() => {
  Object.assign(console, original);
  for (const server of servers) { server.close(); server.closeAllConnections?.(); }
  setTimeout(() => process.exit(), 200).unref();
});

async function post(path, body, { secret = 's3cret', raw } = {}) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-proxy-secret': secret },
    body: raw ?? JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  return { status: res.status, ...(await res.json()) };
}
const send = (extra, cfg) => post('/api/send', {
  smtpConfig: { host: 'localhost', port: smtp.port, user: 'u@x.y', pass: 'p', ...cfg },
  to: 'client@b.c', subject: 'Тема', text: 't', ...extra,
});
const inbox = (extra) => post('/api/inbox', {
  imapHost: 'localhost', imapPort: imap.port, username: 'ok', password: 'p', ...extra,
});
const subjects = (res) => res.emails.map((mail) => mail.subject);

test('неверный секрет отклоняется до чтения тела', async () => {
  assert.equal((await post('/api/send', null, { secret: 'x', raw: '{bad' })).status, 401);
});

test('битый JSON и слишком большое тело дают JSON-ошибку', async () => {
  assert.equal((await post('/api/send', null, { raw: '{bad' })).status, 400);
  const big = await send({ text: 'x'.repeat(26 * MB) });
  assert.equal(big.status, 413);
  assert.match(big.error, /25mb/);
});

test('письмо уходит с cc, bcc и вложением', async () => {
  const start = smtp.commands.length;
  const res = await send({
    cc: 'cc@b.c', bcc: ['hidden@b.c'],
    attachments: [{ filename: 'invoice.pdf', content: Buffer.from('PDF!').toString('base64') }],
  });
  assert.equal(res.ok, true, res.error);
  const mail = smtp.mails.at(-1);
  assert.match(mail, /^Cc: cc@b\.c$/m);
  assert.match(mail, /invoice\.pdf/);
  assert.match(mail, /UERGIQ==/);
  assert.doesNotMatch(mail, /hidden@b\.c/);
  assert.ok(smtp.commands.slice(start).includes('RCPT TO:<hidden@b.c>'));
});

test('письмо 3 МБ проходит', async () => {
  assert.equal((await send({ text: 'x'.repeat(3 * MB) })).ok, true);
});

test('кавычки в имени сохраняются, адрес подменить нельзя', async () => {
  const start = smtp.commands.length;
  assert.equal((await send({}, { fromName: 'Shop "A"' })).ok, true);
  assert.match(smtp.mails.at(-1), /^From: "Shop \\"A\\"" <u@x\.y>$/m);
  assert.equal((await send({}, { fromName: 'Shop" <boss@bank.ru>, "x' })).ok, true);
  assert.equal((await send({}, { fromName: 'Имя', from: 'Старое <u@x.y>' })).ok, true);
  const senders = smtp.commands.slice(start).filter((line) => line.startsWith('MAIL FROM'));
  assert.equal(senders.length, 3);
  for (const line of senders) assert.match(line, /^MAIL FROM:<u@x\.y>/);
});

test('файлы сервера через письмо не прочитать', async () => {
  const count = smtp.mails.length;
  assert.equal((await send({ text: { path: __filename } })).status, 400);
  assert.equal((await send({ html: { href: base } })).status, 400);
  assert.equal((await send({ attachments: [{ filename: 'a', path: __filename }] })).status, 400);
  assert.equal(smtp.mails.length, count);
});

test('пароль не уходит без шифрования и при чужом сертификате', async () => {
  const start = smtp.commands.length;
  assert.equal((await send({}, { port: plainSmtp.port })).status, 500);
  const strict = await send({}, { host: '127.0.0.1' });
  assert.equal(strict.status, 500);
  assert.match(strict.hint, /Сертификат/);
  const imapStrict = await inbox({ imapHost: '127.0.0.1' });
  assert.equal(imapStrict.status, 500);
  assert.match(imapStrict.hint, /Сертификат/);
  const commands = [...plainSmtp.commands, ...smtp.commands.slice(start)];
  assert.ok(commands.length);
  assert.ok(!commands.some((line) => line.startsWith('AUTH')));
});

test('verify: успех и отказ', async () => {
  const smtpConfig = { host: 'localhost', port: smtp.port, user: 'u', pass: 'p' };
  assert.equal((await post('/api/verify', { smtpConfig })).ok, true);
  const failed = await post('/api/verify', { smtpConfig: { ...smtpConfig, port: 1 } });
  assert.equal(failed.status, 400);
  assert.match(failed.hint, /Не удалось подключиться/);
  assert.equal((await post('/api/verify', {})).status, 400);
});

test('внутренние адреса запрещены', async () => {
  for (const host of ['169.254.169.254', '10.0.0.1', '[::1]', '0.0.0.0', '2130706433']) {
    assert.ok((await send({}, { host })).status >= 400, host);
  }
  assert.match((await inbox({ imapHost: '169.254.169.254' })).error, /внутренним/);
  for (const address of ['::1', '::ffff:127.0.0.1', 'fd00::1']) assert.ok(isInternal(address, 6), address);
  assert.ok(!isInternal('8.8.8.8', 4));
  assert.ok(!isInternal('2a00:1450::1', 6));
});

test('входящие: порядок, постоянные ID, вложения', async () => {
  const [first, second] = [await inbox(), await inbox({ since: '2026-01-01' })];
  assert.equal(first.ok, true, first.error);
  assert.deepEqual(subjects(first), ['m1', 'm2', 'big', 'm4']);
  assert.equal(first.hasMore, false);
  assert.equal(first.uidValidity, '7');
  assert.deepEqual(first.emails.map((m) => m.messageId), second.emails.map((m) => m.messageId));
  assert.equal(first.emails[1].messageId, '<real@id>');
  assert.equal(new Set(first.emails.map((m) => m.messageId)).size, 4);
  assert.equal(first.emails[0].date, '2026-01-01T00:00:00.000Z');
  const big = first.emails[2];
  assert.match(big.text, /body text/);
  assert.equal(big.attachments[0].filename, 'a.pdf');
  assert.equal(big.truncated, true);
  assert.equal(first.emails[0].truncated, false);
});

test('входящие: limit, hasMore и дочитывание', async () => {
  const last = await inbox({ limit: '1' });
  assert.deepEqual([subjects(last), last.hasMore], [['m4'], true]);
  const older = await inbox({ limit: 3, beforeUid: last.emails[0].uid });
  assert.deepEqual([subjects(older), older.hasMore], [['m1', 'm2', 'big'], false]);
  assert.equal((await inbox({ limit: null })).emails.length, 4);
  for (const limit of [0, -2, 'abc', 1.5]) assert.equal((await inbox({ limit })).status, 400);
  assert.equal((await inbox({ since: 'вчера' })).status, 400);
  assert.deepEqual((await inbox({ username: 'empty' })).emails, []);
});

test('входящие: молчание и обрыв связи не вешают запрос', async () => {
  const hang = await inbox({ username: 'hang' });
  assert.equal(hang.status, 500);
  assert.match(hang.hint, /время ожидания/);
  assert.equal((await inbox({ username: 'drop' })).status, 500);
  assert.match((await inbox({ username: 'bad' })).hint, /логин или пароль/);
});

test('коды ошибок для CRM: чтение ящика', async () => {
  assert.equal((await inbox({ username: 'hang' })).error, 'IMAP_READ_FAILED');
  assert.equal((await inbox({ imapPort: 1 })).error, 'IMAP_READ_FAILED');
  assert.match((await inbox({ username: 'bad' })).error, /^IMAP_AUTH_FAILED: .*Invalid credentials/);
  assert.match((await inbox({ limit: 0 })).error, /limit/);
});

test('коды ошибок для CRM: ушло ли письмо', async () => {
  assert.equal((await send({ subject: 'lost-ack' })).uncertain, true);
  assert.equal((await send({ subject: 'spam' })).uncertain, false);
  assert.equal((await send({}, { port: 1 })).uncertain, false);
  assert.equal((await send({}, { host: '127.0.0.1' })).uncertain, false);
  assert.equal((await send({}, { port: plainSmtp.port })).uncertain, false);
  assert.equal((await send({ text: { path: 'x' } })).uncertain, false);
});

test('подсказки соответствуют ошибкам', () => {
  assert.match(smtpHint(new Error('Connection timeout')), /время ожидания/);
  assert.match(smtpHint(new Error('Greeting never received')), /время ожидания/);
  assert.match(imapHint(new Error('getaddrinfo ENOTFOUND imap.foo')), /не найден/);
  assert.match(smtpHint(new Error('Invalid login: 534-5.7.9 Application-specific password required')), /Gmail/);
});

test('в логах нет адресов и тем писем', async () => {
  await send({ to: 'private@client.ru', subject: 'Секретная тема' });
  assert.ok(logs.some((line) => line.includes('[send]')));
  assert.doesNotMatch(logs.join('\n'), /@|Секретная/);
});
