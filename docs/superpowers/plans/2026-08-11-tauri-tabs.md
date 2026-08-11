# Tauri Multi-Tab Desktop App — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wrap the options-replay SPA in a Tauri 2 desktop app with a non-fixed tab bar, per-tab state persisted to Rust-owned SQLite, and the existing Hono backend running as a stateless bundled sidecar.

**Architecture:** Three layers with hard boundaries. Rust owns everything durable (`app.db` via rusqlite) and the sidecar's lifecycle. The Node sidecar owns everything upstream (Massive API) and is stateless. The webview owns presentation and talks to Rust via `invoke()` and to the sidecar via `fetch()` on a loopback port it learns at runtime.

**Tech Stack:** Tauri 2 (Rust 1.93), rusqlite (bundled), tauri-plugin-shell, tauri-plugin-single-instance, Vue 3 + Vite, Hono on Node 24, vitest, cargo test.

**Spec:** `docs/superpowers/specs/2026-08-10-tauri-tabs-design.md` — read it before starting. Every task below traces to it.

## Global Constraints

- **Indentation: 1 tab = 4 spaces**, everywhere — TypeScript, Vue, Rust, JSON, shell.
- **Backend imports keep `.js` suffixes** (`from '../massive.js'`) — ESM emit requirement. Do not strip them.
- **TypeScript `strict: true`** both sides; frontend also enforces `noUnusedLocals` / `noUnusedParameters`. Dead code left behind is a build failure, not a warning.
- **MC arrays are `number[]` with `NaN`** (never `null`) for warmup slots.
- **Never modify** `backend/src/lib/marketcycle.ts` or `backend/tests/fixtures/mc-golden.json`. They are a pinned numerical-equivalence gate.
- **App identifier:** `com.kaihive.findata`. Data dir `~/.local/share/com.kaihive.findata/`, config dir `~/.config/com.kaihive.findata/`.
- **Target triple:** `x86_64-unknown-linux-gnu`. Verify with `rustc -Vv | grep host` before naming sidecar binaries.
- **`vue-tsc -b` emits `.js` twins into `frontend/src/`.** They are gitignored but shadow the `.ts` sources in Vite and vitest. After any `vue-tsc -b` or `npm run build`, run `find frontend/src -name '*.js' -delete`.
- **Do not run `git commit` beyond the commit steps written in this plan.** Each task ends with exactly one commit.

---

### Task 1: Backend becomes a stateless loopback sidecar

Strips the Cloud Functions entrypoint and all Postgres coupling, binds loopback only, and adds the `PORT=0` → stdout port handshake plus parent-death self-termination.

**Files:**
- Modify: `backend/src/index.ts` (rewrite — currently 68 lines)
- Modify: `backend/package.json:6-8,17-28`
- Delete: `backend/src/lib/db.ts`
- Delete: `backend/src/routes/watchlists.ts`
- Delete: `backend/tests/watchlists.test.ts`
- Test: `backend/tests/sidecar-app.test.ts` (create)

**Interfaces:**
- Consumes: nothing.
- Produces: `export const app: Hono` (unchanged); a process that on start prints exactly `FINDATA_PORT=<n>\n` to stdout; env contract `PORT` (default `0`), `MASSIVE_API_KEY`, `FINDATA_PARENT_PID` (optional).

- [ ] **Step 1: Write the failing test**

Create `backend/tests/sidecar-app.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { app } from '../src/index.js';

describe('sidecar app shape', () => {
    it('no longer serves /watchlists', async () => {
        const res = await app.request('/watchlists');
        expect(res.status).toBe(404);
    });

    it('answers the health probe', async () => {
        const res = await app.request('/');
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('findata-api ok');
    });

    it('sends CORS headers for the Tauri webview origin', async () => {
        const res = await app.request('/', {
            headers: { Origin: 'tauri://localhost' },
        });
        expect(res.headers.get('access-control-allow-origin')).toBe('tauri://localhost');
    });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd backend && npx vitest run tests/sidecar-app.test.ts`
Expected: FAIL — `/watchlists` returns 200 (route still mounted), and the CORS assertion fails because the current middleware echoes `*`.

- [ ] **Step 3: Rewrite `backend/src/index.ts`**

Replace the whole file:

```ts
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { serve } from '@hono/node-server';

import { underlying } from './routes/underlying.js';
import { expiry } from './routes/expiry.js';
import { strikes } from './routes/strikes.js';
import { option } from './routes/option.js';
import { marketcycle } from './routes/marketcycle.js';
import { quotes } from './routes/quotes.js';
import { news } from './routes/news.js';

export const app = new Hono();

// The webview is served from tauri://localhost, which is cross-origin to this
// loopback listener — without CORS every market-data fetch fails opaquely.
// http://localhost:5173 keeps `vite dev` in a browser working as a dev target.
app.use('*', cors({
    origin: ['tauri://localhost', 'http://tauri.localhost', 'http://localhost:5173'],
    allowMethods: ['GET', 'HEAD', 'OPTIONS'],
}));

app.get('/', (c) => c.text('findata-api ok'));
app.route('/underlying', underlying);
app.route('/expiry', expiry);
app.route('/strikes', strikes);
app.route('/option', option);
app.route('/marketcycle', marketcycle);
app.route('/news', news);
app.route('/quotes', quotes);

// PORT=0 lets the OS choose a free port, which Rust reads off the line below.
// Rust picking the port itself would be a TOCTOU race: bind, close, spawn, and
// anything can take the port in the gap.
const port = Number(process.env.PORT ?? 0);

serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, (info) => {
    // Machine-readable and load-bearing: the parent parses this line, and
    // receiving it is the proof the listener is accepting connections.
    console.log(`FINDATA_PORT=${info.port}`);
});

// tauri-plugin-shell only kills tracked children on clean exit paths. A SIGKILL
// of the shell, a Rust panic, or a `tauri dev` hot-restart all orphan us, so we
// watch the parent ourselves. signal 0 tests existence without delivering.
const ppid = Number(process.env.FINDATA_PARENT_PID ?? 0);
if (ppid > 0) {
    setInterval(() => {
        try { process.kill(ppid, 0); } catch { process.exit(0); }
    }, 2000).unref();
}
```

Note what is gone: `import 'dotenv/config'` (it reads `.env` from `process.cwd()`, which is `$HOME` for a `.desktop` launch — Rust injects the env instead), the `handler()` Cloud Functions adapter, the `isMain` guard (the sidecar always serves), the `watchlists` route, and the `closePool` SIGTERM hook.

- [ ] **Step 4: Delete the Postgres surface**

```bash
cd /home/julien/Projects/Fin/spy-options-replay
rm backend/src/lib/db.ts backend/src/routes/watchlists.ts backend/tests/watchlists.test.ts
```

- [ ] **Step 5: Update `backend/package.json`**

Remove `"main"`, remove `"gcp-build"`, set `engines.node` to `24`, and drop `pg` / `@types/pg`:

```json
{
  "name": "findata-api",
  "version": "1.0.0",
  "type": "module",
  "private": true,
  "engines": {
    "node": ">=22"
  },
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "build": "tsc",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@hono/node-server": "^1.13.0",
    "hono": "^4.6.0"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "tsx": "^4.16.0",
    "typescript": "^5.5.0",
    "vitest": "^2.0.0"
  }
}
```

Then run `cd backend && npm install` to prune the lockfile.

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd backend && npm test`
Expected: PASS. `sidecar-app.test.ts` 3/3, and every pre-existing suite still green (`marketcycle`, `marketcycle-route`, `spy`, `option`, `strikes`, `expiry`, `quotes`, `news`) minus the deleted `watchlists.test.ts`.

- [ ] **Step 7: Verify the handshake by hand**

Run: `cd backend && npm run build && node dist/index.js`
Expected: prints `FINDATA_PORT=<some ephemeral port>`. Confirm loopback-only binding in a second shell:

```bash
ss -tlnp | grep <that port>
```

Expected: the Local Address column shows `127.0.0.1:<port>`, **not** `0.0.0.0:<port>`. Then `curl http://127.0.0.1:<port>/` returns `findata-api ok`. Ctrl-C to stop.

- [ ] **Step 8: Commit**

```bash
git add backend/ && git commit -m "refactor(backend): stateless loopback sidecar

Drops the Cloud Functions entrypoint and all Postgres coupling. Binds
127.0.0.1 explicitly (serve() defaults to 0.0.0.0, which would publish an
unauthenticated proxy holding MASSIVE_API_KEY to the LAN), takes PORT=0 and
prints the OS-chosen port as a machine-readable readiness line, and
self-terminates when its parent dies."
```

---

### Task 2: Sidecar packaging — esbuild bundle + vendored node

Produces the two artifacts Tauri ships: a single ESM bundle and a copy of the stock `node` binary named for the target triple. Not Node SEA — SEA's entry must be CommonJS, and the backend is ESM.

**Files:**
- Create: `scripts/build-sidecar.sh`
- Modify: `.gitignore` (append the artifact paths)
- Modify: `backend/package.json` (add `esbuild` devDependency)

**Interfaces:**
- Consumes: Task 1's `backend/src/index.ts`.
- Produces: `src-tauri/resources/api.mjs` (self-contained ESM bundle) and `src-tauri/binaries/node-x86_64-unknown-linux-gnu` (executable). Task 7 spawns these.

- [ ] **Step 1: Add esbuild**

```bash
cd backend && npm install --save-dev esbuild@^0.25.0
```

- [ ] **Step 2: Write the build script**

Create `scripts/build-sidecar.sh`:

```bash
#!/usr/bin/env bash
# Build the two artifacts Tauri bundles as the sidecar:
#   src-tauri/resources/api.mjs                    — self-contained ESM bundle
#   src-tauri/binaries/node-<target-triple>        — stock node, renamed
#
# We ship stock node rather than a Node SEA binary: SEA's injected entry must be
# CommonJS, and this backend is ESM. Disk cost is identical (a SEA *is* a copy of
# node) and dev and release then run byte-identical code.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TRIPLE="$(rustc -Vv | awk '/^host: / { print $2 }')"

mkdir -p "$ROOT/src-tauri/resources" "$ROOT/src-tauri/binaries"

echo "==> bundling backend -> resources/api.mjs"
"$ROOT/backend/node_modules/.bin/esbuild" "$ROOT/backend/src/index.ts" \
    --bundle \
    --platform=node \
    --format=esm \
    --target=node22 \
    --outfile="$ROOT/src-tauri/resources/api.mjs"

echo "==> vendoring node -> binaries/node-$TRIPLE"
cp "$(command -v node)" "$ROOT/src-tauri/binaries/node-$TRIPLE"
chmod +x "$ROOT/src-tauri/binaries/node-$TRIPLE"

echo "done: triple=$TRIPLE bundle=$(du -h "$ROOT/src-tauri/resources/api.mjs" | cut -f1)"
```

Then `chmod +x scripts/build-sidecar.sh`.

esbuild resolves a `.ts` importer's `./x.js` specifier to `./x.ts` (TypeScript's rule), so the `.js` import suffixes bundle correctly without changes.

- [ ] **Step 3: Ignore the artifacts**

Append to `.gitignore`:

```
# Tauri sidecar build artifacts (produced by scripts/build-sidecar.sh)
src-tauri/binaries/
src-tauri/resources/
src-tauri/target/
```

- [ ] **Step 4: Run it and verify the bundle boots**

Run:

```bash
./scripts/build-sidecar.sh
PORT=0 node src-tauri/resources/api.mjs
```

Expected: prints `FINDATA_PORT=<n>`. `curl http://127.0.0.1:<n>/` returns `findata-api ok`. Ctrl-C.

Then verify the vendored binary is the real thing:

```bash
./src-tauri/binaries/node-x86_64-unknown-linux-gnu --version
```

Expected: `v24.x.x`.

- [ ] **Step 5: Commit**

```bash
git add scripts/build-sidecar.sh .gitignore backend/package.json backend/package-lock.json
git commit -m "build(sidecar): esbuild bundle + vendored node binary

Ships stock node as the Tauri externalBin with an ESM bundle as a resource,
rather than a Node SEA binary: SEA's injected entry must be CommonJS while
this backend is ESM, and index.ts's import.meta main guard would silently
evaluate false under a CJS bundle, so the sidecar would start, register
nothing and exit 0."
```

---

### Task 3: Tauri scaffold — window opens over the existing SPA

Stands up `src-tauri/` at the repo root with correct relative paths, and a root `package.json` owning the Tauri CLI. At the end of this task the app opens in a window and renders today's SPA unchanged.

**Files:**
- Create: `package.json` (repo root)
- Create: `src-tauri/Cargo.toml`
- Create: `src-tauri/build.rs`
- Create: `src-tauri/tauri.conf.json`
- Create: `src-tauri/src/main.rs`
- Create: `src-tauri/capabilities/default.json`
- Create: `src-tauri/icons/icon.png` (generated)
- Modify: `frontend/vite.config.ts`

**Interfaces:**
- Consumes: Task 2's artifact paths.
- Produces: a runnable `npm run tauri dev`; `src-tauri/src/main.rs` with a `tauri::Builder` that later tasks extend.

- [ ] **Step 1: Root `package.json` owning the CLI**

Create `package.json` at the repo root. This makes the repo three npm packages; CLAUDE.md's "two independent npm packages" line is corrected in Task 15.

```json
{
  "name": "findata-desktop",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "tauri": "tauri",
    "dev": "tauri dev",
    "build": "npm --prefix backend run build && ./scripts/build-sidecar.sh && tauri build"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2.0.0"
  }
}
```

Run `npm install` at the repo root.

- [ ] **Step 2: `src-tauri/Cargo.toml`**

```toml
[package]
name = "findata"
version = "1.0.0"
edition = "2021"
rust-version = "1.77"

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = [] }
tauri-plugin-shell = "2"
tauri-plugin-single-instance = "2"
rusqlite = { version = "0.32", features = ["bundled"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
uuid = { version = "1", features = ["v4"] }

[features]
default = ["custom-protocol"]
custom-protocol = ["tauri/custom-protocol"]
```

`rusqlite`'s `bundled` feature compiles SQLite from source: no `libsqlite3-dev` build requirement and no `libsqlite3-0` entry needed in `bundle.deb.depends`.

- [ ] **Step 3: `src-tauri/build.rs`**

```rust
fn main() {
    tauri_build::build()
}
```

- [ ] **Step 4: `src-tauri/tauri.conf.json`**

Every path here resolves relative to `src-tauri/`; `before*Command` runs with cwd = the repo root.

```json
{
    "$schema": "https://schema.tauri.app/config/2",
    "productName": "FinData",
    "version": "1.0.0",
    "identifier": "com.kaihive.findata",
    "build": {
        "frontendDist": "../frontend/dist",
        "devUrl": "http://localhost:5173",
        "beforeDevCommand": "npm --prefix frontend run dev",
        "beforeBuildCommand": "npm --prefix frontend run build"
    },
    "app": {
        "windows": [
            {
                "title": "FinData",
                "width": 1600,
                "height": 1000,
                "resizable": true
            }
        ],
        "security": {
            "csp": null
        }
    },
    "bundle": {
        "active": true,
        "targets": ["deb"],
        "icon": ["icons/icon.png"],
        "externalBin": ["binaries/node"],
        "resources": ["resources/api.mjs"]
    }
}
```

`targets` is pinned to `deb` deliberately — the Linux default `"all"` also attempts AppImage, which needs network fetches and is the usual cause of a build that fails after eight minutes. `csp` stays `null` (nothing injected), which is correct for a local app; a non-null CSP would have to include `connect-src 'self' http://127.0.0.1:* ipc: http://ipc.localhost` or every request breaks for a second, harder-to-debug reason.

- [ ] **Step 5: Capabilities — minimal on purpose**

Create `src-tauri/capabilities/default.json`:

```json
{
    "$schema": "../gen/schemas/desktop-schema.json",
    "identifier": "default",
    "description": "Core permissions for the main window.",
    "windows": ["main"],
    "permissions": ["core:default"]
}
```

No `shell:allow-execute` or `shell:allow-spawn`. Capabilities gate the *webview's* access to plugin commands; the sidecar is spawned from Rust, so granting shell access here would be a hole for nothing. App-level `#[tauri::command]`s registered via `invoke_handler` are not ACL-gated in Tauri 2.

- [ ] **Step 6: Minimal `src-tauri/src/main.rs`**

```rust
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 7: Generate an icon**

Tauri's bundler requires one. Any 512×512 PNG works:

```bash
mkdir -p src-tauri/icons
convert -size 512x512 xc:'#0d1117' -fill '#22c55e' -pointsize 280 \
    -gravity center -annotate 0 'F' src-tauri/icons/icon.png 2>/dev/null \
    || python3 -c "
import struct, zlib
w = h = 512
raw = b''.join(b'\x00' + bytes([13, 17, 23]) * w for _ in range(h))
def chunk(t, d):
    c = t + d
    return struct.pack('>I', len(d)) + c + struct.pack('>I', zlib.crc32(c))
png = (b'\x89PNG\r\n\x1a\n'
       + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
       + chunk(b'IDAT', zlib.compress(raw))
       + chunk(b'IEND', b''))
open('src-tauri/icons/icon.png','wb').write(png)
"
```

- [ ] **Step 8: Pin the Vite dev port**

In `frontend/vite.config.ts`, add to the exported config:

```ts
server: {
    port: 5173,
    strictPort: true,
},
build: {
    // WebKitGTK 4.1 lags Chromium; the default esbuild target can emit syntax
    // it rejects, which shows up as a blank window rather than an error.
    target: 'safari13',
},
```

`strictPort` matters: without it Vite silently moves to 5174 when 5173 is taken and `devUrl` then points at nothing.

- [ ] **Step 9: Verify the window opens**

Run: `./scripts/build-sidecar.sh && npm run tauri dev`
Expected: first run compiles Rust (several minutes), then a window titled "FinData" opens showing the current SPA. The charts will fail to load — the frontend still points at `VITE_API_BASE` and nothing is serving it yet. That is expected at this stage; the window rendering is the deliverable.

- [ ] **Step 10: Commit**

```bash
git add package.json package-lock.json src-tauri/ frontend/vite.config.ts
git commit -m "feat(tauri): scaffold desktop shell at repo root

src-tauri/ sits beside backend/ and frontend/ because the shell owns both.
Paths in tauri.conf.json resolve relative to src-tauri/, hence
../frontend/dist. Bundle targets pinned to deb; capabilities kept to
core:default since the sidecar is spawned from Rust, not the webview."
```

---

### Task 4: `db.rs` — connection, pragmas, migrations

**Files:**
- Create: `src-tauri/src/db.rs`
- Modify: `src-tauri/src/main.rs`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `pub fn open(path: &std::path::Path) -> rusqlite::Result<rusqlite::Connection>` — opens, sets pragmas, applies migrations.
  - `pub struct Db(pub std::sync::Mutex<rusqlite::Connection>)` — the managed Tauri state Tasks 5 and 6 lock.

- [ ] **Step 1: Write the failing test**

Append to `src-tauri/src/db.rs` (create the file with this test first):

```rust
#[cfg(test)]
mod tests {
    use super::*;

    fn mem() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        migrate(&conn).unwrap();
        conn
    }

    #[test]
    fn migrations_apply_from_empty() {
        let conn = mem();
        let v: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
    }

    #[test]
    fn migrations_are_idempotent() {
        let conn = mem();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        let n: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='tabs'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn foreign_keys_are_on_for_this_connection() {
        let conn = mem();
        let fk: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1, "foreign_keys is per-connection and defaults to OFF");
    }

    #[test]
    fn tabs_table_rejects_unknown_kind() {
        let conn = mem();
        let err = conn.execute(
            "INSERT INTO tabs (id, kind, position, state) VALUES ('a', 'bogus', 0, '{}')",
            [],
        );
        assert!(err.is_err(), "CHECK constraint should reject unknown kinds");
    }
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd src-tauri && cargo test db::`
Expected: FAIL to compile — `configure`, `migrate`, `SCHEMA_VERSION` are not defined.

- [ ] **Step 3: Implement `db.rs` above the test module**

```rust
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;

pub const SCHEMA_VERSION: i64 = 1;

/// Managed Tauri state. `rusqlite::Connection` is `!Sync`, so it must live behind
/// a Mutex. A pool buys nothing for a single-user desktop app and under WAL would
/// only manufacture SQLITE_BUSY between its own writers.
pub struct Db(pub Mutex<Connection>);

/// Per-connection setup. Must run immediately after open and BEFORE any
/// transaction: `journal_mode=WAL` errors with "cannot change into wal mode from
/// within a transaction". `foreign_keys` and `busy_timeout` are per-connection
/// (not stored in the file like journal_mode) so they run on every open.
pub fn configure(conn: &Connection) -> rusqlite::Result<()> {
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;",
    )
}

/// Applies migrations in order inside one transaction, tracked by
/// `PRAGMA user_version`. user_version rather than a row in app_state because
/// app_state is itself created by v1 — reading a version row first would mean
/// special-casing "table does not exist".
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if current >= SCHEMA_VERSION {
        return Ok(());
    }

    let tx = conn.unchecked_transaction()?;
    if current < 1 {
        tx.execute_batch(
            "CREATE TABLE tabs (
                 id       TEXT PRIMARY KEY,
                 kind     TEXT NOT NULL CHECK (kind IN ('replay','watchlist')),
                 position INTEGER NOT NULL,
                 state    TEXT NOT NULL
             );
             CREATE TABLE app_state (
                 key   TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );
             CREATE TABLE watchlists (
                 id         TEXT PRIMARY KEY,
                 name       TEXT NOT NULL,
                 symbols    TEXT NOT NULL,
                 position   INTEGER NOT NULL,
                 updated_at INTEGER NOT NULL DEFAULT (unixepoch())
             );",
        )?;
    }
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    tx.commit()
}

/// Opens (creating the file and its parent directory), configures and migrates.
/// Tauri's `app_data_dir()` returns a path but does NOT create it — without the
/// create_dir_all a fresh install dies with SQLITE_CANTOPEN.
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CANTOPEN),
                Some(format!("cannot create {}: {e}", parent.display())),
            )
        })?;
    }
    let conn = Connection::open(path)?;
    configure(&conn)?;
    migrate(&conn)?;
    Ok(conn)
}
```

- [ ] **Step 4: Declare the module**

In `src-tauri/src/main.rs`, add `mod db;` above `fn main()`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd src-tauri && cargo test db::`
Expected: PASS, 4 tests.

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/db.rs src-tauri/src/main.rs
git commit -m "feat(tauri): sqlite connection, pragmas and migrations

Pragmas run before any transaction (WAL cannot be set inside one) and on
every connection (foreign_keys and busy_timeout are per-connection, and
foreign_keys defaults to OFF). Versioning uses PRAGMA user_version rather
than a row in app_state, which v1 creates."
```

---

### Task 5: `tabs.rs` — tab commands

**Files:**
- Create: `src-tauri/src/tabs.rs`
- Modify: `src-tauri/src/main.rs`

**Interfaces:**
- Consumes: `db::Db` from Task 4.
- Produces these commands, invoked from the frontend in Task 9:
  - `tabs_list() -> Vec<TabRow>` ordered by `position`
  - `tabs_create(id: String, kind: String, state: String) -> TabRow`
  - `tabs_update_state(id: String, state: String) -> ()`
  - `tabs_close(id: String) -> ()`
  - `app_state_get(key: String) -> Option<String>`
  - `app_state_set(key: String, value: String) -> ()`
  - `pub struct TabRow { id: String, kind: String, position: i64, state: String }` serialized camelCase-free (fields are already single words).

- [ ] **Step 1: Write the failing test**

Create `src-tauri/src/tabs.rs` with the test module first:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn mem() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        db::configure(&conn).unwrap();
        db::migrate(&conn).unwrap();
        conn
    }

    #[test]
    fn create_assigns_max_position_plus_one_and_list_is_ordered() {
        let c = mem();
        create(&c, "a".into(), "replay".into(), "{}".into()).unwrap();
        create(&c, "b".into(), "replay".into(), "{}".into()).unwrap();
        create(&c, "z".into(), "watchlist".into(), "{}".into()).unwrap();
        let rows = list(&c).unwrap();
        assert_eq!(
            rows.iter().map(|r| r.position).collect::<Vec<_>>(),
            vec![0, 1, 2]
        );
        assert_eq!(rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["a", "b", "z"]);
    }

    #[test]
    fn position_does_not_collide_after_a_close() {
        // count() would give the new tab position 2 while `z` already holds 2,
        // making ORDER BY position arbitrary and silently reordering tabs.
        let c = mem();
        for id in ["a", "b", "z"] {
            create(&c, id.into(), "replay".into(), "{}".into()).unwrap();
        }
        close(&c, "b".into()).unwrap();
        let fresh = create(&c, "n".into(), "replay".into(), "{}".into()).unwrap();
        assert_eq!(fresh.position, 3);
        let rows = list(&c).unwrap();
        assert_eq!(rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["a", "z", "n"]);
    }

    #[test]
    fn update_state_round_trips_unicode_and_quotes() {
        let c = mem();
        create(&c, "a".into(), "replay".into(), "{}".into()).unwrap();
        let blob = r#"{"symbol":"SPY","note":"café \"quoted\" ☰▶"}"#;
        update_state(&c, "a".into(), blob.into()).unwrap();
        assert_eq!(list(&c).unwrap()[0].state, blob);
    }

    #[test]
    fn update_state_does_not_resurrect_a_closed_tab() {
        // A debounced write can land after the tab was closed. An UPSERT here
        // would bring the row back from the dead.
        let c = mem();
        create(&c, "a".into(), "replay".into(), "{}".into()).unwrap();
        close(&c, "a".into()).unwrap();
        update_state(&c, "a".into(), r#"{"symbol":"QQQ"}"#.into()).unwrap();
        assert!(list(&c).unwrap().is_empty());
    }

    #[test]
    fn app_state_round_trips_and_overwrites() {
        let c = mem();
        assert_eq!(state_get(&c, "active_tab_id".into()).unwrap(), None);
        state_set(&c, "active_tab_id".into(), "a".into()).unwrap();
        state_set(&c, "active_tab_id".into(), "b".into()).unwrap();
        assert_eq!(state_get(&c, "active_tab_id".into()).unwrap(), Some("b".into()));
    }
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd src-tauri && cargo test tabs::`
Expected: FAIL to compile — `list`, `create`, `update_state`, `close`, `state_get`, `state_set` undefined.

- [ ] **Step 3: Implement `tabs.rs` above the tests**

Pure functions take `&Connection` so they are unit-testable without Tauri; thin `#[tauri::command]` wrappers lock the state. The commands are **synchronous** so a `MutexGuard` is never held across an `.await`; a local SQLite write is microseconds.

```rust
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::db::Db;

#[derive(Debug, Serialize)]
pub struct TabRow {
    pub id: String,
    pub kind: String,
    pub position: i64,
    pub state: String,
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<TabRow>> {
    let mut stmt =
        conn.prepare("SELECT id, kind, position, state FROM tabs ORDER BY position, id")?;
    let rows = stmt
        .query_map([], |r| {
            Ok(TabRow {
                id: r.get(0)?,
                kind: r.get(1)?,
                position: r.get(2)?,
                state: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn create(
    conn: &Connection,
    id: String,
    kind: String,
    state: String,
) -> rusqlite::Result<TabRow> {
    // MAX(position)+1, never count(): after any close, count() collides with an
    // existing row and ORDER BY position becomes arbitrary across restarts.
    conn.execute(
        "INSERT INTO tabs (id, kind, position, state)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(position), -1) + 1 FROM tabs), ?3)",
        (&id, &kind, &state),
    )?;
    conn.query_row(
        "SELECT id, kind, position, state FROM tabs WHERE id = ?1",
        [&id],
        |r| {
            Ok(TabRow {
                id: r.get(0)?,
                kind: r.get(1)?,
                position: r.get(2)?,
                state: r.get(3)?,
            })
        },
    )
}

/// UPDATE, never UPSERT — see the closed-tab test.
pub fn update_state(conn: &Connection, id: String, state: String) -> rusqlite::Result<()> {
    conn.execute("UPDATE tabs SET state = ?2 WHERE id = ?1", (&id, &state))?;
    Ok(())
}

pub fn close(conn: &Connection, id: String) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM tabs WHERE id = ?1", [&id])?;
    Ok(())
}

pub fn state_get(conn: &Connection, key: String) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT value FROM app_state WHERE key = ?1", [&key], |r| {
        r.get(0)
    })
    .optional()
}

pub fn state_set(conn: &Connection, key: String, value: String) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (&key, &value),
    )?;
    Ok(())
}

fn lock<'a>(db: &'a State<Db>) -> std::sync::MutexGuard<'a, Connection> {
    db.0.lock().expect("db mutex poisoned")
}

#[tauri::command]
pub fn tabs_list(db: State<Db>) -> Result<Vec<TabRow>, String> {
    list(&lock(&db)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn tabs_create(
    db: State<Db>,
    id: String,
    kind: String,
    state: String,
) -> Result<TabRow, String> {
    create(&lock(&db), id, kind, state).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn tabs_update_state(db: State<Db>, id: String, state: String) -> Result<(), String> {
    update_state(&lock(&db), id, state).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn tabs_close(db: State<Db>, id: String) -> Result<(), String> {
    close(&lock(&db), id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn app_state_get(db: State<Db>, key: String) -> Result<Option<String>, String> {
    state_get(&lock(&db), key).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn app_state_set(db: State<Db>, key: String, value: String) -> Result<(), String> {
    state_set(&lock(&db), key, value).map_err(|e| e.to_string())
}
```

- [ ] **Step 4: Declare the module**

Add `mod tabs;` to `src-tauri/src/main.rs`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd src-tauri && cargo test tabs::`
Expected: PASS, 5 tests.

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/tabs.rs src-tauri/src/main.rs
git commit -m "feat(tauri): tab and app_state commands

position uses MAX+1 rather than count() so closing a middle tab cannot
produce duplicate positions and silently reorder tabs after a restart.
tabs_update_state is an UPDATE, never an UPSERT: a debounced write landing
after a close must not resurrect the row."
```

---

### Task 6: `watchlists.rs` — watchlist commands with the validation contract

Server-side validation lived in the deleted Hono route. The frontend only partially mirrors it (`renameList` merely trims), so it moves here or a 500-character name will persist and break the panel layout.

**Files:**
- Create: `src-tauri/src/watchlists.rs`
- Modify: `src-tauri/src/main.rs`

**Interfaces:**
- Consumes: `db::Db`.
- Produces: `watchlists_list() -> Vec<Watchlist>`, `watchlists_create(name) -> Watchlist`, `watchlists_update(id, name: Option<String>, symbols: Option<Vec<String>>) -> Watchlist`, `watchlists_delete(id) -> ()`. `pub struct Watchlist { id: String, name: String, symbols: Vec<String> }` — the exact wire shape `useApi.ts`'s `Watchlist` type already has.

- [ ] **Step 1: Write the failing test**

Create `src-tauri/src/watchlists.rs` with:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn mem() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        db::configure(&conn).unwrap();
        db::migrate(&conn).unwrap();
        conn
    }

    #[test]
    fn clean_name_trims_and_bounds() {
        assert_eq!(clean_name("  AI Chips  "), Some("AI Chips".to_string()));
        assert_eq!(clean_name("   "), None);
        assert_eq!(clean_name(&"x".repeat(65)), None);
        assert_eq!(clean_name(&"x".repeat(64)).unwrap().len(), 64);
    }

    #[test]
    fn clean_symbols_uppercases_dedupes_filters_and_caps() {
        let got = clean_symbols(&[
            "spy".into(), "SPY".into(), "brk.b".into(), "".into(),
            "TOOLONG1".into(), "ok".into(),
        ]);
        assert_eq!(got, vec!["SPY", "BRK.B", "OK"]);

        let many: Vec<String> = (0..150).map(|i| format!("A{i:04}")).collect();
        assert_eq!(clean_symbols(&many).len(), 100);
    }

    #[test]
    fn create_assigns_max_position_plus_one() {
        let c = mem();
        let a = create(&c, "Alpha".into()).unwrap();
        let b = create(&c, "Beta".into()).unwrap();
        assert_eq!(a.symbols, Vec::<String>::new());
        let rows = list(&c).unwrap();
        assert_eq!(rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec![a.id, b.id]);
    }

    #[test]
    fn update_rejects_an_overlong_name() {
        let c = mem();
        let w = create(&c, "Alpha".into()).unwrap();
        assert!(update(&c, w.id.clone(), Some("y".repeat(65)), None).is_err());
        assert_eq!(list(&c).unwrap()[0].name, "Alpha");
    }

    #[test]
    fn update_symbols_round_trips_as_json() {
        let c = mem();
        let w = create(&c, "Alpha".into()).unwrap();
        let got = update(&c, w.id, None, Some(vec!["nvda".into(), "AMD".into()])).unwrap();
        assert_eq!(got.symbols, vec!["NVDA", "AMD"]);
    }

    #[test]
    fn delete_removes_the_row() {
        let c = mem();
        let w = create(&c, "Alpha".into()).unwrap();
        delete(&c, w.id).unwrap();
        assert!(list(&c).unwrap().is_empty());
    }
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd src-tauri && cargo test watchlists::`
Expected: FAIL to compile — helpers undefined.

- [ ] **Step 3: Implement `watchlists.rs` above the tests**

```rust
use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

use crate::db::Db;

const MAX_NAME: usize = 64;
const MAX_SYMBOLS: usize = 100;

#[derive(Debug, Serialize)]
pub struct Watchlist {
    pub id: String,
    pub name: String,
    pub symbols: Vec<String>,
}

pub fn clean_name(v: &str) -> Option<String> {
    let s = v.trim();
    if s.is_empty() || s.chars().count() > MAX_NAME {
        None
    } else {
        Some(s.to_string())
    }
}

/// Mirrors the deleted Hono route: uppercase, `^[A-Z.]{1,6}$`, dedupe, cap at 100.
pub fn clean_symbols(v: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in v {
        let s = raw.trim().to_uppercase();
        let ok = !s.is_empty()
            && s.len() <= 6
            && s.chars().all(|c| c.is_ascii_uppercase() || c == '.');
        if ok && !out.contains(&s) {
            out.push(s);
        }
        if out.len() == MAX_SYMBOLS {
            break;
        }
    }
    out
}

fn row(conn: &Connection, id: &str) -> rusqlite::Result<Watchlist> {
    conn.query_row(
        "SELECT id, name, symbols FROM watchlists WHERE id = ?1",
        [id],
        |r| {
            let raw: String = r.get(2)?;
            Ok(Watchlist {
                id: r.get(0)?,
                name: r.get(1)?,
                symbols: serde_json::from_str(&raw).unwrap_or_default(),
            })
        },
    )
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<Watchlist>> {
    let mut stmt = conn
        .prepare("SELECT id, name, symbols FROM watchlists ORDER BY position, id")?;
    stmt.query_map([], |r| {
        let raw: String = r.get(2)?;
        Ok(Watchlist {
            id: r.get(0)?,
            name: r.get(1)?,
            symbols: serde_json::from_str(&raw).unwrap_or_default(),
        })
    })?
    .collect()
}

pub fn create(conn: &Connection, name: String) -> Result<Watchlist, String> {
    let name = clean_name(&name).ok_or("invalid name")?;
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO watchlists (id, name, symbols, position)
         VALUES (?1, ?2, '[]', (SELECT COALESCE(MAX(position), -1) + 1 FROM watchlists))",
        (&id, &name),
    )
    .map_err(|e| e.to_string())?;
    row(conn, &id).map_err(|e| e.to_string())
}

pub fn update(
    conn: &Connection,
    id: String,
    name: Option<String>,
    symbols: Option<Vec<String>>,
) -> Result<Watchlist, String> {
    if let Some(n) = name {
        let n = clean_name(&n).ok_or("invalid name")?;
        conn.execute(
            "UPDATE watchlists SET name = ?2, updated_at = unixepoch() WHERE id = ?1",
            (&id, &n),
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(s) = symbols {
        let json = serde_json::to_string(&clean_symbols(&s)).map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE watchlists SET symbols = ?2, updated_at = unixepoch() WHERE id = ?1",
            (&id, &json),
        )
        .map_err(|e| e.to_string())?;
    }
    row(conn, &id).map_err(|e| e.to_string())
}

pub fn delete(conn: &Connection, id: String) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM watchlists WHERE id = ?1", [&id])?;
    Ok(())
}

fn lock<'a>(db: &'a State<Db>) -> std::sync::MutexGuard<'a, Connection> {
    db.0.lock().expect("db mutex poisoned")
}

#[tauri::command]
pub fn watchlists_list(db: State<Db>) -> Result<Vec<Watchlist>, String> {
    list(&lock(&db)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn watchlists_create(db: State<Db>, name: String) -> Result<Watchlist, String> {
    create(&lock(&db), name)
}

#[tauri::command]
pub fn watchlists_update(
    db: State<Db>,
    id: String,
    name: Option<String>,
    symbols: Option<Vec<String>>,
) -> Result<Watchlist, String> {
    update(&lock(&db), id, name, symbols)
}

#[tauri::command]
pub fn watchlists_delete(db: State<Db>, id: String) -> Result<(), String> {
    delete(&lock(&db), id).map_err(|e| e.to_string())
}
```

- [ ] **Step 4: Declare the module**

Add `mod watchlists;` to `src-tauri/src/main.rs`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd src-tauri && cargo test watchlists::`
Expected: PASS, 6 tests.

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/watchlists.rs src-tauri/src/main.rs
git commit -m "feat(tauri): watchlist commands with the validation contract

Name and symbol validation moves here from the deleted Hono route. The
frontend only partially mirrors it (renameList merely trims), so without
this a 500-character name would persist and break the panel layout."
```

---

### Task 7: `sidecar.rs` — spawn, port handshake, restart

**Files:**
- Create: `src-tauri/src/sidecar.rs`
- Modify: `src-tauri/src/main.rs`

**Interfaces:**
- Consumes: Task 2's artifacts; `tauri-plugin-shell`.
- Produces:
  - `pub struct SidecarState { pub base: std::sync::Mutex<Option<String>> }` — managed state.
  - `pub fn start(app: &tauri::AppHandle)` — spawns and supervises; emits `sidecar-ready` with `{ base: String }` and `sidecar-failed` with `{ reason: String }`.
  - `#[tauri::command] pub fn api_base(state: State<SidecarState>) -> Option<String>`.

- [ ] **Step 1: Implement `sidecar.rs`**

This module is driven by process behaviour rather than pure logic, so it is covered by the manual verification in Step 3 and Task 15's checklist rather than by unit tests.

```rust
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_shell::process::CommandEvent;
use tauri_plugin_shell::ShellExt;

const MAX_RESTARTS: u32 = 3;

pub struct SidecarState {
    pub base: Mutex<Option<String>>,
}

impl Default for SidecarState {
    fn default() -> Self {
        Self { base: Mutex::new(None) }
    }
}

#[derive(Clone, Serialize)]
struct ReadyPayload {
    base: String,
}

#[derive(Clone, Serialize)]
struct FailedPayload {
    reason: String,
}

#[tauri::command]
pub fn api_base(state: State<SidecarState>) -> Option<String> {
    state.base.lock().expect("sidecar mutex poisoned").clone()
}

/// Reads MASSIVE_API_KEY from <app-config-dir>/env (dotenv-style KEY=VALUE).
/// The key is never written to the webview or the database.
fn read_api_key(app: &AppHandle) -> Option<String> {
    let dir = app.path().app_config_dir().ok()?;
    let text = std::fs::read_to_string(dir.join("env")).ok()?;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            if k.trim() == "MASSIVE_API_KEY" {
                return Some(v.trim().trim_matches('"').to_string());
            }
        }
    }
    None
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for attempt in 0..=MAX_RESTARTS {
            match spawn_once(&app).await {
                Ok(()) => {
                    // Clean exit of the child: fall through and respawn.
                }
                Err(e) => {
                    if attempt == MAX_RESTARTS {
                        let _ = app.emit("sidecar-failed", FailedPayload { reason: e });
                        return;
                    }
                }
            }
            // Exponential backoff: 200ms, 400ms, 800ms.
            let ms = 200u64 << attempt;
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
        }
        let _ = app.emit(
            "sidecar-failed",
            FailedPayload { reason: "sidecar exited repeatedly".into() },
        );
    });
}

async fn spawn_once(app: &AppHandle) -> Result<(), String> {
    let mut cmd = app
        .shell()
        .sidecar("node")
        .map_err(|e| format!("sidecar binary not found: {e}"))?;

    // Debug spawns the tsc output directly for a fast inner loop; release runs
    // the bundled resource. Both use the same PORT=0 + stdout handshake.
    let script = if cfg!(debug_assertions) {
        std::env::current_dir()
            .map_err(|e| e.to_string())?
            .join("../backend/dist/index.js")
            .to_string_lossy()
            .to_string()
    } else {
        app.path()
            .resolve("resources/api.mjs", tauri::path::BaseDirectory::Resource)
            .map_err(|e| format!("api.mjs not bundled: {e}"))?
            .to_string_lossy()
            .to_string()
    };

    cmd = cmd
        .args([script])
        .env("PORT", "0")
        .env("FINDATA_PARENT_PID", std::process::id().to_string());

    if let Some(key) = read_api_key(app) {
        cmd = cmd.env("MASSIVE_API_KEY", key);
    } else {
        let _ = app.emit(
            "sidecar-failed",
            FailedPayload {
                reason: format!(
                    "MASSIVE_API_KEY missing. Create {}/env containing MASSIVE_API_KEY=... then relaunch.",
                    app.path()
                        .app_config_dir()
                        .map(|p| p.display().to_string())
                        .unwrap_or_else(|_| "<config dir>".into())
                ),
            },
        );
    }

    let (mut rx, child) = cmd.spawn().map_err(|e| format!("spawn failed: {e}"))?;
    app.manage_child(child);

    // The receiver MUST be drained even if events are only logged: an undrained
    // channel fills the ~64KB pipe buffer and the sidecar blocks on its next
    // stdout write, presenting as a mid-request hang.
    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stdout(bytes) => {
                let line = String::from_utf8_lossy(&bytes);
                for l in line.lines() {
                    if let Some(port) = l.trim().strip_prefix("FINDATA_PORT=") {
                        let base = format!("http://127.0.0.1:{}", port.trim());
                        *app.state::<SidecarState>()
                            .base
                            .lock()
                            .expect("sidecar mutex poisoned") = Some(base.clone());
                        // Receiving this line is the readiness proof: the
                        // listener is already accepting connections.
                        let _ = app.emit("sidecar-ready", ReadyPayload { base });
                    } else {
                        println!("[sidecar] {l}");
                    }
                }
            }
            CommandEvent::Stderr(bytes) => {
                eprintln!("[sidecar] {}", String::from_utf8_lossy(&bytes).trim_end());
            }
            CommandEvent::Terminated(payload) => {
                *app.state::<SidecarState>()
                    .base
                    .lock()
                    .expect("sidecar mutex poisoned") = None;
                return Err(format!("sidecar terminated: {:?}", payload.code));
            }
            _ => {}
        }
    }
    Ok(())
}
```

Add a `manage_child` helper in the same file so the child handle outlives the spawn scope and can be killed on exit:

```rust
use tauri_plugin_shell::process::CommandChild;

pub struct ChildHandle(pub Mutex<Option<CommandChild>>);

impl Default for ChildHandle {
    fn default() -> Self {
        Self(Mutex::new(None))
    }
}

trait ManageChild {
    fn manage_child(&self, child: CommandChild);
}

impl ManageChild for AppHandle {
    fn manage_child(&self, child: CommandChild) {
        let slot = self.state::<ChildHandle>();
        let mut guard = slot.0.lock().expect("child mutex poisoned");
        if let Some(old) = guard.take() {
            let _ = old.kill();
        }
        *guard = Some(child);
    }
}

/// Called on window close and app exit. The Node side also self-terminates via
/// FINDATA_PARENT_PID, which covers SIGKILL of the shell — this covers the
/// polite paths immediately rather than after the heartbeat's 2s poll.
pub fn stop(app: &AppHandle) {
    if let Some(child) = app
        .state::<ChildHandle>()
        .0
        .lock()
        .expect("child mutex poisoned")
        .take()
    {
        let _ = child.kill();
    }
}
```

- [ ] **Step 2: Add tokio for the backoff sleep**

In `src-tauri/Cargo.toml` dependencies, add:

```toml
tokio = { version = "1", features = ["time"] }
```

- [ ] **Step 3: Verify it compiles**

Run: `cd src-tauri && cargo build`
Expected: compiles clean. Runtime verification happens in Task 8 once it is wired into `main.rs`.

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/sidecar.rs src-tauri/Cargo.toml src-tauri/Cargo.lock
git commit -m "feat(tauri): sidecar supervision with stdout port handshake

Rust does not pick the port — that is a TOCTOU race. The sidecar takes
PORT=0, prints the OS-chosen port, and receiving that line doubles as the
readiness signal. Restart emits sidecar-ready with the new base because an
ephemeral port changes on every respawn. The CommandEvent receiver is always
drained; an undrained channel deadlocks the child on a full stdout pipe."
```

---

### Task 8: Wire `main.rs` — migrations before window, single instance

**Files:**
- Modify: `src-tauri/src/main.rs`

**Interfaces:**
- Consumes: Tasks 4–7.
- Produces: a running app with all commands registered and the sidecar supervised.

- [ ] **Step 1: Rewrite `src-tauri/src/main.rs`**

```rust
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod sidecar;
mod tabs;
mod watchlists;

use tauri::{Manager, RunEvent, WindowEvent};

fn main() {
    tauri::Builder::default()
        // Two instances would both open app.db and both hold an in-memory tab
        // list; whichever quits last would define reality, silently clobbering
        // the other's tabs.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .manage(sidecar::SidecarState::default())
        .manage(sidecar::ChildHandle::default())
        .setup(|app| {
            // Migrations run BEFORE the window exists. Otherwise the webview's
            // onMounted can fire invoke('tabs_list') against unmanaged state,
            // and a rejected tabs_list is indistinguishable from an empty one —
            // which would replace the user's workspace with a default tab.
            let dir = app.path().app_data_dir()?;
            let conn = db::open(&dir.join("app.db"))?;
            app.manage(db::Db(std::sync::Mutex::new(conn)));

            sidecar::start(&app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            tabs::tabs_list,
            tabs::tabs_create,
            tabs::tabs_update_state,
            tabs::tabs_close,
            tabs::app_state_get,
            tabs::app_state_set,
            watchlists::watchlists_list,
            watchlists::watchlists_create,
            watchlists::watchlists_update,
            watchlists::watchlists_delete,
            sidecar::api_base,
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                sidecar::stop(&window.app_handle().clone());
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::ExitRequested { .. } = event {
                sidecar::stop(app);
            }
        });
}
```

Note the `.build(...).run(...)` shape rather than `.run(...)` — the closure form is what gives access to `RunEvent::ExitRequested`.

- [ ] **Step 2: Create the API key file**

```bash
mkdir -p ~/.config/com.kaihive.findata
grep '^MASSIVE_API_KEY=' backend/.env > ~/.config/com.kaihive.findata/env
chmod 600 ~/.config/com.kaihive.findata/env
```

- [ ] **Step 3: Verify the whole shell end to end**

Run: `cd backend && npm run build && cd .. && npm run tauri dev`

Expected, in order:
1. The window opens (tab-less SPA for now).
2. The terminal shows no `[sidecar]` error lines.
3. In a second shell, `ls ~/.local/share/com.kaihive.findata/app.db` exists, and

   ```bash
   sqlite3 ~/.local/share/com.kaihive.findata/app.db \
       "PRAGMA user_version; SELECT name FROM sqlite_master WHERE type='table';"
   ```

   prints `1` and the three table names.
4. `pgrep -af 'backend/dist/index.js'` shows exactly one process.
5. Close the window. `pgrep -af 'backend/dist/index.js'` now shows nothing.

- [ ] **Step 4: Verify orphan protection**

Relaunch `npm run tauri dev`, then from another shell:

```bash
pkill -9 -f 'target/debug/findata'
sleep 3
pgrep -af 'backend/dist/index.js'
```

Expected: no output — the heartbeat noticed the dead parent within its 2 s poll and exited.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/main.rs
git commit -m "feat(tauri): wire commands, migrations-before-window, single instance

Opening the DB and migrating inside setup() guarantees it happens before the
webview can invoke tabs_list. Sidecar is stopped on both CloseRequested and
ExitRequested."
```

---

### Task 9: `useDesktop.ts` — invoke wrappers, API base, browser fallback

**Files:**
- Create: `frontend/src/composables/useDesktop.ts`
- Create: `frontend/src/composables/useDesktop.test.ts`
- Modify: `frontend/package.json`

**Interfaces:**
- Consumes: Tasks 5–8's commands.
- Produces:
  - `export const isDesktop: boolean`
  - `export function apiBase(): Promise<string>` — resolves when a base is known, rejects on terminal sidecar failure.
  - `export const desktop: { tabsList, tabsCreate, tabsUpdateState, tabsClose, appStateGet, appStateSet, watchlistsList, watchlistsCreate, watchlistsUpdate, watchlistsDelete }` — all returning promises, with a localStorage-backed implementation when not running under Tauri.
  - `export type TabRow = { id: string; kind: TabKind; position: number; state: string }`
  - `export type TabKind = 'replay' | 'watchlist'`

- [ ] **Step 1: Add the Tauri API dependency**

```bash
cd frontend && npm install @tauri-apps/api@^2.0.0
```

- [ ] **Step 2: Write the failing test**

Create `frontend/src/composables/useDesktop.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest';

// The module reads window.__TAURI_INTERNALS__ at import time, so each test
// re-imports it with a fresh module registry.
async function load(desktop: boolean) {
	vi.resetModules();
	if (desktop) (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {};
	else delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
	return import('./useDesktop');
}

describe('useDesktop browser fallback', () => {
	beforeEach(() => localStorage.clear());

	it('reports isDesktop false outside Tauri', async () => {
		const m = await load(false);
		expect(m.isDesktop).toBe(false);
	});

	it('round-trips tabs through localStorage', async () => {
		const m = await load(false);
		expect(await m.desktop.tabsList()).toEqual([]);
		const created = await m.desktop.tabsCreate('id-1', 'replay', '{"symbol":"SPY"}');
		expect(created).toMatchObject({ id: 'id-1', kind: 'replay', position: 0 });
		await m.desktop.tabsUpdateState('id-1', '{"symbol":"QQQ"}');
		expect((await m.desktop.tabsList())[0].state).toBe('{"symbol":"QQQ"}');
		await m.desktop.tabsClose('id-1');
		expect(await m.desktop.tabsList()).toEqual([]);
	});

	it('assigns position as max+1, not count', async () => {
		const m = await load(false);
		await m.desktop.tabsCreate('a', 'replay', '{}');
		await m.desktop.tabsCreate('b', 'replay', '{}');
		await m.desktop.tabsClose('a');
		const c = await m.desktop.tabsCreate('c', 'replay', '{}');
		expect(c.position).toBe(2);
	});

	it('does not resurrect a closed tab on a late state write', async () => {
		const m = await load(false);
		await m.desktop.tabsCreate('a', 'replay', '{}');
		await m.desktop.tabsClose('a');
		await m.desktop.tabsUpdateState('a', '{"symbol":"QQQ"}');
		expect(await m.desktop.tabsList()).toEqual([]);
	});
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/composables/useDesktop.test.ts`
Expected: FAIL — cannot resolve `./useDesktop`.

- [ ] **Step 4: Implement `useDesktop.ts`**

```ts
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type TabKind = 'replay' | 'watchlist';
export type TabRow = { id: string; kind: TabKind; position: number; state: string };
export type Watchlist = { id: string; name: string; symbols: string[] };

/**
 * Tauri injects __TAURI_INTERNALS__ into the webview. Outside it (plain
 * `vite dev` in a browser) we fall back to localStorage so the frontend stays
 * verifiable in Chrome for everything except the Rust boundary itself.
 */
export const isDesktop = typeof (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ !== 'undefined';

// ---- API base -------------------------------------------------------------
// A re-resolvable ref, not a one-shot promise: the sidecar's port is ephemeral
// and changes on every respawn, so a cached base would point at a dead port for
// the rest of the session with no error surfaced.
let base: string | null = null;
let failure: string | null = null;
const waiters: Array<{ resolve: (v: string) => void; reject: (e: Error) => void }> = [];

function settle() {
	while (waiters.length) {
		const w = waiters.shift()!;
		if (base) w.resolve(base);
		else if (failure) w.reject(new Error(failure));
	}
}

export function apiBase(): Promise<string> {
	if (base) return Promise.resolve(base);
	if (failure) return Promise.reject(new Error(failure));
	return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
}

if (isDesktop) {
	void listen<{ base: string }>('sidecar-ready', (e) => {
		base = e.payload.base;
		failure = null;
		settle();
	});
	void listen<{ reason: string }>('sidecar-failed', (e) => {
		base = null;
		failure = e.payload.reason;
		// Terminal failure must reject, not hang: a pending promise would leave
		// every tab at loading===true with no error and no recovery.
		settle();
	});
	void invoke<string | null>('api_base').then((b) => {
		if (b && !base) { base = b; settle(); }
	});
} else {
	base = import.meta.env.VITE_API_BASE ?? 'http://localhost:5172';
}

// ---- localStorage fallback store -----------------------------------------
const LS_TABS = 'findata.tabs';
const LS_STATE = 'findata.app-state';
const LS_WL = 'findata.watchlists';

function lsGet<T>(key: string, fallback: T): T {
	try { return JSON.parse(localStorage.getItem(key) ?? '') as T; }
	catch { return fallback; }
}
const lsSet = (key: string, v: unknown) => localStorage.setItem(key, JSON.stringify(v));

const browserStore = {
	tabsList: async (): Promise<TabRow[]> =>
		lsGet<TabRow[]>(LS_TABS, []).slice().sort((a, b) => a.position - b.position),
	tabsCreate: async (id: string, kind: TabKind, state: string): Promise<TabRow> => {
		const rows = lsGet<TabRow[]>(LS_TABS, []);
		const position = rows.reduce((m, r) => Math.max(m, r.position), -1) + 1;
		const row = { id, kind, position, state };
		lsSet(LS_TABS, [...rows, row]);
		return row;
	},
	tabsUpdateState: async (id: string, state: string): Promise<void> => {
		const rows = lsGet<TabRow[]>(LS_TABS, []);
		if (!rows.some((r) => r.id === id)) return;   // never resurrect
		lsSet(LS_TABS, rows.map((r) => (r.id === id ? { ...r, state } : r)));
	},
	tabsClose: async (id: string): Promise<void> =>
		lsSet(LS_TABS, lsGet<TabRow[]>(LS_TABS, []).filter((r) => r.id !== id)),
	appStateGet: async (key: string): Promise<string | null> =>
		lsGet<Record<string, string>>(LS_STATE, {})[key] ?? null,
	appStateSet: async (key: string, value: string): Promise<void> =>
		lsSet(LS_STATE, { ...lsGet<Record<string, string>>(LS_STATE, {}), [key]: value }),
	watchlistsList: async (): Promise<Watchlist[]> => lsGet<Watchlist[]>(LS_WL, []),
	watchlistsCreate: async (name: string): Promise<Watchlist> => {
		const w = { id: crypto.randomUUID(), name: name.trim(), symbols: [] };
		lsSet(LS_WL, [...lsGet<Watchlist[]>(LS_WL, []), w]);
		return w;
	},
	watchlistsUpdate: async (id: string, name?: string, symbols?: string[]): Promise<Watchlist> => {
		const rows = lsGet<Watchlist[]>(LS_WL, []).map((w) =>
			w.id === id ? { ...w, ...(name !== undefined ? { name } : {}), ...(symbols !== undefined ? { symbols } : {}) } : w,
		);
		lsSet(LS_WL, rows);
		return rows.find((w) => w.id === id)!;
	},
	watchlistsDelete: async (id: string): Promise<void> =>
		lsSet(LS_WL, lsGet<Watchlist[]>(LS_WL, []).filter((w) => w.id !== id)),
};

const tauriStore = {
	tabsList: () => invoke<TabRow[]>('tabs_list'),
	tabsCreate: (id: string, kind: TabKind, state: string) =>
		invoke<TabRow>('tabs_create', { id, kind, state }),
	tabsUpdateState: (id: string, state: string) =>
		invoke<void>('tabs_update_state', { id, state }),
	tabsClose: (id: string) => invoke<void>('tabs_close', { id }),
	appStateGet: (key: string) => invoke<string | null>('app_state_get', { key }),
	appStateSet: (key: string, value: string) => invoke<void>('app_state_set', { key, value }),
	watchlistsList: () => invoke<Watchlist[]>('watchlists_list'),
	watchlistsCreate: (name: string) => invoke<Watchlist>('watchlists_create', { name }),
	watchlistsUpdate: (id: string, name?: string, symbols?: string[]) =>
		invoke<Watchlist>('watchlists_update', { id, name: name ?? null, symbols: symbols ?? null }),
	watchlistsDelete: (id: string) => invoke<void>('watchlists_delete', { id }),
};

export const desktop = isDesktop ? tauriStore : browserStore;
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/composables/useDesktop.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/composables/useDesktop.ts frontend/src/composables/useDesktop.test.ts frontend/package.json frontend/package-lock.json
git commit -m "feat(frontend): desktop bridge with browser fallback

The API base is re-resolvable rather than a one-shot promise because the
sidecar's port is ephemeral and changes on respawn. Terminal failure rejects
so pending fetches surface an error instead of hanging at loading===true.
The localStorage fallback keeps \`vite dev\` in Chrome a valid target."
```

---

### Task 10: `useApi.ts` — runtime base and dead-code removal

**Files:**
- Modify: `frontend/src/composables/useApi.ts:1-19,74-101`

**Interfaces:**
- Consumes: `apiBase()` from Task 9.
- Produces: unchanged signatures for `fetchUnderlying`, `fetchExpiry`, `fetchStrikes`, `fetchOption`, `fetchMarketcycle`, `fetchQuotes`, `fetchNews`. `Watchlist` type re-exported from `useDesktop`.

- [ ] **Step 1: Replace the module-level BASE with a per-request resolve**

Replace `useApi.ts:1-19` with:

```ts
import { apiBase } from './useDesktop';

export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };
export type OptionResponse = { bars: Bar[]; expiry: string };

async function get<T>(path: string): Promise<T> {
	// Resolved per request: the sidecar port is ephemeral and changes on every
	// respawn, so this must not be captured once at module load.
	const base = await apiBase();
	const r = await fetch(`${base}${path}`);
	let body: unknown;
	try {
		body = await r.json();
	} catch {
		body = { message: `HTTP ${r.status}` };
	}
	if (!r.ok) {
		const msg = (body as { message?: string }).message ?? `HTTP ${r.status}`;
		throw new Error(msg);
	}
	return body as T;
}
```

- [ ] **Step 2: Delete the watchlist HTTP surface**

Remove from `useApi.ts`: the `send()` helper, `fetchWatchlists`, `createWatchlist`, `updateWatchlist`, `deleteWatchlist`, and the `WatchlistsResponse` type including its `persistent` field. Replace the `Watchlist` type declaration with a re-export so existing importers keep working:

```ts
export type { Watchlist } from './useDesktop';
```

- [ ] **Step 3: Verify nothing still references the removed exports**

Run: `cd frontend && npx vue-tsc -b && find src -name '*.js' -delete`
Expected: errors only in `useWatchlists.ts` (fixed in Task 12). Note those, do not fix them here.

- [ ] **Step 4: Run the existing suites**

Run: `cd frontend && npx vitest run`
Expected: `chartPanes`, `replay`, `time`, `watchlistQuote` and `useDesktop` all pass — none import the removed functions.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/composables/useApi.ts
git commit -m "refactor(frontend): resolve the API base per request

Deletes the watchlist HTTP surface, which is now Tauri commands."
```

---

### Task 11: `useExplorer` — per-instance guards and suspension

The correctness fix at the heart of this change. Two live tabs currently share module-level counters, and a stale response strands `loading = true` forever.

**Files:**
- Modify: `frontend/src/composables/useExplorer.ts:42-45,47,151-154,196-202`
- Create: `frontend/src/composables/useExplorer.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `useExplorer(settings: () => Settings, isActive: () => boolean)` — the second parameter is new and required.

- [ ] **Step 1: Write the failing test**

Create `frontend/src/composables/useExplorer.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { effectScope } from 'vue';
import type { Settings } from './useSettings';

const deferred = () => {
	let resolve!: (v: unknown) => void;
	const promise = new Promise((r) => { resolve = r; });
	return { promise, resolve };
};

const bar = (t: number) => ({ t, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 });

const gates: Array<ReturnType<typeof deferred>> = [];
vi.mock('./useApi', () => ({
	fetchUnderlying: vi.fn(() => {
		const d = deferred();
		gates.push(d);
		return d.promise;
	}),
	fetchExpiry: vi.fn(() => Promise.resolve('2026-08-15')),
	fetchStrikes: vi.fn(() => Promise.resolve([500])),
	fetchOption: vi.fn(() => Promise.resolve({ bars: [], expiry: '2026-08-15' })),
	fetchMarketcycle: vi.fn(() => Promise.resolve({ fast: [], mid: [], slow: [] })),
}));

const settings = (symbol: string): Settings => ({
	symbol, date: '2026-08-07', timeframe: 'minute', ctype: 'call',
	showPrice: true, showVolume: true, showMc: true,
	replay: { enabled: false, speedSec: 2 },
});

describe('useExplorer instance isolation', () => {
	beforeEach(() => { gates.length = 0; });

	it('two concurrent instances both finish loading with their own bars', async () => {
		const { useExplorer } = await import('./useExplorer');
		const scope = effectScope();
		scope.run(() => {
			const a = useExplorer(() => settings('SPY'), () => true);
			const b = useExplorer(() => settings('QQQ'), () => true);

			void a.loadUnderlying();
			void b.loadUnderlying();

			// Resolve out of order: A's request started first but lands second.
			// With module-level counters, B's load bumps the shared counter and
			// A's response is discarded at the seq check — including the
			// `finally` that clears `loading`, stranding a permanent spinner.
			return Promise.resolve().then(async () => {
				gates[1].resolve([bar(2)]);
				gates[0].resolve([bar(1)]);
				await new Promise((r) => setTimeout(r, 0));

				expect(a.loading.value).toBe(false);
				expect(b.loading.value).toBe(false);
				expect(a.underlyingBars.value).toHaveLength(1);
				expect(b.underlyingBars.value).toHaveLength(1);
				expect(a.underlyingBars.value[0].t).toBe(1);
				expect(b.underlyingBars.value[0].t).toBe(2);
			});
		});
		scope.stop();
	});
});
```

Asserting `loading === false` on **both** matters: a half-fix that clears `loading` unconditionally would pass a non-interference-only assertion.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/composables/useExplorer.test.ts`
Expected: FAIL — `a.loading.value` is `true` and `a.underlyingBars.value` is empty.

- [ ] **Step 3: Move the counters into the closure**

In `useExplorer.ts`, delete lines 42-45 and add the declarations as the first lines inside the factory:

```ts
export function useExplorer(settings: () => Settings, isActive: () => boolean) {
	// Per-instance, NOT module-level: with N live tabs a shared counter means a
	// fetch in tab B invalidates tab A's in-flight response — and because the
	// `finally` that clears `loading` is guarded by the same check, tab A is
	// left with a permanent spinner, no error and no recovery path.
	let strikesSeq = 0;
	let optionSeq = 0;
	let underlyingSeq = 0;
	// NOT a stale-request guard: a monotonic id suffix for trade records. It is
	// per-instance only because trade ids need per-tab uniqueness.
	let tradeSeq = 0;
```

- [ ] **Step 4: Gate the replay clock on `isActive`**

Replace `scheduleTick` (currently lines 151-154):

```ts
	function scheduleTick() {
		clearTimer();
		// A hidden tab is never unmounted under v-show, so onScopeDispose never
		// fires and the cursor would keep advancing invisibly.
		if (!isActive()) return;
		timer = setTimeout(tick, settings().replay.speedSec * 1000);
	}
```

And add a watcher beside the existing `watch(playing)` at line 196:

```ts
	// Suspension is tracked separately from `playing`: watch(playing) and
	// confirmReplayTrade treat `playing` as user-visible state, so pausing by
	// setting it false would lose "was playing" across a tab switch.
	watch(isActive, (active) => {
		if (active && playing.value) scheduleTick();
		else if (!active) clearTimer();
	});
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/composables/useExplorer.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/composables/useExplorer.ts frontend/src/composables/useExplorer.test.ts
git commit -m "fix(explorer): per-instance sequence guards and clock suspension

Module-level counters were correct with exactly one explorer. With N live
tabs, a fetch in tab B invalidates tab A's in-flight response, and because
the finally that clears loading is guarded by the same seq check, tab A is
stranded at loading===true with no error and no recovery."
```

---

### Task 12: `useWatchlists` — singleton, Tauri transport, refcounted polling

**Files:**
- Modify: `frontend/src/composables/useWatchlists.ts` (substantial rewrite)
- Modify: `frontend/src/components/WatchlistPanel.vue`

**Interfaces:**
- Consumes: `desktop` from Task 9.
- Produces: `export const useWatchlists = createGlobalState(() => ({ ... }))` — same public members as today minus `storeMode`, `storeReady` and `retryProbe`, plus `registerVisible(): () => void` returning an unregister function.

- [ ] **Step 1: Convert to a true singleton**

Wrap the factory. It is currently a plain function creating fresh refs per call, so N calls would give N poll timers, N startup probes, and a shared `quotesSeq` discarding each other's responses.

```ts
import { createGlobalState } from '@vueuse/core';

export const useWatchlists = createGlobalState(() => {
	// ... existing body ...
});
```

- [ ] **Step 2: Replace the store-mode branch with the Tauri transport**

Delete `storeMode`, `storeReady`, `retryProbe`, `localState`, the `watch(watchlists, ...)` localStorage mirror, and every `if (storeMode.value === 'remote')` branch. Load becomes:

```ts
	async function load() {
		try {
			watchlists.value = await desktop.watchlistsList();
			pruneSelection();
		} catch (e) {
			console.error('watchlist load failed', e);
		}
	}
```

and `persist` loses its mode check:

```ts
	async function persist(id: string, op: () => Promise<unknown>) {
		try {
			await enqueue(id, op);
		} catch (e) {
			console.error('watchlist write failed; resyncing', e);
			try { watchlists.value = await desktop.watchlistsList(); }
			catch (e2) { console.error('resync failed; keeping optimistic state', e2); }
		}
	}
```

Rewire the four mutations to `desktop.watchlistsCreate/Update/Delete`.

- [ ] **Step 3: Move UI prefs from localStorage into `app_state`**

Replace the `useStorage<Ui>('findata.watchlist-ui', ...)` at line 28. `columnOpen` leaves the blob entirely — it becomes per-tab state in Task 13.

```ts
	type Ui = {
		selectedIds: string[] | null;
		autoRefresh: boolean;
		collapsed: Record<string, boolean>;
	};
	const UI_DEFAULTS: Ui = { selectedIds: null, autoRefresh: true, collapsed: {} };
	const ui = ref<Ui>({ ...UI_DEFAULTS });

	void desktop.appStateGet('watchlist_ui').then((raw) => {
		if (!raw) return;
		try { ui.value = { ...UI_DEFAULTS, ...JSON.parse(raw) }; }
		catch { /* keep defaults */ }
	});
	watch(ui, (v) => void desktop.appStateSet('watchlist_ui', JSON.stringify(v)), { deep: true });
```

- [ ] **Step 4: Refcount visible consumers**

`useDocumentVisibility()` is window-level and does not change when a tab is hidden. Add beside it:

```ts
	// The store is a singleton serving N panels, so "is anything showing me?"
	// is a count, not a boolean.
	const visibleCount = ref(0);
	function registerVisible(): () => void {
		visibleCount.value++;
		let done = false;
		return () => { if (!done) { done = true; visibleCount.value--; } };
	}
```

and change `shouldPoll` (line 161) to:

```ts
	const shouldPoll = computed(() =>
		visibleCount.value > 0 && ui.value.autoRefresh && visible.value === 'visible');
```

Remove `onScopeDispose(clearTimer)` at line 195 — app-root scope never disposes, so it is dead, and `clearTimer` is already driven by the `shouldPoll` watcher.

- [ ] **Step 5: Update `WatchlistPanel.vue`**

Remove the `storeReady` / `storeMode` gated loading and retry UI, and call `registerVisible()` on mount:

```ts
import { onMounted, onBeforeUnmount } from 'vue';
let unregister: (() => void) | null = null;
onMounted(() => { unregister = props.wl.registerVisible(); });
onBeforeUnmount(() => { unregister?.(); unregister = null; });
```

- [ ] **Step 6: Verify**

Run: `cd frontend && npx vitest run && npx vue-tsc -b && find src -name '*.js' -delete`
Expected: all suites pass; typecheck clean.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/composables/useWatchlists.ts frontend/src/components/WatchlistPanel.vue
git commit -m "refactor(watchlists): true singleton over Tauri commands

The composable was a plain factory, so rendering the panel per tab would
have produced N instances sharing one module-level quotesSeq: N poll timers,
N probes, and responses discarding each other so prices freeze silently.
Polling is now refcounted on visible consumers, since useDocumentVisibility
is window-level and cannot see a v-show'd tab."
```

---

### Task 13: `useTabs.ts` — the tab store

**Files:**
- Create: `frontend/src/composables/useTabs.ts`
- Create: `frontend/src/composables/useTabs.test.ts`
- Modify: `frontend/src/composables/useSettings.ts`

**Interfaces:**
- Consumes: `desktop` from Task 9.
- Produces: `useTabs()` (a `createGlobalState` singleton) exposing `tabs: Ref<Tab[]>`, `activeId: Ref<string | null>`, `active: ComputedRef<Tab | null>`, `status: Ref<'loading' | 'ready' | 'error'>`, `init()`, `createTab(kind)`, `closeTab(id)`, `setActive(id)`, `patchState(id, partial)`, `flush()`, `title(tab)`. `export type Tab = { id: string; kind: TabKind; state: ReplayTabState | WatchlistTabState }`.

- [ ] **Step 1: Export `DEFAULTS` and the tab state types**

In `useSettings.ts`, change `const DEFAULTS` to `export const DEFAULTS` and add:

```ts
export interface ReplayTabState extends Settings {
	/** Was global UI state in `findata.watchlist-ui`; now per tab. */
	watchlistOpen: boolean;
}
export interface WatchlistTabState { name: string }

export const REPLAY_DEFAULTS: ReplayTabState = { ...DEFAULTS, watchlistOpen: false };
export const WATCHLIST_DEFAULTS: WatchlistTabState = { name: 'Watchlist' };
```

Keep `useSettings()` itself for now; it is deleted in Task 14 once nothing imports it.

- [ ] **Step 2: Write the failing test**

Create `frontend/src/composables/useTabs.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/time', async (orig) => ({
	...(await orig<typeof import('../lib/time')>()),
	maxAvailableDate: () => '2026-08-07',
}));

async function fresh() {
	vi.resetModules();
	localStorage.clear();
	delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
	return import('./useTabs');
}

describe('useTabs', () => {
	beforeEach(() => localStorage.clear());

	it('creates a default replay tab when the store is empty', async () => {
		const { useTabs } = await fresh();
		const t = useTabs();
		await t.init();
		expect(t.status.value).toBe('ready');
		expect(t.tabs.value).toHaveLength(1);
		expect(t.tabs.value[0].kind).toBe('replay');
		expect(t.activeId.value).toBe(t.tabs.value[0].id);
	});

	it('creates NOTHING when the store errors', async () => {
		const { useTabs } = await fresh();
		const { desktop } = await import('./useDesktop');
		vi.spyOn(desktop, 'tabsList').mockRejectedValueOnce(new Error('db down'));
		const t = useTabs();
		await t.init();
		expect(t.status.value).toBe('error');
		expect(t.tabs.value).toHaveLength(0);
	});

	it('clamps a persisted future date to the last available date', async () => {
		const { useTabs } = await fresh();
		const { desktop } = await import('./useDesktop');
		await desktop.tabsCreate('a', 'replay', JSON.stringify({ symbol: 'SPY', date: '2099-01-01' }));
		const t = useTabs();
		await t.init();
		expect((t.tabs.value[0].state as { date: string }).date).toBe('2026-08-07');
	});

	it('backfills missing fields from defaults', async () => {
		const { useTabs } = await fresh();
		const { desktop } = await import('./useDesktop');
		await desktop.tabsCreate('a', 'replay', JSON.stringify({ symbol: 'QQQ' }));
		const t = useTabs();
		await t.init();
		const s = t.tabs.value[0].state as { symbol: string; timeframe: string };
		expect(s.symbol).toBe('QQQ');
		expect(s.timeframe).toBe('minute');
	});

	it('keeps a tab whose state is unparseable, hydrating from defaults', async () => {
		const { useTabs } = await fresh();
		const { desktop } = await import('./useDesktop');
		await desktop.tabsCreate('a', 'replay', 'not json{');
		const t = useTabs();
		await t.init();
		expect(t.tabs.value).toHaveLength(1);
		expect((t.tabs.value[0].state as { symbol: string }).symbol).toBe('SPY');
	});

	it('activates the right-hand neighbour when the active tab closes', async () => {
		const { useTabs } = await fresh();
		const t = useTabs();
		await t.init();
		const a = t.tabs.value[0].id;
		const b = await t.createTab('replay');
		const c = await t.createTab('replay');
		t.setActive(b);
		await t.closeTab(b);
		expect(t.activeId.value).toBe(c);
		expect(t.tabs.value.map((x) => x.id)).toEqual([a, c]);
	});

	it('activates the left-hand neighbour when the last tab closes', async () => {
		const { useTabs } = await fresh();
		const t = useTabs();
		await t.init();
		const a = t.tabs.value[0].id;
		const b = await t.createTab('replay');
		t.setActive(b);
		await t.closeTab(b);
		expect(t.activeId.value).toBe(a);
	});

	it('replaces the final tab with a fresh default rather than going tabless', async () => {
		const { useTabs } = await fresh();
		const t = useTabs();
		await t.init();
		const only = t.tabs.value[0].id;
		await t.closeTab(only);
		expect(t.tabs.value).toHaveLength(1);
		expect(t.tabs.value[0].id).not.toBe(only);
		expect(t.activeId.value).toBe(t.tabs.value[0].id);
	});

	it('derives titles from kind and state', async () => {
		const { useTabs } = await fresh();
		const t = useTabs();
		await t.init();
		expect(t.title(t.tabs.value[0])).toBe('▶ SPY');
		const w = await t.createTab('watchlist');
		expect(t.title(t.tabs.value.find((x) => x.id === w)!)).toBe('☰ Watchlist');
	});

	it('coalesces rapid patches into one write and cancels it on close', async () => {
		vi.useFakeTimers();
		const { useTabs } = await fresh();
		const { desktop } = await import('./useDesktop');
		const spy = vi.spyOn(desktop, 'tabsUpdateState');
		const t = useTabs();
		await t.init();
		const id = t.tabs.value[0].id;

		t.patchState(id, { symbol: 'AAPL' });
		t.patchState(id, { symbol: 'MSFT' });
		t.patchState(id, { symbol: 'NVDA' });
		expect(spy).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(400);
		expect(spy).toHaveBeenCalledTimes(1);
		expect(JSON.parse(spy.mock.calls[0][1]).symbol).toBe('NVDA');

		spy.mockClear();
		t.patchState(id, { symbol: 'TSLA' });
		await t.closeTab(id);
		await vi.advanceTimersByTimeAsync(400);
		expect(spy).not.toHaveBeenCalled();   // pending write cancelled by close
		vi.useRealTimers();
	});
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cd frontend && npx vitest run src/composables/useTabs.test.ts`
Expected: FAIL — cannot resolve `./useTabs`.

- [ ] **Step 4: Implement `useTabs.ts`**

```ts
import { ref, computed } from 'vue';
import { createGlobalState } from '@vueuse/core';
import { desktop, type TabKind, type TabRow } from './useDesktop';
import {
	REPLAY_DEFAULTS, WATCHLIST_DEFAULTS,
	type ReplayTabState, type WatchlistTabState,
} from './useSettings';
import { maxAvailableDate } from '../lib/time';

export type TabState = ReplayTabState | WatchlistTabState;
export type Tab = { id: string; kind: TabKind; state: TabState };

const DEBOUNCE_MS = 400;
const ACTIVE_KEY = 'active_tab_id';

function defaultsFor(kind: TabKind): TabState {
	return kind === 'replay' ? { ...REPLAY_DEFAULTS } : { ...WATCHLIST_DEFAULTS };
}

/**
 * Backfills missing fields and clamps the date. The clamp used to live in
 * App.vue's onMounted; it must run for BOTH creation and restore, or a fresh
 * install before Polygon publishes (~22:00 ET) opens on a date with no data.
 */
function hydrate(kind: TabKind, raw: string): TabState {
	let parsed: Record<string, unknown> = {};
	try {
		const v = JSON.parse(raw);
		if (v && typeof v === 'object') parsed = v as Record<string, unknown>;
	} catch {
		// Unparseable state hydrates from defaults and KEEPS the tab — dropping
		// it would lose the workspace permanently once the shorter list persists.
	}
	const state = { ...defaultsFor(kind), ...parsed } as TabState;
	if (kind === 'replay') {
		const s = state as ReplayTabState;
		const max = maxAvailableDate();
		if (!s.date || s.date > max) s.date = max;
	}
	return state;
}

export const useTabs = createGlobalState(() => {
	const tabs = ref<Tab[]>([]);
	const activeId = ref<string | null>(null);
	const status = ref<'loading' | 'ready' | 'error'>('loading');
	const active = computed(() => tabs.value.find((t) => t.id === activeId.value) ?? null);

	const timers = new Map<string, ReturnType<typeof setTimeout>>();

	function cancelPending(id: string) {
		const t = timers.get(id);
		if (t) { clearTimeout(t); timers.delete(id); }
	}

	function schedulePersist(id: string) {
		cancelPending(id);
		timers.set(id, setTimeout(() => {
			timers.delete(id);
			const tab = tabs.value.find((t) => t.id === id);
			if (!tab) return;
			void desktop.tabsUpdateState(id, JSON.stringify(tab.state))
				.catch((e) => {
					console.error('tab state write failed; retrying', e);
					schedulePersist(id);
				});
		}, DEBOUNCE_MS));
	}

	/** Force every pending write out — called on window close. */
	async function flush() {
		const ids = [...timers.keys()];
		ids.forEach(cancelPending);
		await Promise.all(ids.map((id) => {
			const tab = tabs.value.find((t) => t.id === id);
			return tab ? desktop.tabsUpdateState(id, JSON.stringify(tab.state)) : Promise.resolve();
		}));
	}

	async function init() {
		status.value = 'loading';
		let rows: TabRow[];
		try {
			rows = await desktop.tabsList();
		} catch (e) {
			// A failed list is NOT an empty list. Creating a default here would
			// orphan the user's real tabs behind a fresh one and persist it.
			console.error('tabs_list failed', e);
			status.value = 'error';
			return;
		}
		tabs.value = rows.map((r) => ({ id: r.id, kind: r.kind, state: hydrate(r.kind, r.state) }));
		status.value = 'ready';

		if (tabs.value.length === 0) {
			await createTab('replay');
			return;
		}
		const saved = await desktop.appStateGet(ACTIVE_KEY).catch(() => null);
		activeId.value = tabs.value.some((t) => t.id === saved) ? saved : tabs.value[0].id;
	}

	async function createTab(kind: TabKind): Promise<string> {
		const id = crypto.randomUUID();
		const state = defaultsFor(kind);
		if (kind === 'replay') (state as ReplayTabState).date = maxAvailableDate();
		tabs.value = [...tabs.value, { id, kind, state }];
		setActive(id);
		// Structural writes are immediate — they must survive a hard kill.
		await desktop.tabsCreate(id, kind, JSON.stringify(state));
		return id;
	}

	async function closeTab(id: string) {
		cancelPending(id);
		const idx = tabs.value.findIndex((t) => t.id === id);
		if (idx === -1) return;
		const remaining = tabs.value.filter((t) => t.id !== id);
		tabs.value = remaining;
		await desktop.tabsClose(id);

		if (remaining.length === 0) {
			await createTab('replay');
			return;
		}
		if (activeId.value === id) {
			setActive((remaining[idx] ?? remaining[idx - 1]).id);
		}
	}

	function setActive(id: string) {
		activeId.value = id;
		void desktop.appStateSet(ACTIVE_KEY, id).catch((e) => console.error('active write failed', e));
	}

	function patchState(id: string, partial: Partial<ReplayTabState> & Partial<WatchlistTabState>) {
		const tab = tabs.value.find((t) => t.id === id);
		if (!tab) return;
		tab.state = { ...tab.state, ...partial } as TabState;
		schedulePersist(id);
	}

	function title(tab: Tab): string {
		return tab.kind === 'replay'
			? `▶ ${(tab.state as ReplayTabState).symbol}`
			: `☰ ${(tab.state as WatchlistTabState).name}`;
	}

	return { tabs, activeId, active, status, init, createTab, closeTab, setActive, patchState, flush, title };
});
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd frontend && npx vitest run src/composables/useTabs.test.ts`
Expected: PASS, 10 tests.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/composables/useTabs.ts frontend/src/composables/useTabs.test.ts frontend/src/composables/useSettings.ts
git commit -m "feat(frontend): tab store with hydration and debounced persistence

A failed tabs_list is distinguished from an empty one — conflating them would
orphan the user's tabs behind a freshly persisted default. Unparseable state
keeps the tab and hydrates from defaults. The date clamp moved out of
App.vue's onMounted and now runs on both create and restore."
```

---

### Task 14: Component split — App shell, TabBar, ReplayTab, WatchlistTab

**Files:**
- Create: `frontend/src/components/TabBar.vue`
- Create: `frontend/src/components/ReplayTab.vue`
- Create: `frontend/src/components/WatchlistTab.vue`
- Modify: `frontend/src/App.vue` (248 lines → shell)
- Delete: `frontend/src/composables/useSettings.ts`'s `useSettings()` export

**Interfaces:**
- Consumes: `useTabs` (Task 13), `useExplorer(settings, isActive)` (Task 11), `useWatchlists` (Task 12).
- Produces: `ReplayTab.vue` props `{ tab: Tab; isActive: boolean }`; `TabBar.vue` props `{ tabs: Tab[]; activeId: string | null }`, emits `select`, `close`, `create`.

- [ ] **Step 1: `ReplayTab.vue`**

Move `TopBar`, the whole `<main>`, and `NewsModal` out of `App.vue`. All three are per-tab: `TopBar` binds this tab's settings and explorer, `NewsModal` binds `settings.symbol`. The tab's settings come from `props.tab.state`; every `update:*` handler calls `tabs.patchState(props.tab.id, ...)` instead of assigning to a global ref.

```vue
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import TopBar from './TopBar.vue';
import ChartStack from './ChartStack.vue';
import EntryPanel from './EntryPanel.vue';
import StatsPanel from './StatsPanel.vue';
import TradesTable from './TradesTable.vue';
import WatchlistPanel from './WatchlistPanel.vue';
import NewsModal from './NewsModal.vue';
import { useExplorer } from '../composables/useExplorer';
import { useWatchlists } from '../composables/useWatchlists';
import { useTabs, type Tab } from '../composables/useTabs';
import type { ReplayTabState } from '../composables/useSettings';
import type { Timeframe, ContractType } from '../composables/useSettings';

const props = defineProps<{ tab: Tab; isActive: boolean }>();

const tabs = useTabs();
const watchlists = useWatchlists();
const settings = computed(() => props.tab.state as ReplayTabState);
const explorer = useExplorer(() => settings.value, () => props.isActive);
const newsOpen = ref(false);

function patch(partial: Partial<ReplayTabState>) {
	tabs.patchState(props.tab.id, partial);
}

// Lazy first load: a restored tab fetches on first activation, not at boot.
// Six tabs loading eagerly would be six concurrent bursts (marketcycle alone is
// three upstream calls each) through one single-threaded sidecar.
let loadedOnce = false;
watch(() => props.isActive, (active) => {
	if (active && !loadedOnce) {
		loadedOnce = true;
		void explorer.loadUnderlying();
	}
}, { immediate: true });

function setDate(v: string) { if (v) { patch({ date: v }); void explorer.loadUnderlying(); } }
function setSymbol(v: string) { if (v) { patch({ symbol: v }); void explorer.loadUnderlying(); } }
function setTimeframe(v: Timeframe) {
	explorer.underlyingBars.value = [];
	explorer.entry.value = null;
	explorer.mc.value = null;
	patch({
		timeframe: v,
		// Replay is minute-only: switching to daily must clear it.
		replay: v === 'daily'
			? { ...settings.value.replay, enabled: false }
			: settings.value.replay,
	});
	void explorer.loadUnderlying();
}
function setReplayEnabled(v: boolean) { patch({ replay: { ...settings.value.replay, enabled: v } }); }
function setReplaySpeed(v: number) { patch({ replay: { ...settings.value.replay, speedSec: v } }); }
function onSetType(t: ContractType) { explorer.setType(t); patch({ ctype: t }); }
function onBeginReplayTrade(t: ContractType) { explorer.beginReplayTrade(t); patch({ ctype: t }); }

defineExpose({ explorer, settings });
</script>
```

The template is today's `App.vue` template with `settings` → `settings` (now a computed), the `@update:*` handlers pointing at the functions above, `:watchlist-open="settings.watchlistOpen"` / `@update:watchlist-open="(v) => patch({ watchlistOpen: v })"`, and `v-if="settings.watchlistOpen"` on `WatchlistPanel`.

- [ ] **Step 2: `WatchlistTab.vue` — placeholder**

```vue
<script setup lang="ts">
import type { Tab } from '../composables/useTabs';
defineProps<{ tab: Tab; isActive: boolean }>();
</script>

<template>
	<div class="watchlist-tab">
		<p>Watchlist workspace — coming in the next phase.</p>
	</div>
</template>

<style scoped>
.watchlist-tab {
	flex: 1; display: grid; place-items: center;
	color: var(--text-dimmer); background: var(--surface);
	border: 1px dashed var(--border); border-radius: var(--r); margin: 12px;
}
</style>
```

- [ ] **Step 3: `TabBar.vue`**

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { useTabs, type Tab } from '../composables/useTabs';
import type { TabKind } from '../composables/useDesktop';

defineProps<{ tabs: Tab[]; activeId: string | null }>();
const emit = defineEmits<{ select: [string]; close: [string]; create: [TabKind] }>();

const tabsStore = useTabs();
const menuOpen = ref(false);

function pick(kind: TabKind) {
	menuOpen.value = false;
	emit('create', kind);
}
</script>

<template>
	<div class="tabbar">
		<button
			v-for="t in tabs"
			:key="t.id"
			class="tab"
			:class="{ on: t.id === activeId }"
			@click="emit('select', t.id)"
		>
			<span class="label">{{ tabsStore.title(t) }}</span>
			<span class="x" title="Close tab" @click.stop="emit('close', t.id)">×</span>
		</button>

		<div class="plus-wrap">
			<button class="tab plus" title="New tab" @click="menuOpen = !menuOpen">+</button>
			<div v-if="menuOpen" class="menu">
				<button @click="pick('replay')">▶ Replay</button>
				<button @click="pick('watchlist')">☰ Watchlist</button>
			</div>
		</div>
	</div>
</template>

<style scoped>
.tabbar { display: flex; align-items: center; gap: 2px; padding: 4px 6px 0; background: var(--surface); border-bottom: 1px solid var(--border); }
.tab { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border: 1px solid transparent; border-bottom: none; border-radius: var(--r) var(--r) 0 0; background: transparent; color: var(--text-dimmer); cursor: pointer; font-size: 13px; }
.tab.on { background: var(--bg); border-color: var(--border); color: var(--text); }
.x { opacity: 0.5; padding: 0 2px; }
.x:hover { opacity: 1; color: var(--red, #ef4444); }
.plus-wrap { position: relative; }
.menu { position: absolute; top: 100%; left: 0; z-index: 20; display: flex; flex-direction: column; min-width: 140px; background: var(--surface); border: 1px solid var(--border); border-radius: var(--r); }
.menu button { padding: 8px 12px; text-align: left; background: none; border: none; color: var(--text); cursor: pointer; }
.menu button:hover { background: var(--bg); }
</style>
```

- [ ] **Step 4: `App.vue` becomes a shell**

```vue
<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue';
import TabBar from './components/TabBar.vue';
import ReplayTab from './components/ReplayTab.vue';
import WatchlistTab from './components/WatchlistTab.vue';
import { useTabs } from './composables/useTabs';
import type { TabKind } from './composables/useDesktop';

const tabs = useTabs();
const replayRefs = ref<Record<string, InstanceType<typeof ReplayTab> | null>>({});

function isEditableTarget(el: Element | null): boolean {
	if (!el) return false;
	const tag = el.tagName;
	if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
	return (el as HTMLElement).isContentEditable;
}

// Routed to the active tab only. A Watchlist tab makes Space a no-op rather
// than toggling some hidden replay tab's clock.
function onKeyDown(e: KeyboardEvent) {
	if (isEditableTarget(document.activeElement)) return;
	const tab = tabs.active.value;
	if (!tab || tab.kind !== 'replay') return;
	const inst = replayRefs.value[tab.id];
	if (!inst) return;
	const { explorer, settings } = inst as unknown as {
		explorer: ReturnType<typeof import('./composables/useExplorer').useExplorer>;
		settings: { value: { replay: { enabled: boolean } } };
	};
	if (e.key === ' ') {
		if (!settings.value.replay.enabled) return;
		e.preventDefault();
		explorer.playing.value = !explorer.playing.value;
	} else if (e.key === 'Escape') {
		if (explorer.activeTradeId.value !== null || !explorer.entry.value) return;
		e.preventDefault();
		explorer.clearEntry();
	}
}

onMounted(async () => {
	window.addEventListener('keydown', onKeyDown);
	await tabs.init();
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown));

// The last settings toggle before quitting would otherwise be lost to the
// 400ms debounce.
window.addEventListener('beforeunload', () => void tabs.flush());

const onCreate = (kind: TabKind) => void tabs.createTab(kind);
</script>

<template>
	<div class="app">
		<TabBar
			:tabs="tabs.tabs.value"
			:active-id="tabs.activeId.value"
			@select="tabs.setActive"
			@close="(id) => tabs.closeTab(id)"
			@create="onCreate"
		/>

		<div v-if="tabs.status.value === 'error'" class="fatal">
			Could not read saved tabs. Your workspace is intact on disk — restart the app.
			Nothing has been created or overwritten.
		</div>

		<template v-for="t in tabs.tabs.value" :key="t.id">
			<ReplayTab
				v-if="t.kind === 'replay'"
				v-show="t.id === tabs.activeId.value"
				:ref="(el) => (replayRefs[t.id] = el as never)"
				:tab="t"
				:is-active="t.id === tabs.activeId.value"
			/>
			<WatchlistTab
				v-else
				v-show="t.id === tabs.activeId.value"
				:tab="t"
				:is-active="t.id === tabs.activeId.value"
			/>
		</template>
	</div>
</template>

<style scoped>
.app { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
.fatal { margin: 12px; padding: 12px 14px; border: 1px solid var(--red, #ef4444); border-radius: var(--r); color: var(--red, #ef4444); }
</style>
```

- [ ] **Step 5: Remove the now-unused `useSettings()`**

Delete the `useSettings()` function from `useSettings.ts`, keeping `DEFAULTS`, `REPLAY_DEFAULTS`, `WATCHLIST_DEFAULTS` and every type export — `useExplorer.ts:14` imports `Settings` from there. Drop the now-unused `useStorage` import.

- [ ] **Step 6: Verify**

Run: `cd frontend && npx vitest run && npx vue-tsc -b && find src -name '*.js' -delete`
Expected: all suites pass, typecheck clean.

- [ ] **Step 7: Verify in the running app**

Run: `cd backend && npm run build && cd .. && npm run tauri dev`

Expected:
1. One Replay tab titled `▶ SPY`, chart loads.
2. `+` → `Replay` opens a second tab; change its symbol to QQQ; its title becomes `▶ QQQ` while tab 1 stays `▶ SPY`.
3. Switch between them — both charts render, neither shows a stuck spinner.
4. `+` → `Watchlist` opens `☰ Watchlist` with the placeholder body.
5. Close all tabs one by one; the last close immediately yields a fresh `▶ SPY`.
6. Quit and relaunch: the tabs and their symbols come back.
7. With tab 2 hidden, resize the window, then switch to it — the chart must render at the new size, not collapsed.

- [ ] **Step 8: Commit**

```bash
git add frontend/src/App.vue frontend/src/components/TabBar.vue frontend/src/components/ReplayTab.vue frontend/src/components/WatchlistTab.vue frontend/src/composables/useSettings.ts
git commit -m "feat(frontend): multi-tab shell

TopBar and NewsModal move into ReplayTab with the chart — both bind per-tab
settings and could not render from a shell that no longer owns settings.
Restored tabs load lazily on first activation rather than all at boot."
```

---

### Task 15: Migration script, repo cleanup, docs

**Files:**
- Create: `scripts/pg-to-sqlite.mjs`
- Delete: `deploy.sh`, `setup-local-postgres.sh`, `frontend/.env.example`
- Modify: `local.sh`, `CLAUDE.md`

**Interfaces:**
- Consumes: everything above.
- Produces: the user's 14 Postgres watchlists inside `app.db`.

- [ ] **Step 1: Write the migration script**

Uses the `psql` and `sqlite3` CLIs, sidestepping both the `pg` driver (deleted in Task 1) and Node's experimental `node:sqlite`.

Create `scripts/pg-to-sqlite.mjs`:

```js
#!/usr/bin/env node
// One-shot: copy watchlists from the dev Postgres into the Tauri app.db.
//
//   RUN ORDER MATTERS: launch the app once and quit it first. app.db and its
//   schema exist only after Rust has applied migration v1 — this script must
//   never create tables, or it would duplicate the DDL and leave user_version
//   unset so v1 later re-runs against existing tables.
//
//   Usage: POSTGRES_CONN=postgresql://app:...@localhost:5432/stock \
//              node scripts/pg-to-sqlite.mjs
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DB = join(homedir(), '.local/share/com.kaihive.findata/app.db');
const conn = process.env.POSTGRES_CONN;

if (!conn) { console.error('POSTGRES_CONN is required'); process.exit(1); }
if (!existsSync(DB)) {
    console.error(`${DB} not found — launch the app once and quit it first.`);
    process.exit(1);
}

const sql = `SELECT json_agg(row_to_json(t)) FROM
    (SELECT id, name, symbols, position FROM watchlists ORDER BY position, id) t`;
const raw = execFileSync('psql', [conn, '-tAc', sql], { encoding: 'utf8' }).trim();
const rows = JSON.parse(raw || '[]') ?? [];
console.log(`read ${rows.length} watchlists from postgres`);

const esc = (s) => `'${String(s).replace(/'/g, "''")}'`;
const stmts = [
    'PRAGMA busy_timeout = 5000;',
    'BEGIN;',
    // DO NOTHING, not INSERT OR REPLACE: the latter is idempotent only against
    // an untouched target — re-running after a rename in the app would silently
    // revert it to the Postgres snapshot.
    ...rows.map((r) =>
        `INSERT INTO watchlists (id, name, symbols, position) VALUES (` +
        `${esc(r.id)}, ${esc(r.name)}, ${esc(JSON.stringify(r.symbols))}, ${Number(r.position)}` +
        `) ON CONFLICT(id) DO NOTHING;`),
    'COMMIT;',
    'SELECT count(*) FROM watchlists;',
].join('\n');

const out = execFileSync('sqlite3', [DB], { input: stmts, encoding: 'utf8' }).trim();
console.log(`app.db now holds ${out} watchlists`);
```

- [ ] **Step 2: Run the migration**

```bash
npm run tauri dev     # launch once so migrations create app.db, then quit
POSTGRES_CONN="postgresql://app:local_dev_pw@localhost:5432/stock" node scripts/pg-to-sqlite.mjs
```

Expected: `read 14 watchlists from postgres` then `app.db now holds 14 watchlists`.

Re-run it once to confirm idempotence: the second run must still report 14.

- [ ] **Step 3: Delete the retired deployment surface**

```bash
git rm deploy.sh setup-local-postgres.sh frontend/.env.example
```

The `dev-postgres` container is deliberately left running — it is shared with other projects. Retiring the `stock` database is the user's call, separately.

- [ ] **Step 4: Rewrite `local.sh`**

```bash
#!/usr/bin/env bash
# Local dev entrypoint. `vite dev` alone is no longer a working target — the
# frontend calls invoke(), which only exists inside a Tauri webview.
#
#   ./local.sh              # tauri dev (builds the backend first)
#   ./local.sh --browser    # backend + vite only, for Chrome-based verification
#                           # (useDesktop falls back to localStorage there)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "${1:-}" == "--browser" ]]; then
    API_PORT="${API_PORT:-5172}"
    (cd "$ROOT/backend" && PORT="$API_PORT" npm run dev) &
    (cd "$ROOT/frontend" && VITE_API_BASE="http://localhost:$API_PORT" npm run dev) &
    trap 'kill 0' EXIT
    wait
else
    npm --prefix "$ROOT/backend" run build
    npm --prefix "$ROOT" run tauri dev
fi
```

- [ ] **Step 5: Update `CLAUDE.md`**

Rewrite these sections to match reality:

- **Repo layout** — three packages now: `backend/` (stateless sidecar), `frontend/` (Vue SPA), `src-tauri/` (Rust shell, owns `app.db`), plus a root `package.json` holding only the Tauri CLI. Remove "no monorepo tooling".
- **Commands** — `npm run tauri dev` from the root is the dev entrypoint; `./local.sh --browser` is the fallback for Chrome-based verification; `cargo test` from `src-tauri/`.
- **Required env** — `~/.config/com.kaihive.findata/env` holding `MASSIVE_API_KEY`. Delete `VITE_API_BASE`, `API_PORT=5172`, `CORS_ORIGIN`, `GCP_DEPLOY_BUCKET`.
- **Backend architecture** — seven route modules (drop `/watchlists`), stateless, loopback-only, `PORT=0` + `FINDATA_PORT=` stdout handshake.
- **Frontend architecture** — `useTabs` owns tabs; each Replay tab owns a `useExplorer`; `useWatchlists` is a `createGlobalState` singleton. **The seq counters are per-instance now** — replace the existing module-level description, and note `tradeSeq` is an id suffix, not a guard.
- **Add a gotcha:** `vue-tsc -b` emits `.js` twins into `frontend/src/` that shadow the `.ts` sources in Vite and vitest; delete them after any build.

- [ ] **Step 6: Full verification**

```bash
cd backend && npm test && cd ../src-tauri && cargo test && cd ../frontend && npx vitest run && npx vue-tsc -b && find src -name '*.js' -delete
cd .. && npm run build
```

Expected: every suite green, and `npm run build` produces a `.deb` under `src-tauri/target/release/bundle/deb/`.

Install and run it:

```bash
sudo dpkg -i src-tauri/target/release/bundle/deb/FinData_1.0.0_amd64.deb
findata &
sleep 5 && pgrep -af api.mjs      # exactly one
pkill -9 findata
sleep 3 && pgrep -af api.mjs      # nothing — heartbeat reaped it
```

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "chore: retire the web deploy, migrate watchlists, update docs

pg-to-sqlite uses the psql/sqlite3 CLIs to avoid depending on the pg driver
this change deletes, and ON CONFLICT DO NOTHING so a re-run cannot revert a
rename made in the app. The dev-postgres container is left running; it is
shared with other projects."
```

---

## Self-Review

**Spec coverage.** Walked every spec section against the tasks: process model → 1, 2, 7, 8; instancing model → 11, 12, 13, 14; data model → 4, 5, 6; startup ordering → 8 (Rust) and 13 (frontend); tabs/lifecycle/suspension → 11, 13, 14; persistence writes → 13; cross-cutting refactors → 10, 11, 13; migration → 15; error handling → 7, 9, 13, 14; testing → every task plus 15's manual checklist; dev workflow → 9's fallback and 15's `local.sh`.

Two spec items had no task and are now folded in: the `beforeunload` flush (Task 14, Step 4) and CLAUDE.md's seq-counter description (Task 15, Step 5).

**Type consistency.** `TabRow`/`TabKind` are defined in Task 9 and consumed unchanged in 13 and 14. `Watchlist` is `{id, name, symbols}` in Rust (Task 6) and TS (Task 9) alike. `useExplorer(settings, isActive)` gains its second parameter in Task 11 and every call site in Task 14 passes it. `desktop.*` method names match one-to-one between the two store implementations in Task 9 and their Rust commands in Tasks 5–6.

**Known ordering constraint.** Task 10 leaves `useWatchlists.ts` with type errors until Task 12 lands — called out explicitly in Task 10 Step 3 so an implementer doesn't chase it. Tasks 10, 11 and 12 must run in order.
