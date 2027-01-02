const { spawn } = require('node:child_process');
const { effectiveRecordingMode, normalizeRecordingMode } = require('./recording-policy');
const { runStorageIO } = require('./storage-io');
const { segmentStartedAt } = require('./motion-recorder');
const { getLoadState } = require('./load-governor');
const { underPressure } = require('./recording-pressure');
const { publishHealth, addIncident, readOperationalState } = require('./operational-state');
const { sendCameraNotification } = require('./ntfy');

let verifier = null;
let indexer;
try {
  indexer = require(require('node:path').resolve(process.env.NEXT_DIST_DIR || '.next', 'recording-index.cjs'));
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') console.warn('[Recording index]', error.message);
}
const queue = new Map();
const lastQueued = new Map();
let indexing = false;
async function drainIndexes() {
  if (indexing || !indexer) return;
  indexing = true;
  try {
    while (queue.size && !underPressure() && getLoadState().optionalWork && !await indexer.playbackBusy()) {
      const [id, file] = queue.entries().next().value;
      queue.delete(id);
      await indexer.prepareRecordingIndex(file).catch(error => console.warn('[Recording index]', error.code));
    }
  } finally {
    indexing = false;
  }
}
function verifyVideo(filename) {
  if (verifier) return Promise.resolve({ checked: false });
  return new Promise(resolve => {
    let done = false;
    let output = '';
    const finish = result => { if (!done) { done = true; clearTimeout(timer); resolve(result); } };
    const timer = setTimeout(() => { finish({ checked: false }); verifier?.kill('SIGKILL'); }, 8000);
    const child = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-threads', '1', '-i', filename, '-map', '0:v:0', '-frames:v', '1', '-an', '-sn', '-progress', 'pipe:1', '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    verifier = child;
    child.stdout.on('data', bytes => { output = (output + bytes.toString()).slice(-4000); });
    child.once('error', () => finish({ checked: false }));
    child.once('close', code => {
      if (verifier === child) verifier = null;
      finish({ checked: true, readable: code === 0 && /frame=\s*[1-9]\d*/.test(output) });
    });
  });
}

function assessRecording(camera, observation, previous, now = Date.now()) {
  const mode = effectiveRecordingMode(camera, new Date(now));
  const expected = mode === 'continuous';
  let lastGapEnd = expected && previous?.expected ? previous.lastGapEnd || 0 : 0;
  const expectedSince = expected && previous?.expected ? previous.expectedSince : now;
  const files = observation.files || [];
  const active = files[0];
  const closed = files.find((file, index) => file.duration || index > 0);
  const grew = Boolean(previous?.observed && active?.size > 0 && (previous.path !== active.fullPath || active.size > previous.size || active.mtimeMs > previous.mtimeMs));
  const everGrew = grew || Boolean(previous?.expected && previous.everGrew);
  const lastGrowthAt = grew ? now : previous?.lastGrowthAt || expectedSince;
  const ready = observation.paths?.filter(item => item.ready) || [];
  const bytes = ready.reduce((sum, item) => sum + (Number(item.bytesReceived) || 0), 0);
  const live = !observation.mtxAlive ? 'unknown' : !ready.length ? 'offline' : previous && bytes > previous.bytes ? 'streaming' : 'ready';
  let recording = mode === 'motion' ? 'idle' : mode === 'off' ? (normalizeRecordingMode(camera) === 'scheduled_continuous' && camera.recordEnabled ? 'paused' : 'off') : 'starting';
  let detail = recording === 'off' ? 'Aufnahme ausgeschaltet.' : recording === 'paused' ? 'Außerhalb des Zeitfensters.' : recording === 'idle' ? 'Bewegungsaufnahme wartet auf ein Ereignis.' : 'Schreibnachweis wird geprüft.';
  if (expected) {
    if (observation.storageOnline == null) { recording = 'unknown'; detail = observation.storageDetail || 'Speicherprüfung beschäftigt; derzeit kein neuer Nachweis.'; }
    else if (!observation.storageOnline) { recording = 'storage_offline'; detail = observation.storageDetail || 'Aufnahmespeicher nicht erreichbar oder nicht beschreibbar.'; }
    else if (observation.readable === false) { recording = 'unreadable'; detail = 'Die Stichprobe des letzten fertigen Clips enthält kein dekodierbares Videobild.'; }
    else if (now - expectedSince > 90000 && (!active || now - lastGrowthAt > 60000)) { recording = 'stalled'; detail = 'Seit mindestens 60 Sekunden kein Dateiwachstum nachgewiesen.'; }
    else {
      const segmentMs = Math.max(1, Number(camera.recordSegmentMinutes) || 15) * 60000;
      if (now - expectedSince > segmentMs + 90000 && (!closed || now - closed.mtimeMs > segmentMs + 90000)) { recording = 'gap'; detail = 'Der erwartete Folgeclip wurde nicht rechtzeitig abgeschlossen.'; }
      else if ((grew || (everGrew && !previous?.awaitingGrowth && now - lastGrowthAt < 30000)) && active?.size > 0) { recording = 'writing'; detail = 'Aktuelle Aufnahmedatei wächst.'; }
      for (let index = 1; index < files.length; index++) {
        const earlier = files[index];
        const nextStart = segmentStartedAt(files[index - 1].name);
        const earlierStart = segmentStartedAt(earlier.name);
        if (!earlier.duration || earlierStart == null || earlierStart < expectedSince || nextStart <= lastGapEnd) continue;
        const gapStart = earlierStart + earlier.duration * 1000;
        if (nextStart - gapStart > 5000) {
          lastGapEnd = nextStart;
          recording = 'gap';
          detail = `Aufnahmelücke laut Clipzeiten: ${((nextStart - gapStart) / 1000).toFixed(1)} Sekunden ab ${new Date(gapStart).toLocaleString('de-DE')} bis ${new Date(nextStart).toLocaleTimeString('de-DE')} (Serverzeit).`;
          break;
        }
      }
    }
  }
  return {
    public: { id: camera.id, cameraName: camera.name, checkedAt: new Date(now).toISOString(), live, recording, storage: observation.storageOnline == null ? 'unknown' : observation.storageOnline ? 'online' : 'offline', lastFinishedClip: closed ? new Date(closed.mtimeMs).toISOString() : null, lastVerifiedClip: observation.readable === true && closed ? new Date(closed.mtimeMs).toISOString() : previous?.lastVerifiedClip || null, detail },
    internal: {
      expected, expectedSince, lastGrowthAt, everGrew, bytes, lastGapEnd,
      observed: observation.storageOnline || previous?.observed,
      awaitingGrowth: !observation.storageOnline || (previous?.awaitingGrowth && !grew),
      path: observation.storageOnline ? active?.fullPath : previous?.path,
      size: observation.storageOnline ? active?.size || 0 : previous?.size,
      mtimeMs: observation.storageOnline ? active?.mtimeMs || 0 : previous?.mtimeMs,
      lastVerifiedClip: observation.readable === true && closed ? new Date(closed.mtimeMs).toISOString() : previous?.lastVerifiedClip || null,
    },
    closed,
  };
}

function createRecordingWatchdog({ io = runStorageIO, verify = verifyVideo, notify = sendCameraNotification, publish = publishHealth, incident = addIncident, restore = readOperationalState, fetchPaths = fetch } = {}) {
  const previous = new Map();
  const issues = new Map();
  const alertStates = new Map();
  const uncertainSince = new Map();
  const busySince = new Map();
  const verified = new Map();
  let running = false;
  let verificationCursor = 0;
  let restored = false;
  let notifying = false;
  const notificationQueue = new Map();
  return { async check(cameras, defaultPath, prisma, now = Date.now()) {
    if (running) return;
    running = true;
    try {
      if (!restored) {
        restored = true;
        const saved = await restore();
        for (const entry of saved.incidents.slice().reverse()) {
          if (entry.recovered) issues.delete(entry.cameraId);
          else issues.set(entry.cameraId, entry.code);
        }
      }
      const currentIds = new Set(cameras.map(camera => camera.id));
      for (const id of issues.keys()) if (!currentIds.has(id)) issues.delete(id);
      let paths = [];
      let mtxAlive = false;
      try {
        const response = await fetchPaths('http://127.0.0.1:9997/v3/paths/list?itemsPerPage=500', { signal: AbortSignal.timeout(2500) });
        if (response.ok) { paths = (await response.json()).items || []; mtxAlive = true; }
      } catch {}
      const roots = new Map();
      for (const camera of cameras) {
        const root = camera.storageTarget?.enabled ? camera.storageTarget.path : defaultPath;
        const group = roots.get(root) || [];
        group.push(camera); roots.set(root, group);
      }
      const observations = new Map();
      for (const root of uncertainSince.keys()) if (!roots.has(root)) uncertainSince.delete(root);
      for (const root of busySince.keys()) if (!roots.has(root)) busySince.delete(root);
      for (const [root, group] of roots) {
        let stage = 'Schreibtest';
        try {
          await io('probe', { path: root });
          stage = 'Clipprüfung';
          const inventory = await io('recordingHealth', { path: root, cameraIds: group.map(camera => camera.id) });
          uncertainSince.delete(root);
          busySince.delete(root);
          for (const item of inventory.cameras) observations.set(item.id, { storageOnline: true, files: item.files });
        } catch (error) {
          const code = error.code || 'UNKNOWN';
          if (code === 'STORAGE_BUSY' || code === 'STORAGE_WORKER_EXIT') {
            if (!busySince.has(root)) busySince.set(root, now);
            const seconds = Math.floor((now - busySince.get(root)) / 1000);
            const reason = code === 'STORAGE_BUSY' ? 'Prüfprozesse ausgelastet' : error.message;
            const storageDetail = `${reason} (${seconds} s). Aufnahme nicht überprüfbar; kein bestätigter Speicherausfall.`;
            for (const camera of group) observations.set(camera.id, { storageOnline: null, storageDetail, busyAlert: seconds >= 180, files: [] });
            continue;
          }
          busySince.delete(root);
          const urgent = ['ENOSPC', 'EDQUOT', 'EROFS', 'EACCES', 'EPERM', 'STORAGE_UNMOUNTED', 'ENOENT', 'EIO'].includes(code);
          if (!uncertainSince.has(root)) {
            uncertainSince.set(root, now);
            console.warn('[Recording health]', root, stage, code, error.message);
          }
          const confirmed = urgent || now - uncertainSince.get(root) >= 45000;
          const storageDetail = urgent ? `Aufnahmespeicher: ${stage} fehlgeschlagen (${code}).`
            : confirmed ? `${stage} seit mindestens 45 Sekunden ohne Ergebnis (${code}). Aufnahme bitte prüfen.`
            : `${stage} wird wiederholt (${code}).`;
          for (const camera of group) observations.set(camera.id, { storageOnline: confirmed ? false : null, storageDetail, files: [] });
        }
      }
      const results = [];
      const notifications = [];
      const busy = underPressure() || await indexer?.playbackBusy();
      const selectedForVerification = cameras.length && !busy ? cameras[(verificationCursor++) % cameras.length].id : null;
      for (const camera of cameras) {
        const observation = { ...observations.get(camera.id), mtxAlive, paths: paths.filter(item => [camera.id, camera.id + '_live', camera.id + '_sub'].includes(item.name)) };
        const closed = (observation.files || []).find((file, index) => file.duration || index > 0);
        const fingerprint = closed ? closed.fullPath + ':' + closed.size + ':' + closed.mtimeMs : '';
        if (indexer && closed?.duration && closed.fullPath && queue.size < 512 && lastQueued.get(camera.id) !== fingerprint) {
          queue.set(fingerprint, closed.fullPath);
          lastQueued.set(camera.id, fingerprint);
        }
        if (closed && !verified.has(fingerprint) && getLoadState().optionalWork && camera.id === selectedForVerification) {
          const result = await verify(closed.fullPath);
          if (result.checked) { if (verified.size >= 256) verified.delete(verified.keys().next().value); verified.set(fingerprint, result.readable); }
        }
        observation.readable = verified.get(fingerprint);
        const prior = previous.get(camera.id);
        const result = assessRecording(camera, observation, prior, now);
        previous.set(camera.id, result.internal);
        results.push(result.public);
        const issue = observation.busyAlert && result.internal.expected ? 'check_busy' : result.public.recording;
        const problem = ['stalled', 'gap', 'unreadable', 'storage_offline', 'check_busy'].includes(issue);
        const old = issues.get(camera.id);
        const alert = alertStates.get(camera.id) || { failures: 0, healthy: 0, notified: Boolean(old), lastSent: 0 };
        alertStates.set(camera.id, alert);
        alert.failures = problem ? alert.failures + 1 : 0;
        alert.healthy = result.public.recording === 'writing' && !problem ? alert.healthy + 1 : 0;
        if (problem && (old !== issue || (issue === 'gap' && result.internal.lastGapEnd > (prior?.lastGapEnd || 0)))) {
          issues.set(camera.id, issue);
          incident({ cameraId: camera.id, cameraName: camera.name, code: issue, message: result.public.detail, recovered: false });
        }
        if (problem && !alert.notified && alert.failures >= 3 && now - alert.lastSent >= 300000) {
          alert.notified = true;
          alert.lastSent = now;
          notifications.push({ camera, message: result.public.detail, recovered: false });
        } else if (!problem && old && alert.healthy >= 3) {
          issues.delete(camera.id);
          incident({ cameraId: camera.id, cameraName: camera.name, code: 'recovered', message: 'Aufnahme schreibt wieder. Frühere Lücken werden dadurch nicht aufgefüllt.', recovered: true });
          if (alert.notified) notifications.push({ camera, message: 'Aufnahme schreibt wieder.', recovered: true });
          alert.notified = false;
        }
      }
      const activeIds = new Set(cameras.map(camera => camera.id));
      for (const id of previous.keys()) if (!activeIds.has(id)) { previous.delete(id); issues.delete(id); }
      publish(results, now);
      if (!busy) void drainIndexes();
      for (const entry of notifications) notificationQueue.set(entry.camera.id, entry);
      if (!notifying && notificationQueue.size) {
        notifying = true;
        void (async () => {
          while (notificationQueue.size) {
            const [id, entry] = notificationQueue.entries().next().value;
            notificationQueue.delete(id);
            await notify(prisma, entry.camera, entry.message, { recordingNotification: true, includeImage: false, title: entry.recovered ? 'NVR: Aufnahme wieder aktiv' : 'NVR: Aufnahme prüfen', priority: entry.recovered ? 'default' : 'high' }).catch(() => undefined);
          }
        })().finally(() => { notifying = false; });
      }
      return results;
    } finally { running = false; }
  } };
}

module.exports = { createRecordingWatchdog, assessRecording, verifyVideo };
