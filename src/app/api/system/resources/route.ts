const { readResourceReport } = require("../../../../../scripts/resource-monitor");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await readResourceReport(), { headers: { "cache-control": "no-store" } });
}
