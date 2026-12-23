import { NextResponse } from "next/server";
import { getLastRetentionStatus } from "@/lib/nvr/storage";
import { prisma } from "@/lib/db";
import fs from "node:fs/promises";
import path from "node:path";
const { createCleanupPreview } = require("../../../../../../scripts/storage-cleanup-preview");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const status = await getLastRetentionStatus();
    return NextResponse.json({
      ok: true,
      status,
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
    const results = await cleanup.execute(String(body.token || ""));
    const status = { lastRun: new Date().toISOString(), totalDeletedFiles: results.reduce((sum: number, item: { deletedFiles: number }) => sum + item.deletedFiles, 0), totalFreedBytes: results.reduce((sum: number, item: { freedBytes: number }) => sum + item.freedBytes, 0), results };
    const filename = path.resolve('data/retention_status.json');
    const temporary = filename + '.' + process.pid + '.tmp';
    let warning;
    try {
      await fs.writeFile(temporary, JSON.stringify(status), { mode: 0o600 });
      await fs.rename(temporary, filename);
    } catch { warning = 'Bereinigung ausgeführt, aber das lokale Statusprotokoll konnte nicht gespeichert werden.'; }
    return NextResponse.json({
      ok: true,
      results,
      status,
      warning,
      message: "Speicherbereinigung erfolgreich durchgeführt.",
    });
  } catch (error: any) {
    console.error("POST /api/nvr/storage/cleanup error:", error);
    return NextResponse.json(
      { error: error?.message || "Fehler bei der Speicherbereinigung." },
      { status: 500 }
    );
  }
}
