'use strict';

const nodemailer = require('nodemailer');
const { resolveTarget } = require('./connect');
const { BadRequest, optionalString, requireString, integer, addresses } = require('./validate');

async function createTransport(cfg) {
  if (!cfg || typeof cfg !== 'object') throw new BadRequest('smtpConfig обязателен: { host, user, pass }');
  const host = requireString(cfg.host, 'smtpConfig.host');
  const user = requireString(cfg.user, 'smtpConfig.user');
  const pass = requireString(cfg.pass, 'smtpConfig.pass');
  const port = integer(cfg.port, 'smtpConfig.port', { fallback: 587, min: 1, max: 65535 });
  const { address, servername, rejectUnauthorized } = await resolveTarget(host);

  return nodemailer.createTransport({
    host: address,
    port,
    secure: port === 465,
    // Без шифрования пароль не отправляем
    requireTLS: port !== 465,
    auth: { user, pass },
    tls: { servername, rejectUnauthorized },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
    // Иначе text: { path: '/etc/passwd' } отправит файл сервера
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

function buildFrom({ from, fromName, user }) {
  const address = optionalString(from, 'smtpConfig.from') || user;
  const name = optionalString(fromName, 'smtpConfig.fromName');
  if (!name) return address;
  // from мог прийти как «Имя <адрес>» — берём только адрес
  const bracketed = address.match(/<([^<>]+)>\s*$/);
  return { name, address: bracketed ? bracketed[1] : address };
}

// attachments: [{ filename, content (base64), contentType?, cid? }]
function buildAttachments(list) {
  if (list === undefined || list === null) return undefined;
  if (!Array.isArray(list)) throw new BadRequest('attachments должен быть массивом');
  return list.map((item) => {
    const content = requireString(item?.content, 'attachments[].content');
    if (!/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(content)) {
      throw new BadRequest('attachments[].content должен быть в base64');
    }
    return {
      filename: requireString(item.filename, 'attachments[].filename'),
      content: Buffer.from(content, 'base64'),
      contentType: optionalString(item.contentType, 'attachments[].contentType'),
      cid: optionalString(item.cid, 'attachments[].cid'),
    };
  });
}

async function sendMail(body) {
  const to = addresses(body.to, 'to');
  const subject = optionalString(body.subject, 'subject');
  if (!to || !subject) throw new BadRequest('to и subject обязательны');
  const html = optionalString(body.html, 'html');
  const text = optionalString(body.text, 'text');
  if (!html && !text) throw new BadRequest('html или text обязательны');

  const message = {
    to,
    cc: addresses(body.cc, 'cc'),
    bcc: addresses(body.bcc, 'bcc'),
    subject,
    html,
    text,
    replyTo: optionalString(body.replyTo, 'replyTo'),
    attachments: buildAttachments(body.attachments),
  };
  const transport = await createTransport(body.smtpConfig);
  message.from = buildFrom(body.smtpConfig);

  const info = await transport.sendMail(message);
  return { messageId: info.messageId };
}

async function verifySmtp(body) {
  const transport = await createTransport(body.smtpConfig);
  await transport.verify();
}

module.exports = { sendMail, verifySmtp };
