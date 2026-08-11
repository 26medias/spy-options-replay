#!/usr/bin/env bash
# Local dev entrypoint. `vite dev` alone is no longer a working target — the
# frontend calls invoke(), which only exists inside a Tauri webview.
#
#   ./local.sh              # tauri dev (builds the backend + sidecar first)
#   ./local.sh --browser    # backend + vite only, for Chrome-based verification
#                           # (useDesktop falls back to localStorage there)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "${1:-}" == "--browser" ]]; then
    API_PORT="${API_PORT:-5172}"
    # dotenv/config is gone from the backend (Rust injects the env in the desktop
    # app, and dotenv breaks the ESM bundle with a dynamic require of 'fs'), so
    # the key must be supplied here or every route 500s with
    # "MASSIVE_API_KEY not set". backend/.env is read by `npm run dev` via
    # --env-file; this only covers the case where it is absent.
    ENV_FILE="$HOME/.config/com.kaihive.findata/env"
    if [[ ! -f "$ROOT/backend/.env" && -f "$ENV_FILE" ]]; then
        export "$(grep '^MASSIVE_API_KEY=' "$ENV_FILE" | xargs)"
    fi
    (cd "$ROOT/backend" && PORT="$API_PORT" npm run dev) &
    (cd "$ROOT/frontend" && VITE_API_BASE="http://localhost:$API_PORT" npm run dev) &
    trap 'kill 0' EXIT
    wait
else
    npm --prefix "$ROOT/backend" run build
    "$ROOT/scripts/build-sidecar.sh"
    npm --prefix "$ROOT" run tauri dev
fi
