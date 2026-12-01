#!/usr/bin/env bash
# Publica el dashboard por HTTPS solo dentro del tailnet (certificado *.ts.net automático).
# No usa Funnel => NO queda expuesto a internet.
set -euo pipefail
HTTPS_PORT="${1:-8443}"
LOCAL_PORT="${MONITOR_PORT:-7070}"
tailscale serve --bg --https="$HTTPS_PORT" "http://127.0.0.1:$LOCAL_PORT"
tailscale serve status
