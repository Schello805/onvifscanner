import type { WallCamera } from '@/lib/cameraWall';
import type { CameraEditDraft } from './CameraEditModal';
import { normalizeRecordingMode, recordingModeUsesSchedule } from '@/lib/recordingPolicy';

export function createCameraEditDraft(camera: WallCamera): CameraEditDraft {
  const recordMode = normalizeRecordingMode(camera);
  return {
    name: camera.name,
    snapshotUris: camera.snapshotUris.join("\n"),
    streamUris: camera.streamUris.join("\n"),
    username: camera.credentials?.username ?? "",
    password: camera.credentials?.password ?? "",
    group: camera.group ?? "",
    overlayPosition: camera.overlayPosition ?? "top-left",
    recordEnabled: Boolean(camera.recordEnabled),
    recordMode,
    recordSegmentMinutes: camera.recordSegmentMinutes || 15,
    motionPreRollSeconds: camera.motionPreRollSeconds ?? 10,
    motionPostRollSeconds: camera.motionPostRollSeconds ?? 30,
    alarmCooldownSeconds: camera.alarmCooldownSeconds ?? 30,
    motionMinAreaPercent: camera.motionMinAreaPercent ?? null,
    motionSensitivity: camera.motionSensitivity ?? 80,
    motionIgnoreRegions: camera.motionIgnoreRegions ?? [],
    objectDetectionEnabled: Boolean(camera.objectDetectionEnabled),
    objectDetectionClasses: camera.objectDetectionClasses ?? ["person", "vehicle", "animal"],
    objectMinConfidence: camera.objectMinConfidence ?? 55,
    licensePlateRecognitionEnabled: Boolean(camera.licensePlateRecognitionEnabled),
    motionScheduleEnabled: recordingModeUsesSchedule(recordMode),
    motionScheduleStart: camera.motionScheduleStart ?? "22:00",
    motionScheduleEnd: camera.motionScheduleEnd ?? "06:00",
    motionScheduleDays: camera.motionScheduleDays ?? [0, 1, 2, 3, 4, 5, 6],
    motionScheduleSensitivity: camera.motionScheduleSensitivity ?? 90,
    notificationsEnabled: Boolean(camera.notificationsEnabled),
    storageTargetId: camera.storageTargetId || "",
  };
}
