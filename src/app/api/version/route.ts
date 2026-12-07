import { NextResponse } from "next/server";
import dns from "dns";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import pkg from "../../../../package.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

// Verhindert Node undici Timeouts in Proxmox/Debian LXC-Containern ohne funktionierendes IPv6-Routing
if (typeof dns.setDefaultResultOrder === "function") {
  dns.setDefaultResultOrder("ipv4first");
}

const execFileAsync = promisify(execFile);

const repoUrl =
  process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com/Schello805/onvifscanner";
const latestPackageUrl =
  process.env.UPDATE_CHECK_PACKAGE_URL ??
  "https://raw.githubusercontent.com/Schello805/onvifscanner/main/package.json";
const githubContentsPackageUrl =
  "https://api.github.com/repos/Schello805/onvifscanner/contents/package.json?ref=main";
const githubTagsUrl =
  "https://api.github.com/repos/Schello805/onvifscanner/tags?per_page=15";

const CACHE_TTL_MS = 45_000;

type CachedVersionResult = {
  currentVersion: string;
  latestVersion: string;
  availableVersions: string[];
  expiresAt: number;
};

const globalForVersion = globalThis as unknown as {
  __onvifVersionCheckCache?: CachedVersionResult;
};

function extractVersionFromJsonText(rawText: string): string | undefined {
  try {
    const parsed = JSON.parse(rawText) as {
      version?: unknown;
      content?: unknown;
      encoding?: unknown;
    };
    if (typeof parsed.version === "string" && parsed.version.trim()) {
      return parsed.version.trim();
    }
    if (typeof parsed.content === "string" && parsed.encoding === "base64") {
      const decoded = Buffer.from(parsed.content.replace(/\s+/g, ""), "base64").toString("utf8");
      const inner = JSON.parse(decoded) as { version?: unknown };
      if (typeof inner.version === "string" && inner.version.trim()) {
        return inner.version.trim();
      }
    }
  } catch {
    // ignore parse failure
  }
  return undefined;
}

async function fetchAvailableTags(): Promise<string[]> {
  try {
    const res = await fetch(githubTagsUrl, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
      headers: {
        accept: "application/vnd.github.v3+json",
        "user-agent": "ONVIFscanner/version-check",
      },
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        const remoteTags = data
          .map((item: { name?: unknown }) => String(item.name || "").trim())
          .filter(Boolean);
        if (remoteTags.length > 0) return remoteTags;
      }
    }
  } catch {
    // Ignore GitHub API failures / rate-limiting
  }

  // Fallback 2: curl over IPv4 against GitHub Tags API
  try {
    const { stdout } = await execFileAsync(
      "curl",
      [
        "-4",
        "-fsSL",
        "--max-time",
        "3",
        "-H",
        "Accept: application/vnd.github.v3+json",
        "-H",
        "User-Agent: ONVIFscanner/version-check",
        githubTagsUrl,
      ],
      { timeout: 3500 }
    );
    const data = JSON.parse(stdout);
    if (Array.isArray(data)) {
      const remoteTags = data
        .map((item: { name?: unknown }) => String(item.name || "").trim())
        .filter(Boolean);
      if (remoteTags.length > 0) return remoteTags;
    }
  } catch {
    // Fallback to local git tags
  }

  // Fallback 3: read local git tags
  try {
    const { stdout } = await execFileAsync("git", ["tag", "-l", "--sort=-v:refname"], {
      timeout: 1500,
    });
    return stdout
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 15);
  } catch {
    return [];
  }
}

async function fetchLatestVersion(): Promise<{ latestVersion?: string; error?: string }> {
  const errors: string[] = [];

  // Strategy 1: Node fetch -> raw.githubusercontent.com
  try {
    const url = new URL(latestPackageUrl);
    url.searchParams.set("ts", Date.now().toString());
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(4500),
      headers: {
        accept: "application/json",
        "user-agent": "ONVIFscanner/version-check",
      },
    });
    if (res.ok) {
      const version = extractVersionFromJsonText(await res.text());
      if (version) return { latestVersion: version };
      errors.push("raw: ungültiges JSON");
    } else {
      errors.push(`raw: HTTP ${res.status}`);
    }
  } catch (e) {
    errors.push(`raw: ${e instanceof Error ? e.message : "Netzwerkfehler"}`);
  }

  // Strategy 2: Node fetch -> api.github.com/repos/.../contents/package.json
  try {
    const res = await fetch(`${githubContentsPackageUrl}&ts=${Date.now()}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(4500),
      headers: {
        accept: "application/vnd.github.v3+json",
        "user-agent": "ONVIFscanner/version-check",
      },
    });
    if (res.ok) {
      const version = extractVersionFromJsonText(await res.text());
      if (version) return { latestVersion: version };
      errors.push("api: ungültiges JSON");
    } else {
      errors.push(`api: HTTP ${res.status}`);
    }
  } catch (e) {
    errors.push(`api: ${e instanceof Error ? e.message : "Netzwerkfehler"}`);
  }

  // Strategy 3: System curl with explicit IPv4 (-4) against raw.githubusercontent.com & api.github.com
  for (const targetUrl of [
    `${latestPackageUrl}${latestPackageUrl.includes("?") ? "&" : "?"}ts=${Date.now()}`,
    `${githubContentsPackageUrl}&ts=${Date.now()}`,
  ]) {
    try {
      const { stdout } = await execFileAsync(
        "curl",
        [
          "-4",
          "-fsSL",
          "--max-time",
          "5",
          "-H",
          "User-Agent: ONVIFscanner/version-check",
          targetUrl,
        ],
        { timeout: 5500 }
      );
      const version = extractVersionFromJsonText(stdout);
      if (version) return { latestVersion: version };
    } catch (e) {
      errors.push(`curl: ${e instanceof Error ? e.message.split("\n")[0] : "Fehler"}`);
    }
  }

  // Strategy 4: git fetch origin main + git show origin/main:package.json (if local .git checkout exists)
  if (fs.existsSync(path.join(process.cwd(), ".git"))) {
    try {
      await execFileAsync("git", ["fetch", "--quiet", "--depth=1", "origin", "main"], {
        timeout: 6000,
      });
      const { stdout } = await execFileAsync("git", ["show", "origin/main:package.json"], {
        timeout: 2000,
      });
      const version = extractVersionFromJsonText(stdout);
      if (version) return { latestVersion: version };
    } catch {
      // ignore git fallback errors
    }
  }

  return {
    error: errors[0] || "GitHub konnte vom Server nicht erreicht werden",
  };
}

export async function GET(req: Request) {
  const currentVersion = pkg.version;
  const reqUrl = new URL(req.url);

  // Fast local-only probe used during update/restart polling (avoids external GitHub calls)
  if (reqUrl.searchParams.get("local") === "1") {
    return NextResponse.json(
      {
        currentVersion,
        updateAvailable: false,
        repoUrl,
        updateCommand: "",
        checkedAt: new Date().toISOString(),
      },
      { status: 200, headers: noCacheHeaders() }
    );
  }

  const force = reqUrl.searchParams.get("force") === "1";
  const cached = globalForVersion.__onvifVersionCheckCache;
  if (
    !force &&
    cached &&
    cached.currentVersion === currentVersion &&
    cached.expiresAt > Date.now()
  ) {
    return NextResponse.json(
      buildPayload(currentVersion, cached.latestVersion, cached.availableVersions),
      { status: 200, headers: noCacheHeaders() }
    );
  }

  const [latestResult, availableVersions] = await Promise.all([
    fetchLatestVersion(),
    fetchAvailableTags(),
  ]);

  if (latestResult.latestVersion) {
    globalForVersion.__onvifVersionCheckCache = {
      currentVersion,
      latestVersion: latestResult.latestVersion,
      availableVersions,
      expiresAt: Date.now() + CACHE_TTL_MS,
    };
    return NextResponse.json(
      buildPayload(currentVersion, latestResult.latestVersion, availableVersions),
      { status: 200, headers: noCacheHeaders() }
    );
  }

  return NextResponse.json(
    buildPayload(currentVersion, undefined, availableVersions, latestResult.error),
    { status: 200, headers: noCacheHeaders() }
  );
}

function noCacheHeaders() {
  return {
    "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
    pragma: "no-cache",
    expires: "0",
  };
}

function buildPayload(
  currentVersion: string,
  latestVersion?: string,
  availableVersions: string[] = [],
  error?: string
) {
  return {
    currentVersion,
    latestVersion,
    availableVersions,
    updateAvailable: latestVersion ? compareVersions(latestVersion, currentVersion) > 0 : false,
    repoUrl,
    updateCommand:
      "curl -fsSL https://raw.githubusercontent.com/Schello805/onvifscanner/main/scripts/debian-lxc/auto.sh | bash",
    error,
    checkedAt: new Date().toISOString(),
  };
}

function compareVersions(a: string, b: string): number {
  const left = normalizeVersion(a);
  const right = normalizeVersion(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const delta = (left[i] ?? 0) - (right[i] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

function normalizeVersion(version: string): number[] {
  return version
    .replace(/^v/i, "")
    .split(/[.-]/)
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0));
}
