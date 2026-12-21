const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const ts = require('typescript');
const { mediaSourceConfig } = require('./legacy-rtsp-source');

async function main() {
  const filename = path.resolve('src/app/api/stream/prepare/route.ts');
  const camera = { id: 'camera', streamUris: '["rtsp://192.168.1.20/video"]', username: 'admin', password: 'secret' };
  const source = 'rtsp://admin:secret@192.168.1.20/video';
  let probes = 0;
  let patches = 0;
  let codec = 'h264';
  let ready = true;
  let wrongCredentials = false;
  let existingLive = false;
  const desired = mediaSourceConfig({ camera, uri: 'rtsp://192.168.1.20/video', source });
  const imports = {
    '@/lib/db': { prisma: { camera: { findUnique: async () => camera } } },
    '@/lib/net/ip': { isPrivateIpv4: () => true },
    '@/lib/security': { decryptSecret: value => value },
    '@/lib/mediaSource': { mediaSourceConfig },
    'node:child_process': { execFile: (_command, _args, _options, callback) => { probes++; setTimeout(() => callback(null, codec, ''), 10); return new EventEmitter(); } },
  };
  const loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = module.paths;
  loaded.require = name => imports[name] || Module.prototype.require.call(loaded, name);
  loaded._compile(ts.transpileModule(await fs.readFile(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, filename);
  const originalFetch = global.fetch;
  global.fetch = async (target, options) => {
    const url = new URL(target);
    if (options?.method) { patches++; return new Response('{}'); }
    const name = decodeURIComponent(url.pathname.split('/').at(-1));
    if (url.pathname.includes('/config/')) {
      if (name === camera.id) return Response.json({ ...desired, source: wrongCredentials ? 'rtsp://old:password@192.168.1.20/video' : source, sourceOnDemand: false });
      return existingLive ? Response.json(desired) : new Response('', { status: 404 });
    }
    return Response.json({ ready: ready && name === camera.id, tracks: [codec === 'h264' ? 'H264' : 'H265', 'G711'] });
  };
  const request = () => new Request('http://localhost/api/stream/prepare', { method: 'POST', body: JSON.stringify({ cameraId: 'camera' }) });
  try {
    const warm = await (await loaded.exports.POST(request())).json();
    assert.equal(warm.whepUrl, '/api/webrtc/camera/whep');
    assert.equal(probes, 0); assert.equal(patches, 0);
    codec = 'hevc';
    const hevc = await (await loaded.exports.POST(request())).json();
    assert.equal(hevc.transport, 'hls'); assert.equal(hevc.hlsUrl, '/api/hls/camera/index.m3u8');
    assert.equal(probes, 0); assert.equal(patches, 0);
    wrongCredentials = true; ready = false; codec = 'h264'; existingLive = true;
    const cold = await Promise.all([loaded.exports.POST(request()), loaded.exports.POST(request())]);
    assert.ok(cold.every(response => response.ok));
    assert.equal(probes, 1); assert.equal(patches, 0);
    const result = await cold[0].json();
    assert.equal(result.whepUrl, '/api/webrtc/camera_live/whep');
    camera.streamUris = '["rtsp://192.168.1.20/video","rtsp://192.168.1.20/other"]';
    const sub = await (await loaded.exports.POST(new Request('http://localhost/api/stream/prepare', { method: 'POST', body: JSON.stringify({ cameraId: 'camera', quality: 'sub' }) }))).json();
    assert.equal(sub.quality, 'sub');
    assert.equal(sub.whepUrl, '/api/webrtc/camera_sub/whep');
    assert.equal(probes, 2);
    assert.equal(patches, 1);
    console.log('Live startup tests passed: reuse ready recording source, H.265 HLS, credential invalidation, coalesced probes and no unchanged path restart.');
  } finally { global.fetch = originalFetch; }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
