const { sampleLoad, getLoadState } = require("../../../../scripts/load-governor");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const cold = !getLoadState().sampledAt;
  let sample = await sampleLoad();
  if (cold) {
    await new Promise(resolve => setTimeout(resolve, 1050));
    sample = await sampleLoad();
  }
  const { cpuPercent, ramPercent } = sample;
  return Response.json({ cpuPercent, ramPercent }, { headers: { "cache-control": "no-store" } });
}
