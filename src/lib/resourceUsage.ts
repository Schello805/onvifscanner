export type ResourceGroup = { id: string; label: string; cpuPercent: number | null; ramBytes: number; ramPercent: number; processes: number; measuring: boolean };
export type ResourceSnapshot = { available: boolean; sampledAt: string; mode: "separate" | "combined" | "unknown"; groups: ResourceGroup[]; notes: string[] };
