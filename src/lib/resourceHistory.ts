import type { ResourceSnapshot } from "./resourceUsage";

const history = require("../../scripts/resource-history");
export const RESOURCE_HISTORY_MS: number = history.RESOURCE_HISTORY_MS;
export const RESOURCE_INTERVAL_MS: number = history.RESOURCE_INTERVAL_MS;
export const RESOURCE_HISTORY_LIMIT: number = history.RESOURCE_HISTORY_LIMIT;
export type ResourcePoint = { timestamp: number; cpu: number | null; ram: number | null };

export const normalizeResourceHistory: (value: unknown, now?: number) => ResourcePoint[] = history.normalizeResourceHistory;
export const appendResourceSample: (points: ResourcePoint[], snapshot: ResourceSnapshot, now?: number) => ResourcePoint[] = history.appendResourceSample;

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
