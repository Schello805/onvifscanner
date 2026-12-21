const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const sharp = require('sharp');
const { createCaptureApi } = require('./capture-api');
const { backupDatabase } = require('./backup-database');

async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return `http://127.0.0.1:${server.address().port}`;
}
async function close(server) {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onvif-capture-'));
  const root = process.cwd();
  const oldDatabase = process.env.DATABASE_URL;
  let capture;
  let camera;
  let frontend;
  let client;
  const previousClient = global.prisma;
  try {
    await fs.mkdir(path.join(directory, 'data'));
    process.env.DATABASE_URL = `file:${path.join(directory, 'data/source.db')}`;
    const { PrismaClient } = require('@prisma/client');
    client = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    await client.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
    await client.$executeRawUnsafe('CREATE TABLE snapshot_test (value TEXT)');
    await client.$executeRawUnsafe("INSERT INTO snapshot_test VALUES ('preserved')");
    const backup = await backupDatabase({ directory });
    const snapshot = new PrismaClient({ datasources: { db: { url: `file:${backup}` } } });
    try { assert.deepEqual(await snapshot.$queryRawUnsafe('SELECT value FROM snapshot_test'), [{ value: 'preserved' }]); }
    finally { await snapshot.$disconnect(); }
    process.chdir(directory);
    global.prisma = client;
    const { POST } = require(path.join(root, '.next/capture-thumbnail.cjs'));
    const bytes = await sharp({ create: { width: 128, height: 72, channels: 3, background: '#aabbcc' } }).jpeg().toBuffer();
    let frames = 0;
    camera = http.createServer((_request, response) => { frames++; response.writeHead(200, { 'content-type': 'image/jpeg' }); response.end(bytes); });
    const cameraUrl = await listen(camera);
    capture = createCaptureApi({ thumbnail: POST, authorize: value => value === 'test-token' });
    const captureUrl = await listen(capture);
    const request = headers => fetch(`${captureUrl}/api/thumbnail`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ url: cameraUrl, size: 64, height: 36, output: 'gray', fresh: true, credentials: { username: '', password: '' } }) });
    assert.equal((await request({})).status, 401);
    assert.equal((await request({ 'x-internal-worker-token': 'test-token', origin: 'https://browser.invalid' })).status, 401);
    const cycles = Number(process.env.SOAK_CYCLES || 10);
    assert.ok(Number.isInteger(cycles) && cycles >= 1 && cycles <= 1000);
    for (let cycle = 0; cycle < cycles; cycle++) {
      frontend = http.createServer((_req, response) => response.end('web'));
      await listen(frontend);
      const responses = await Promise.all(Array.from({ length: 4 }, () => request({ 'x-internal-worker-token': 'test-token' })));
      await close(frontend);
      for (const response of responses) {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('x-image-width'), '64');
        assert.equal((await response.arrayBuffer()).byteLength, 64 * 36);
      }
      assert.equal((await request({ 'x-internal-worker-token': 'test-token' })).status, 200);
    }
    assert.ok(frames >= cycles * 4);
    console.log(`Capture API tests passed: consistent SQLite snapshot, loopback authentication, ${cycles} frontend restarts and ${frames} fresh analysis frames independent of frontend availability.`);
  } finally {
    await close(frontend); await close(capture); await close(camera);
    await client?.$disconnect(); await global.prisma?.$disconnect();
    if (previousClient === undefined) delete global.prisma; else global.prisma = previousClient;
    process.chdir(root);
    if (oldDatabase === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = oldDatabase;
    await fs.rm(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
