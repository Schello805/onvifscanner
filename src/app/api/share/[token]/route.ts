import { NextResponse } from "next/server";
import { Readable } from "stream";
import { runStorageIO, openStorageReadStream } from "@/lib/nvr/storageIO";
import { getValidShareLink } from "@/lib/shareLinks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: { token: string } }
) {
  try {
    const token = params.token;
    const link = await getValidShareLink(token);

    if (!link) {
      return new NextResponse("Dieser Teilen-Link ist ungültig oder abgelaufen.", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const filePath = link.filePath;
    const stat = await runStorageIO("stat", { path: filePath });
    const fileSize = stat.size;
    const range = req.headers.get("range");

    if (range) {
      const parts = range.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      const chunksize = end - start + 1;
      const fileStream = await openStorageReadStream(filePath, { start, end, signal: req.signal });

      return new Response(Readable.toWeb(fileStream) as ReadableStream<Uint8Array>, {
        status: 206,
        headers: {
          "Content-Range": `bytes ${start}-${end}/${fileSize}`,
          "Accept-Ranges": "bytes",
          "Content-Length": String(chunksize),
          "Content-Type": "video/mp4",
          "Cache-Control": "public, max-age=3600",
        },
      });
    }

    const fileStream = await openStorageReadStream(filePath, { signal: req.signal });
    return new Response(Readable.toWeb(fileStream) as ReadableStream<Uint8Array>, {
      status: 200,
      headers: {
        "Content-Length": String(fileSize),
        "Content-Type": "video/mp4",
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600",
      },
    });
  } catch (err: any) {
    return new NextResponse("Fehler beim Laden des Videos", { status: 500 });
  }
}
