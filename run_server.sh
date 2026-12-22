#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/server"
HOST="${SONARGRID_HOST:-0.0.0.0}"
PORT="${SONARGRID_PORT:-8000}"

echo "Iniciando SonarGrid em http://${HOST}:${PORT} ..."
exec python3 -m uvicorn main:app --host "$HOST" --port "$PORT"
