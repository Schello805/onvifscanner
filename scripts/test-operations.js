const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createLoadGovernor } = require('./load-governor');
const pressure = require('./recording-pressure');
const lateAudio = '[path 192.168.1.230] [recorder] sample of track 1 received too late, discarding';
assert.equal(pressure.summarizeAudio(lateAudio, 1000).suppress, false);
assert.equal(pressure.summarizeAudio(lateAudio, 1001).suppress, true);
assert.equal(pressure.summarizeAudio(lateAudio, 61000).suppress, false);
assert.equal(pressure.summarizeAudio(lateAudio.replace('track 1', 'track 0'), 61001).suppress, false);
assert.equal(pressure.observe('[path sample] [record] write queue is full', 1), true);
assert.equal(pressure.observe('[path sample] [record] reader is too slow, discarding 4 frames', 2), true);
assert.equal(pressure.observe('[path sample] [HLS] write queue is full'), false);
assert.equal(pressure.underPressure(), false);
const { assessRecording, createRecordingWatchdog, verifyVideo } = require('./recording-watchdog');
const { createStorageIO } = require('./storage-io');
const Module = require('node:module');
const ts = require('typescript');
const { createHash } = require('node:crypto');
const { sendCameraNotification } = require('./ntfy');

async function loadRoute(filename, imports) {
  const loaded = new Module(path.resolve(filename), module);
  loaded.filename = path.resolve(filename);
  loaded.paths = module.paths;
  loaded.require = name => imports[name] || Module.prototype.require.call(loaded, name);
  loaded._compile(ts.transpileModule(await fs.readFile(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, loaded.filename);
  return loaded.exports;
}

async function main() {
  const load = createLoadGovernor();
  assert.equal(load.observe({ cpuPercent: 82, ramPercent: 30 }).level, 'normal');
  assert.equal(load.observe({ cpuPercent: 82, ramPercent: 30 }).analysisFactor, 2);
  assert.equal(load.observe({ cpuPercent: 96, ramPercent: 30 }).optionalWork, false);
  for (let count = 0; count < 2; count++) assert.notEqual(load.observe({ cpuPercent: 30, ramPercent: 30 }).level, 'normal');
  assert.equal(load.observe({ cpuPercent: 30, ramPercent: 30 }).level, 'normal');
  assert.equal(load.observe({ cpuPercent: 20, ramPercent: 95 }).level, 'critical');

  const now = new Date(2026, 9, 21, 12).getTime();
  const camera = { id: 'camera', name: 'Test', recordEnabled: true, recordMode: 'continuous', recordSegmentMinutes: 15 };
  const file = { fullPath: '/camera/2026-10-21_12-00-00.mp4', name: '2026-10-21_12-00-00.mp4', size: 100, mtimeMs: now };
  const observation = { storageOnline: true, mtxAlive: true, paths: [{ ready: true, bytesReceived: 100 }], files: [file] };
  const first = assessRecording(camera, observation, null, now);
  assert.equal(first.public.recording, 'starting');
  const growing = assessRecording(camera, { ...observation, files: [{ ...file, size: 200, mtimeMs: now + 15000 }] }, first.internal, now + 15000);
  assert.equal(growing.public.recording, 'writing');
  assert.equal(assessRecording(camera, observation, growing.internal, now + 91000).public.recording, 'stalled');
  assert.equal(assessRecording(camera, { ...observation, storageOnline: false }, first.internal, now).public.recording, 'storage_offline');
  assert.equal(assessRecording(camera, { ...observation, storageOnline: null }, first.internal, now).public.recording, 'unknown');
  assert.equal(assessRecording(camera, { ...observation, readable: false }, first.internal, now).public.recording, 'unreadable');
  assert.equal(assessRecording({ ...camera, recordMode: 'off' }, observation, null, now).public.recording, 'off');
  const scheduled = { ...camera, recordMode: 'scheduled_continuous', motionScheduleStart: '22:00', motionScheduleEnd: '06:00', motionScheduleDays: '[0,1,2,3,4,5,6]' };
  assert.equal(assessRecording(scheduled, observation, null, now).public.recording, 'paused');
  const missing = assessRecording(camera, { ...observation, files: [] }, null, now);
  assert.equal(assessRecording(camera, { ...observation, files: [] }, missing.internal, now + 91000).public.recording, 'stalled');
  const gap = assessRecording(camera, { ...observation, files: [{ ...file, name: '2026-10-21_12-02-00.mp4', size: 300, mtimeMs: now + 120000 }, { ...file, duration: 60 }] }, first.internal, now + 120000);
  assert.equal(gap.public.recording, 'gap');
  assert.match(gap.public.detail, /60\.0 Sekunden/);
  const resumed = assessRecording(camera, { ...observation, files: [{ ...file, name: '2026-10-21_12-02-00.mp4', size: 400, mtimeMs: now + 135000 }, { ...file, duration: 60 }] }, gap.internal, now + 135000);
  assert.equal(resumed.public.recording, 'writing');
  const filling = assessRecording(camera, { ...observation, files: [{ ...file, size: 400, mtimeMs: now + 300000 }] }, first.internal, now + 300000);
  assert.equal(filling.public.recording, 'writing');

  let online = false;
  let size = 10;
  const incidents = [];
  const notifications = [];
  const watchdog = createRecordingWatchdog({
    io: async operation => { if (!online) throw Object.assign(new Error('offline'), {code:'ENOSPC'}); return operation === 'probe' ? {} : { cameras: [{ id: 'camera', files: [{ ...file, size, mtimeMs: now + size }] }] }; },
    fetchPaths: async () => new Response('{"items":[]}'), restore: async () => ({ incidents: [] }),
    verify: async () => ({ checked: true, readable: true }),
    incident: entry => incidents.push(entry), notify: async (_db, _cam, message) => { notifications.push(message); }, publish: () => {},
  });
  await watchdog.check([camera], '/test', {}, now);
  await watchdog.check([camera], '/test', {}, now + 15000);
  await watchdog.check([camera], '/test', {}, now + 30000);
  assert.equal(incidents.length, 1);
  assert.equal(notifications.length, 1);
  online = true;
  await watchdog.check([camera], '/test', {}, now + 45000);
  assert.equal(incidents.length, 1);
  size = 20;
  await watchdog.check([camera], '/test', {}, now + 60000);
  size = 30;
  await watchdog.check([camera], '/test', {}, now + 75000);
  size = 40;
  await watchdog.check([camera], '/test', {}, now + 90000);
  assert.equal(incidents.at(-1).recovered, true);
  assert.equal(incidents.length, 2);

  const transitions = [];
  let timedOut = false;
  const slow = createRecordingWatchdog({
    io: async operation => {
      if (operation === 'probe') return {};
      if (timedOut) throw Object.assign(new Error('timeout'), {code:'STORAGE_TIMEOUT'});
      return {cameras:[{id:'camera',files:[{...file,size}]}]};
    },
    fetchPaths: async () => new Response('{"items":[]}'), restore: async () => ({incidents:[]}),
    verify: async () => ({checked:false}), publish:()=>{}, incident:()=>{},
    notify: async (_db,_camera,message)=>{transitions.push(message);},
  });
  const tick = seconds => slow.check([camera], '/test', {}, now + seconds*1000);
  await tick(0);
  size++;
  await tick(15);
  timedOut = true;
  await tick(30);
  timedOut = false;
  await tick(45);
  size++;
  await tick(65);
  timedOut = true;
  for (const seconds of [75,90,105]) await tick(seconds);
  assert.equal(transitions.length,0);
  for (const seconds of [120,135,150]) await tick(seconds);
  assert.match(transitions[0],/STORAGE_TIMEOUT/);
  timedOut = false;
  await tick(165);
  assert.equal(transitions.length,1);
  size++;
  await tick(180);
  size++;
  await tick(195);
  size++;
  await tick(210);
  assert.equal(transitions.length,2);
  assert.match(transitions[1],/wieder/);
  const busyMessages = [];
  let busyStatus;
  const busyWatchdog = createRecordingWatchdog({
    io: async () => { throw Object.assign(new Error('busy'), { code: 'STORAGE_BUSY' }); },
    fetchPaths: async () => new Response('{"items":[]}'), restore: async () => ({ incidents: [] }),
    publish: rows => { busyStatus = rows[0]; }, incident: () => {},
    notify: async (_db, _camera, message) => { busyMessages.push(message); },
  });
  for (const seconds of [0, 45, 90]) await busyWatchdog.check([camera], '/test', {}, now + seconds * 1000);
  assert.equal(busyStatus.storage, 'unknown');
  assert.equal(busyMessages.length, 0);
  for (const seconds of [180, 195, 210]) await busyWatchdog.check([camera], '/test', {}, now + seconds * 1000);
  assert.equal(busyMessages.length, 1);
  assert.match(busyMessages[0], /Prüfprozesse ausgelastet/);

  let enabled = false;
  let published = 0;
  const database = { settings: { findUnique: async () => ({ ntfyTopic: 'test', ntfyRecordingAlertsEnabled: enabled }) } };
  const notifyCamera = { ...camera, notificationsEnabled: true };
  const originalFetch = global.fetch;
  global.fetch = async () => { published++; return new Response('{}'); };
  try {
    assert.equal((await sendCameraNotification(database, notifyCamera, 'Test', { recordingNotification: true, includeImage: false })).sent, false);
    enabled = true;
    assert.equal((await sendCameraNotification(database, { ...notifyCamera, notificationsEnabled: false }, 'Test', { recordingNotification: true, includeImage: false })).sent, false);
    assert.equal((await sendCameraNotification(database, notifyCamera, 'Test', { recordingNotification: true, includeImage: false })).sent, true);
    assert.equal(published, 1);
  } finally { global.fetch = originalFetch; }

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onvif-operations-'));
  const io = createStorageIO();
  const oldCache = process.env.PLAYBACK_CACHE_DIR;
  try {
    await fs.mkdir(path.join(directory, 'camera'));
    const filename = path.join(directory, 'camera', file.name);
    await fs.writeFile(filename, 'test');
    await fs.writeFile(filename + '.complete', '12.5');
    const health = await io.run('recordingHealth', { path: directory, cameraIds: ['camera', 'missing', '../escape', '..', '.'] });
    assert.equal(health.cameras.length, 2);
    assert.equal(health.cameras[0].files[0].duration, 12.5);
    assert.equal(health.cameras[1].files.length, 0);
    process.env.PLAYBACK_CACHE_DIR = path.join(directory, 'cache');
    const preview = await loadRoute('src/app/api/nvr/recordings/preview/route.ts', {
      '@/lib/recordingFile': { recordingFile: async () => '/unavailable/NVR/clip.mp4' },
      '@/lib/nvr/storageIO': { runStorageIO: async operation => { assert.equal(operation, 'stat'); return { size: 10, mtimeMs: 20 }; } },
      '@/lib/operations': { getLoadState: () => ({ optionalWork: false }) },
      child_process: { execFile: () => { throw new Error('No decoder allowed under load'); } },
    });
    const request = () => new Request('http://localhost/api/nvr/recordings/preview?clipId=test&t=12');
    assert.equal((await preview.GET(request())).status, 204);
    const hash = createHash('sha256').update('thumb-v1:/unavailable/NVR/clip.mp4:10:20').digest('hex').slice(0, 32);
    await fs.mkdir(path.join(directory, 'cache', 'thumbs'), { recursive: true });
    await fs.writeFile(path.join(directory, 'cache', 'thumbs', `${hash}-10.jpg`), 'cached-frame');
    assert.equal(await (await preview.GET(request())).text(), 'cached-frame');
    const stateModule = path.resolve('scripts/operational-state.js');
    execFileSync(process.execPath, ['-e', `const state=require(${JSON.stringify(stateModule)});state.addIncident({cameraId:'test',code:'gap',recovered:false});state.recordMotionDecision({id:'test',name:'Test'},{outcome:'rejected',reason:'masked'});state.recordMotionDecision({id:'test',name:'Test'},{outcome:'rejected',reason:'masked'});state.publishHealth([{id:'test',recording:'writing'}]);setTimeout(()=>{},1200);`], { cwd: directory });
    const restored = JSON.parse(execFileSync(process.execPath, ['-e', `require(${JSON.stringify(stateModule)}).readOperationalState().then(value=>process.stdout.write(JSON.stringify(value)));`], { cwd: directory, encoding: 'utf8' }));
    assert.equal(restored.incidents.length, 1);
    assert.equal(restored.decisions.length, 1);
    assert.deepEqual(restored.cameras, {});
    assert.equal(restored.checkedAt, null);
    if (process.argv.includes('--media')) {
      const video = path.join(directory, 'valid.mp4');
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=64x64:rate=5', '-t', '1', '-c:v', 'libx264', '-threads', '1', video]);
      assert.deepEqual(await verifyVideo(video), { checked: true, readable: true });
      assert.deepEqual(await verifyVideo(filename), { checked: true, readable: false });
    }
    await io.run('unlinkMany', { paths: [filename] });
    await assert.rejects(fs.access(filename + '.complete'));
  } finally {
    io.stop();
    if (oldCache === undefined) delete process.env.PLAYBACK_CACHE_DIR; else process.env.PLAYBACK_CACHE_DIR = oldCache;
    await fs.rm(directory, { recursive: true, force: true });
  }
  console.log('Operations tests passed: load hysteresis, write evidence, startup grace, schedules, gaps, unreadable clips, deduplication, recovery and isolated inventory.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
