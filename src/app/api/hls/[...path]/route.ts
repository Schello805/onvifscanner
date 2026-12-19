import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MEDIA_MTX_HLS = process.env.MEDIAMTX_HLS_URL ?? "http://127.0.0.1:8888";

type RouteContext = { params: { path: string[] } };

async function proxy(request: Request, context: RouteContext) {
  const requestUrl = new URL(request.url);
  const suffix = requestUrl.pathname.endsWith("/") ? "/" : "";
  const upstreamUrl = `${MEDIA_MTX_HLS}/${context.params.path
    .map(encodeURIComponent)
    .join("/")}${suffix}${requestUrl.search}`;

  const headers = new Headers();
  for (const name of ["accept", "range", "if-none-match", "if-modified-since"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  try {
    const response = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      cache: "no-store",
      redirect: "manual",
      signal: request.signal,
    });

    const responseHeaders = new Headers();
    for (const name of [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
      "etag",
    ]) {
      const value = response.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }

    const isPlaylist = requestUrl.pathname.endsWith(".m3u8");
    responseHeaders.set(
      "cache-control",
      isPlaylist ? "no-store, no-cache, must-revalidate" : "private, max-age=15"
    );

    return new NextResponse(response.body, {
      status: response.status,
      headers: responseHeaders,
    });
  } catch (error) {
    if (request.signal.aborted) {
      return new NextResponse(null, { status: 499 });
    }
    return NextResponse.json(
      {
        error: `LL-HLS-Streaming-Dienst nicht erreichbar: ${
          error instanceof Error ? error.message : "unbekannter Fehler"
        }`,
      },
      { status: 502 }
    );
  }
}

export const GET = proxy;
export const HEAD = proxy;
