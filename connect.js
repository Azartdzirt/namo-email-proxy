'use strict';

/**
 * Куда и как можно подключаться: DNS, запрет внутренних адресов, проверка TLS.
 *
 * Имя резолвится здесь, а подключение идёт уже к проверенному IP: так имя нельзя
 * подменить между проверкой и подключением. Заодно предпочитается IPv4 —
 * на части VPS маршрут IPv6 битый.
 */

const dns = require('dns');
const net = require('net');
const { BadRequest } = require('./validate');

const internal = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
]) internal.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 96], ['64:ff9b::', 96], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) internal.addSubnet(address, prefix, 'ipv6');

const isInternal = (address, family) => internal.check(address, family === 6 ? 'ipv6' : 'ipv4');

// Список хостов через запятую из переменной окружения
const listed = (variable, host) => (process.env[variable] || '')
  .split(',').map((item) => item.trim().toLowerCase()).includes(host);

async function resolveTarget(rawHost) {
  const host = rawHost.trim().toLowerCase();
  const found = await dns.promises.lookup(host, { all: true });
  const allowed = listed('ALLOW_PRIVATE_HOSTS', host)
    ? found
    : found.filter((item) => !isInternal(item.address, item.family));
  if (!allowed.length) throw new BadRequest('Подключение к внутренним адресам запрещено');

  const { address } = allowed.find((item) => item.family === 4) || allowed[0];
  return {
    address,
    // Сертификат сверяется с именем, а не с IP
    servername: net.isIP(host) ? undefined : host,
    rejectUnauthorized: !listed('INSECURE_TLS_HOSTS', host),
  };
}

module.exports = { resolveTarget, isInternal };
