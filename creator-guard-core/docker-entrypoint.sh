#!/usr/bin/env bash
set -Eeuo pipefail

export HEADLESS="${HEADLESS:-true}"
export PORT="${PORT:-8080}"

node dist/server.js &
api_pid=$!
node dist/auditor.js &
bot_pid=$!

shutdown() {
  trap - TERM INT
  kill "$api_pid" "$bot_pid" 2>/dev/null || true
  wait "$api_pid" 2>/dev/null || true
  wait "$bot_pid" 2>/dev/null || true
}

trap shutdown TERM INT
set +e
wait -n "$api_pid" "$bot_pid"
status=$?
set -e
shutdown
exit "$status"
