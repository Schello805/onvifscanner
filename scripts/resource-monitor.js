const fs = require('node:fs/promises');
const path = require('node:path');
const { sampleResources } = require('./resource-usage');
const { appendResourceSample, normalizeResourceHistory, RESOURCE_INTERVAL_MS } = require('./resource-history');
const sharedKey = Symbol.for('onvifscanner.resourceMonitor');

function createResourceMonitor({ directory = process.cwd(), sample = sampleResources, now = Date.now, schedule = setInterval, cancel = clearInterval, fileSystem = fs } = {}) {
  const filename = path.join(directory, 'data/resource-history.json');
  let latest = null;
  let history = [];
  let timer = null;
  let stopped = false;
  let collecting = null;
  let writing = null;
  let dirty = false;
  let lastWrite = -Infinity;
  let persistenceError = false;
  let samplingError = false;
  let ready = null;
  const flush = () => {
    if (writing) return writing;
    if (!dirty) return Promise.resolve();
    dirty = false;
    lastWrite = now();
    const payload = JSON.stringify({ version: 1, savedAt: new Date(now()).toISOString(), history: normalizeResourceHistory(history, now()) });
    writing = (async () => {
      const temporary = `${filename}.${process.pid}.tmp`;
      try {
        await fileSystem.mkdir(path.dirname(filename), { recursive: true });
        await fileSystem.writeFile(temporary, payload, { mode: 0o600 });
        await fileSystem.rename(temporary, filename);
        persistenceError = false;
      } catch {
        persistenceError = true;
        dirty = true;
        await fileSystem.unlink(temporary).catch(() => undefined);
      }
    })().finally(() => { writing = null; });
    return writing;
  };
  const collect = () => {
    if (stopped) return Promise.resolve();
    if (collecting) return collecting;
    collecting = (async () => {
      try {
        const snapshot = await sample();
        if (stopped) return;
        latest = snapshot;
        samplingError = false;
        history = appendResourceSample(history, snapshot, now());
        dirty = true;
        if (now() - lastWrite >= 30000) void flush();
      } catch { samplingError = true; }
    })().finally(() => { collecting = null; });
    return collecting;
  };
  const read = () => ({
    ...(latest || { available: false, sampledAt: new Date(now()).toISOString(), mode: 'unknown', groups: [], notes: ['Servermessung wird initialisiert.'] }),
    history: normalizeResourceHistory(history, now()),
    backgroundCollection: !stopped,
    persistenceError,
    samplingError,
  });
  const start = () => {
    if (ready) return ready;
    ready = (async () => {
      try {
        if ((await fileSystem.stat(filename)).size > 256000) throw new Error('History file too large');
        const saved = JSON.parse(await fileSystem.readFile(filename, 'utf8'));
        if (saved.version === 1) history = normalizeResourceHistory(saved.history, now());
      } catch {}
      if (stopped) return;
      timer = schedule(() => void collect(), RESOURCE_INTERVAL_MS);
      timer?.unref?.();
      await collect();
    })();
    return ready;
  };
  const stop = async () => {
    stopped = true;
    if (timer !== null) cancel(timer);
    await ready;
    await collecting;
    await writing;
    await flush();
  };
  return { start, stop, read, collect, flush };
}

function startResourceMonitor() {
  if (!globalThis[sharedKey]) {
    globalThis[sharedKey] = createResourceMonitor();
    void globalThis[sharedKey].start();
  }
  return globalThis[sharedKey];
}

async function readResourceReport() {
  if (globalThis[sharedKey]) return globalThis[sharedKey].read();
  return { ...await sampleResources(), history: [], backgroundCollection: false, persistenceError: false, samplingError: false };
}

module.exports = { createResourceMonitor, startResourceMonitor, readResourceReport };
