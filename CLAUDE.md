# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repo layout

A Tauri 2 desktop app (Linux) made of three packages:

- `backend/` — Hono API on Node. A **stateless** proxy over the upstream Massive market-data API (Polygon-compatible), shipped as a bundled sidecar. It owns no storage.
- `frontend/` — Vue 3 + Vite SPA using `lightweight-charts` for the candle/option/MC panes.
- `src-tauri/` — the Rust shell. Owns `app.db` (SQLite via rusqlite) and the sidecar's lifecycle.

Plus a root `package.json` holding only `@tauri-apps/cli`.

The split is the point: **Rust owns everything local and durable, the sidecar owns everything upstream and stateless, the webview owns presentation.** The sidecar never touches a database.

```
Tauri shell (Rust)                    ~/.local/share/com.kaihive.findata/
  ├─ owns app.db  ◄── rusqlite ────►  app.db   (tabs, app_state, watchlists, positions)
  ├─ spawns findata-node + api.mjs, PORT=0
  └─ hosts the webview  (origin: tauri://localhost)
        │
        ├── invoke()  →  Rust commands        — persistence only
        └── fetch()   →  127.0.0.1:PORT       — market data only, CORS-allowed
```

There is no web deploy. `deploy.sh`, the Cloud Function entrypoint and the GCS bucket target were all retired.

## Commands

From the repo root:

```bash
./local.sh              # tauri dev — builds the backend + sidecar first
./local.sh --browser    # backend + vite only, for Chrome-based verification
npm run tauri dev       # same as ./local.sh, if the artifacts are already built
npm run build           # backend tsc → sidecar bundle → tauri build (.deb)
./scripts/build-sidecar.sh   # rebuild just the sidecar artifacts
```

Backend (from `backend/`): `npm run dev` (tsx watch, reads `.env` via `--env-file`), `npm run build`, `npm test`, `npx vitest run tests/marketcycle.test.ts`.

Frontend (from `frontend/`): `npm run build`, `npx vitest run`, `npx vue-tsc -b`.

Rust (from `src-tauri/`): `cargo test`, `cargo build`.

No lint step. CI runs `tsc`/`vue-tsc`, `vitest` and `cargo test`.

**`vite dev` alone is not a working target** — the frontend calls `invoke()`, which only exists inside a Tauri webview. `useDesktop` detects `window.__TAURI_INTERNALS__` and falls back to a localStorage-backed store when absent, which is what makes `./local.sh --browser` usable in Chrome for everything except the Rust boundary.

### Two gotchas that waste real time

- **`vue-tsc -b` emits `.js` twins that shadow their `.ts` sources.** They are gitignored, but Vite resolves `vite.config.js` *before* `vite.config.ts`, and Vite/Vitest resolve `src/**/*.js` before the matching `.ts`. A stale twin makes your edit silently inert. After any `vue-tsc -b` or `npm run build`:
  ```bash
  find frontend/src -name '*.js' -delete && rm -f frontend/vite.config.js frontend/vite.config.d.ts
  ```
- **`./scripts/build-sidecar.sh` must have run before any `cargo` command.** `tauri_build::build()` copies `externalBin` entries next to the target binary and errors when one is missing; `src-tauri/binaries/` is gitignored.

## Required env

- `~/.config/com.kaihive.findata/env` → `MASSIVE_API_KEY=...` (dotenv-style, mode 0600). Rust reads it and injects it into the sidecar's environment at spawn; it is never written to the webview or the database. Missing it produces a banner naming the path, and the sidecar is deliberately **not** spawned.
- `backend/.env` → same key, for `./local.sh --browser` only.

The `.deb` does not bundle the key.

## Architecture

### Backend — seven route modules over a Massive API helper

`src/app.ts` exports the Hono app with no side effects; `src/index.ts` is the executable entry that calls `serve()` and installs the parent-death heartbeat. **Tests import `src/app.js`** — importing the entry would bind a real socket per test file and hang the vitest worker.

The sidecar contract:

- Spawned with `PORT=0`, so the OS picks the port. Rust choosing it would be a TOCTOU race.
- Prints `FINDATA_PORT=<n>` on stdout. Rust parses that line, and **receiving it is the readiness signal** — the listener is already accepting connections.
- Binds `127.0.0.1` explicitly. `serve()` defaults to `0.0.0.0`, which would publish an unauthenticated proxy holding `MASSIVE_API_KEY` to the LAN.
- Keeps `hono/cors` with a literal allow-list. The webview's origin is `tauri://localhost`, so every request to the sidecar is **cross-origin**; deleting the middleware fails every chart load with an opaque network error.
- Self-terminates when `FINDATA_PARENT_PID` disappears. `tauri-plugin-shell` only kills children on clean exit paths, so SIGKILL of the shell would otherwise orphan it.

All upstream calls go through `src/massive.ts:massive()`, which converts non-2xx responses into `HTTPException`s. Routes: `/underlying`, `/expirations`, `/strikes`, `/option`, `/option-series`, `/marketcycle`, `/quotes`, `/news`, `/series`, `/index`.

Option selection is shared: `composables/useOptionChain.ts` owns entry → expiration → strike → contract bars for **both** tabs, with the bar fetcher injected (`/option` for replay, `/option-series` for the watchlist tab). Its sequence guards are per-instance, inside the factory, for the reason `useExplorer` documents. Option aggregates are walled at **two years** upstream while the reference chain reaches five, so the entry-date gate runs *before* any request — listing expirations first and 403ing on bars is the failure mode it exists to prevent.

`src/lib/marketcycle.ts` is a faithful TypeScript port of a Python pandas indicator (`ress/marketcycle.py`, not in this repo). It must stay numerically equivalent — RSI uses pandas-style `ewm(adjust=True, ignore_na=False)`, not Wilder's smoothing. `tests/fixtures/mc-golden.json` pins it at 1e-9; if you change indicator math, regenerate the fixture or expect failures.

`src/lib/basket.ts` builds the Watchlist tab's aggregate pane, in one of two
bases selected by `?mode=`. `buildPortfolio` is deliberately NOT `buildIndex`
with weights: an index is chain-linked from base 100 and answers "how did this
basket move", a portfolio answers "what is it worth" in dollars, and they differ
exactly where it matters. The portfolio has **no quorum** — a stale holding is
carried at its last close, because a position you still own must not drop out of
the total and make the portfolio appear to shrink — and it **starts at the latest
first bar** across the holdings, since valuing a subset before that draws a line
that ramps upward purely as members become priceable. The bounding holding is
returned as `limitedBy`, and only when it actually costs history. Quantities
arrive as `qty=SYMBOL:N` pairs, never a positional list: the route drops invalid
tickers and applies a member cap, either of which would slide a quantity onto the
wrong holding. The frontend filters to held symbols before requesting, so an
unheld name in a 33-symbol group costs no upstream call.

`buildIndex` builds the equal-weight index. Two rules carry
its correctness and must not be relaxed: a **quorum grid** (only timestamps where
≥ half the members printed; leading below-quorum points trimmed) and **both
endpoints** (a member contributes only with a bar at `t` *and* the previous grid
point). Without the quorum a thin member that doubles moves the index by nothing,
two thin members with disjoint prints yield a dead-flat line, and one member's
lone early bar rescales the whole chain. Without both-endpoints, a halted member's
catch-up lands as a one-bar spike.

Upstream aggregate calls send `limit: 50000, sort: 'desc', adjusted: 'true'`.
Each value is load-bearing: `limit` is a budget of *base aggregates scanned*
(minutes for minute/hour timespans), so a small value silently returns nothing;
`desc` makes scan overflow cost the oldest bars instead of the newest, and the
route reverses to ascending because `setData` demands it; `adjusted` prevents a
split from entering the index as a −90% one-bar return. The account serves five
years of history, and intraday timeframes are filtered to the regular session
(`src/lib/session.ts`) because extended-hours print density varies ~30× across a
sector list, which would silently weight the index by liquidity.

The backend uses `.js` import suffixes throughout (ESM-emit requirement) — leave them in TS source. **No native addons and no CJS-only dependencies**: the sidecar ships as an esbuild ESM bundle, and a dynamic `require()` inside one throws at runtime (this is what removing `dotenv` fixed).

### Rust shell — `src-tauri/src/`

- `db.rs` — pragmas run immediately after open and **before any transaction** (`journal_mode=WAL` errors inside one); `foreign_keys` and `busy_timeout` are per-connection and set on every open. Migrations are tracked by `PRAGMA user_version`, not a row in `app_state` — `app_state` is itself created by v1.
- `tabs.rs` / `watchlists.rs` / `positions.rs` — pure `&Connection` functions plus thin **synchronous** `#[tauri::command]` wrappers, so no `MutexGuard` crosses an `.await`. `position` is `MAX(position)+1`, never `count()`. `tabs_update_state` is an UPDATE, never an UPSERT — a debounced write landing after a close must not resurrect the row. `positions` is keyed by **symbol**, never by watchlist: a holding is a fact about the portfolio and the same symbol sits in several groups, so storing qty on a watchlist would fork it per group. `positions_set` rejects a negative or non-finite qty rather than clamping (a clamp would delete a real holding on a typo) and treats `0` as a delete, since "I hold none" and "I never entered one" are the same state. `watchlists::clean_symbol` is shared with it so a holding cannot key on a symbol no watchlist can hold.
- `sidecar.rs` — spawn, stdout port handshake, restart. The `CommandEvent` receiver **must always be drained**, or the ~64 KB pipe fills and the sidecar blocks mid-request. The failure counter resets when a child reaches readiness, so a long-lived app cannot exhaust its retries days apart. `stop()` sets `shutting_down` first so teardown cannot race the supervisor into spawning an orphan.
- `main.rs` — migrations run in `setup()` before the event loop dispatches IPC. `CloseRequested` vetoes the close, emits `flush-now`, and waits for `confirm_close` so the debounce flushes; WebKitGTK does not reliably run `beforeunload`.

A single `Connection` behind `State<Mutex<Connection>>` — `rusqlite::Connection` is `!Sync`, and a pool would only manufacture `SQLITE_BUSY` for a single-user app.

### Frontend — multi-tab shell

- `composables/useTabs.ts` — a `createGlobalState` singleton owning the ordered tab list and active id. A **failed** `tabs_list` sets `status='error'` and creates nothing; conflating it with an empty list would orphan the user's workspace behind a persisted default tab. Unparseable `state` keeps the tab and hydrates from defaults. The date clamp (`maxAvailableDate()`) runs on both create and restore. Writes are debounced ~400 ms per tab through a serialized chain; close cancels the pending write, and failures retry with capped backoff.
- `composables/useExplorer.ts` — one instance **per replay tab**. Loading is staged: `loadUnderlying → selectEntry → loadStrikes → selectStrike → loadOption`. Its `strikesSeq` / `optionSeq` / `underlyingSeq` guards are **per-instance, inside the factory closure** — at module scope a fetch in tab B would invalidate tab A's in-flight response, and since the `finally` that clears `loading` is behind the same check, tab A would sit at a permanent spinner with no error. `tradeSeq` moved with them but is an id suffix, not a guard. Suspension is driven by an `isActive` getter and tracked separately from `playing`, which is user-visible state.
- `composables/useWatchlists.ts` — a `createGlobalState` singleton serving N panels. **Which groups are shown is per-tab** (`ReplayTabState.watchlistSelectedIds`), so two replay tabs can watch different sectors; what stays global is the list data, the refresh toggle and per-group collapse. Each visible panel calls `registerConsumer(() => symbols)` and the store polls the **union** on one timer (`useDocumentVisibility` is window-level and cannot see a `v-show`n tab). The registered callback must read *reactive* state — `symbolUnion` is a computed that invokes it, so a getter closing over a plain variable would silently never update the poll set. `quotesSeq` stays module-level precisely because there is exactly one store instance. `lastRefreshAt` is stamped on a **successful** poll only — bumping it on a failure would show "2s ago" over quotes frozen for an hour.
- `composables/usePositions.ts` — portfolio holdings, a `createGlobalState` singleton keyed by symbol and joined into the panel on read, so one qty edit moves every group and every tab at once. Optimistic with per-symbol serialized writes; a failed write **resyncs from the store** rather than restoring a snapshot, which would clobber a concurrent edit to another symbol. A failed initial load keeps the last-good map: an empty one renders as "you own nothing". `null` (no holding) and `0` are distinct — the panel offers the editor on one and would claim a real position of zero on the other. Whether the column is *shown* lives in `useWatchlists`' `ui.showPortfolio`, with the rest of the global panel prefs.
- `components/RefreshedAgo.vue` — owns its own 1 s clock so the ticking ref re-renders one span instead of `WatchlistPanel`'s hundreds of rows, and stops ticking when its tab goes inactive.
- `composables/useCompare.ts` — one instance **per watchlist tab**, with the same
  per-instance seq-guard discipline as `useExplorer`. It also holds an
  `AbortController` per fetch kind: a seq guard discards a response but does not
  stop the work, so without it clicking through six timeframes leaves six
  requests in flight. The member-set watcher is gated on `isActive` and debounced
  — `WatchlistPanel` offers inline symbol edits, so one keystroke in a shared
  group would otherwise refetch the whole index once per open watchlist tab.
- `composables/useDesktop.ts` — typed `invoke()` wrappers and the API base. The base is a **re-resolvable ref**, not a one-shot promise: the sidecar port is ephemeral and changes on respawn. It seeds from the `sidecar_status` command because failures emitted during Rust `setup()` fire before the webview registers listeners, and Tauri does not replay events.
- `components/ReplayTab.vue` — must keep a **single root element**. Vue silently drops `v-show` on a multi-root component and every tab renders stacked. `defineExpose` exposes `getSettings: () => settings.value`, not the computed — `proxyRefs` unwraps top-level refs, so `inst.settings.value` would be `undefined`.

Tabs render under `v-show` and stay alive; a restored tab loads lazily on first activation, not at boot. Both charts re-measure by cycling `autoSize` off (with real dimensions) and back on, since lightweight-charts ignores explicit sizes while it is on. **`autoSize`'s own ResizeObserver cannot be relied on here**: under `v-show` a hidden tab measures 0x0 so it records nothing, and it does not fire when a *sibling* resizes the container. Both charts' `.chart` div also needs **`min-width: 0`**: `.wrapper` is a row flex container, so the default `min-width: auto` pins the div to its content's min-content width — the canvas at whatever size it was last drawn — and it then refuses to shrink, overflows, and `overflow: hidden` clips the right-hand side, which is exactly where the price scale sits. The axis labels lose all but a character or two, and the ResizeObserver below never fires because the element it measures never changes width. Both charts therefore observe their container directly — the watchlist panel and the option sidebar both resize it with no `isActive` change to hang the re-measure off. Without that the chart keeps its last measured width, and when that is wider than the container the right-hand price scale sits outside the overflow and the axis labels lose all but their first few characters.

Position math: budget is hard-coded $1,000. `nContracts = max(1, floor(1000 / (entryPrice × 100)))` — always at least one contract, with the deficit surfaced on the "Over budget" row in `StatsPanel.vue`. Max gain/loss come from option closes at-or-after `entry.tsSec` (note the s vs ms shift when filtering bars).

OCC ticker construction lives in `frontend/src/lib/ticker.ts`, mirrored on the backend in `routes/option.ts` — format changes need both sides. `frontend/src/lib/time.ts` holds all date math; use `etTimestamp` / `etFormat` for anything user-facing, since the chart axis is ET.

## Data

One SQLite file at `~/.local/share/com.kaihive.findata/app.db`: `tabs`, `app_state`, `watchlists`, `positions` (schema v3). **Each migration step stamps its own `user_version`, never a shared `SCHEMA_VERSION` constant at the end** — bumping the constant in one commit and adding the DDL in the next once marked a live database as migrated having created nothing, and the early return made it permanent. v3 exists solely to repair those databases. `tabs.state` is an opaque JSON blob — Rust stores and returns it without parsing, which preserves the `mergeDefaults` tolerance the frontend relies on so a tab's shape can grow without a schema migration.

There is no `tabs_set_active` command; the active tab id lives in `app_state` under `active_tab_id`.

`scripts/pg-to-sqlite.mjs` was the one-shot Postgres → SQLite migration (via `docker exec dev-postgres psql`; `psql` is not installed locally). It uses `ON CONFLICT DO NOTHING`, so a re-run cannot revert edits made in the app.

## Tests

- `backend/tests/marketcycle.test.ts` — pinned to `mc-golden.json` (tolerance 1e-9). Treat as a regression gate on indicator math.
- `backend/tests/marketcycle-route.test.ts` — full route test via `app.request()` and a `vi.spyOn(global, 'fetch')` triple-mock. Pattern to copy.
- `backend/tests/{underlying,option,strikes,expirations,option-series,quotes,news}.test.ts` — same pattern, single `fetch` mock. A test issuing more than one request must mock with an *implementation* returning a fresh `Response` per call: a body reads once, so `mockResolvedValue(new Response(...))` throws "Body is unusable" on the second read.
- `src-tauri` — `cargo test`, in-memory SQLite.
- `frontend` — vitest under **jsdom** (the new suites need `localStorage` and `crypto.randomUUID`). `useExplorer.test.ts` is a regression gate on the per-instance guards: it asserts **both** instances end with `loading === false`, so a half-fix that clears `loading` unconditionally cannot pass. `useTabs.test.ts` pins the write-retry cap at 6 attempts.

## Conventions

- **Indentation: match the file you are editing.** `CLAUDE.md` historically said "1 tab = 4 spaces"; in practice the repo is mixed — a few `lib/` files use literal tabs, most use 4 spaces. Do not reindent wholesale; keep diffs to the lines you actually change.
- TypeScript `strict: true` on both sides; frontend also enforces `noUnusedLocals` / `noUnusedParameters`, so dead code is a build failure.
- Backend imports use `.js` suffixes (ESM-emit requirement); don't strip them.
- All MC arrays are `number[]` with `NaN` (not `null`) for warmup/missing slots — preserve that contract when adding indicators.
