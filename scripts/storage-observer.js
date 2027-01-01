const fs = require('node:fs/promises');
const path = require('node:path');
const { runStorageIO } = require('./storage-io');
const { sendStorageNotification } = require('./ntfy');
const { storageReserveApplies } = require('./storage-reserve-policy');

async function readJson(filename, fallback) {
  try { if ((await fs.stat(filename)).size > 16000000) return fallback; const value = JSON.parse(await fs.readFile(filename, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback; } catch { return fallback; }
}
async function writeJson(filename, value) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(temporary, filename);
}
async function readStorageTelemetry(directory = process.cwd()) {
  return readJson(path.join(directory, 'data/storage-telemetry.json'), { targets: {}, checkedAt: null });
}
async function readStorageAlerts(directory = process.cwd()) {
  return readJson(path.join(directory, 'data/storage-alerts.json'), {});
}
const queueKey = Symbol.for('onvifscanner.storage-alerts-write');
function saveStorageAlert(id, enabled, directory = process.cwd()) {
  const task = (globalThis[queueKey] || Promise.resolve()).catch(() => undefined).then(async () => {
    const alerts = await readStorageAlerts(directory);
    alerts[id] = enabled;
    await writeJson(path.join(directory, 'data/storage-alerts.json'), alerts);
  });
  globalThis[queueKey] = task;
  return task;
}

function createStorageObserver({ io = runStorageIO, notify = sendStorageNotification, directory = process.cwd(), now = Date.now } = {}) {
  let running = null;
  let stopped = false;
  let saved = null;
  const check = prisma => {
    if (stopped) return Promise.resolve();
    if (running) return running;
    running = (async () => {
      saved ||= await readStorageTelemetry(directory);
      const alerts = await readStorageAlerts(directory);
      const targets = await prisma.storageTarget.findMany({ where: { enabled: true }, include: { _count: { select: { cameras: true } } }, take: 64 });
      const next = {};
      for (const target of targets) {
        if (stopped) break;
        const old = saved.targets?.[target.id] || {};
        let state = 'healthy';
        let disk = null;
        try {
          const knownRecordingTarget = target.isDefault || target._count?.cameras > 0;
          disk = await io('probe', { path: target.path, ...(!knownRecordingTarget ? { checkRecordings: true } : {}) });
          const percent = disk.totalBytes > 0 ? (1 - disk.freeBytes / disk.totalBytes) * 100 : null;
          if ((storageReserveApplies(target, disk.hasRecordings) && disk.freeBytes < target.minFreeSpaceGb * 1024 ** 3) || percent >= 85) state = 'low';
          if (disk.freeBytes < 5 * 1024 ** 3 && disk.totalBytes >= 5 * 1024 ** 3 && storageReserveApplies(target, disk.hasRecordings)) state = 'critical';
        } catch (error) { state = ['STORAGE_BUSY', 'STORAGE_WORKER_EXIT'].includes(error.code) ? 'unknown' : error.code === 'ENOSPC' ? 'critical' : ['EACCES', 'EROFS'].includes(error.code) ? 'unwritable' : 'offline'; }
        if (stopped) break;
        const streak = old.observed === state && Number.isInteger(old.streak) ? Math.min(2, Math.max(0, old.streak)) + 1 : 1;
        const stable = state === 'critical' ? state : state !== 'unknown' && streak >= 2 ? state : ['healthy', 'critical', 'low', 'offline', 'unwritable'].includes(old.state) ? old.state : 'unknown';
        const history = Array.isArray(old.history) ? old.history.filter(point => point && Number.isFinite(point.timestamp) && point.timestamp >= now() - 86400000 && point.timestamp <= now() && (point.usedPercent === null || Number.isFinite(point.usedPercent) && point.usedPercent >= 0 && point.usedPercent <= 100)) : [];
        const item = { lastNotified: ['healthy', 'critical', 'low', 'offline', 'unwritable'].includes(old.lastNotified) ? old.lastNotified : 'healthy', lastAttempt: Number.isFinite(old.lastAttempt) && old.lastAttempt <= now() ? old.lastAttempt : 0, checkedAt: now(), observed: state, state: stable, streak, history: [...history, { timestamp: now(), freeBytes: disk?.freeBytes ?? null, usedPercent: disk?.totalBytes ? Math.round((1 - disk.freeBytes / disk.totalBytes) * 1000) / 10 : null }].slice(-1441) };
        if (alerts[target.id] === true && stable !== 'unknown' && stable !== item.lastNotified && ((stable === 'critical' && old.observed !== 'critical') || now() - (item.lastAttempt || 0) >= 300000)) {
          item.lastAttempt = now();
          const messages = { critical: 'KRITISCH: Unter 5 GB frei oder Speicher voll. Aufnahmen gefährdet. Speicher und Snapshots prüfen.', healthy: 'Speicher ist wieder erreichbar und beschreibbar.', low: 'Wenig freier Speicher: Puffer unterschritten oder Belegung mindestens 85%.', offline: 'Speicher nicht erreichbar oder nicht eingehängt.', unwritable: 'Speicher nicht beschreibbar. Schreibrechte oder schreibgeschütztes Laufwerk prüfen.' };
          try { if (await notify(prisma, target.name, messages[stable], stable === 'healthy')) item.lastNotified = stable; } catch {}
        }
        next[target.id] = item;
      }
      if (!stopped) {
        saved = { checkedAt: now(), targets: next };
        await writeJson(path.join(directory, 'data/storage-telemetry.json'), saved);
      }
    })().catch(error => console.warn('[Storage observer]', error.message)).finally(() => { running = null; });
    return running;
  };
  return { check, stop: async () => { stopped = true; await running; } };
}
module.exports = { createStorageObserver, readStorageTelemetry, readStorageAlerts, saveStorageAlert };
