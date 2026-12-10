const net = require('node:net');
const { timingSafeEqual } = require('node:crypto');
const { fail } = require('./validation');

function gatewayClientIp(headers, secret) {
  const supplied = headers['x-entraide-gateway-key'];
  const address = headers['x-entraide-client-ip'];
  if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/u.test(supplied) ||
      typeof secret !== 'string' || !/^[a-f0-9]{64}$/u.test(secret) ||
      !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(secret, 'hex')) ||
      typeof address !== 'string' || address.includes('%') || !net.isIP(address)) {
    fail(403, 'gateway_forbidden', 'Passerelle non autorisée.');
  }
  if (net.isIP(address) === 4) return address;
  const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const mapped = normalized.match(/^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/u);
  if (!mapped) return normalized;
  const high = parseInt(mapped[1], 16);
  const low = parseInt(mapped[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

module.exports = { gatewayClientIp };
