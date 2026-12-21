UPDATE_TRANSACTION_ACTIVE=false
UPDATE_TRANSACTION_TOOL=""

transaction_run() {
  if [[ -n "${APP_USER:-}" && "${EUID:-$(id -u)}" -eq 0 ]]; then
    (cd "$APP_DIR" && runuser -u "$APP_USER" -- env HOME="/home/$APP_USER" NPM_CONFIG_CACHE="${NPM_CACHE_DIR:-/var/cache/onvifscanner/npm}" ONVIF_ENV_FILE="${ENV_FILE:-}" UPDATE_HEALTH_URL="${UPDATE_HEALTH_URL:-}" UPDATE_ALLOW_LEGACY_HEALTH="${UPDATE_ALLOW_LEGACY_HEALTH:-false}" bash -c 'set -a; if [[ -n "$ONVIF_ENV_FILE" && -r "$ONVIF_ENV_FILE" ]]; then source "$ONVIF_ENV_FILE"; fi; set +a; exec node "$@"' bash "$UPDATE_TRANSACTION_TOOL" "$@")
  else
    (cd "$PROJECT_DIR" && node "$UPDATE_TRANSACTION_TOOL" "$@")
  fi
}

transaction_begin() {
  local root="${APP_DIR:-$PROJECT_DIR}"
  local tools="$root/data/.update-state/tools"
  if [[ -e "$root/data/.update-state/transaction.json" || -e "$root/.next-known-good" ]]; then
    echo "[ERROR] Unabgeschlossene Aktualisierung vorhanden. Vorhandene Wiederherstellungswerkzeuge bleiben unverändert." >&2
    return 1
  fi
  mkdir -p "$tools"
  cp "$root/scripts/update-transaction.js" "$tools/transaction.cjs"
  cp "$root/scripts/preflight-web.js" "$tools/preflight-web.js"
  UPDATE_TRANSACTION_TOOL="$tools/transaction.cjs"
  if [[ -n "${APP_USER:-}" && "${EUID:-$(id -u)}" -eq 0 ]]; then
    chown -R "$APP_USER:$APP_USER" "$tools"
  fi
  transaction_run checkpoint "$1"
  UPDATE_TRANSACTION_ACTIVE=true
}

transaction_database_backup() {
  transaction_run backup
}

transaction_is_current() {
  local saved_tool="$UPDATE_TRANSACTION_TOOL"
  local status=0
  UPDATE_TRANSACTION_TOOL="${APP_DIR:-$PROJECT_DIR}/scripts/update-transaction.js"
  transaction_run is-current "$1" || status=$?
  UPDATE_TRANSACTION_TOOL="$saved_tool"
  return "$status"
}

transaction_recover() {
  local exit_code=$?
  trap - EXIT
  if [[ "$exit_code" -ne 0 && "${UPDATE_TRANSACTION_ACTIVE:-false}" == "true" ]]; then
    echo "[ERROR] Update fehlgeschlagen. Stelle den vorherigen Code und Build wieder her." >&2
    update_stop_services || true
    if transaction_run rollback; then
      update_start_services
      UPDATE_ALLOW_LEGACY_HEALTH=true transaction_run health || echo "[ERROR] Vorherige Version antwortet noch nicht zuverlässig. Dienstprotokoll prüfen." >&2
    else
      echo "[ERROR] Wiederherstellung fehlgeschlagen. Dienste bleiben gestoppt; keine Datenbank wurde zurückgesetzt." >&2
    fi
  fi
  exit "$exit_code"
}
