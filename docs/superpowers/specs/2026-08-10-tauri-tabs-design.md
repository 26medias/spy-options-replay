# Tauri desktop shell with multi-tab workspaces

**Date:** 2026-08-10
**Status:** approved design, pending implementation plan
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

These were settled during design and are not open questions:

| Decision | Choice |
|---|---|
| Web deploy (Cloud Function + GCS) | **Dropped.** Tauri is the only target. |
| Backend | **Node sidecar**, bundled in the app. No Rust port of the routes. |
| SQLite owner | **Rust/Tauri.** The sidecar becomes stateless. |
| Hidden tabs | **Stay alive** (`v-show`), replay clock paused. |
| Per-tab persistence | **Settings only.** Bars, entry, trades, cursor are ephemeral. |
| Watchlist tab body | **Empty placeholder** this phase. |
| Sidecar packaging | **Node SEA single executable** (see Risks for the fallback). |

## Architecture

```
Tauri shell (Rust)                    ~/.local/share/com.kaihive.findata/
  ├─ owns app.db  ◄── rusqlite ────►  app.db   (tabs, app_state, watchlists)
  ├─ spawns the sidecar on a free port
  └─ hosts the webview
        │
        ├── invoke()  →  Rust commands     — persistence only
        └── fetch()   →  127.0.0.1:PORT    — market data only
                             │
                         Node sidecar: today's Hono app, routes unchanged
                             │
                             └──►  Massive API
```

The split is the point: **Rust owns everything local and durable, the sidecar owns
everything upstream and stateless, the webview owns presentation.** Neither side
reaches into the other's territory. In particular the sidecar never touches a
database again, which is why `db.ts` is deleted rather than ported.

### Why a sidecar rather than a Rust port

`backend/src/lib/marketcycle.ts` is a faithful port of a pandas indicator, pinned
to `tests/fixtures/mc-golden.json` at 1e-9 tolerance. Porting it to Rust would be
the single largest chunk of work in this project and would put that
numerical-equivalence guarantee at risk for no user-visible benefit. Keeping the
Node process keeps the golden test as the regression gate it already is.

### Why Rust owns SQLite rather than the sidecar

Tab restore happens at app boot. If the tabs lived behind the sidecar's HTTP API,
every launch would render an empty window until the Node process had booted and
bound its port. With Rust owning the database, the tab bar is populated from the
first frame and the sidecar's readiness only gates *data* loading, which already
has a loading state.

## Component inventory

### Deleted

| Path | Reason |
|---|---|
| `backend/src/lib/db.ts` | Postgres pool; superseded by rusqlite |
| `backend/src/routes/watchlists.ts` | becomes Tauri commands |
| `backend/tests/watchlists.test.ts` | tests the deleted route |
| `setup-local-postgres.sh` | no Postgres |
| `deploy.sh` | both targets retired (see below) |
| `pg` dependency in `backend/package.json` | unused after `db.ts` goes |

`deploy.sh` goes away entirely: `--frontend` (GCS bucket) has no target, and
`--api` (Cloud Function) is superseded by the sidecar. Anything worth keeping from
it belongs in the Tauri bundle config instead.

The frontend loses its Local-vs-Remote store branch: `storeMode`, `retryProbe`,
the `persistent: false` fallback and the `findata.watchlists` localStorage mirror
in `useWatchlists.ts` all collapse into a single always-available Tauri-backed
store. In `backend/src/index.ts`, the `watchlists` route registration, the
`closePool` shutdown hook and `CORS_ORIGIN` handling go with them.

### Development workflow changes

The frontend now calls `invoke()`, which only exists inside a Tauri webview, so
**`vite dev` in a plain browser is no longer a working dev target** — `npm run
tauri dev` replaces it. `local.sh` is rewritten accordingly: it becomes a thin
wrapper over `tauri dev`, which itself starts Vite and the sidecar. The fixed
`API_PORT=5172` convention retires, since Rust now allocates the port; the
frontend's `VITE_API_BASE` and its `.env.example` entry go with it.

This has a practical consequence worth stating plainly: browser-based verification
of frontend changes now means driving the Tauri window, not a `localhost:5173`
tab.

### New — Rust (`src-tauri/`)

```
src-tauri/
  Cargo.toml
  tauri.conf.json
  build.rs
  binaries/findata-api-x86_64-unknown-linux-gnu   (built artifact, gitignored)
  src/
    main.rs        — app setup, sidecar lifecycle, command registration
    db.rs          — connection, schema, migrations
    tabs.rs        — tab commands
    watchlists.rs  — watchlist commands
    sidecar.rs     — port allocation, spawn, env injection, shutdown
```

Kept small and split by concern so each file stays reviewable on its own.

### New — frontend

| File | Role |
|---|---|
| `components/TabBar.vue` | tab strip, close buttons, `+` menu |
| `components/ReplayTab.vue` | everything in today's `App.vue` `<main>` |
| `components/WatchlistTab.vue` | placeholder body this phase |
| `composables/useTabs.ts` | tab list, active id, create/close, debounced persist |
| `composables/useDesktop.ts` | typed wrappers over `invoke()`; API base resolution |

`App.vue` shrinks from 248 lines to a shell: tab bar, tab host, and the global
keydown handler routed to the active tab.

## Data model

One SQLite file at `<app-data-dir>/app.db`, `journal_mode=WAL`, `foreign_keys=ON`.

```sql
CREATE TABLE tabs (
    id       TEXT PRIMARY KEY,
    kind     TEXT NOT NULL CHECK (kind IN ('replay','watchlist')),
    position INTEGER NOT NULL,
    state    TEXT NOT NULL             -- JSON blob, opaque to Rust
);

CREATE TABLE app_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL                -- 'active_tab_id' lives here
);

CREATE TABLE watchlists (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    symbols    TEXT NOT NULL,          -- JSON array of strings
    position   INTEGER NOT NULL,
    updated_at INTEGER NOT NULL        -- unix seconds
);
```

`tabs.state` is deliberately an opaque JSON blob. Rust stores and returns the
string without parsing it. This preserves the `mergeDefaults` tolerance the
frontend already depends on in `useSettings`: a tab's shape can gain fields
without a schema migration, and an older row missing a field is backfilled by the
frontend's defaults on load. The cost — no SQL queries over tab contents — is not
a cost we care about at this scale.

`watchlists.symbols` is a JSON string rather than a child table for the same
reason and to keep the wire shape identical to today's `Watchlist` type, so
`useWatchlists.ts` needs no reshaping beyond its transport.

### Migrations

A `schema_version` value in `app_state`, applied in order on startup inside a
transaction. Version 1 is the schema above. The frontend never runs DDL.

### Replay tab state shape

```ts
type ReplayTabState = {
    symbol:     string;      // 'SPY'
    date:       string;      // 'YYYY-MM-DD'
    timeframe:  'minute' | 'daily';
    ctype:      'call' | 'put';
    showPrice:  boolean;
    showVolume: boolean;
    showMc:     boolean;
    replay:     { enabled: boolean; speedSec: number };
};
```

This is exactly today's `Settings` interface. `useSettings.ts`'s `DEFAULTS` become
the per-tab defaults; the composable itself is replaced by tab-owned state.

Watchlist tab state is `{ name: string }` this phase, defaulting to `'Watchlist'`.

Not persisted, by decision: loaded bars, MarketCycle series, discovered strikes,
selected entry, the option chain, the trade log, and the replay cursor. A restored
tab refetches exactly as a first load does today.

## Behaviour

### Startup

1. Rust opens/creates `app.db` and applies migrations.
2. Rust allocates a free port, spawns the sidecar with `PORT` and
   `MASSIVE_API_KEY` in its environment.
3. The webview loads. `useTabs` calls `tabs_list`; the tab bar renders immediately.
4. If `tabs_list` is empty, a default Replay tab is created with `DEFAULTS`.
5. `useDesktop` awaits `api_base`; the active tab then loads its data.

Steps 3 and 5 are independent — the tab bar does not wait on the sidecar.

### Tabs

- **Create:** `+` unfolds to `Replay` / `Watchlist`. The new tab is appended,
  becomes active, and is persisted immediately.
- **Close:** per-tab `×`. Closing the active tab activates its right-hand
  neighbour, or its left-hand one if it was last. **Closing the final tab
  immediately creates a fresh default Replay tab** — the app is never tabless,
  which is the same rule as an empty restore.
- **Titles:** Replay → `▶ SPY`, live-updating as the symbol changes.
  Watchlist → `☰ Watchlist`. Plain unicode glyphs, no icon-font dependency.
- **Order:** creation order. No drag-reordering this phase; the `position` column
  exists so adding it later is not a migration.

### Lifecycle

All tabs render under `v-show`. A hidden tab keeps its chart instances, its loaded
bars and the user's pan/zoom, so switching back is instant.

A hidden tab must **pause its replay clock and stop its MarketCycle and quote
polling**, and resume on reactivation. This is a hard requirement, not an
optimisation: an invisible tab advancing its replay cursor is both a CPU cost per
tab and a correctness surprise when the user returns to a jumped-forward cursor.

### Persistence writes

Settings change on every toggle and on every replay speed nudge. Writes to
`tabs_update_state` are debounced (~400 ms trailing) per tab. Tab
creation, closing and activation write immediately — those are structural and
must survive a hard kill.

## Cross-cutting refactors

### Per-instance sequence guards (correctness bug)

`useExplorer.ts:42-45` declares `strikesSeq`, `optionSeq`, `underlyingSeq` and
`tradeSeq` at module scope. This is correct today because exactly one explorer
exists. With two live tabs it breaks: a fetch started in tab B increments the
shared counter, so when tab A's older-but-still-valid response lands it fails its
`seq !== currentSeq` check and is silently discarded. Tab A then sits on stale or
empty data with no error shown.

**These four counters move inside the `useExplorer` factory closure.** The
existing comment in `CLAUDE.md` describing them as module-level guards is updated
to match.

`useWatchlists.ts:9`'s `quotesSeq` has the same shape but stays module-level: the
watchlist store remains a single global instance. This is called out so the
asymmetry reads as intentional.

### Runtime API base

`useApi.ts:1` resolves `BASE` from `import.meta.env.VITE_API_BASE` at module load.
The sidecar's port is not known until Rust allocates it, so `BASE` becomes
runtime-resolved: `useDesktop` exposes a promise for the base URL, and `useApi`'s
`get()` awaits it before its first request. Every existing `fetchX` signature is
unchanged — the change is confined to `get()`.

### Data migration from Postgres

The dev Postgres holds 14 watchlists, 13 seeded plus one created by hand. A
one-shot `scripts/pg-to-sqlite.ts` reads `POSTGRES_CONN`, reads
`SELECT id, name, symbols, position FROM watchlists`, and inserts them into
`app.db` with `INSERT OR REPLACE`. It is idempotent and safe to re-run.

Re-seeding from `setup-local-postgres.sh`'s literals is explicitly rejected: it
would silently drop the hand-created list.

The script runs once, manually, before `setup-local-postgres.sh` is deleted. The
`dev-postgres` container is not touched — it is shared with other projects, and
retiring the `stock` database is the user's call afterwards.

### API key handling

Rust reads `MASSIVE_API_KEY` from `<app-config-dir>/env` and injects it into the
sidecar's environment at spawn — it is never written into the webview or the
database. On first run, if that file is absent it is seeded from a bundled
`backend/.env` if one was included at build time; otherwise the app renders a
"missing API key" banner rather than letting every request fail as an opaque 500.

## Error handling

| Failure | Behaviour |
|---|---|
| `app.db` unopenable / migration fails | Fatal, with a dialog naming the path. The app has no meaningful degraded mode without its tabs. |
| Sidecar fails to spawn or exits | Banner: "market data unavailable". Tabs and the tab bar keep working. Rust restarts it at most 3 times with backoff, then stops and reports. |
| Sidecar alive, a route 500s | Unchanged from today — `errorMsg` in the affected tab only. |
| `MASSIVE_API_KEY` missing | Dedicated banner, distinct from a generic sidecar failure, since the fix is different. |
| A `tabs_update_state` write fails | Log and retry on the next debounce tick. In-memory state stays authoritative; the UI does not roll back under the user. |
| Malformed `tabs.state` JSON on load | That tab is dropped with a console warning rather than failing the whole restore. |

## Testing

**Rust (`cargo test`, in-memory SQLite):** migrations apply from empty and are
idempotent; tab CRUD round-trips including `state` blobs with unicode and
embedded quotes; closing the active tab picks the right neighbour; watchlist CRUD
round-trips; `schema_version` bookkeeping.

**Backend (vitest):** the existing suites all keep passing untouched, minus the
deleted `watchlists.test.ts`. `marketcycle.test.ts` remains the regression gate.

**Frontend (vitest):** `useTabs` — create/close/activate/title derivation, the
last-tab-closed rule, debounced persist coalescing, and malformed-state
tolerance — against a mocked `invoke`. Plus a regression test that two concurrent
`useExplorer` instances do not invalidate each other's in-flight requests; this
test fails against the current module-level counters, which is the point.

**Manual:** the app builds and runs as a `.deb`; tabs survive a restart; the
sidecar dies with the app and leaves no orphan process.

## Risks

**Sidecar packaging is the one soft spot.** Node's single-executable support is
still marked experimental, and the produced binary is large (~110 MB). If SEA
proves unworkable during implementation, the fallback is to ship the
esbuild-bundled `.js` as a Tauri resource and spawn the system `node` — fine on a
personal Linux machine, at the cost of a runtime dependency on Node being
installed. **The plan should sequence packaging early enough that discovering
this does not invalidate later work.**

**Orphan sidecar processes.** If the shell is killed with SIGKILL the child can
survive. Rust must kill the child on window close and on app exit, and should
additionally detect and reap a stale process on startup.

**Memory with many live tabs.** Each live tab holds `lightweight-charts`
instances and full bar arrays. Acceptable at the handful-of-tabs scale this is
designed for; if it bites, the escape hatch is the LRU-eviction option that was
considered and rejected during design.

## Out of scope

Watchlist tab contents. Drag-reordering tabs. Windows/macOS builds. Auto-update.
Multi-window. Any change to indicator math or the option/strike route behaviour.
