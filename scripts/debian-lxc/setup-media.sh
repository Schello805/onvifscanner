#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/onvifscanner}"
APP_USER="${APP_USER:-onvifscanner}"
MEDIAMTX_VERSION="1.23.0"
binary="$APP_DIR/mediamtx-v$MEDIAMTX_VERSION"

case "$(uname -m)" in
  x86_64) media_arch="amd64"; digest=cd82c51ba450f2a495a54e3a2780c63cfe06fc2686ef453171b71759f1c30bbc ;;
  aarch64|arm64) media_arch="arm64"; digest=012019f4a4b63f3b6a0fded157ec849b0731e16a650e074ce0111f6769dbb8ef ;;
  armv7*) media_arch="armv7"; digest=99cae568e3ea2002e3d08b46d0bba3a055007643ad32eab8d91e4d1c697b4e2b ;;
  *)
    echo "Unsupported architecture for MediaMTX: $(uname -m)" >&2
    exit 1
    ;;
esac

if [[ ! -x "$binary" ]]; then
  echo "Downloading MediaMTX v${MEDIAMTX_VERSION} (${media_arch})..."
  tmp=$(mktemp -d)
  trap 'rm -rf -- "$tmp"' EXIT
  archive="$tmp/mediamtx.tar.gz"
  curl -fL --retry 2 --max-time 120 "https://github.com/bluenviron/mediamtx/releases/download/v${MEDIAMTX_VERSION}/mediamtx_v${MEDIAMTX_VERSION}_linux_${media_arch}.tar.gz" -o "$archive"
  printf '%s  %s\n' "$digest" "$archive" | sha256sum -c -
  tar -xzf "$archive" -C "$tmp" mediamtx
  chmod 0755 "$tmp/mediamtx"
  "$tmp/mediamtx" --version | grep -Fx "v$MEDIAMTX_VERSION"
  mv -fT "$tmp/mediamtx" "$binary"
fi
if [[ ! -e "$APP_DIR/mediamtx" ]]; then ln -s "mediamtx-v$MEDIAMTX_VERSION" "$APP_DIR/mediamtx"; fi

if [[ ! -f "$APP_DIR/mediamtx.yml" ]]; then
  cat >"$APP_DIR/mediamtx.yml" <<'EOF'
api: yes
apiAddress: 127.0.0.1:9997
webrtc: yes
webrtcAddress: :8889
rtsp: no
rtmp: no
hls: no
EOF
fi

chown "$APP_USER:$APP_USER" "$APP_DIR/mediamtx.yml"
