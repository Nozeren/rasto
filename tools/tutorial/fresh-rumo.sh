#!/usr/bin/env bash
# Starts a fresh Rumo demo instance (in-memory database) for a tutorial recording: stops whatever listens on the port
# (by port, never by name), then waits until it answers. Usage: fresh-rumo.sh [port] [rumo dir]
set -euo pipefail
PORT="${1:-8092}"
RUMO="${2:-$HOME/rumo}"
DATA="${TMPDIR:-/tmp}/rasto-tutorial-rumo-$PORT"
pid="$(ss -Hltnp "sport = :$PORT" | grep -o "pid=[0-9]*" | cut -d= -f2 | sort -u | tr "\n" " " || true)"
[ -n "$pid" ] && kill $pid && sleep 1
rm -rf "$DATA" && mkdir -p "$DATA"
cd "$RUMO"
RUMO_DEMO=1 RUMO_WEB_DIR=web/dist PORT="$PORT" HOST=127.0.0.1 PGLITE_DIR=memory RUMO_DATA_DIR="$DATA" \
  nohup node server/dist/index.js > "$DATA/rumo.log" 2>&1 &
for _ in $(seq 1 60); do
  curl -sf "http://127.0.0.1:$PORT/api/health" > /dev/null && { echo "Rumo ready on :$PORT"; exit 0; }
  sleep 0.5
done
echo "Rumo did not start: see $DATA/rumo.log" >&2
exit 1
