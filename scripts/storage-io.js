const { fork } = require('node:child_process');
const path = require('node:path');
const { Transform } = require('node:stream');
const workerPath = path.resolve(process.cwd(), 'scripts/storage-io-worker.js');

function createStorageIO({ workerPath: taskWorkerPath = workerPath, timeoutMs = 5000, cooldownMs = 15000, maxWorkers = 2, forkOptions = {}, forkProcess = fork } = {}) {
  const active = new Set();
  const pending = new Map();
  const failures = new Map();
  const mounts = new Map();
  const probes = new Map();
  const waiting = new Set();
  const drain = () => {
    while (active.size < maxWorkers && waiting.size) {
      const launch = [...waiting].find(task => task.probe) || waiting.values().next().value;
      waiting.delete(launch);
      launch();
    }
  };
  const run = (operation, args = {}) => {
    const filename = args.path ? path.resolve(args.path) : '';
    const blocked = [...failures.entries()].find(([root, failure]) => failure.until > Date.now() && (failure.global || failure.operation === operation) && (filename === root || filename.startsWith(`${root}${path.sep}`)));
    if (blocked) return Promise.reject(blocked[1].error);
    const key = JSON.stringify([operation, args]);
    if (pending.has(key)) return pending.get(key);
    if (probes.get(key)?.until > Date.now()) return Promise.resolve(probes.get(key).value);
    if (waiting.size >= 16) return Promise.reject(Object.assign(new Error('Speicherprüfung beschäftigt; Livebilder bleiben verfügbar.'), { code: 'STORAGE_BUSY' }));
    const expectedMount = [...mounts.entries()].filter(([root]) => filename === root || filename.startsWith(`${root}${path.sep}`)).sort((first, second) => second[0].length - first[0].length)[0]?.[1];
    let child;
    const promise = new Promise((resolve, reject) => {
      let settled = false;
      let reply;
      let launch;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        waiting.delete(launch);
        if (error) {
          const isRootStorageOp = ['probe', 'probeRead', 'recordingHealth', 'inventory', 'retention'].includes(operation);
          if (filename && error.code !== 'STORAGE_BUSY' && (error.code !== 'ENOENT' || isRootStorageOp)) {
            if (failures.size >= 256) failures.delete(failures.keys().next().value);
            failures.set(filename, {
              until: Date.now() + cooldownMs,
              error,
              operation,
              global:
                (operation === 'probe' && !['EACCES', 'EROFS', 'ENOSPC'].includes(error.code)) ||
                operation === 'probeRead' ||
                operation === 'stat' ||
                error.code === 'STORAGE_UNMOUNTED',
            });
          }
          reject(error);
        } else {
          failures.delete(filename);
          if (value?.mount) {
            if (mounts.size >= 256) mounts.delete(mounts.keys().next().value);
            mounts.set(filename, value.mount);
          }
          if (operation === 'unlink' || operation === 'unlinkMany' || operation === 'rename' || operation === 'retention' || operation === 'retentionDelete') {
            for (const cachedKey of probes.keys()) {
              if (cachedKey.startsWith('["inventory",') || cachedKey.startsWith('["stats",')) probes.delete(cachedKey);
            }
          }
          if (operation === 'probe' || operation === 'stat' || operation === 'inventory' || operation === 'stats') {
            if (probes.size >= 256) probes.delete(probes.keys().next().value);
            const ttl = operation === 'stats' ? 60000 : operation === 'probe' ? 3000 : operation === 'inventory' ? 1500 : 500;
            probes.set(key, { until: Date.now() + ttl, value });
          }
          resolve(value);
        }
      };
      const deadline = ['retention', 'retentionPreview', 'retentionDelete'].includes(operation) ? Math.max(timeoutMs, 30000) : timeoutMs;
      let timer = setTimeout(() => {
        finish(Object.assign(new Error('Speicherprüfung beschäftigt. Kein freier Prüfprozess; Speicherstatus unbekannt.'), { code: 'STORAGE_BUSY' }));
      }, deadline);
      launch = () => { try {
        if (settled) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          finish(Object.assign(new Error('Aufnahmespeicher antwortet nicht (Zeitlimit). Livebilder bleiben verfügbar.'), { code: 'STORAGE_TIMEOUT' }));
          child?.kill('SIGKILL');
        }, deadline);
        child = forkProcess(taskWorkerPath, [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: ['--max-old-space-size=128'], ...forkOptions });
        active.add(child);
        child.once('error', error => finish(error));
        child.once('close', (code, signal) => {
          active.delete(child);
          if (reply) {
            finish(reply.ok ? null : Object.assign(new Error(reply.error), { code: reply.code }), reply.result);
          } else {
            const reason = signal || `Exit-Code ${code ?? 'unbekannt'}`;
            finish(Object.assign(new Error(`Prüfprozess ohne Ergebnis beendet (${operation}, ${reason}).`), { code: 'STORAGE_WORKER_EXIT' }));
          }
          drain();
        });
        child.once('message', message => { reply = message; });
        child.send({ operation, args: { ...args, expectedMount } }, error => { if (error) finish(error); });
      } catch (error) { finish(error); } };
      launch.probe = operation === 'probe' || operation === 'probeRead';
      waiting.add(launch);
      drain();
    });
    pending.set(key, promise);
    void promise.finally(() => pending.delete(key)).catch(() => undefined);
    return promise;
  };
  return { run, stop: () => { for (const child of active) child.kill('SIGKILL'); } };
}

const singleton = Symbol.for('onvifscanner.storage-io');
const shared = globalThis[singleton] || (globalThis[singleton] = { storage: createStorageIO(), streams: new Set() });
const storage = shared.storage;
const streams = shared.streams;

function openStorageReadStream(filename, { start, end, signal } = {}) {
  if (streams.size >= 8) return Promise.reject(Object.assign(new Error('Zu viele gleichzeitige Datei-Downloads. Bitte erneut versuchen.'), { code: 'STORAGE_BUSY' }));
  return new Promise((resolve, reject) => {
    const child = fork(workerPath, [], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'], execArgv: ['--max-old-space-size=128'] });
    streams.add(child);
    let timer;
    let ready = false;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => output.destroy(Object.assign(new Error('Aufnahme-Lesezugriff hat das Zeitlimit überschritten.'), { code: 'STORAGE_TIMEOUT' })), 30000);
    };
    const output = new Transform({ transform(chunk, encoding, callback) { refresh(); callback(null, chunk); } });
    const abort = () => output.destroy(Object.assign(new Error('Aufnahmeabruf abgebrochen.'), { name: 'AbortError' }));
    output.on('error', error => reject(error));
    output.once('close', () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); if (!output.readableEnded && child.exitCode === null) child.kill('SIGKILL'); });
    child.once('error', error => output.destroy(error));
    child.once('close', code => { streams.delete(child); if (code !== 0 || !ready) output.destroy(new Error('Aufnahme-Leseprozess wurde beendet.')); });
    child.once('message', message => {
      if (!message.ok) output.destroy(Object.assign(new Error(message.error), { code: message.code }));
      else { ready = true; resolve(output); }
    });
    child.stdout.pipe(output);
    signal?.addEventListener('abort', abort, { once: true });
    refresh();
    if (signal?.aborted) abort();
    else child.send({ operation: 'stream', args: { path: filename, start, end } }, error => { if (error) output.destroy(error); });
  });
}

module.exports = { runStorageIO: storage.run, createStorageIO, openStorageReadStream };
