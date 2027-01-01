"use client";

import { useEffect, useState } from "react";
import type { OperationsSnapshot } from "@/lib/operations";

export function useOperationsSnapshot(onSnapshot?: (snapshot: OperationsSnapshot) => void) {
  const [snapshot, setSnapshot] = useState<(OperationsSnapshot & { clockOffsetMs?: number }) | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let disposed = false;
    let pending = false;
    let controller: AbortController | null = null;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      controller = new AbortController();
      const timer = window.setTimeout(() => controller?.abort(), 5000);
      try {
        const response = await fetch("/api/operations", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Status unavailable");
        const data = await response.json() as OperationsSnapshot & { serverTime?: number; clockOffsetMs?: number };
        if (typeof data.serverTime === "number") {
          const offset = data.serverTime - Date.now();
          data.clockOffsetMs = offset;
          for (const camera of Object.values(data.cameras)) camera.clockOffsetMs = offset;
        }
        if (!disposed) { setSnapshot(data); onSnapshot?.(data); setUnavailable(false); }
      } catch {
        if (!disposed) {
          setUnavailable(true);
          onSnapshot?.({ checkedAt: null, cameras: {}, incidents: [], decisions: [] });
          setSnapshot(previous => previous ? { ...previous, checkedAt: null, cameras: Object.fromEntries(Object.entries(previous.cameras).map(([id, camera]) => [id, { ...camera, checkedAt: "1970-01-01T00:00:00Z" }])) } : null);
        }
      } finally { window.clearTimeout(timer); pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => { disposed = true; controller?.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [onSnapshot]);
  return { snapshot, unavailable };
}
