import { promises as fs } from "fs";
import path from "path";
const { readResourceReport } = require("../../../../../scripts/resource-monitor");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const directory = path.resolve(process.env.PLAYBACK_CACHE_DIR || "data/playback-cache");
  const read = (kind: string) => fs.readFile(path.join(directory, kind + ".json"), "utf8").then(raw => JSON.parse(raw)).catch(() => null);
  const [report, playlist, segment] = await Promise.all([readResourceReport(), read("playlist"), read("segment")]);
  return Response.json({ ...report, playlist, segment }, { headers: { "cache-control": "no-store" } });
}
