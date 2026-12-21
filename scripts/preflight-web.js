const path = require('node:path');
const fs = require('node:fs');
const { createServer } = require('node:http');

async function main() {
  process.env.NODE_ENV = 'production';
  process.env.NEXT_DIST_DIR = process.argv[2] || '.next-staging';
  process.env.ONVIF_BUILD_ID = fs.readFileSync(path.join(process.env.NEXT_DIST_DIR, 'BUILD_ID'), 'utf8').trim();
  const app = require('next')({ dev: false, hostname: '127.0.0.1', port: 0 });
  await app.prepare();
  const handle = app.getRequestHandler();
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/api/health') { response.writeHead(404); response.end(); return; }
    void handle(request, response).catch(() => { response.writeHead(500); response.end(); });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  process.send?.({ port: server.address().port });
  process.on('disconnect', () => { server.closeAllConnections(); server.close(() => process.exit(0)); });
}
if (require.main === module) main().catch(error => { console.error('[Preflight]', error.message); process.exit(1); });
