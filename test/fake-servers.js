'use strict';

// Минимальные SMTP и IMAP серверы для тестов.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { execFileSync } = require('child_process');

function makeCert() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'email-proxy-test-'));
  const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const pair = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true });
  return pair;
}

const listen = (server) => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});

function onLines(socket, handler) {
  let buffer = '';
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    buffer += chunk.toString('latin1');
    for (let i; (i = buffer.indexOf('\r\n')) >= 0;) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      handler(line);
    }
  });
}

async function smtpServer(pair, { starttls = true } = {}) {
  const state = { mails: [], commands: [] };
  const context = tls.createSecureContext(pair);
  function serve(socket, secure) {
    let mail = null;
    onLines(socket, (line) => {
      if (mail !== null) {
        if (line !== '.') { mail += `${line}\n`; return; }
        // Связь пропала после передачи письма: отправитель не знает, принято ли оно
        if (mail.includes('Subject: lost-ack')) { socket.destroy(); return; }
        if (mail.includes('Subject: spam')) { mail = null; socket.write('550 rejected\r\n'); return; }
        state.mails.push(mail);
        mail = null;
        socket.write('250 ok\r\n');
        return;
      }
      state.commands.push(line);
      if (/^EHLO/.test(line)) socket.write(`250-x\r\n${starttls && !secure ? '250-STARTTLS\r\n' : ''}250 AUTH PLAIN\r\n`);
      else if (/^STARTTLS/.test(line)) {
        if (!starttls) return socket.write('502 no\r\n');
        socket.removeAllListeners('data');
        socket.write('220 go\r\n');
        serve(new tls.TLSSocket(socket, { isServer: true, secureContext: context }), true);
      } else if (/^AUTH/.test(line)) socket.write('235 ok\r\n');
      else if (/^DATA/.test(line)) { mail = ''; socket.write('354 go\r\n'); }
      else if (/^QUIT/.test(line)) socket.end('221 bye\r\n');
      else socket.write('250 ok\r\n');
    });
  }
  state.server = net.createServer((socket) => { socket.write('220 x\r\n'); serve(socket, false); });
  state.port = await listen(state.server);
  return state;
}

// Поведение выбирается логином: hang — молчит, drop — рвёт связь, bad — отказ входа
async function imapServer(pair, messages) {
  const server = tls.createServer(pair, (socket) => {
    let user = '';
    socket.write('* OK [CAPABILITY IMAP4rev1] hi\r\n');
    onLines(socket, (line) => {
      const [tag, command, ...rest] = line.split(' ');
      const ok = (data = '') => socket.write(`${data}${tag} OK done\r\n`, 'latin1');
      if (command === 'LOGIN') {
        user = rest[0].replace(/"/g, '');
        if (user === 'bad') return socket.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
        return ok();
      }
      if (command === 'CAPABILITY') return ok('* CAPABILITY IMAP4rev1\r\n');
      if (command === 'LIST') return ok('* LIST () "/" INBOX\r\n');
      if (command === 'EXAMINE') {
        if (user === 'hang') return undefined;
        if (user === 'drop') return socket.end();
        const exists = user === 'empty' ? 0 : messages.length;
        return ok(`* ${exists} EXISTS\r\n* 0 RECENT\r\n* FLAGS ()\r\n* OK [UIDVALIDITY 7] x\r\n* OK [UIDNEXT 999] x\r\n`);
      }
      if (/UID SEARCH/.test(line)) return ok(`* SEARCH ${messages.map((_, i) => 101 + i).join(' ')}\r\n`);
      if (/UID FETCH/.test(line)) {
        const uids = rest[1].split(',').flatMap((part) => {
          const [from, to = from] = part.split(':').map(Number);
          return Array.from({ length: to - from + 1 }, (_, i) => from + i);
        });
        const max = Number(line.match(/<0\.(\d+)>/)?.[1] || Infinity);
        for (const uid of uids) {
          const full = messages[uid - 101];
          const part = full.slice(0, max);
          socket.write(`* ${uid - 100} FETCH (UID ${uid} RFC822.SIZE ${full.length} INTERNALDATE "01-Jan-2026 00:00:00 +0000" BODY[]<0> {${part.length}}\r\n${part})\r\n`, 'latin1');
        }
        return ok();
      }
      if (command === 'LOGOUT') return socket.end(`* BYE\r\n${tag} OK\r\n`);
      return ok();
    });
  });
  return { server, port: await listen(server) };
}

module.exports = { makeCert, smtpServer, imapServer, listen };
