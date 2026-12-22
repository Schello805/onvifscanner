import type { ResourceSnapshot } from "./resourceUsage";

export const RESOURCE_HISTORY_MS = 30 * 60 * 1000;
export const RESOURCE_INTERVAL_MS = 5000;
export const RESOURCE_HISTORY_LIMIT = RESOURCE_HISTORY_MS / RESOURCE_INTERVAL_MS + 1;
export type ResourcePoint = { timestamp: number; cpu: number | null; ram: number | null };

export function normalizeResourceHistory(value: unknown, now = Date.now()): ResourcePoint[] {
  if (!Array.isArray(value)) return [];
  const buckets = new Map<number, ResourcePoint>();
  const validMetric = (metric: unknown) => metric === null || typeof metric === "number" && Number.isFinite(metric) && metric >= 0;
  for (const point of value.slice(-RESOURCE_HISTORY_LIMIT * 2)) {
    if (!point || typeof point.timestamp !== "number" || !Number.isFinite(point.timestamp) || point.timestamp < now - RESOURCE_HISTORY_MS || point.timestamp > now || !validMetric(point.cpu) || !validMetric(point.ram)) continue;
    const bucket = Math.floor(point.timestamp / RESOURCE_INTERVAL_MS);
    if ((buckets.get(bucket)?.timestamp ?? -Infinity) <= point.timestamp) buckets.set(bucket, { timestamp: point.timestamp, cpu: point.cpu, ram: point.ram });
  }
  return [...buckets.values()].sort((left, right) => left.timestamp - right.timestamp).slice(-RESOURCE_HISTORY_LIMIT);
}

export function appendResourceSample(history: ResourcePoint[], snapshot: ResourceSnapshot, now = Date.now()): ResourcePoint[] {
  if (!snapshot.available || !snapshot.groups.length) return normalizeResourceHistory(history, now);
  const measuredCpu = snapshot.groups.filter(group => group.processes !== 0 && typeof group.cpuPercent === "number" && Number.isFinite(group.cpuPercent));
  const ramComplete = snapshot.groups.every(group => Number.isFinite(group.ramPercent));
  const point = {
    timestamp: Date.parse(snapshot.sampledAt),
    cpu: measuredCpu.length ? measuredCpu.reduce((sum, group) => sum + (group.cpuPercent || 0), 0) : null,
    ram: ramComplete ? snapshot.groups.reduce((sum, group) => sum + group.ramPercent, 0) : null,
  };
  return normalizeResourceHistory([...history, point], now);
}

export function resourceLineSegments(history: ResourcePoint[], metric: "cpu" | "ram", start: number, end: number, maximum: number): string[] {
  const segments: string[] = [];
  let segment = "";
  let previousTime: number | null = null;
  for (const point of history) {
    const value = point[metric];
    if (point.timestamp < start || point.timestamp > end || value === null || previousTime !== null && point.timestamp - previousTime > RESOURCE_INTERVAL_MS * 3) {
      if (segment) segments.push(segment);
      segment = "";
    }
    if (point.timestamp < start || point.timestamp > end || value === null) { previousTime = null; continue; }
    const horizontal = 44 + (point.timestamp - start) / Math.max(1, end - start) * 652;
    const vertical = 160 - Math.min(maximum, value) / Math.max(1, maximum) * 140;
    segment += `${segment ? " L" : "M"}${horizontal.toFixed(2)},${vertical.toFixed(2)}`;
    previousTime = point.timestamp;
  }
  if (segment) segments.push(segment);
  return segments;
}
