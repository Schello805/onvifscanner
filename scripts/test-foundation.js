const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');
const { createMediaRuntime } = require('./media-runtime');
const { claimCaptureOwner } = require('./capture-owner');
const { updateTransaction, waitForHealth } = require('./update-transaction');

function load(filename) {
  const absolute = path.resolve(filename);
  const loaded = new Module(absolute, module);
  loaded.filename = absolute; loaded.paths = module.paths;
  loaded._compile(ts.transpileModule(fs.readFileSync(absolute, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, absolute);
  return loaded.exports;
}

async function main() {
  const { initialLiveConnection, liveConnectionReducer } = load('src/components/camera/liveConnectionState.ts');
  let state = initialLiveConnection('camera-a', 'webrtc');
  for (let count = 0; count < 10000; count++) {
    const old = state;
    state = liveConnectionReducer(state, { type: 'configure', key: `camera-${count}`, transport: 'webrtc' });
    assert.equal(state.phase, 'connecting');
    assert.equal(liveConnectionReducer(state, { type: 'phase', phase: 'playing', generation: old.generation }), state);
    state = liveConnectionReducer(state, { type: 'phase', phase: 'playing', generation: state.generation });
    assert.equal(state.phase, 'playing');
    state = liveConnectionReducer(state, { type: 'phase', phase: 'reconnecting', generation: state.generation });
    state = liveConnectionReducer(state, { type: 'transport', transport: 'hls', generation: state.generation });
    assert.equal(state.transport, 'hls');
    assert.equal(state.phase, 'connecting');
  }
  const { selectPlaybackClips } = load('src/components/playback/selectPlaybackClips.ts');
  const clips = [
    { id: 'one', cameraName: 'Zebra', filename: 'one.mp4', timeStr: '23:30:00', dateStr: '2026-12-21', timestamp: '2026-12-21T22:30:00Z', storageTargetName: 'NVR', sizeBytes: 100 },
    { id: 'two', cameraName: 'Alpha', filename: 'two.mp4', timeStr: '01:00:00', dateStr: '2026-12-21', timestamp: '2026-12-21T00:00:00Z', storageTargetName: 'NVR', sizeBytes: 200 },
  ];
  const filters = { clips, searchQuery: '', timeFrom: '', timeTo: '', sortBy: 'camera-asc', filterMotionOnly: false, objectFilter: 'all', clipMotionMap: new Map(), rawClipEventsMap: new Map(), storageFilter: '', sizeFilter: 'all' };
  assert.deepEqual(selectPlaybackClips(filters).map(clip => clip.id), ['two', 'one']);
  assert.equal(clips[0].id, 'one');
  assert.equal(selectPlaybackClips({ ...filters, timeFrom: '22:00', timeTo: '02:00' }).length, 2);
  assert.equal(selectPlaybackClips({ ...filters, searchQuery: 'Zebra' }).length, 1);
  assert.equal(selectPlaybackClips({ ...filters, filterMotionOnly: true }).length, 0);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'onvif-foundation-'));
  try {
    fs.writeFileSync(path.join(directory, 'mediamtx'), 'fixture');
    const scheduled = new Set();
    const children = [];
    const runtime = createMediaRuntime({ directory, environment: async () => ({}), schedule: callback => { scheduled.add(callback); return callback; }, cancel: callback => scheduled.delete(callback), spawnProcess: () => {
      const child = new EventEmitter(); child.kill = () => child.emit('close', 0); children.push(child); return child;
    } });
    await Promise.all([runtime.start(), runtime.start(), runtime.start()]);
    assert.equal(children.length, 1);
    children[0].emit('close', 1);
    assert.equal(scheduled.size, 1);
    const restart = [...scheduled][0]; scheduled.delete(restart); restart();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(children.length, 2);
    await runtime.stop();
    assert.equal(runtime.child, null);
    assert.equal(scheduled.size, 0);
    const release = claimCaptureOwner(directory);
    assert.throws(() => claimCaptureOwner(directory), /bereits/);
    release(); claimCaptureOwner(directory)();

    const pkg = { version: '1.0.0', dependencies: { example: '1.0.0' } };
    const lock = { version: '1.0.0', packages: { '': { version: '1.0.0' }, 'node_modules/example': { version: '1.0.0' } } };
    const write = (filename, value) => fs.writeFileSync(path.join(directory, filename), JSON.stringify(value));
    const publish = (name, value) => { fs.mkdirSync(path.join(directory, name), { recursive: true }); fs.writeFileSync(path.join(directory, name, 'BUILD_ID'), value); };
    const calls = [];
    const run = (command, args) => {
      calls.push([command, args]);
      if (command === 'git' && args[0] === 'rev-parse') return 'a'.repeat(40);
      if (command === 'git' && args[0] === 'show') {
        if (args[1].endsWith(':package.json')) return JSON.stringify(pkg);
        if (args[1].endsWith(':package-lock.json')) return JSON.stringify(lock);
        throw new Error('No schema fixture');
      }
      if (command === 'git' && args[0] === 'reset') { write('package.json', pkg); write('package-lock.json', lock); }
      return '';
    };
    write('package.json', pkg); write('package-lock.json', lock); publish('.next', 'old-build');
    const transaction = updateTransaction({ directory, run });
    transaction.checkpoint();
    write('data/.update-state/dependencies.sha256', 'new-dependency-marker');
    assert.throws(() => transaction.checkpoint(), /Unabgeschlossene/);
    publish('.next-staging', 'new-build');
    write('package.json', { ...pkg, version: '2.0.0' });
    transaction.activate();
    assert.equal(fs.readFileSync(path.join(directory, '.next-known-good/BUILD_ID'), 'utf8'), 'old-build');
    transaction.rollback();
    assert.equal(fs.existsSync(path.join(directory, 'data/.update-state/dependencies.sha256')), false);
    assert.equal(fs.readFileSync(path.join(directory, '.next/BUILD_ID'), 'utf8'), 'old-build');
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'package.json'))).version, '1.0.0');
    assert.equal(calls.filter(([command]) => command === 'npm').length, 0);
    transaction.checkpoint();
    const changed = structuredClone(lock); changed.packages['node_modules/example'].version = '1.1.0'; write('package-lock.json', changed);
    transaction.preserve();
    publish('.next', 'failed-build');
    transaction.rollback();
    assert.equal(calls.filter(([command]) => command === 'npm').length, 1);
    transaction.checkpoint();
    publish('.next-staging', 'good-build'); transaction.activate(); transaction.commit();
    assert.equal(fs.existsSync(path.join(directory, '.next-known-good')), false);
    fs.mkdirSync(path.join(directory, 'prisma'));
    transaction.checkpoint();
    fs.writeFileSync(path.join(directory, 'prisma/schema.prisma'), 'changed schema');
    assert.throws(() => transaction.assertSchema(), /Schema|schema/);
    fs.unlinkSync(path.join(directory, 'prisma/schema.prisma'));
    transaction.rollback();
    write('.next/runtime-release.json', { version: '1.0.0', commit: 'a'.repeat(40), dirty: true });
    assert.throws(() => transaction.checkpoint(), /sauberen Git/);
    write('.next/runtime-release.json', { version: '1.0.0', commit: 'a'.repeat(40), dirty: false });
    transaction.checkpoint('b'.repeat(40));
    assert.equal(transaction.rollback().commit, 'a'.repeat(40));
    const failedCleanup = updateTransaction({ directory, run, removeBackup: () => { throw new Error('fixture cleanup denied'); } });
    failedCleanup.checkpoint();
    publish('.next-staging', 'verified-before-cleanup'); failedCleanup.activate();
    assert.equal(failedCleanup.commit().cleanupPending, true);
    assert.throws(() => failedCleanup.rollback(), /bereits bestätigt/);
    assert.equal(transaction.commit().cleanupPending, false);

    let responses = 0;
    await waitForHealth('http://test/health', { version: '2', buildId: 'new' }, { timeoutMs: 1000, sleep: async () => {}, request: async () => Response.json({ ok: true, version: '2', buildId: ++responses === 2 ? 'old' : 'new' }) });
    assert.equal(responses, 5);
    await assert.rejects(waitForHealth('http://test/health', { version: '2', buildId: 'new' }, { timeoutMs: 20, sleep: () => new Promise(resolve => setTimeout(resolve, 1)), request: async () => Response.json({ ok: true, version: '2', buildId: 'old' }) }), /stabil/);

    const modulePath = path.resolve('scripts/operational-state.js');
    const result = execFileSync(process.execPath, ['-e', `process.env.ONVIF_CAPTURE_EXTERNAL='true';process.env.ONVIF_CAPTURE_ROLE='';const fs=require('fs');const state=require(${JSON.stringify(modulePath)});(async()=>{fs.writeFileSync('data/operations.json',JSON.stringify({checkedAt:'first',cameras:{},incidents:[],decisions:[]}));const first=await state.readOperationalState();fs.writeFileSync('data/operations.json',JSON.stringify({checkedAt:'second',cameras:{},incidents:[],decisions:[]}));await new Promise(r=>setTimeout(r,550));const second=await state.readOperationalState();process.stdout.write(JSON.stringify([first.checkedAt,second.checkedAt]));})();`], { cwd: directory, encoding: 'utf8' });
    assert.deepEqual(JSON.parse(result), ['first', 'second']);
    console.log('Foundation tests passed: 10000 stream generations, stale callback rejection, pure playback filters, bounded media supervisor, exclusive capture ownership, update rollback, dependency restoration, stable build identity and cross-process status refresh.');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
