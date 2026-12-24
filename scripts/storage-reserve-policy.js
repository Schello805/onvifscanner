function storageReserveApplies(target, hasRecordings) {
  if (typeof target.reserveApplies === 'boolean') return target.reserveApplies;
  const assigned = target.assignedCamerasCount ?? target._count?.cameras ?? target.cameras?.length ?? target.assignedCameras?.length ?? 0;
  if (target.isDefault || assigned > 0 || target.defaultCameras?.length > 0) return true;
  if (typeof hasRecordings === 'boolean') return hasRecordings;
  if (target.stats?.archiveKnown === true) return target.stats.recordingsCount > 0;
  return true;
}
module.exports = { storageReserveApplies };
