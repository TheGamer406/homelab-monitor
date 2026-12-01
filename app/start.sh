#!/bin/sh
# Arranca el componente según MODE: hub | agent | executor
set -e
if [ "$MODE" = "executor" ]; then
  SOCK="${EXECUTOR_SOCK:-/run/homelab/executor.sock}"
  mkdir -p "$(dirname "$SOCK")"
  rm -f "$SOCK"
  # 0660 + grupo del contenedor: solo hub/agente (que montan el mismo volumen) pueden hablarle
  umask 007
  exec uvicorn executor.server:app --uds "$SOCK" --no-access-log
fi
exec uvicorn main:app --host "$BIND" --port "$PORT" --no-access-log --proxy-headers
