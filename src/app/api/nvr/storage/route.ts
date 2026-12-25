import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  ensureDefaultStorageTarget,
  getStorageStats,
  testStoragePath,
} from "@/lib/nvr/storage";
import { effectiveRecordingMode } from "@/lib/recordingPolicy";
import path from "path";
import { readOperationalState } from "@/lib/operations";
const { readStorageTelemetry, readStorageAlerts, saveStorageAlert } = require("../../../../../scripts/storage-observer");
const { storageReserveApplies } = require("../../../../../scripts/storage-reserve-policy");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await ensureDefaultStorageTarget();
    const [operations, telemetry, alerts, settings] = await Promise.all([readOperationalState(), readStorageTelemetry(), readStorageAlerts(), prisma.settings.findUnique({ where: { id: "default" }, select: { ntfyTopic: true, autoCleanup: true } })]);
    const writing = (id: string) => {
      const camera = operations.cameras[id];
      return Boolean(camera && Date.now() - Date.parse(camera.checkedAt) >= 0 && Date.now() - Date.parse(camera.checkedAt) < 60000 && camera.recording === "writing");
    };

    const targets = await prisma.storageTarget.findMany({
      include: {
        cameras: {
          select: {
            id: true,
            name: true,
            ip: true,
            recordMode: true,
            recordEnabled: true,
          },
          orderBy: { name: "asc" },
        },
      },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    });

    const defaultCameras = await prisma.camera.findMany({
      where: { storageTargetId: null },
      select: {
        id: true,
        name: true,
        ip: true,
        recordMode: true,
        recordEnabled: true,
      },
      orderBy: { name: "asc" },
    });

    const targetsWithStats = await Promise.all(
      targets.map(async (t) => {
        const stats = await getStorageStats(t.path, Boolean(request && new URL(request.url).searchParams.get("summary") === "1"));
        const assignedCameras = t.cameras.map((c) => ({
          id: c.id,
          name: c.name,
          ip: c.ip,
          recordMode: c.recordMode,
          isRecording: writing(c.id),
          recordingEnabled: effectiveRecordingMode(c) !== "off",
        }));
        const unassignedDefaultCameras = t.isDefault
          ? defaultCameras.map((c) => ({
              id: c.id,
              name: c.name,
              ip: c.ip,
              recordMode: c.recordMode,
              isRecording: writing(c.id),
              recordingEnabled: effectiveRecordingMode(c) !== "off",
            }))
          : [];

        return {
          id: t.id,
          name: t.name,
          path: t.path,
          isDefault: t.isDefault,
          enabled: t.enabled,
          maxDays: t.maxDays,
          minFreeSpaceGb: t.minFreeSpaceGb,
          reserveApplies: storageReserveApplies(t, stats.archiveKnown ? stats.recordingsCount > 0 : undefined),
          assignedCamerasCount: assignedCameras.length,
          assignedCameras,
          defaultCamerasCount: unassignedDefaultCameras.length,
          defaultCameras: unassignedDefaultCameras,
          totalEffectiveCamerasCount: assignedCameras.length + unassignedDefaultCameras.length,
          createdAt: t.createdAt.toISOString(),
          stats,
          telemetry: telemetry.targets?.[t.id] || null,
          alertsEnabled: alerts[t.id] === true,
        };
      })
    );

    return NextResponse.json({ targets: targetsWithStats, ntfyConfigured: Boolean(settings?.ntfyTopic), autoCleanupEnabled: settings?.autoCleanup !== false, checkedAt: new Date().toISOString() });
  } catch (error: any) {
    console.error("GET /api/nvr/storage error:", error);
    return NextResponse.json({ error: error?.message || "Fehler beim Laden der Speicherziele." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const rawName = String(body.name || "").trim();
    const rawPath = String(body.path || "").trim();
    const autoCreate = Boolean(body.autoCreate);
    const isDefault = Boolean(body.isDefault);
    const maxDays = Math.max(0, Number(body.maxDays) || 14);
    const minFreeSpaceGb = Math.max(0, Number(body.minFreeSpaceGb ?? 50));

    if (!rawPath) {
      return NextResponse.json({ error: "Speicherpfad darf nicht leer sein." }, { status: 400 });
    }

    const resolvedPath = path.resolve(rawPath);
    const name = rawName || path.basename(resolvedPath) || "Speichermedium";

    // Check if already exists in DB
    const existing = await prisma.storageTarget.findFirst({
      where: { path: resolvedPath },
    });
    if (existing) {
      return NextResponse.json({ error: `Dieser Pfad ist bereits als Speicherziel hinterlegt: "${existing.name}".` }, { status: 409 });
    }

    // Validate path & write permission
    const test = await testStoragePath(resolvedPath, autoCreate);
    if (!test.ok) {
      return NextResponse.json({
        error: test.error || "Speicherpfad konnte nicht validiert werden.",
        details: test,
      }, { status: 400 });
    }

    // If setting as default, unset others
    if (isDefault) {
      await prisma.storageTarget.updateMany({
        where: { isDefault: true },
        data: { isDefault: false },
      });
    }

    const newTarget = await prisma.storageTarget.create({
      data: {
        name,
        path: resolvedPath,
        isDefault,
        enabled: true,
        maxDays,
        minFreeSpaceGb,
      },
    });

    const stats = await getStorageStats(newTarget.path);

    return NextResponse.json({
      target: {
        ...newTarget,
        assignedCamerasCount: 0,
        createdAt: newTarget.createdAt.toISOString(),
        stats,
      },
      message: "Speichermedium erfolgreich angebunden.",
    });
  } catch (error: any) {
    console.error("POST /api/nvr/storage error:", error);
    return NextResponse.json({ error: error?.message || "Fehler beim Anbinden des Speichermediums." }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await req.json();
    const id = String(body.id || "").trim();
    if (!id) return NextResponse.json({ error: "Speicher-ID fehlt." }, { status: 400 });

    const target = await prisma.storageTarget.findUnique({ where: { id } });
    if (!target) return NextResponse.json({ error: "Speicherziel nicht gefunden." }, { status: 404 });
    if (body.alertsEnabled !== undefined) {
      if (typeof body.alertsEnabled !== "boolean") return NextResponse.json({ error: "alertsEnabled muss ein Wahrheitswert sein." }, { status: 400 });
      await saveStorageAlert(id, Boolean(body.alertsEnabled));
      return NextResponse.json({ ok: true });
    }

    const updateData: Record<string, any> = {};

    if (body.name !== undefined) updateData.name = String(body.name).trim();
    if (body.path !== undefined) {
      const rawPath = String(body.path).trim();
      if (!rawPath) {
        return NextResponse.json({ error: "Speicherpfad darf nicht leer sein." }, { status: 400 });
      }
      const resolvedPath = path.resolve(rawPath);
      const duplicate = await prisma.storageTarget.findFirst({
        where: { path: resolvedPath, id: { not: id } },
      });
      if (duplicate) {
        return NextResponse.json(
          { error: `Dieser Pfad wird bereits von "${duplicate.name}" verwendet.` },
          { status: 409 }
        );
      }
      const autoCreate = body.autoCreate !== false;
      const needsTest = resolvedPath !== target.path || (!target.enabled && body.enabled === true) || (!target.isDefault && body.isDefault === true);
      const test = needsTest ? await testStoragePath(resolvedPath, autoCreate) : { ok: true, error: undefined };
      if (!test.ok) {
        return NextResponse.json(
          {
            error: test.error || "Speicherpfad konnte nicht validiert werden.",
            details: test,
          },
          { status: 400 }
        );
      }
      updateData.path = resolvedPath;
    }
    if (body.maxDays !== undefined) updateData.maxDays = Math.max(0, Number(body.maxDays));
    if (body.minFreeSpaceGb !== undefined) updateData.minFreeSpaceGb = Math.max(0, Number(body.minFreeSpaceGb));
    if (body.enabled !== undefined) updateData.enabled = Boolean(body.enabled);

    if (body.isDefault === true) {
      await prisma.storageTarget.updateMany({
        where: { isDefault: true },
        data: { isDefault: false },
      });
      updateData.isDefault = true;
    }

    const updated = await prisma.storageTarget.update({
      where: { id },
      data: updateData,
    });

    const stats = await getStorageStats(updated.path);

    return NextResponse.json({
      target: {
        ...updated,
        stats,
      },
      message: "Speicher-Einstellungen erfolgreich aktualisiert.",
    });
  } catch (error: any) {
    console.error("PATCH /api/nvr/storage error:", error);
    return NextResponse.json({ error: error?.message || "Fehler beim Aktualisieren." }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "Speicher-ID fehlt." }, { status: 400 });

    const target = await prisma.storageTarget.findUnique({
      where: { id },
      include: { _count: { select: { cameras: true } } },
    });
    if (!target) return NextResponse.json({ error: "Speicherziel nicht gefunden." }, { status: 404 });

    if (target.isDefault) {
      // Find another target to make default
      const another = await prisma.storageTarget.findFirst({
        where: { id: { not: id } },
      });
      if (!another) {
        return NextResponse.json({ error: "Das einzige vorhandene Speicherziel kann nicht gelöscht werden." }, { status: 400 });
      }
      await prisma.storageTarget.update({
        where: { id: another.id },
        data: { isDefault: true },
      });
    }

    // Reassign cameras to null (fallback to default)
    await prisma.camera.updateMany({
      where: { storageTargetId: id },
      data: { storageTargetId: null },
    });

    await prisma.storageTarget.delete({ where: { id } });

    return NextResponse.json({ ok: true, message: "Speicherziel entfernt." });
  } catch (error: any) {
    console.error("DELETE /api/nvr/storage error:", error);
    return NextResponse.json({ error: error?.message || "Fehler beim Löschen." }, { status: 500 });
  }
}
