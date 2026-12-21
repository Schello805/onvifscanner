// Zeitzone global auf Berlin festlegen (auch für Kindprozesse wie MediaMTX/ffmpeg)
process.env.TZ = "Europe/Berlin";
process.env.ONVIF_CAPTURE_ROLE = "web";

// Bevorzuge IPv4 vor IPv6 (verhindert Fetch-Timeouts in Proxmox/Debian LXC ohne geroutetes IPv6)
const dns = require("dns");
if (typeof dns.setDefaultResultOrder === "function") {
  dns.setDefaultResultOrder("ipv4first");
}

const { createServer } = require("http");
const next = require("next");

// Force absolute path for Prisma to avoid Next.js bundling path issues
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = "file:" + require("path").join(__dirname, "data", "onvifscanner.db");
}

const {
  SESSION_COOKIE_NAME,
  isAppAuthEnabled,
  parseCookies,
  verifySessionToken,
  verifyInternalWorkerToken,
} = require("./scripts/security");

const dev = process.env.NODE_ENV !== "production";
const hostname = process.env.HOST || "0.0.0.0";
const port = parseInt(process.env.PORT || "3000", 10);

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();
try { process.env.ONVIF_BUILD_ID = require('node:fs').readFileSync(require('node:path').join(__dirname, process.env.NEXT_DIST_DIR || '.next', 'BUILD_ID'), 'utf8').trim(); } catch { process.env.ONVIF_BUILD_ID = 'development'; }

function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

app.prepare().then(async () => {
  // Clean up any stale ffmpeg playback processes from previous runs
  try {
    const { exec } = require("child_process");
    exec("pkill -9 -f 'ffmpeg.*playback-cache' 2>/dev/null || true");
  } catch {}

  await require("./scripts/runtime-settings").initializeRuntimeSettings().catch(error => console.warn("Server init warning:", error.message));
  const externalCapture = process.env.ONVIF_CAPTURE_EXTERNAL === "true";
  const mediaRuntime = require("./scripts/media-runtime").createMediaRuntime({ directory: __dirname });
  let releaseCaptureOwner = null;
  let monitorController = null;
  let shuttingDown = false;
  const loadTimer = externalCapture ? setInterval(() => void require("./scripts/load-governor").sampleLoad().catch(() => undefined), 5000) : null;
  const server = createServer(async (req, res) => {
    try {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
      res.setHeader("Referrer-Policy", "same-origin");

      const rawUrl = req.url || "/";
      const pathname = rawUrl.split("?")[0];
      const method = (req.method || "GET").toUpperCase();

      // 1. CSRF Origin Verification for mutating API requests from browsers
      if (
        pathname.startsWith("/api/") &&
        !pathname.startsWith("/api/events/") &&
        ["POST", "PUT", "PATCH", "DELETE"].includes(method)
      ) {
        const origin = req.headers.origin;
        const expectedHost = (req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
        if (origin && expectedHost) {
          try {
            const originHost = new URL(origin).host;
            if (originHost !== expectedHost) {
              res.statusCode = 403;
              res.setHeader("Content-Type", "application/json");
              res.end(JSON.stringify({ error: "CSRF Origin mismatch." }));
              return;
            }
          } catch {
            res.statusCode = 403;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ error: "Invalid Origin header." }));
            return;
          }
        }
      }

      // 2. API Authentication Gate when App Password/PIN is enabled
      if (
        pathname.startsWith("/api/") &&
        !pathname.startsWith("/api/auth/") &&
        !pathname.startsWith("/api/health") &&
        !pathname.startsWith("/api/version") &&
        !pathname.startsWith("/api/share/") &&
        !pathname.startsWith("/api/events/") &&
        isAppAuthEnabled()
      ) {
        const isInternalWorkerCall =
          isLoopbackAddress(req.socket?.remoteAddress) &&
          !req.headers.origin &&
          verifyInternalWorkerToken(req.headers["x-internal-worker-token"]);

        if (!isInternalWorkerCall) {
          const cookies = parseCookies(req.headers.cookie);
          const valid = verifySessionToken(cookies[SESSION_COOKIE_NAME]);
          if (!valid) {
            res.statusCode = 401;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ error: "Authentifizierung erforderlich." }));
            return;
          }
        }
      }

      await handle(req, res);
    } catch (err) {
      console.error("Error occurred handling", req.url, err);
      res.statusCode = 500;
      res.end("internal server error");
    }
  });

  server
    .once("error", (err) => {
      console.error(err);
      process.exit(1);
    })
    .listen(port, hostname, async () => {
      console.log(`> Ready on http://${hostname}:${port}`);
      
      if (!externalCapture) {
        try {
          releaseCaptureOwner = require("./scripts/capture-owner").claimCaptureOwner(__dirname);
          await mediaRuntime.start().catch(error => console.error('[MediaMTX]', error.message));
          monitorController = require("./scripts/monitor.js");
          monitorController.startMonitor();
        } catch (error) {
          console.error("Aufnahme-Dienst konnte nicht gestartet werden:", error.message);
        }
      } else console.log("Aufnahme und Analyse werden vom separaten Capture-Dienst übernommen.");
    });

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Shutting down (${signal})...`);
    if (loadTimer) clearInterval(loadTimer);
    Promise.all([mediaRuntime.stop(), monitorController?.stopMonitor?.()]).finally(() => {
      releaseCaptureOwner?.();
      server.close(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
});
