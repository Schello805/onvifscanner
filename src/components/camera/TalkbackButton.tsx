"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, MicOff } from "lucide-react";
import { useToast } from "@/components/ToastProvider";

type TalkbackButtonProps = {
  cameraId: string;
  cameraName: string;
};

function downsampleTo8kHzInt16(input: Float32Array, inputRate: number): Int16Array {
  const targetRate = 8000;
  if (inputRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const newLength = Math.floor(input.length / ratio);
  const result = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.min(input.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i += 1) {
      accum += input[i];
      count += 1;
    }
    const avg = count > 0 ? accum / count : input[offsetBuffer] || 0;
    const clamped = Math.max(-1, Math.min(1, avg));
    result[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult += 1;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function int16ToBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return window.btoa(binary);
}

export function TalkbackButton({ cameraId, cameraName }: TalkbackButtonProps) {
  const { toast } = useToast();
  const [talking, setTalking] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const activeRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sendingRef = useRef(false);
  const pendingSamplesRef = useRef<number[]>([]);

  const stopTalkback = useCallback(
    (notifyBackend = true) => {
      const wasActive = activeRef.current;
      activeRef.current = false;
      setTalking(false);
      setConnecting(false);
      pendingSamplesRef.current = [];

      if (processorRef.current) {
        try {
          processorRef.current.onaudioprocess = null;
          processorRef.current.disconnect();
        } catch {}
        processorRef.current = null;
      }
      if (audioCtxRef.current) {
        try {
          void audioCtxRef.current.close();
        } catch {}
        audioCtxRef.current = null;
      }
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          try {
            track.stop();
          } catch {}
        }
        streamRef.current = null;
      }

      if (notifyBackend && wasActive) {
        void fetch("/api/talkback", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ cameraId, action: "stop" }),
          keepalive: true,
        }).catch(() => undefined);
      }
    },
    [cameraId]
  );

  useEffect(() => {
    return () => {
      stopTalkback(true);
    };
  }, [stopTalkback]);

  const flushAudioQueue = useCallback(async () => {
    if (sendingRef.current || !activeRef.current) return;
    if (pendingSamplesRef.current.length < 800) return; // wait for >= 100ms @ 8kHz

    const chunk = Int16Array.from(pendingSamplesRef.current.splice(0, 3200));
    sendingRef.current = true;
    try {
      const res = await fetch("/api/talkback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cameraId,
          action: "audio",
          pcmBase64: int16ToBase64(chunk),
        }),
      });
      if (!res.ok && activeRef.current) {
        const data = await res.json().catch(() => null);
        toast.error(data?.error || "Gegensprech-Verbindung beendet.");
        stopTalkback(false);
      }
    } catch {
      if (activeRef.current) {
        toast.error("Audio-Übertragung zur Kamera unterbrochen.");
        stopTalkback(false);
      }
    } finally {
      sendingRef.current = false;
    }
  }, [cameraId, stopTalkback, toast]);

  const toggleTalkback = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    if (talking || connecting) {
      stopTalkback(true);
      toast.info("Gegensprechen beendet.");
      return;
    }

    if (typeof window !== "undefined" && (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)) {
      toast.warning(
        "Mikrofonzugriff wird vom Browser nur über HTTPS (oder localhost) erlaubt. Bitte die Seite per HTTPS aufrufen."
      );
      return;
    }

    setConnecting(true);
    activeRef.current = true;

    try {
      // 1. Verify camera supports ONVIF audio backchannel first before keeping mic open
      const startRes = await fetch("/api/talkback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cameraId, action: "start" }),
      });
      const startData = await startRes.json().catch(() => null);
      if (!startRes.ok) {
        activeRef.current = false;
        setConnecting(false);
        toast.error(
          startData?.error || `2-Wege-Audio wird von „${cameraName}“ nicht unterstützt.`
        );
        return;
      }

      // 2. Request browser microphone with hardware echo cancellation
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });

      if (!activeRef.current) {
        for (const t of mediaStream.getTracks()) t.stop();
        return;
      }

      streamRef.current = mediaStream;
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;

      const source = ctx.createMediaStreamSource(mediaStream);
      const processor = ctx.createScriptProcessor(2048, 1, 1);
      processorRef.current = processor;

      processor.onaudioprocess = (ev) => {
        if (!activeRef.current) return;
        const input = ev.inputBuffer.getChannelData(0);
        const pcm8k = downsampleTo8kHzInt16(input, ctx.sampleRate);
        for (let i = 0; i < pcm8k.length; i += 1) {
          pendingSamplesRef.current.push(pcm8k[i]);
        }
        // Cap queue to 1s max latency
        if (pendingSamplesRef.current.length > 8000) {
          pendingSamplesRef.current.splice(0, pendingSamplesRef.current.length - 8000);
        }
        void flushAudioQueue();
      };

      // Route through muted GainNode so mic doesn't play out of user's own phone speaker
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      setConnecting(false);
      setTalking(true);
      toast.success(`Gegensprechen über „${cameraName}“ aktiv – erneut tippen zum Beenden.`);
    } catch (err) {
      stopTalkback(true);
      const msg =
        err instanceof DOMException && err.name === "NotAllowedError"
          ? "Mikrofon-Berechtigung wurde im Browser verweigert."
          : err instanceof Error
          ? err.message
          : "Mikrofon konnte nicht geöffnet werden.";
      toast.error(msg);
    }
  };

  return (
    <button
      type="button"
      onClick={(e) => void toggleTalkback(e)}
      disabled={connecting}
      className={`flex h-11 min-w-11 touch-manipulation items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-white shadow-lg backdrop-blur-md transition-colors disabled:opacity-60 ${
        talking
          ? "bg-rose-600/95 ring-2 ring-rose-300/70 animate-pulse"
          : "bg-black/65 active:bg-black/90 hover:bg-black/80"
      }`}
      title={
        talking
          ? "Gegensprechen beenden"
          : "2-Wege-Audio / Gegensprechen über Kameralautsprecher starten"
      }
      aria-label={talking ? "Gegensprechen beenden" : "Gegensprechen starten"}
    >
      {talking ? <Mic className="h-4 w-4 text-white" /> : <MicOff className="h-4 w-4 text-slate-200" />}
      <span className="hidden sm:inline">
        {connecting ? "Verbinde…" : talking ? "Spricht" : "Sprechen"}
      </span>
    </button>
  );
}
