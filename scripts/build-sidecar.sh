#!/usr/bin/env bash
# Build the two artifacts Tauri bundles as the sidecar:
#   src-tauri/resources/api.mjs                        — self-contained ESM bundle
#   src-tauri/binaries/findata-node-<target-triple>    — stock node, renamed
#
# We ship stock node rather than a Node SEA binary: SEA's injected entry must be
# CommonJS, and this backend is ESM. Disk cost is identical (a SEA *is* a copy of
# node) and dev and release then run byte-identical code.
#
# The binary is `findata-node`, NOT `node`: tauri-bundler copies externalBin
# entries into the .deb's /usr/bin/, so `node` would install a ~110MB /usr/bin/node
# shadowing the user's nvm node for every other program on the system.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TRIPLE="$(rustc -Vv | awk '/^host: / { print $2 }')"
NODE_BIN="$(command -v node)"

# A Volta/asdf shim is a shell script, not an ELF — copying it produces a sidecar
# that cannot run outside the user's shell environment.
file -b "$(readlink -f "$NODE_BIN")" | grep -q ELF \
    || { echo "ERROR: $NODE_BIN is not a real ELF binary (shim?)" >&2; exit 1; }

mkdir -p "$ROOT/src-tauri/resources" "$ROOT/src-tauri/binaries"

echo "==> bundling backend -> resources/api.mjs"
"$ROOT/backend/node_modules/.bin/esbuild" "$ROOT/backend/src/index.ts" \
    --bundle \
    --platform=node \
    --format=esm \
    --target=node22 \
    --banner:js="import{createRequire}from'node:module';const require=createRequire(import.meta.url);" \
    --outfile="$ROOT/src-tauri/resources/api.mjs"

echo "==> vendoring node -> binaries/findata-node-$TRIPLE"
cp "$(readlink -f "$NODE_BIN")" "$ROOT/src-tauri/binaries/findata-node-$TRIPLE"
chmod +x "$ROOT/src-tauri/binaries/findata-node-$TRIPLE"

echo "done: triple=$TRIPLE bundle=$(du -h "$ROOT/src-tauri/resources/api.mjs" | cut -f1)"
