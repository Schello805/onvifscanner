#!/usr/bin/env bash
# ==============================================================================
# ONVIFscanner - One-Command Update Script
# Updates repository from GitHub, installs dependencies, builds Next.js app,
# and restarts systemd service if active.
# ==============================================================================

set -euo pipefail

# ANSI color codes
C_RESET='\033[0m'
C_BOLD='\033[1m'
C_GREEN='\033[32m'
C_BLUE='\033[34m'
C_CYAN='\033[36m'
C_YELLOW='\033[33m'
C_RED='\033[31m'

log_info() { echo -e "${C_CYAN}${C_BOLD}[INFO]${C_RESET} $*"; }
log_step() { echo -e "${C_BLUE}${C_BOLD}[STEP]${C_RESET} $*"; }
log_ok()   { echo -e "${C_GREEN}${C_BOLD}[OK]${C_RESET} $*"; }
log_warn() { echo -e "${C_YELLOW}${C_BOLD}[WARN]${C_RESET} $*"; }
log_err()  { echo -e "${C_RED}${C_BOLD}[ERROR]${C_RESET} $*"; }

# 1. Determine Project Directory
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${PROJECT_DIR}"

echo -e "${C_BOLD}======================================================${C_RESET}"
echo -e "${C_BOLD}       ONVIFscanner - GitHub Update Routine           ${C_RESET}"
echo -e "${C_BOLD}======================================================${C_RESET}"
log_info "Arbeitsverzeichnis: ${PROJECT_DIR}"

# 2. Check if this is an LXC /opt/onvifscanner system installation run as root
if [[ -f "/etc/systemd/system/onvifscanner.service" && "${PROJECT_DIR}" == "/opt/onvifscanner" && "${EUID:-$(id -u)}" -eq 0 ]]; then
  if [[ -f "${SCRIPT_DIR}/debian-lxc/update.sh" ]]; then
    log_info "Erkannt: Debian/Proxmox LXC System-Installation (/opt/onvifscanner)."
    log_step "Führe Debian-LXC Update-Skript aus…"
    export TARGET_VERSION="${1:-${TARGET_VERSION:-}}"
    exec bash "${SCRIPT_DIR}/debian-lxc/update.sh"
  fi
fi

# 3. Check Git availability and remote
if ! command -v git >/dev/null 2>&1; then
  log_err "git ist nicht installiert. Bitte installiere git."
  exit 1
fi

if [[ ! -d ".git" ]]; then
  log_err "Kein Git-Repository in ${PROJECT_DIR} gefunden."
  exit 1
fi

TARGET_VERSION="${1:-${TARGET_VERSION:-}}"

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "main")"
log_info "Aktueller Git-Branch: ${CURRENT_BRANCH}"

# 4. Handle local uncommitted modifications
if ! git diff-index --quiet HEAD -- 2>/dev/null; then
  log_warn "Lokale, ungespeicherte Änderungen gefunden."
  log_step "Erstelle automatischen Git Stash zur Absicherung…"
  git stash push -m "Auto-stash vor update.sh ($(date +%Y-%m-%d_%H-%M-%S))" || true
fi

# 5. Pull latest changes or checkout requested version from GitHub
STATE_DIR="data/.update-state"
mkdir -p "$STATE_DIR"
ORIGINAL_COMMIT="$(git rev-parse HEAD)"
log_step "Lade Änderungen von GitHub herunter…"
if [[ -n "$TARGET_VERSION" ]]; then
  git fetch --tags --prune origin
  log_step "Schalte um auf Zielversion / Tag: ${TARGET_VERSION}..."
  git checkout -f "${TARGET_VERSION}"
else
  git fetch --prune origin "${CURRENT_BRANCH}" || git fetch --all --tags --prune
  REMOTE_BRANCH="origin/${CURRENT_BRANCH}"
  if git rev-parse --verify "${REMOTE_BRANCH}" >/dev/null 2>&1; then
    git checkout -B "${CURRENT_BRANCH}" "${REMOTE_BRANCH}"
    git reset --hard "${REMOTE_BRANCH}"
  else
    log_warn "Kein Remote-Branch '${REMOTE_BRANCH}' gefunden, versuche 'git pull'…"
    git pull
  fi
fi

NEW_COMMIT="$(git rev-parse --short HEAD)"
log_ok "Projekt aktualisiert auf Commit / Tag: ${NEW_COMMIT}"
source "$PROJECT_DIR/scripts/update-safety.sh"
CAPTURE_STOPPED=false
update_stop_services() {
  if [[ "${RESTART_SYSTEMD:-false}" == "true" ]]; then run_systemctl stop onvifscanner.service; fi
  if [[ "${RESTART_PM2:-false}" == "true" ]]; then pm2 stop onvifscanner; fi
  if [[ "$CAPTURE_STOPPED" == "true" ]]; then run_systemctl stop onvifscanner-capture.service; fi
}
update_start_services() {
  if [[ "$CAPTURE_STOPPED" == "true" ]]; then run_systemctl start onvifscanner-capture.service; fi
  if [[ "${RESTART_SYSTEMD:-false}" == "true" ]]; then run_systemctl start onvifscanner.service; fi
  if [[ "${RESTART_PM2:-false}" == "true" ]]; then pm2 restart onvifscanner; fi
}
transaction_begin "$ORIGINAL_COMMIT"
trap transaction_recover EXIT
transaction_database_backup
transaction_run assert-schema

# 6. Check dependency & schema hashes before stopping services
DEP_HASH=""
if [[ -f "package-lock.json" ]] && command -v node >/dev/null 2>&1; then
  DEP_HASH="$(node -e '
    const fs = require("fs");
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
    delete lock.name; delete lock.version;
    if (lock.packages?.[""]) { delete lock.packages[""].name; delete lock.packages[""].version; }
    process.stdout.write(JSON.stringify({ d: pkg.dependencies, dev: pkg.devDependencies, opt: pkg.optionalDependencies, lock }));
  ' | shasum -a 256 2>/dev/null | awk '{print $1}' || true)"
fi
DEP_MARKER="$STATE_DIR/dependencies.sha256"
PREV_DEP_HASH="$(cat "$DEP_MARKER" 2>/dev/null || true)"

SCHEMA_HASH="$(shasum -a 256 prisma/schema.prisma 2>/dev/null | awk '{print $1}' || sha256sum prisma/schema.prisma 2>/dev/null | awk '{print $1}' || true)"
SCHEMA_MARKER="$STATE_DIR/prisma-schema.sha256"
PREV_SCHEMA_HASH="$(cat "$SCHEMA_MARKER" 2>/dev/null || true)"

NEEDS_DEPS=true
if [[ -n "$DEP_HASH" && "$DEP_HASH" == "$PREV_DEP_HASH" && -x "node_modules/.bin/next" && -x "node_modules/.bin/prisma" ]]; then
  NEEDS_DEPS=false
fi

NEEDS_SCHEMA=true
if [[ -n "$SCHEMA_HASH" && "$SCHEMA_HASH" == "$PREV_SCHEMA_HASH" ]]; then
  NEEDS_SCHEMA=false
fi

RESTART_SYSTEMD=false
RESTART_PM2=false
run_systemctl() {
  if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
    systemctl "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo systemctl "$@"
  else
    log_err "Zum Stoppen/Starten von onvifscanner.service werden root oder sudo benötigt."
    return 1
  fi
}

SYSTEMD_ACTIVE=false
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet onvifscanner.service 2>/dev/null; then
  SYSTEMD_ACTIVE=true
  RESTART_SYSTEMD=true
fi
PM2_ACTIVE=false
if command -v pm2 >/dev/null 2>&1 && pm2 describe onvifscanner >/dev/null 2>&1; then
  PM2_ACTIVE=true
  RESTART_PM2=true
fi
if [[ "$SYSTEMD_ACTIVE" == "false" && "$PM2_ACTIVE" == "false" ]]; then transaction_run assert-offline; fi

# Only stop before build if dependencies or DB schema changed; otherwise stage build online!
STAGE_ONLINE=false
if [[ "$NEEDS_DEPS" == "false" && "$NEEDS_SCHEMA" == "false" ]]; then
  STAGE_ONLINE=true
else
  if [[ "$SYSTEMD_ACTIVE" == "true" ]]; then
    log_warn "Stoppe onvifscanner.service vor Paketinstallation/Schema-Update…"
    run_systemctl stop onvifscanner.service
  fi
  if [[ "$PM2_ACTIVE" == "true" ]]; then
    log_warn "Stoppe PM2-Prozess vor Paketinstallation/Schema-Update…"
    pm2 stop onvifscanner
  fi
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet onvifscanner-capture.service; then
    CAPTURE_STOPPED=true
    run_systemctl stop onvifscanner-capture.service
  fi
fi

if [[ "$NEEDS_DEPS" == "false" ]]; then
  log_ok "npm-Pakete unverändert (übersprungen)."
else
  log_step "Aktualisiere npm-Pakete…"
  if [[ -f "package-lock.json" ]]; then
    NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false npm ci --prefer-offline || NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false npm install --prefer-offline
  else
    NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false npm install --prefer-offline
  fi
  [[ -n "$DEP_HASH" ]] && printf '%s\n' "$DEP_HASH" >"$DEP_MARKER"
  log_ok "Abhängigkeiten erfolgreich aktualisiert."
fi

# 7. Update Database Schema
if [[ "$NEEDS_SCHEMA" == "false" && "$NEEDS_DEPS" == "false" ]]; then
  log_ok "Datenbank-Schema unverändert (übersprungen)."
elif [[ "$NEEDS_SCHEMA" == "false" ]]; then
  log_step "Generiere Prisma-Client..."
  npx prisma generate
else
  log_step "Aktualisiere Datenbank-Schema..."
  npx prisma generate
  npx prisma db push
  [[ -n "$SCHEMA_HASH" ]] && printf '%s\n' "$SCHEMA_HASH" >"$SCHEMA_MARKER"
  log_ok "Datenbank-Schema aktualisiert."
fi

# 8. Build Next.js Application
if [[ "$STAGE_ONLINE" == "true" ]]; then
  log_step "Erstelle Next.js Production Build im Hintergrund (ohne Ausfallzeit)…"
  NEXT_SKIP_BUILD_CHECKS=false BUILD_STAGE_ONLY=true npm run build
  transaction_run preflight .next-staging
  if [[ "$SYSTEMD_ACTIVE" == "true" ]]; then
    run_systemctl stop onvifscanner.service
  fi
  if [[ "$PM2_ACTIVE" == "true" ]]; then
    pm2 stop onvifscanner
  fi
  transaction_run activate
else
  log_step "Erstelle Next.js Production Build…"
  transaction_run preserve
  NEXT_SKIP_BUILD_CHECKS=false npm run build
  transaction_run preflight .next
fi
log_ok "Build erfolgreich abgeschlossen."
if [[ "$CAPTURE_STOPPED" == "true" ]]; then run_systemctl start onvifscanner-capture.service; fi

# 8. Restart background service if systemd is present
if [[ "$RESTART_SYSTEMD" == "true" ]]; then
  log_step "Starte onvifscanner.service neu…"
  run_systemctl reset-failed onvifscanner.service
  run_systemctl start onvifscanner.service
  systemctl --no-pager status onvifscanner.service || true
  log_ok "Dienst neu gestartet."
fi

# 9. Restart PM2 process if active
if [[ "$RESTART_PM2" == "true" ]]; then
  log_step "Starte PM2-Prozess 'onvifscanner' neu…"
  pm2 restart onvifscanner
  log_ok "PM2 Prozess neu gestartet."
fi

if [[ "$RESTART_SYSTEMD" == "true" || "$RESTART_PM2" == "true" ]]; then
  transaction_run health
  transaction_run commit
  UPDATE_RESULT="Update geprüft und abgeschlossen"
else
  log_warn "Build vorbereitet, aber kein Dienst wurde gestartet. Nach manuellem Start: node data/.update-state/tools/transaction.cjs health && node data/.update-state/tools/transaction.cjs commit"
  UPDATE_RESULT="Build vorbereitet; Aktivierung noch nicht geprüft"
fi
UPDATE_TRANSACTION_ACTIVE=false
trap - EXIT

echo ""
echo -e "${C_GREEN}${C_BOLD}======================================================${C_RESET}"
echo -e "${C_GREEN}${C_BOLD}  ${UPDATE_RESULT} (Commit: ${NEW_COMMIT})  ${C_RESET}"
echo -e "${C_GREEN}${C_BOLD}======================================================${C_RESET}"
