function createStorageGuard(io, now = Date.now) {
  const pending = new Map();
  const cycles = new Map();
  return async function cleanup(target, reserveOnly) {
    const path = target.path;
    const continuing = cycles.get(path) === target.minFreeSpaceGb && target.minFreeSpaceGb > 0;
    if (!continuing) cycles.delete(path);
    const previous = pending.get(path);
    let attempts = 0;
    if (previous) {
      const disk = await io('probeRead', {path});
      if (disk.freeBytes <= previous.freeAfter && disk.freeBytes < target.minFreeSpaceGb * 1024 ** 3) {
        attempts = previous.attempts;
        if (attempts >= 3) throw new Error('Drei Löschversuche ohne Platzgewinn. Weitere Löschungen pausiert, bis wieder Platz frei ist. Pool und Snapshots prüfen.');
        if (now() < previous.retryAt) {
          throw new Error('Kein messbarer Platzgewinn. Snapshots und Pool prüfen. Nächster Löschversuch: ' + new Date(previous.retryAt).toLocaleTimeString('de-DE', {timeZone:'Europe/Berlin'}));
        }
      }
    }
    const result = await io('retention', {
      path, maxDays: target.maxDays, minFreeSpaceGb: target.minFreeSpaceGb, reserveOnly,
      continueReserve: continuing, retry: attempts > 0, assigned: target.isDefault || target._count?.cameras > 0,
    });
    pending.delete(path);
    if (result.continueReserve) cycles.set(path, target.minFreeSpaceGb);
    else cycles.delete(path);
    if (result.deletedFiles && !result.freedBytes && result.freeAfter >= target.minFreeSpaceGb * 1024 ** 3) {
      cycles.delete(path);
    } else if (result.deletedFiles && !result.freedBytes) {
      const delay = [1, 2, 5][Math.min(attempts, 2)];
      pending.set(path, {attempts: attempts + 1, freeAfter: result.freeAfter, retryAt: now() + delay * 60000});
      result.error = 'Platzgewinn noch nicht sichtbar. Nachmessung in einer Minute. Snapshots und Pool prüfen.';
    }
    return result;
  };
}
module.exports = { createStorageGuard };
