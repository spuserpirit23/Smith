#!/bin/sh
# Render entrypoint: Mosquitto (waits for the backend's password file, reloads on change) + backend.
set -eu

# Render injects RENDER_EXTERNAL_URL (https://<service>.onrender.com).
export MITRA_PUBLIC_BASE_URL="${MITRA_PUBLIC_BASE_URL:-${RENDER_EXTERNAL_URL:-http://localhost:${PORT:-10000}}}"
# One Gemini key for answers, camera and speech-to-text.
export LLM_API_KEY="${LLM_API_KEY:-${GEMINI_API_KEY:-}}"
export VISION_API_KEY="${VISION_API_KEY:-${GEMINI_API_KEY:-}}"
export STT_API_KEY="${STT_API_KEY:-${GEMINI_API_KEY:-}}"

SRC=/data/mosq/passwd
RUN=/run/mosq
mkdir -p /data/mosq "$RUN"

install_auth() {
  cp "$SRC" "$RUN/passwd.tmp" && mv "$RUN/passwd.tmp" "$RUN/passwd"
  cp /app/render/acl "$RUN/acl"
  chown -R mosquitto:mosquitto "$RUN"
  chmod 0700 "$RUN"; chmod 0600 "$RUN/passwd" "$RUN/acl"
}

(
  until [ -s "$SRC" ]; do sleep 1; done
  install_auth
  mosquitto -c /app/render/mosquitto.conf &
  PID=$!
  last=$(md5sum "$SRC" | cut -d" " -f1)
  while kill -0 "$PID" 2>/dev/null; do
    sleep 3
    cur=$(md5sum "$SRC" 2>/dev/null | cut -d" " -f1 || echo "$last")
    if [ "$cur" != "$last" ]; then
      last=$cur; install_auth; kill -HUP "$PID" && echo "start: broker passwords reloaded"
    fi
  done
) &

exec python -m uvicorn mitra.main:app_factory --factory --host 0.0.0.0 --port "${PORT:-10000}"
