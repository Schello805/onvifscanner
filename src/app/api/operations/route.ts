import { readOperationalState, getLoadState } from "@/lib/operations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const state = await readOperationalState();
  return Response.json({ ...state, load: state.load || getLoadState() }, { headers: { "cache-control": "no-store" } });
}
