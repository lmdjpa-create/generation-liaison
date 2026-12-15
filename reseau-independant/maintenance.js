'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const maintenancePage = fs.readFileSync(path.join(__dirname, 'index.html'));

function createMaintenanceServer() {
  return http.createServer((req, res) => {
    const pathname = req.url.split('?', 1)[0];
    const healthy = req.method === 'GET' && pathname === '/health';
    const landing = req.method === 'GET' && pathname === '/';
    const message = healthy
      ? 'Service de maintenance disponible.\n'
      : 'Réseau social en préparation. Le service n’est pas encore ouvert.\n';
    res.writeHead(healthy ? 200 : 503, {
      'Content-Type': landing ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    });
    res.end(landing ? maintenancePage : message);
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 10000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT invalide.');
  createMaintenanceServer().listen(port, '0.0.0.0', () => console.log(`Maintenance du réseau : port ${port}`));
}

module.exports = { createMaintenanceServer };
