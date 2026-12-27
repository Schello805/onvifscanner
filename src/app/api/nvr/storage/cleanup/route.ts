import { NextResponse } from "next/server";
import { getLastRetentionStatus } from "@/lib/nvr/storage";
import { prisma } from "@/lib/db";
import fs from "node:fs/promises";
import path from "node:path";
const { createCleanupPreview } = require("../../../../../../scripts/storage-cleanup-preview");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Job = { running: boolean; processed: number; count: number; message?: string; warning?: boolean };
const state = globalThis as typeof globalThis & { manualStorageCleanup?: Job };

export async function GET() {
  try {
    const status = await getLastRetentionStatus();
    return NextResponse.json({
      ok: true,
      status,
      job: state.manualStorageCleanup,
    });
  } catch (error: any) {
    console.error("GET /api/nvr/storage/cleanup error:", error);
    return NextResponse.json(
      { error: error?.message || "Fehler beim Abrufen des Bereinigungs-Status." },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const targetId = body?.targetId ? String(body.targetId) : undefined;

    const cleanup = createCleanupPreview({ prisma });
    if (body.action === "preview") return NextResponse.json({ ok: true, preview: await cleanup.preview(targetId) });
    if (body.action !== "execute") return NextResponse.json({ error: "Zuerst Bereinigungsvorschau erstellen und bestätigen." }, { status: 400 });
    if (state.manualStorageCleanup?.running) return NextResponse.json({ error: "Bereinigung läuft bereits." }, { status: 409 });
    const job: Job = { running: true, processed: 0, count: 0 };
    state.manualStorageCleanup = job;
    try {
      const run = await cleanup.prepare(String(body.token || ""));
      void finishCleanup(job, run).catch(error => {
        job.warning = true;
        job.message = error.message || "Bereinigung fehlgeschlagen.";
      }).finally(() => { job.running = false; });
    } catch (error) {
      state.manualStorageCleanup = undefined;
      throw error;
    }
    return NextResponse.json({ ok: true, job }, { status: 202 });
  } catch (error: any) {
    console.error("POST /api/nvr/storage/cleanup error:", error);
    return NextResponse.json({ error: error?.message || "Fehler bei der Speicherbereinigung." }, { status: 500 });
  }
}

type CleanupResult = { name: string; deletedFiles: number; freedBytes: number; error?: string };
async function finishCleanup(job: Job, run: (progress: (processed: number, count: number) => void) => Promise<CleanupResult[]>) {
    const results = await run((processed, count) => Object.assign(job, { processed, count }));
    const status = { lastRun: new Date().toISOString(), totalDeletedFiles: results.reduce((sum: number, item: { deletedFiles: number }) => sum + item.deletedFiles, 0), totalFreedBytes: results.reduce((sum: number, item: { freedBytes: number }) => sum + item.freedBytes, 0), results };
    const filename = path.resolve('data/retention_status.json');
    const temporary = filename + '.' + process.pid + '.tmp';
    let warning;
    try {
      await fs.writeFile(temporary, JSON.stringify(status), { mode: 0o600 });
      await fs.rename(temporary, filename);
    } catch { warning = 'Bereinigung ausgeführt, aber das lokale Statusprotokoll konnte nicht gespeichert werden.'; }
    const issues = results.filter(item => item.error).map(item => item.name + ": " + item.error);
    if (warning) issues.push(warning);
    if (status.totalDeletedFiles && !status.totalFreedBytes) issues.push("Kein messbarer Platzgewinn. Snapshots und Pool prüfen.");
    job.warning = issues.length > 0;
    job.message = `Letzte manuelle Bereinigung · ${status.totalDeletedFiles} Clips gelöscht · ${(status.totalFreedBytes / 1024 ** 3).toFixed(2)} GB freigegeben. ${issues.join(" ")}`;
}
