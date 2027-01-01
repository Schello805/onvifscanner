const operations = require("../../scripts/operational-state");
const load = require("../../scripts/load-governor");

export type CameraOperation = {
  clockOffsetMs?: number;
  id: string;
  cameraName: string;
  checkedAt: string;
  live: "streaming" | "ready" | "offline" | "unknown";
  recording: "writing" | "starting" | "idle" | "paused" | "off" | "stalled" | "gap" | "unreadable" | "storage_offline" | "unknown";
  storage: "online" | "offline" | "unknown";
  lastFinishedClip: string | null;
  lastVerifiedClip: string | null;
  detail: string;
};
export type MotionDecision = { id: string; cameraId: string; cameraName: string; timestamp: string; outcome: string; reason: string; detail: string; imageUrl?: string; changedArea?: number; requiredArea?: number; meanDifference?: number; requiredMean?: number; maskedPercent?: number; confirmations?: number; requiredConfirmations?: number };
export type RecordingIncident = { id: string; cameraId: string; cameraName: string; timestamp: string; code: string; message: string; recovered: boolean };
export type OperationsSnapshot = { checkedAt: string | null; cameras: Record<string, CameraOperation>; incidents: RecordingIncident[]; decisions: MotionDecision[]; load?: ReturnType<typeof getLoadState> };
export const readOperationalState: () => Promise<OperationsSnapshot> = operations.readOperationalState;
export const getLoadState: () => { level: string; cpuPercent: number; ramPercent: number; sampledAt: number; analysisFactor: number; optionalWork: boolean } = load.getLoadState;
