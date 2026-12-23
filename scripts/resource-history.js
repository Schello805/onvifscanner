const RESOURCE_HISTORY_MS = 30 * 60 * 1000;
const RESOURCE_INTERVAL_MS = 5000;
const RESOURCE_HISTORY_LIMIT = RESOURCE_HISTORY_MS / RESOURCE_INTERVAL_MS + 1;

function normalizeResourceHistory(value, now = Date.now()) {
  if (!Array.isArray(value)) return [];
  const buckets = new Map();
  const validMetric = metric => metric === null || typeof metric === 'number' && Number.isFinite(metric) && metric >= 0;
  for (const point of value.slice(-RESOURCE_HISTORY_LIMIT * 2)) {
    if (!point || typeof point.timestamp !== 'number' || !Number.isFinite(point.timestamp) || point.timestamp < now - RESOURCE_HISTORY_MS || point.timestamp > now || !validMetric(point.cpu) || !validMetric(point.ram)) continue;
    const bucket = Math.floor(point.timestamp / RESOURCE_INTERVAL_MS);
    if ((buckets.get(bucket)?.timestamp ?? -Infinity) <= point.timestamp) buckets.set(bucket, { timestamp: point.timestamp, cpu: point.cpu, ram: point.ram });
  }
  return [...buckets.values()].sort((left, right) => left.timestamp - right.timestamp).slice(-RESOURCE_HISTORY_LIMIT);
}

function appendResourceSample(history, snapshot, now = Date.now()) {
  if (!snapshot.available || !snapshot.groups.length) return normalizeResourceHistory(history, now);
  const measuredCpu = snapshot.groups.filter(group => group.processes !== 0 && typeof group.cpuPercent === 'number' && Number.isFinite(group.cpuPercent));
  const ramComplete = snapshot.groups.every(group => Number.isFinite(group.ramPercent));
  return normalizeResourceHistory([...history, {
    timestamp: Date.parse(snapshot.sampledAt),
    cpu: measuredCpu.length ? measuredCpu.reduce((sum, group) => sum + (group.cpuPercent || 0), 0) : null,
    ram: ramComplete ? snapshot.groups.reduce((sum, group) => sum + group.ramPercent, 0) : null,
  }], now);
}

module.exports = { RESOURCE_HISTORY_MS, RESOURCE_INTERVAL_MS, RESOURCE_HISTORY_LIMIT, normalizeResourceHistory, appendResourceSample };
