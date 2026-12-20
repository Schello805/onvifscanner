import { NextResponse } from "next/server";
import { buildManualPermissionCommand, fixPathPermissions, testStoragePath } from "@/lib/nvr/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { path } = body;

    if (!path || typeof path !== "string") {
      return NextResponse.json({ ok: false, error: "Pfad ist erforderlich." }, { status: 400 });
    }

    const cleanPath = path.trim();
    const fixResult = await fixPathPermissions(cleanPath);
    if (!fixResult.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: fixResult.error || fixResult.message,
          message: fixResult.message,
          manualCommand: fixResult.manualCommand,
          serviceUser: fixResult.serviceUser,
        },
        { status: 400 }
      );
    }

    // Verify by testing write immediately
    const testResult = await testStoragePath(cleanPath, false);
    const fallback = !testResult.writable ? buildManualPermissionCommand(cleanPath) : null;

    return NextResponse.json({
      ok: testResult.writable,
      message: testResult.writable
        ? "Berechtigungen erfolgreich korrigiert. Der Ordner ist nun beschreibbar."
        : "Berechtigungen wurden angewendet, Schreibtest meldet aber weiterhin Fehler. Bitte im LXC-Terminal ausführen:",
      manualCommand: fallback?.manualCommand,
      serviceUser: fallback?.serviceUser,
      stats: testResult,
    });
  } catch (error: any) {
    console.error("API Error POST /api/nvr/storage/fix-permission", error);
    return NextResponse.json(
      { ok: false, error: error?.message || "Fehler beim Anpassen der Berechtigungen." },
      { status: 500 }
    );
  }
}
