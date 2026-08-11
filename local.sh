#!/usr/bin/env bash
set -euo pipefail

run_backend=0
run_frontend=0

# Single source of truth for the local API port: the backend listens on it and
# the frontend is pointed at it. Override either with API_PORT=... / VITE_API_BASE=...
API_PORT="${API_PORT:-5172}"
VITE_API_BASE="${VITE_API_BASE:-http://localhost:$API_PORT}"

for arg in "$@"; do
    case "$arg" in
        --backend)  run_backend=1 ;;
        --frontend) run_frontend=1 ;;
        *) echo "Unknown argument: $arg" >&2; exit 1 ;;
    esac
done

if [[ $run_backend -eq 0 && $run_frontend -eq 0 ]]; then
    echo "Usage: $0 [--backend] [--frontend]" >&2
    exit 1
fi

cleanup() {
    kill 0
}
trap cleanup EXIT

if [[ $run_backend -eq 1 ]]; then
    echo "backend  → http://localhost:$API_PORT"
    (cd backend && PORT="$API_PORT" npm run dev) &
fi

if [[ $run_frontend -eq 1 ]]; then
    echo "frontend → api at $VITE_API_BASE"
    # VITE_ vars from the environment take precedence over frontend/.env in Vite.
    (cd frontend && VITE_API_BASE="$VITE_API_BASE" npm run dev) &
fi

wait
