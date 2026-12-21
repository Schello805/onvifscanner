import pkg from "../../../../package.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(
    {
      ok: true,
      name: pkg.name,
      version: pkg.version,
      buildId: process.env.ONVIF_BUILD_ID || null,
      uptimeSeconds: Math.round(process.uptime()),
      time: new Date().toISOString()
    },
    {
      status: 200,
      headers: { "cache-control": "no-store" }
    }
  );
}

export async function HEAD() {
  return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
}
