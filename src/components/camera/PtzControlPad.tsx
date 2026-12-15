"use client";

import { useEffect, useState } from "react";
import { Bookmark, Plus, Trash2, Check, X } from "lucide-react";
import { useToast } from "@/components/ToastProvider";

type PtzPreset = {
  token: string;
  name: string;
};

type PtzControlPadProps = {
  isOpen: boolean;
  isBusy: boolean;
  cameraId: string;
  onSendCommand: (
    cameraId: string,
    action: "move" | "stop",
    x?: number,
    y?: number,
    zoom?: number
  ) => void;
  onPresetActivated?: () => void;
};

export function PtzControlPad({
  isOpen,
  isBusy,
  cameraId,
  onSendCommand,
  onPresetActivated,
}: PtzControlPadProps) {
  const { toast } = useToast();
  const [presets, setPresets] = useState<PtzPreset[]>([]);
  const [loadingPresets, setLoadingPresets] = useState(false);
  const [activeToken, setActiveToken] = useState<string | null>(null);
  const [addingPreset, setAddingPreset] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [newPresetName, setNewPresetName] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);

  useEffect(() => {
    if (!isOpen || !cameraId) return;
    let cancelled = false;
    setLoadingPresets(true);
    setAddingPreset(false);
    setEditMode(false);

    fetch(`/api/ptz?cameraId=${encodeURIComponent(cameraId)}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && Array.isArray(data?.presets)) {
          setPresets(data.presets);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoadingPresets(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, cameraId]);

  if (!isOpen) return null;

  const handleGotoPreset = async (preset: PtzPreset) => {
    setActiveToken(preset.token);
    try {
      const res = await fetch("/api/ptz", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cameraId,
          action: "goto_preset",
          presetToken: preset.token,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Position konnte nicht angefahren werden.");
      } else {
        toast.success(`Fahre auf „${preset.name}“…`);
        onPresetActivated?.();
      }
    } catch {
      toast.error("Position konnte nicht angefahren werden.");
    } finally {
      window.setTimeout(() => setActiveToken(null), 900);
    }
  };

  const handleSavePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newPresetName.trim();
    if (!trimmed) return;
    setSavingPreset(true);
    try {
      const res = await fetch("/api/ptz", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cameraId,
          action: "set_preset",
          presetName: trimmed,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Position konnte nicht gespeichert werden.");
      } else {
        if (Array.isArray(data?.presets)) setPresets(data.presets);
        setNewPresetName("");
        setAddingPreset(false);
        toast.success(`Position „${trimmed}“ gespeichert.`);
      }
    } catch {
      toast.error("Speichern der Position fehlgeschlagen.");
    } finally {
      setSavingPreset(false);
    }
  };

  const handleDeletePreset = async (preset: PtzPreset) => {
    try {
      const res = await fetch("/api/ptz", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cameraId,
          action: "remove_preset",
          presetToken: preset.token,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.presets)) {
        setPresets(data.presets);
        if (data.presets.length === 0) setEditMode(false);
        toast.info(`Position „${preset.name}“ entfernt.`);
      }
    } catch {
      toast.error("Löschen fehlgeschlagen.");
    }
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="fixed bottom-[max(16px,env(safe-area-inset-bottom))] right-[max(12px,env(safe-area-inset-right))] z-[100000] flex w-52 sm:w-56 flex-col items-center gap-2 rounded-2xl border border-white/15 bg-black/80 p-3 text-white shadow-2xl backdrop-blur-xl"
    >
      <div className="flex w-full items-center justify-between gap-2 px-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-300">
        <span>ONVIF PTZ</span>
        {isBusy || activeToken ? (
          <span className="text-emerald-400 animate-pulse">Bewegt…</span>
        ) : null}
      </div>

      {/* Directional Pad */}
      <div className="grid grid-cols-3 gap-1.5">
        <span />
        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "move", 0, 0.6, 0);
          }}
          onPointerUp={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "stop");
          }}
          onPointerCancel={() => onSendCommand(cameraId, "stop")}
          onPointerLeave={() => {
            if (isBusy) onSendCommand(cameraId, "stop");
          }}
          className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-xl border border-white/15 bg-white/10 text-base font-bold active:bg-emerald-600/80"
          aria-label="Nach oben neigen"
        >
          ▲
        </button>
        <span />
        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "move", -0.6, 0, 0);
          }}
          onPointerUp={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "stop");
          }}
          onPointerCancel={() => onSendCommand(cameraId, "stop")}
          onPointerLeave={() => {
            if (isBusy) onSendCommand(cameraId, "stop");
          }}
          className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-xl border border-white/15 bg-white/10 text-base font-bold active:bg-emerald-600/80"
          aria-label="Nach links schwenken"
        >
          ◀
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "stop");
          }}
          className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-xl border border-white/10 bg-white/5 text-xs font-bold text-slate-300 active:bg-rose-600/70"
          title="Bewegung stoppen"
          aria-label="Bewegung stoppen"
        >
          ■
        </button>
        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "move", 0.6, 0, 0);
          }}
          onPointerUp={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "stop");
          }}
          onPointerCancel={() => onSendCommand(cameraId, "stop")}
          onPointerLeave={() => {
            if (isBusy) onSendCommand(cameraId, "stop");
          }}
          className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-xl border border-white/15 bg-white/10 text-base font-bold active:bg-emerald-600/80"
          aria-label="Nach rechts schwenken"
        >
          ▶
        </button>
        <span />
        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "move", 0, -0.6, 0);
          }}
          onPointerUp={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "stop");
          }}
          onPointerCancel={() => onSendCommand(cameraId, "stop")}
          onPointerLeave={() => {
            if (isBusy) onSendCommand(cameraId, "stop");
          }}
          className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-xl border border-white/15 bg-white/10 text-base font-bold active:bg-emerald-600/80"
          aria-label="Nach unten neigen"
        >
          ▼
        </button>
        <span />
      </div>

      {/* Zoom Controls */}
      <div className="grid w-full grid-cols-2 gap-1.5 border-t border-white/10 pt-2">
        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "move", 0, 0, -0.5);
          }}
          onPointerUp={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "stop");
          }}
          onPointerCancel={() => onSendCommand(cameraId, "stop")}
          onPointerLeave={() => {
            if (isBusy) onSendCommand(cameraId, "stop");
          }}
          className="flex h-8 touch-manipulation items-center justify-center rounded-lg border border-white/15 bg-white/10 text-xs font-bold active:bg-emerald-600/80"
          aria-label="Herauszoomen"
        >
          − Zoom
        </button>
        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "move", 0, 0, 0.5);
          }}
          onPointerUp={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSendCommand(cameraId, "stop");
          }}
          onPointerCancel={() => onSendCommand(cameraId, "stop")}
          onPointerLeave={() => {
            if (isBusy) onSendCommand(cameraId, "stop");
          }}
          className="flex h-8 touch-manipulation items-center justify-center rounded-lg border border-white/15 bg-white/10 text-xs font-bold active:bg-emerald-600/80"
          aria-label="Hineinzoomen"
        >
          + Zoom
        </button>
      </div>

      {/* Saved Presets Section */}
      <div className="w-full border-t border-white/10 pt-2 space-y-1.5">
        <div className="flex items-center justify-between text-[10px] font-semibold text-slate-300">
          <span className="inline-flex items-center gap-1 uppercase tracking-wider">
            <Bookmark className="h-3 w-3 text-amber-400" />
            <span>Positionen</span>
          </span>
          <div className="flex items-center gap-1">
            {presets.length > 0 && (
              <button
                type="button"
                onClick={() => setEditMode((v) => !v)}
                className={`rounded px-1.5 py-0.5 text-[10px] transition ${
                  editMode ? "bg-rose-500/30 text-rose-200" : "text-slate-400 hover:text-white"
                }`}
                title="Positionen löschen"
              >
                {editMode ? "Fertig" : "Bearb."}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setAddingPreset((v) => !v);
                setEditMode(false);
              }}
              className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 border border-amber-400/35 px-1.5 py-0.5 text-[10px] font-bold text-amber-200 hover:bg-amber-500/30 transition"
              title="Aktuelle Kameraposition speichern"
            >
              <Plus className="h-2.5 w-2.5" />
              <span>Neu</span>
            </button>
          </div>
        </div>

        {addingPreset && (
          <form onSubmit={handleSavePreset} className="flex items-center gap-1">
            <input
              type="text"
              value={newPresetName}
              onChange={(e) => setNewPresetName(e.target.value)}
              placeholder="z.B. Einfahrt"
              maxLength={24}
              autoFocus
              className="min-w-0 flex-1 rounded-lg border border-white/20 bg-slate-900/90 px-2 py-1 text-xs text-white placeholder-slate-500 focus:border-amber-400 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!newPresetName.trim() || savingPreset}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-40"
              title="Speichern"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setAddingPreset(false)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/10 text-slate-300 hover:bg-white/20"
              title="Abbrechen"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        )}

        {presets.length > 0 ? (
          <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto pr-0.5">
            {presets.map((preset) => (
              <div key={preset.token} className="inline-flex items-center">
                <button
                  type="button"
                  onClick={() => (editMode ? void handleDeletePreset(preset) : void handleGotoPreset(preset))}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition active:scale-95 ${
                    editMode
                      ? "border-rose-500/40 bg-rose-950/60 text-rose-200 hover:bg-rose-900/70"
                      : activeToken === preset.token
                      ? "border-emerald-400 bg-emerald-600/80 text-white"
                      : "border-white/15 bg-white/10 text-slate-100 hover:bg-white/20"
                  }`}
                  title={editMode ? `„${preset.name}“ löschen` : `Position „${preset.name}“ anfahren`}
                >
                  <span className="truncate max-w-[110px]">{preset.name}</span>
                  {editMode && <Trash2 className="h-3 w-3 text-rose-300 shrink-0" />}
                </button>
              </div>
            ))}
          </div>
        ) : !addingPreset ? (
          <p className="text-[10px] text-slate-400 leading-tight">
            {loadingPresets
              ? "Lade Positionen…"
              : "Kamera ausrichten und „+ Neu“ tippen, um Schnellwahl-Positionen zu speichern."}
          </p>
        ) : null}
      </div>
    </div>
  );
}
