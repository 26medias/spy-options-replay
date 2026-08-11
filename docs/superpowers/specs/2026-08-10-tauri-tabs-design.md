# Tauri desktop shell with multi-tab workspaces

**Date:** 2026-08-10
**Status:** approved design, revised after two-reviewer spec gate
**Supersedes deployment model of:** `2026-07-11-watchlists-design.md`

## Problem

The app is a single-page options-replay tool. It has accumulated genuinely reusable
machinery — charting, the MarketCycle indicator, replay, options-chain discovery,
live quotes, news — but exactly one place to use it: one symbol, one date, one
layout, all held in a single global `useSettings` / `useExplorer` pair.

We want several workspaces open at once, each with its own symbol/date/timeframe,
and we want the whole thing to be a desktop app rather than a browser page pointed
at a Cloud Function.

Three changes, one design because they are coupled:

1. **Shell** — wrap the app in Tauri 2, Linux target.
2. **Storage** — Postgres → SQLite, owned by the Tauri Rust side.
3. **UI** — a non-fixed tab bar, per-tab state, persisted across restarts.

The Watchlist tab's *contents* are explicitly out of scope; this phase builds the
tab type and its plumbing only.

## Decisions taken

| Decision | Choice |
|---|---|
| Web deploy (Cloud Function + GCS) | **Dropped.** Tauri is the only target. |
| Backend | **Node sidecar**, bundled. No Rust port of the routes. |
| SQLite owner | **Rust/Tauri.** The sidecar becomes stateless. |
| Sidecar packaging | **Stock `node` binary as `externalBin` + esbuild ESM bundle as a Tauri resource.** Not Node SEA — see below. |
| Sidecar port | **Ephemeral.** `PORT=0`, Node picks, prints it on stdout. |
| Hidden tabs | **Stay alive** (`v-show`), replay clock and polling suspended. |
| Per-tab persistence | **Settings only.** Bars, entry, trades, cursor are ephemeral. |
| Tab loading on restore | **Lazy.** Only the active tab loads at boot. |
| `useWatchlists` | **True module-level singleton.** |
| Watchlist tab body | **Empty placeholder** this phase. |
| Tauri CLI | Root `package.json` — the repo becomes **three** packages. |

### Why not Node SEA

The original design chose Node's single-executable feature. It is the wrong tool
here: SEA's injected main script must be **CommonJS**, and `backend/src/index.ts:61`
gates the entire listener behind

```ts
const isMain = import.meta.url === `file://${process.argv[1]}`;
```

Bundled to CJS, `import.meta` is empty, `isMain` is `false`, and the sidecar would
**start, register nothing, and exit 0** — which Rust reads as a clean shutdown.
SEA additionally forbids native addons permanently and resolves `require()` to
builtins only.

Shipping the **stock `node` binary** as the sidecar with the bundle as a resource
costs the same on disk (a SEA *is* a copy of `node`), keeps ESM so the entrypoint
needs no CJS conversion, drops the experimental flag and `postject`, and makes dev
and release run byte-identical code.

## Architecture

```
Tauri shell (Rust)                    ~/.local/share/com.kaihive.findata/
  ├─ owns app.db  ◄── rusqlite ────►  app.db   (tabs, app_state, watchlists)
  ├─ spawns node + api.mjs, PORT=0
  └─ hosts the webview  (origin: tauri://localhost)
        │
        ├── invoke()  →  Rust commands        — persistence only
        └── fetch()   →  127.0.0.1:PORT       — market data only, CORS-allowed
                             │
                         Node sidecar: today's Hono app, routes unchanged
                             │
                             └──►  Massive API
```

Rust owns everything local and durable; the sidecar owns everything upstream and
stateless; the webview owns presentation. The sidecar never touches a database
again, which is why `db.ts` is deleted rather than ported.

**The webview is cross-origin to the sidecar.** `tauri://localhost` → `http://127.0.0.1:PORT`
is a cross-origin request, so `hono/cors` **stays** — only the `CORS_ORIGIN` env
var goes, replaced by a literal allow-list of the Tauri origin. Deleting the CORS
middleware would fail every chart load with an opaque network error that reads as
"the sidecar is broken". If a non-null `app.security.csp` is ever set it must
include `connect-src 'self' http://127.0.0.1:* ipc: http://ipc.localhost`; the
default (`null`, nothing injected) is correct for this app.

**The sidecar binds loopback only.** `serve({ fetch, port })` at `index.ts:64`
passes no hostname, so it binds `0.0.0.0` — publishing an unauthenticated proxy
holding `MASSIVE_API_KEY` to the LAN. It must be
`serve({ fetch: app.fetch, port, hostname: '127.0.0.1' })`.

### Why a sidecar rather than a Rust port

`backend/src/lib/marketcycle.ts` is a faithful port of a pandas indicator, pinned
to `tests/fixtures/mc-golden.json` at 1e-9 tolerance. Porting it to Rust would be
the largest chunk of work in this project and would risk that numerical-equivalence
guarantee for no user-visible benefit.

### Why Rust owns SQLite

Tab restore happens at app boot. Behind the sidecar's HTTP API, every launch would
render an empty window until Node had booted. With Rust owning the database the tab
bar is populated from the first frame.

## Sidecar lifecycle

Spawned via `tauri-plugin-shell` (`app.shell().sidecar(...)`), which is required
for `externalBin` path resolution across dev and `.deb` layouts and for the
`CommandEvent` stream the port handshake depends on.

**Port + readiness are one mechanism.** Rust does *not* pick a port — that is a
TOCTOU race (bind, close, spawn; anything can take the port in the gap, and Node
then dies with `EADDRINUSE`). Instead the sidecar is spawned with `PORT=0`, Node
binds an ephemeral port, and its existing `serve()` callback at `index.ts:65`
prints a machine-readable line:

```
FINDATA_PORT=<n>
```

Rust parses that off `CommandEvent::Stdout`. Receiving the line *is* the proof the
listener is accepting connections, which is the readiness signal the first draft
lacked entirely — without it the webview routinely fires its first request into
`ECONNREFUSED` during Node's ~200–600 ms cold start.

**The `CommandEvent` receiver must always be drained**, even if events are only
logged. An undrained receiver fills the ~64 KB pipe buffer and the sidecar blocks
on its next stdout write, presenting as a mid-request hang.

**Restart changes the port.** On sidecar exit Rust respawns (max 3 attempts,
exponential backoff) and emits a `sidecar-ready` Tauri event carrying the new base
URL. The frontend's API base is therefore a **re-resolvable ref**, not a
once-resolved promise: `useDesktop` seeds it from an `api_base` command and
updates it on every `sidecar-ready` event. A one-shot promise would leave every
request pointing at a dead port for the rest of the session, with no banner,
because the sidecar *is* alive.

**Terminal failure must reject.** After the third failed spawn Rust emits
`sidecar-failed`. `useApi.get()` awaiting the base must then throw rather than
hang forever — otherwise every tab sits at `loading === true` with no error, the
same stuck state described under "Sequence guards" below.

**Orphan protection.** `tauri-plugin-shell` kills tracked children only on clean
exit paths; SIGKILL of the shell, a Rust panic, or a `tauri dev` hot-restart all
orphan the sidecar. `PR_SET_PDEATHSIG` is unavailable because the plugin exposes
no `pre_exec` hook. The portable fix lives in the sidecar: Rust passes its own PID
as `FINDATA_PARENT_PID`, and the Node process polls

```js
setInterval(() => { try { process.kill(ppid, 0) } catch { process.exit(0) } }, 2000);
```

This covers every kill path including the ones a pidfile cannot, and needs no
startup reaping. Note that reaping by process *name* would be actively dangerous
alongside `tauri-plugin-single-instance` and is rejected.

**Dev vs release.** `tauri dev` fails outright if `binaries/node-<triple>` is
absent and cannot build it. `sidecar.rs` branches on `cfg!(debug_assertions)`:
debug spawns the system `node` against `backend/dist/index.js` directly (fast
inner loop); release spawns the bundled `node` against the resource bundle. Both
paths use the same `PORT=0` + stdout handshake.

## Instancing model

This is the section the first draft got wrong, and it is the highest-risk part of
the work. Every piece of state must have exactly one documented home.

| Unit | Instancing | Notes |
|---|---|---|
| `useExplorer` | **Per replay tab** | All four module-level counters move into the closure. |
| `useTabs` | Singleton | Owns the ordered tab list and the active id. |
| `useWatchlists` | **Singleton** (`createGlobalState`) | One poll timer, one probe, one `quotesSeq`. |
| `WatchlistPanel` | Rendered per replay tab | Reads the singleton store; `@select-symbol` targets its own tab. |
| `TopBar`, `NewsModal` | **Per replay tab** | Both bind that tab's `settings`/`explorer`. |
| Watchlist column open | **Per-tab state** | Moves out of the shared UI blob. |
| Watchlist prefs (`selectedIds`, `autoRefresh`, `collapsed`) | Singleton, in `app_state` | Leaves localStorage entirely. |

`useWatchlists` today is a plain factory creating fresh refs per call — nothing
makes it a singleton. The first draft asserted singleton-ness to justify leaving
`quotesSeq` at module scope while simultaneously placing `WatchlistPanel` inside
the per-tab component, which would have produced N instances sharing one counter:
N poll timers, N startup probes, discarded responses freezing prices at last-good
with no error, and lost-update races from whole-object read-modify-write on one
`findata.watchlist-ui` localStorage key. It becomes a genuine singleton via
`createGlobalState`, and its `onScopeDispose(clearTimer)` at `useWatchlists.ts:195`
is rehomed — app-root scope never disposes.

`TopBar` and `NewsModal` sit *outside* `<main>` in today's `App.vue` but are
entirely per-tab (`TopBar` binds `settings`, `loading`, `errorMsg`, `playing`,
`atReplayEnd` plus eight `update:*` handlers; `NewsModal` binds `settings.symbol`).
They move into `ReplayTab.vue`. `App.vue` genuinely cannot render them.

## Component inventory

### Deleted

| Path | Reason |
|---|---|
| `backend/src/lib/db.ts` | Postgres pool; superseded by rusqlite |
| `backend/src/routes/watchlists.ts` | becomes Tauri commands |
| `backend/tests/watchlists.test.ts` | tests the deleted route |
| `setup-local-postgres.sh` | no Postgres |
| `deploy.sh` | both targets retired |
| `pg`, `@types/pg` in `backend/package.json` | unused after `db.ts` goes |
| `handler()` + the Node/Fetch adapter, `index.ts:34-58` | Cloud Functions entrypoint |
| the `isMain` guard, `index.ts:60-62` | the sidecar always serves |
| `closePool` import and SIGTERM hook, `index.ts:15,67` | no pool |
| `import 'dotenv/config'`, `index.ts:1` | reads `.env` from cwd (`$HOME` for a `.desktop` launch); Rust injects the env |
| `send()`, `fetchWatchlists`, `createWatchlist`, `updateWatchlist`, `deleteWatchlist`, `WatchlistsResponse.persistent` in `useApi.ts:74-101` | dead once `/watchlists` is a Tauri command |
| `storeMode`, `storeReady`, `retryProbe`, the `findata.watchlists` mirror in `useWatchlists.ts` | persistence is now always available |

`backend/package.json` also needs `main`, `gcp-build` and `engines: {node: 22}`
(the environment is Node 24) corrected or removed.

Deleting `storeMode`/`storeReady` is a `WatchlistPanel.vue` change too — they are
part of the composable's public return and the whole store is passed in as
`:wl="watchlists"`. Its loading state, retry affordance and `storeReady`-gated
empty states all collapse.

### New — Rust (`src-tauri/`, at repo root)

```
src-tauri/
  Cargo.toml            rusqlite { features = ["bundled"] }, tauri-plugin-shell,
                        tauri-plugin-single-instance
  tauri.conf.json
  binaries/node-x86_64-unknown-linux-gnu    (build artifact, gitignored)
  resources/api.mjs                          (esbuild bundle, gitignored)
  src/
    main.rs        — setup, migrations-before-window, command registration
    db.rs          — connection, pragmas, migrations
    tabs.rs        — tab commands
    watchlists.rs  — watchlist commands
    sidecar.rs     — spawn, stdout port handshake, restart, events
```

`tauri.conf.json` paths resolve relative to `src-tauri/`, so
`build.frontendDist = "../frontend/dist"`. `before*Command` runs with cwd = repo
root, so `beforeDevCommand = "npm --prefix frontend run dev"`. `devUrl =
http://localhost:5173` with Vite's `server.strictPort: true` — a silent port bump
otherwise breaks `tauri dev`. `bundle.externalBin = ["binaries/node"]`; Tauri
appends the target triple, which must match `rustc -Vv | grep host` exactly, and
the file must be executable. `bundle.targets = ["deb"]` — the Linux default
`"all"` also attempts AppImage, which needs network fetches and is the usual cause
of a build that fails after eight minutes.

Capabilities stay minimal: `core:default`. App-level `#[tauri::command]`s are not
ACL-gated in Tauri 2, and because the sidecar is spawned from Rust rather than the
webview, **no `shell:allow-execute` / `shell:allow-spawn` grant is needed** —
adding one would be a needless hole.

`vite.config.ts` sets `build.target: 'safari13'`; WebKitGTK 4.1 lags Chromium and
the default esbuild target can emit syntax it rejects.

### New — frontend

| File | Role |
|---|---|
| `components/TabBar.vue` | tab strip, close buttons, `+` menu |
| `components/ReplayTab.vue` | `TopBar` + today's `<main>` + `NewsModal` |
| `components/WatchlistTab.vue` | placeholder body this phase |
| `composables/useTabs.ts` | tab list, active id, create/close, debounced persist |
| `composables/useDesktop.ts` | typed `invoke()` wrappers; API base ref + events |

New deps in `frontend/package.json`: `@tauri-apps/api` (import from
`@tauri-apps/api/core` — `/tauri` is the v1 path and a common copy-paste failure).
The Tauri CLI lives in a new root `package.json`, making the repo three packages;
CLAUDE.md's "two independent npm packages, no monorepo tooling" line is updated.

## Data model

One SQLite file at `<app-data-dir>/app.db`. **Rust must `create_dir_all` that
directory first** — Tauri's `app_data_dir()` returns the path but does not create
it, so a fresh install otherwise dies with `SQLITE_CANTOPEN`. Same for
`app_config_dir()`.

Pragmas run immediately after `Connection::open`, **before any migration
transaction**: `journal_mode=WAL` errors with "cannot change into wal mode from
within a transaction" if the runner opens its transaction first. `foreign_keys=ON`
and `busy_timeout=5000` are **per-connection** and must be set on every open —
`foreign_keys` defaults to OFF and is a silent no-op inside a transaction. Note
the schema has no foreign keys, so that pragma is future-proofing, not protection.
`synchronous=NORMAL` pairs with WAL for desktop use.

```sql
CREATE TABLE tabs (
    id       TEXT PRIMARY KEY,
    kind     TEXT NOT NULL CHECK (kind IN ('replay','watchlist')),
    position INTEGER NOT NULL,
    state    TEXT NOT NULL             -- JSON blob, opaque to Rust
);

CREATE TABLE app_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL                -- active_tab_id, watchlist prefs
);

CREATE TABLE watchlists (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    symbols    TEXT NOT NULL,          -- JSON array of strings
    position   INTEGER NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
```

`updated_at` carries a default so inserts need not supply it — the Postgres
column had `DEFAULT now()`, which is why its absence from the migration script's
SELECT would otherwise have surfaced as a `NOT NULL` failure on the first row.

`tabs.state` is deliberately opaque: Rust stores and returns the string without
parsing. This preserves the `mergeDefaults` tolerance the frontend already relies
on — a tab's shape can gain fields without a schema migration.

**Migrations use `PRAGMA user_version`,** not a row in `app_state`: `app_state` is
itself created by migration v1, so reading a version row first requires handling
"table does not exist". `user_version` is readable on an empty file and can be set
inside the same transaction, making the migration atomic.

**`position` is assigned `MAX(position)+1`**, matching what the watchlists route
already does. `count()` would produce duplicates after any close (0,1,2 → close 1
→ new tab at `count()==2` → two rows at position 2 → `ORDER BY position` becomes
arbitrary and tab order silently changes across restarts). Closing does not
renumber; gaps are harmless. `tabs_list` returns rows ordered by `position`.

**Connection management:** a single `Connection` behind `State<Mutex<Connection>>`
— `rusqlite::Connection` is `!Sync`, and under WAL a pool only manufactures
`SQLITE_BUSY` for a single-user app. Keep the DB commands synchronous so a
`MutexGuard` is never held across an `.await`; a local SQLite write is microseconds.

`tabs_update_state` is an **UPDATE, never an UPSERT** — an upsert would resurrect
a tab closed while its debounced write was in flight.

Command surface: `tabs_list`, `tabs_create`, `tabs_update_state`, `tabs_close`,
`tabs_set_active`, `watchlists_list/create/update/delete`, `app_state_get/set`,
`api_base`. The frontend mints tab ids (`crypto.randomUUID()`); Rust assigns
`position` and returns the created row.

**Validation moves with the commands.** `routes/watchlists.ts:13-24` enforces name
≤ 64 chars, `^[A-Z.]{1,6}$` symbols, uppercase, dedupe, ≤ 100 per list. The
frontend only partially mirrors this — `renameList` merely trims — so the Rust
commands must carry the same contract or a 500-char name will persist and break
the panel layout.

### Replay tab state shape

```ts
type ReplayTabState = {
    symbol:     string;
    date:       string;                    // YYYY-MM-DD
    timeframe:  'minute' | 'daily';
    ctype:      'call' | 'put';
    showPrice:  boolean;
    showVolume: boolean;
    showMc:     boolean;
    replay:     { enabled: boolean; speedSec: number };
    watchlistOpen: boolean;                // was global UI state
};
```

Everything but `watchlistOpen` is exactly today's `Settings` (`useSettings.ts:14-27`).
`DEFAULTS` must be **exported** (it currently is not), and the `Settings`,
`ReplaySettings`, `Timeframe` and `ContractType` type exports need a home if
`useSettings.ts` is deleted rather than gutted — `useExplorer.ts:14` and `App.vue:10`
both import them.

Watchlist tab state is `{ name: string }`, defaulting to `'Watchlist'`.

Not persisted, by decision: loaded bars, MarketCycle series, discovered strikes,
selected entry, the option chain, the trade log, and the replay cursor.

## Behaviour

### Startup

1. Rust creates the app-data dir, opens `app.db`, sets pragmas, applies
   migrations — **all before the window is created.** Otherwise the webview's
   `onMounted` can fire `invoke('tabs_list')` against unmanaged state.
2. Rust spawns the sidecar (`PORT=0`) and waits for its stdout port line
   asynchronously — this does not gate the window.
3. The webview loads. `useTabs` calls `tabs_list`; the tab bar renders.
4. **Only if `tabs_list` returns `ok` *and* empty** is a default Replay tab
   created. A *failed* `tabs_list` shows a fatal banner and creates nothing.
5. The active tab loads its data once the API base resolves.

Step 4 is the difference between "first run" and "silently replaced the user's
workspace with a fresh default and persisted it". They must not be conflated.

**Restored non-active tabs do not fetch at boot** — each loads on first
activation. Six restored tabs loading eagerly would be six concurrent bursts
(marketcycle alone is three upstream calls each) through one single-threaded Node
process against Massive's rate limits. Since tabs stay alive after activation, the
cost is paid once.

**Dates are clamped at tab hydration.** `DEFAULTS.date` is `todayISO()`, and the
only thing making that usable today is `App.vue:46-51` clamping to
`maxAvailableDate()` on mount — which knows Polygon publishes ~22:00 ET. `App.vue`
no longer owns settings, so the clamp moves into tab hydration and must run for
**both** paths: created-from-`DEFAULTS` and restored-from-row. Without it, a fresh
install at 10:00 ET greets the user with "No data for SPY on this date."

### Tabs

- **Create:** `+` unfolds to `Replay` / `Watchlist`. Appended, activated,
  persisted immediately.
- **Close:** per-tab `×`. Activates the right-hand neighbour, or the left-hand
  one if it was last. Closing the final tab immediately creates a fresh default
  Replay tab — the app is never tabless. **This rule is owned by `useTabs` in the
  frontend, not Rust**; Rust only deletes the row. The first draft assigned it to
  both, which would have produced two implementations that drift.
- **Confirm on close when the tab has trades.** `×` is a zero-friction, no-undo
  control that otherwise discards a whole replay session.
- **Titles:** Replay → `▶ SPY`, live-updating. Watchlist → `☰ Watchlist`. Plain
  unicode, no icon font.
- **Order:** creation order. No drag-reorder this phase.

### Lifecycle and suspension

All tabs render under `v-show`. A hidden tab keeps its chart instances, bars and
pan/zoom.

Suspension needs an explicit mechanism, because nothing today supplies one:

- `useExplorer`'s replay clock is a self-rescheduling `setTimeout` chain
  (`:151-153`). Under `v-show` the tab is never unmounted, so
  `onScopeDispose(clearTimer)` at `:202` never fires and a hidden tab keeps
  advancing its cursor.
- `useWatchlists`' poll predicate uses `useDocumentVisibility()` (`:161`), which
  is **window**-level — hiding a tab does not change it.

Both composables take an explicit `isActive: () => boolean` getter, mirroring the
existing `settings: () => Settings` style. `useExplorer` gates `tick`/`scheduleTick`
on it; `useWatchlists` ANDs it into `shouldPoll` via a refcount of visible
consumers, since it is a singleton serving N panels.

**Suspension must not be implemented as `playing = false`.** `watch(playing)` at
`:196` and `confirmReplayTrade` at `:410` treat that as a user-visible state
change, so "was playing" would be lost on resume. Track suspension separately.

### Persistence writes

Structural changes (create, close, activate) write immediately — they must survive
a hard kill. Settings changes are debounced ~400 ms trailing **per tab**, writing
the whole blob with an in-flight guard so two writes cannot land out of order.

Three interactions the first draft missed:

- **Close cancels that tab's pending debounce.** Otherwise the write fires against
  a deleted row and retries forever.
- **Quit flushes pending debounces**, via `WindowEvent::CloseRequested`. Otherwise
  the last toggle before quitting is silently reverted on next launch.
- **A failed write retries on a timer**, not merely "on the next debounce tick" —
  with no subsequent edit, that tick never comes and the write is lost.

## Cross-cutting refactors

### Per-instance sequence guards (correctness bug)

`useExplorer.ts:42-45` declares `strikesSeq`, `optionSeq` and `underlyingSeq` at
module scope. Correct today with one explorer; broken with N.

The failure is worse than stale data. `useExplorer.ts:267` guards the reset:

```ts
} finally {
    if (seq === underlyingSeq) loading.value = false;
}
```

Tab A loads (seq 1); tab B loads before A resolves (`underlyingSeq` → 2); A's
response lands, `1 !== 2`, early-return at `:251` — and `:267` is guarded by the
same check, so **tab A's `loading` is never cleared**. Tab A shows a permanent
spinner, an empty chart, `errorMsg === null`, and no `mc`, with no user action
that recovers it short of changing a setting. `loadStrikes` (`:318`) and
`loadOption` (`:350`) share the shape but do not own `loading`, so they fail more
quietly.

These three counters move into the factory closure.

**`tradeSeq` is not a stale-request guard** — it is a monotonic id suffix,
`${Date.now()}-${tradeSeq++}` at `:385`. It moves into the closure too (trade ids
only need per-tab uniqueness), but must not be described as one of the guards, or
someone will later "fix" it back.

### Runtime API base

`useApi.ts:1` resolves `BASE` from `import.meta.env.VITE_API_BASE` at module load.
It becomes a ref fed by `useDesktop`, seeded from the `api_base` command and
updated on `sidecar-ready`. `get()` reads it per request and throws on
`sidecar-failed`. `send()` and the watchlist helpers are deleted rather than
migrated — they read the same module-level `BASE`.

### Development workflow

`invoke()` only exists inside a Tauri webview, so `npm run tauri dev` replaces
`vite dev`. `local.sh` becomes a thin wrapper over it; `API_PORT=5172`,
`VITE_API_BASE` and the `frontend/.env.example` entry all retire.

This costs the existing browser-based verification loop, which matters because
"build green ≠ feature works" is a standing rule here. **`useDesktop` therefore
detects `window.__TAURI_INTERNALS__` and falls back**, when absent, to a
localStorage-backed tab store plus a `VITE_API_BASE` pointing at a hand-started
backend. Roughly 30 lines, and it keeps `vite dev` in Chrome a valid target for
everything except the Rust boundary itself. Driving the real WebKitGTK window
needs `tauri driver` + `WebKitWebDriver`, which is out of scope this phase.

## Migration

### Pre-flight: localStorage (do this first, before deleting `deploy.sh`)

Under the old dual-deploy model the Cloud Function had **no database**, so
watchlists created in the deployed web app live only in that origin's
`localStorage` under `findata.watchlists`. The Tauri webview is a different origin
and will never read it, and retiring the web target removes the last way to reach
it.

**Before any deletion:** open the deployed app, and if
`localStorage['findata.watchlists']` is non-empty, export it to a JSON file for
import alongside the Postgres rows. `findata.watchlist-ui` and `findata.settings`
are not migrated — column/collapse prefs and the last symbol reset once,
deliberately.

### Postgres → SQLite

`scripts/pg-to-sqlite.ts` reads `POSTGRES_CONN` and copies
`id, name, symbols, position` into `app.db`. The dev Postgres holds 14 lists — 13
seeded plus one created by hand — so re-seeding from `setup-local-postgres.sh`'s
literals is rejected outright: it would silently drop the 14th.

Four constraints, all of which the first draft got wrong:

1. **Run order is: launch the app once, quit, then run the script.** `app.db` and
   its schema exist only after Rust has applied migration v1. The script must not
   create tables — that would duplicate DDL, contradict single-owner, and leave
   `user_version` unset so v1 later re-runs.
2. **`INSERT … ON CONFLICT(id) DO NOTHING`**, not `INSERT OR REPLACE`. The latter
   is idempotent only against an untouched target: migrate, rename a list in the
   app, re-run "just to be sure", and the rename is silently reverted.
3. **Set `busy_timeout` and refuse to run if it cannot take a write lock** —
   the app must not be running.
4. **Dependency ordering:** the script needs `pg`, which this same change deletes.
   Either run it before the dependency removal, or write it against the `psql` and
   `sqlite3` CLIs and sidestep both drivers.

### API key

Rust reads `MASSIVE_API_KEY` from `<app-config-dir>/env` (dotenv-style
`KEY=VALUE` lines, created `0600`) and injects it into the sidecar's environment
at spawn. It is never written to the webview or the database.

The `.deb` does **not** bundle `backend/.env` — that would ship the key
world-readable inside the package. A keyless install shows a banner naming the
exact path to create, since there is no settings UI this phase and the real
remedy is "quit, create the file, relaunch". The banner must say so.

## Error handling

| Failure | Behaviour |
|---|---|
| `app.db` unopenable / migration fails | Fatal dialog naming the path. No meaningful degraded mode. |
| `tabs_list` fails | Fatal-style banner. **Create nothing** — do not treat as empty. |
| Sidecar fails to spawn | Banner "market data unavailable"; tabs keep working. Retry ×3 with backoff, then `sidecar-failed`. |
| Sidecar exits after running | Respawn, new port, `sidecar-ready` event updates the base. |
| Terminal sidecar failure | API base throws; `useExplorer`'s catch at `:263` fires and `loading` clears. |
| Sidecar alive, route 500s | Unchanged — `errorMsg` in the affected tab only. |
| `MASSIVE_API_KEY` missing | Dedicated banner naming the config path. |
| `tabs_update_state` write fails | Retry on a timer; in-memory state stays authoritative. |
| Malformed `tabs.state` JSON | **Hydrate from `DEFAULTS`, keep the tab**, and rewrite the row. Dropping the tab loses the workspace permanently once the shortened list persists. |
| Second app instance | Prevented by `tauri-plugin-single-instance`. Two instances would clobber each other's tabs. |

## Testing

**Rust (`cargo test`, in-memory SQLite):** migrations apply from empty and are
idempotent; `user_version` bookkeeping; tab CRUD round-trips including `state`
blobs with unicode and embedded quotes; `position = MAX+1` after a close;
`tabs_update_state` does not resurrect a deleted row; watchlist validation limits.
Neighbour-activation is **not** tested here — the frontend owns that rule.

**Backend (vitest):** existing suites keep passing untouched, minus the deleted
`watchlists.test.ts`. `marketcycle.test.ts` remains the regression gate.

**Frontend (vitest, mocked `invoke`):** `useTabs` create/close/activate, title
derivation, the last-tab-closed rule, `ok(empty)` vs `err` on `tabs_list`,
debounce coalescing, close-cancels-debounce, malformed-state hydration.

Plus a regression test for the sequence guards asserting that with two concurrent
`useExplorer` instances **both** end with `loading === false` and populated
`underlyingBars`. Asserting only non-interference would let a half-fix pass that
clears `loading` unconditionally.

**Manual:** builds and runs as a `.deb`; tabs survive a restart; the sidecar dies
with the app and leaves no orphan (`pgrep -f api.mjs` after SIGKILL);
**resize the window with a background tab, then switch to it** — `v-show` +
`lightweight-charts` is a known-hazardous pairing, since a `display: none`
container is zero-sized and its `ResizeObserver` may report 0×0, leaving a
collapsed chart on return.

## Risks

**Orphan sidecars** are mitigated by the parent-PID heartbeat, but it is a poll —
up to 2 s of overlap after the shell dies.

**Memory with many live tabs.** Each holds `lightweight-charts` instances and full
bar arrays. Acceptable at the handful-of-tabs scale; the escape hatch is LRU
eviction, considered and rejected during design.

**`app.db` durability is a downgrade** from a Postgres container that was
separately dumpable to a single file in `~/.local/share`. No backup story this
phase; the file is trivially copyable and that should be noted to the user.

## Out of scope

Watchlist tab contents. Drag-reordering tabs. Windows/macOS builds. Auto-update.
Multi-window. `tauri driver` end-to-end tests. A settings UI for the API key. A
shared-secret header on the sidecar (loopback-only binding is the material fix;
the token is a ~15-line follow-up if local-process quota theft ever matters). Any
change to indicator math or option/strike route behaviour.
