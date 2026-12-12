const storage = require("../../../scripts/storage-io");

export type StorageFile = { fullPath: string; name: string; cameraId: string; size: number; mtimeMs: number };
export const runStorageIO: <T = any>(operation: string, args?: Record<string, unknown>) => Promise<T> = storage.runStorageIO;
export const openStorageReadStream: (filename: string, options?: { start?: number; end?: number; signal?: AbortSignal }) => Promise<import("stream").Readable> = storage.openStorageReadStream;
