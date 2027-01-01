const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const ts = require('typescript');
const { createStorageIO, openStorageReadStream } = require('./storage-io');
const { verifyMount } = require('./storage-io-worker');

async function load(filename, imports) {
  const loaded = new Module(path.resolve(filename), module);
  loaded.filename = path.resolve(filename); loaded.paths = module.paths;
  loaded.require = name => imports[name] || Module.prototype.require.call(loaded, name);
  loaded._compile(ts.transpileModule(await fs.readFile(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, loaded.filename);
  return loaded.exports;
}

async function main() {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'onvif-storage-')));
  const healthy = path.join(directory, 'healthy');
  const stalled = path.join(directory, 'stalled');
  let server;
  let io;
  try {
    await fs.mkdir(path.join(healthy, 'camera'), { recursive: true });
    await fs.mkdir(stalled);
    const file = path.join(healthy, 'camera', '2026-12-12_10-00-00.mp4');
    await fs.writeFile(file, '0123456789');
    await fs.writeFile(path.join(healthy, 'camera', '.2026-12-12.partial.mp4'), 'unfinished');
    const preload = path.join(directory, 'blocked-fs.cjs');
    await fs.writeFile(preload, `const fs=require('node:fs');const statfs=fs.statfsSync;fs.statfsSync=function(filename,...args){if(filename===process.env.TEST_STALLED_PATH)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);return statfs.call(this,filename,...args)};`);
    io = createStorageIO({ timeoutMs: 750, cooldownMs: 100, forkOptions: { execArgv: ['--require', preload], env: { ...process.env, TEST_STALLED_PATH: stalled } } });
    server = http.createServer(async (request, response) => {
      if (request.url === '/api/health') { response.end('healthy'); return; }
      try { response.end(JSON.stringify(await io.run('probe', { path: stalled }))); }
      catch (error) { response.statusCode = 503; response.end(error.code); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const failed = fetch(`${url}/storage`);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(await (await fetch(`${url}/api/health`)).text(), 'healthy');
    const failure = await failed;
    assert.equal(failure.status, 503);
    assert.equal(await failure.text(), 'STORAGE_TIMEOUT');
    await new Promise(resolve => setTimeout(resolve, 120));
    const inventory = await io.run('inventory', { path: healthy });
    assert.equal(inventory.files.length, 1);
    assert.equal(inventory.files[0].size, 10);
    const queued = await Promise.all(Array.from({ length: 5 }, (_, index) => io.run('stat', { path: file, request: index })));
    assert.ok(queued.every(stat => stat.size === 10));
    const range = await openStorageReadStream(file, { start: 2, end: 5 });
    const chunks = [];
    for await (const chunk of range) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), '2345');
    await fs.rename(healthy, `${healthy}-offline`);
    await assert.rejects(io.run('stats', { path: healthy }), error => error.code === 'ENOENT');
    await fs.rename(`${healthy}-offline`, healthy);
    assert.equal((await io.run('stats', { path: healthy })).recordingsCount, 1);
    assert.throws(() => verifyMount('/mnt/NVR/recordings', undefined, ['/']), error => error.code === 'STORAGE_UNMOUNTED');
    assert.throws(() => verifyMount('/srv/recordings', '/srv', ['/']), error => error.code === 'STORAGE_UNMOUNTED');
    assert.throws(() => verifyMount('/mnt/NVR-other/recordings', undefined, ['/', '/mnt/NVR']), error => error.code === 'STORAGE_UNMOUNTED');
    assert.equal(verifyMount('/mnt/NVR/recordings', '/mnt/NVR', ['/', '/mnt/NVR']), '/mnt/NVR');
    const fakeChildren = [];
    const bounded = createStorageIO({ timeoutMs: 40, forkProcess: () => {
      const child = new EventEmitter(); child.send = () => {}; child.kill = () => {};
      fakeChildren.push(child); return child;
    } });
    const blocked = await Promise.allSettled(Array.from({ length: 6 }, (_, index) => bounded.run('stat', { path: `/stalled/${index}` })));
    assert.equal(fakeChildren.length, 2);
    assert.equal(blocked[0].reason.code, 'STORAGE_TIMEOUT');
    assert.equal(blocked[2].reason.code, 'STORAGE_BUSY');
    assert.match(blocked[2].reason.message, /Prüfprozess/);
    assert.ok(blocked.every(result => result.status === 'rejected' && ['STORAGE_TIMEOUT', 'STORAGE_BUSY'].includes(result.reason.code)));
    for (const child of fakeChildren) child.emit('close', null);
    const late = bounded.run('probe', { path: '/late' });
    const worker = fakeChildren.at(-1);
    worker.emit('exit', 0);
    worker.emit('message', { ok: true, result: { freeBytes: 123 } });
    worker.emit('close', 0);
    assert.equal((await late).freeBytes, 123);
    const killed = bounded.run('probe', { path: '/killed' });
    fakeChildren.at(-1).emit('close', null, 'SIGKILL');
    await assert.rejects(killed, error => error.code === 'STORAGE_WORKER_EXIT' && error.message.includes('SIGKILL'));
    bounded.stop();
    const configs = [];
    const camera = { id: 'camera', name: 'Test', streamUris: '["rtsp://192.168.1.20/stream1"]', recordMode: 'continuous', storageTarget: { enabled: true, path: stalled } };
    const manager = await load('src/lib/nvr/manager.ts', {
      '@/lib/db': { prisma: { camera: { findUnique: async () => camera } } },
      '@/lib/net/ip': { isPrivateIpv4: () => true }, '@/lib/security': { decryptSecret: value => value },
      '@/lib/mediaSource': { mediaSourceConfig: ({ source, alwaysOn }) => ({ source, sourceOnDemand: !alwaysOn }) },
      '@/lib/recordingPolicy': { effectiveRecordingMode: () => 'continuous' },
      './storage': { ensureDefaultStorageTarget: async () => null },
      './storageIO': { runStorageIO: async () => { throw Object.assign(new Error('NVR offline'), { code: 'STORAGE_TIMEOUT' }); } },
    });
    const originalFetch = global.fetch;
    global.fetch = async (target, options) => {
      if (options?.body) configs.push(JSON.parse(options.body));
      return new Response('{}');
    };
    try { assert.equal((await manager.syncCameraWithMediaMtx(camera.id)).ok, true); }
    finally { global.fetch = originalFetch; }
    assert.equal(configs[0].record, false);
    assert.equal(configs[0].source, 'rtsp://192.168.1.20/stream1');
    assert.equal(configs[0].sourceOnDemand, false);
    const storageStats = await load('src/lib/nvr/storage.ts', {
      '@/lib/db': { prisma: {} },
      './storageIO': { runStorageIO: async operation => {
        if (operation === 'stats') throw new Error('Bestandszählung dauert zu lange');
        return { totalBytes: 1000, freeBytes: 500 };
      } },
    });
    const slowStatistics = await storageStats.getStorageStats(healthy);
    assert.equal(slowStatistics.isOnline, true);
    assert.equal(slowStatistics.freeBytes, 500);
    assert.match(slowStatistics.error, /Archivstatistik/);
    const now = new Date();
    await fs.utimes(file, now, now);
    const retention = await io.run('retention', { path: healthy, maxDays: 14, minFreeSpaceGb: Number.MAX_SAFE_INTEGER });
    assert.equal(retention.deletedFiles, 0);
    assert.equal(await fs.readFile(file, 'utf8'), '0123456789');
    console.log('Storage resilience tests passed: blocked filesystem isolation, responsive HTTP, timeout, recovery, bounded stuck processes, mount safeguards, range streaming, live source preserved and recent recordings protected.');
  } finally {
    io?.stop();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await fs.rm(directory, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
