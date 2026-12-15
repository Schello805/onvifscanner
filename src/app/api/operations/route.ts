import { readOperationalState, getLoadState } from "@/lib/operations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  return Response.json({ ...await readOperationalState(), load: getLoadState() }, { headers: { "cache-control": "no-store" } });
}
