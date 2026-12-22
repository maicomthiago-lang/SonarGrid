#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/server"
HOST="${LABWATCH_HOST:-0.0.0.0}"
PORT="${LABWATCH_PORT:-8000}"

echo "Iniciando LabWatch em http://${HOST}:${PORT} ..."
exec python3 -m uvicorn main:app --host "$HOST" --port "$PORT"
