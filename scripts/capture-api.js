const { createServer } = require('node:http');
const { verifyInternalWorkerToken } = require('./security');

function createCaptureApi({ thumbnail, authorize = verifyInternalWorkerToken }) {
  const server = createServer(async (request, response) => {
    if (!authorize(request.headers['x-internal-worker-token']) || request.headers.origin) {
      response.writeHead(401); response.end(); return;
    }
    if (request.method !== 'POST' || request.url !== '/api/thumbnail') { response.writeHead(404); response.end(); return; }
    const controller = new AbortController();
    response.once('close', () => { if (!response.writableEnded) controller.abort(); });
    const deadline = setTimeout(() => { controller.abort(); if (!response.destroyed) { response.writeHead(504); response.end(); } request.destroy(); }, 15000);
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 256 * 1024) { response.writeHead(413); response.end(); return; }
        chunks.push(chunk);
      }
      const result = await thumbnail(new Request('http://127.0.0.1/api/thumbnail', { method: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.concat(chunks), signal: controller.signal }));
      const bytes = Buffer.from(await result.arrayBuffer());
      if (!response.destroyed) {
        response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
        response.end(bytes);
      }
    } catch (error) {
      if (!response.destroyed) { response.writeHead(controller.signal.aborted ? 504 : 500); response.end('Bildanalyse fehlgeschlagen'); }
    } finally { clearTimeout(deadline); }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 100;
  return server;
}
module.exports = { createCaptureApi };
