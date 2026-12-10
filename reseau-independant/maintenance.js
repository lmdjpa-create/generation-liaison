'use strict';

const http = require('node:http');

function createMaintenanceServer() {
  return http.createServer((req, res) => {
    const healthy = req.method === 'GET' && req.url === '/health';
    const message = healthy
      ? 'Service de maintenance disponible.\n'
      : 'Réseau social en préparation. Le service n’est pas encore ouvert.\n';
    res.writeHead(healthy ? 200 : 503, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(message);
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 10000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT invalide.');
  createMaintenanceServer().listen(port, '0.0.0.0', () => console.log(`Maintenance du réseau : port ${port}`));
}

module.exports = { createMaintenanceServer };
