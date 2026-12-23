import type { MotionEvent, RecordingClip } from "./playbackTypes";
import { recordingStart } from "./playbackTiming";
const { normalizedDetectionBox } = require("../../../scripts/event-geometry");

export type OverlayEvent = { id: string; time: string; offset: number; boxes: Array<[number, number, number, number]> };
export const MOTION_MARK_SECONDS = 3;

export function overlayEvents(clip: RecordingClip, events: MotionEvent[], duration: number): OverlayEvent[] {
  const start = recordingStart(clip);
  if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) return [];
  return events.filter(event => event.cameraId === clip.cameraId && (!event.clipId || event.clipId === clip.id)).flatMap(event => {
    const offset = (Date.parse(event.timestamp) - Math.round(start * 1000)) / 1000;
    if (!Number.isFinite(offset) || offset < 0 || offset >= duration) return [];
    const detections = Array.isArray(event.objectDetections) ? event.objectDetections.slice(0, 64) : [];
    const boxes = detections.map(detection => normalizedDetectionBox(detection) as [number, number, number, number] | null).filter((box): box is [number, number, number, number] => box !== null);
    return [{ id: event.id, time: event.timeStr || new Date(event.timestamp).toLocaleTimeString('de-DE'), offset, boxes }];
  }).sort((left, right) => left.offset - right.offset);
}

export function activeOverlayEvents(events: OverlayEvent[], seconds: number): OverlayEvent[] {
  if (!Number.isFinite(seconds)) return [];
  return events.filter(event => seconds >= event.offset && seconds < event.offset + MOTION_MARK_SECONDS).slice(-8);
}

export function containedVideoRect(width: number, height: number, videoWidth: number, videoHeight: number) {
  if (![width, height, videoWidth, videoHeight].every(value => Number.isFinite(value) && value > 0)) return null;
  const scale = Math.min(width / videoWidth, height / videoHeight);
  return { left: (width - videoWidth * scale) / 2, top: (height - videoHeight * scale) / 2, width: videoWidth * scale, height: videoHeight * scale };
}
