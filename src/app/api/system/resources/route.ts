const { sampleResources } = require("../../../../../scripts/resource-usage");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await sampleResources(), { headers: { "cache-control": "no-store" } });
}
