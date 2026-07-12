# Watchlists Design

**Date:** 2026-07-11
**Status:** Approved (revised after multi-agent spec review)

## Overview

Add a watchlist feature: named lists of symbols shown in a new, toggleable far-right
column. Each symbol row shows the **current price** plus three percentage changes computed
from a **live** market snapshot (independent of the replay Date selector). Metrics are
defined per market state (see *Metric Semantics*) so a number is never blended or
misleading:

- **Day change** — regular-session move vs today's open (freezes at the 4pm close).
- **Pre-market** — live pre-market move before 9:30, then freezes to the overnight gap.
- **After-market** — after-hours move vs today's regular close, shown only after-hours.

### Deployment model (drives the whole persistence design)

Personal-use tool, two mutually-exclusive deployments:

1. **Local mini-PC on the LAN** — a long-lived Node process (`npm run build && node dist`
   or `npm run dev`) with `DATABASE_URL` set in `backend/.env`, talking to a **local
   Postgres over plain TCP**. Single trusted user.
2. **GCP Cloud Function** — **no Postgres** (`DATABASE_URL` unset). Watchlists fall back to
   `localStorage`.

Consequences: `pg` runs only in deployment (1), a single process against a local DB — so
there is **no** Cloud SQL connector, VPC, Secret Manager, serverless pool-exhaustion, or
cross-instance schema race to design around. `deploy.sh` needs no DB changes. Server-side
input limits are data-hygiene, not internet-facing security.

The backend stays a thin proxy over Massive (Polygon-compatible); percentage math lives in
a tested frontend `lib/`, matching the app convention that the frontend owns number math
(cf. `StatsPanel`).

## Data Source (verified live against Massive)

- `GET /v2/snapshot/locale/us/markets/stocks/tickers?tickers=A,B,C` — one call for many
  symbols. Response shape is `{ status, tickers: [...] }` — **note `tickers`, not the
  `results` field that `massive<T>()` is typed for; the route reads `data.tickers` via an
  explicit cast.** Per ticker: `day{o,h,l,c}`, `min{o,h,l,c}`, `prevDay{o,h,l,c}`,
  `todaysChange`, `updated` (nanosecond ts, `0` when no trades). It does **not** include
  Polygon's `lastTrade`. On weekends/holidays/pre-open, `day` and `min` are all `0` and
  `prevDay` holds the last trading day.
- `GET /v1/marketstatus/now` — a bare object (no wrapper):
  `{ market: 'open'|'closed'|'extended-hours', earlyHours, afterHours, serverTime, ... }`.

`todaysChange`/`todaysChangePerc` are **deliberately ignored** — pre-open they equal
`−prevClose` (bogus), so we hand-compute from normalized fields. A code comment must record
this so nobody "fixes" it by reverting to the upstream field.

### ⚠️ Verification gate (cannot be checked on a weekend — do during market hours)

The metric design assumes `day` is a **regular-session** aggregate: `day.o` = the 09:30
open (not a pre-market print) and `day.c` **frozen at the 16:00 close** during
after-hours/closed. Before shipping, verify live at ~09:31, ~15:59, and ~16:05–16:30 ET
that (a) `day.o` == the 09:30 open; (b) `day.c` stops changing after 16:00 while `min.c`
keeps moving; and (c) `min.c` actually updates with extended-hours prints in BOTH the
pre-market (~08:00 ET) and after-hours (~17:00 ET) windows — the live pre-market and
after-market metrics depend on it. If `day.c` drifts in after-hours, the after-market and
frozen-day-change metrics need rework. Document the observed behavior in code.

## Backend Changes

New dependency: `pg` (+ `@types/pg`). Used only by the watchlists route/`lib/db.ts`.

### `routes/quotes.ts` — `GET /quotes?symbols=AAPL,MSFT,…`

- Parse `symbols`: uppercase, trim, dedupe, **cap at 50**; `400` if missing/empty.
- Fan out (parallel, via `massive()`): the multi-ticker snapshot and `/v1/marketstatus/now`.
  Type both responses explicitly (`SnapshotTicker[]` read from `data.tickers`; a
  `MarketStatus` type for the bare status object).
- Normalize each snapshot entry, converting `0` → `null` so a real zero is never read as
  present data:
  ```
  { symbol, price, open, prevClose, dayClose, updated }
  ```
  - `price` = first non-zero of `min.c → day.c → prevDay.c` (null if all zero)
  - `open` = `day.o` (0 → null)
  - `prevClose` = `prevDay.c` (0 → null)
  - `dayClose` = `day.c` (0 → null) — the regular-session close; live during RTH, frozen
    after 16:00 (per the verification gate). Named `dayClose`, not `regularClose`.
  - `updated` = `updated` (nanoseconds; 0 if no trades)
- Response: `{ market, earlyHours, afterHours, serverTime, quotes: NormalizedQuote[] }`.
  Unknown symbols are simply absent from `quotes` (Massive omits them).

### `lib/db.ts` — Postgres helper (single-process, local)

- `getPool()` — lazy singleton `pg.Pool` from `DATABASE_URL`:
  `{ max: 4, connectionTimeoutMillis: 5000, statement_timeout: 10000 }` (ample for one
  local user; `connectionTimeoutMillis` avoids hanging if the DB is down). **Attach
  `pool.on('error', (e) => console.error('pg idle client error', e))` at creation** — an
  unhandled idle-client error would otherwise crash the long-lived process (which also
  serves `/spy` etc.). This handler is mandatory.
- `ensureSchema()` — cached promise running the DDL once; **on rejection, reset the cache
  to `undefined`** so a transient failure doesn't poison the process permanently:
  ```sql
  CREATE TABLE IF NOT EXISTS watchlists (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      symbols    JSONB NOT NULL DEFAULT '[]',
      position   INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  ```
- `isPersistent()` = truthiness of the connection string, read from `POSTGRES_CONN`
  (primary) with `DATABASE_URL` as a fallback.
- The local listener block in `index.ts` registers a `SIGTERM` handler calling
  `pool.end()` for a clean shutdown on the mini-PC (best-effort).

### `routes/watchlists.ts` — CRUD

`Watchlist = { id: string, name: string, symbols: string[] }`. IDs are
`crypto.randomUUID()`. **Every query uses `pg` positional params** — never interpolate
`id`/`name`/`symbols`; `symbols` is bound as a `jsonb` param via `JSON.stringify`.

- `GET /watchlists`
  - `!isPersistent()` → `200 { persistent: false, watchlists: [] }` (frontend uses
    localStorage; it never calls the mutating routes).
  - persistent → `ensureSchema()` then `SELECT ... ORDER BY position, id` →
    `200 { persistent: true, watchlists }`.
  - **DB configured but unreachable/erroring → `503`** (frontend shows a retriable error;
    it must *not* silently fall back to localStorage and diverge).
- `POST /watchlists` `{ name }` → validate name (non-empty, ≤ 64 chars); assign
  `position = (SELECT COALESCE(MAX(position), -1) + 1 FROM watchlists)`; insert; return the
  row.
- `PATCH /watchlists/:id` `{ name?, symbols? }` → validate provided fields (name ≤ 64;
  each symbol matches `^[A-Z.]{1,6}$`, deduped, **≤ 100 per list**); `UPDATE … SET name =
  COALESCE($…), symbols = COALESCE($…::jsonb), updated_at = now() WHERE id = $…`; `404` if
  no row; return the updated row. (Document model — the frontend mutates the array then
  writes it whole.)
- `DELETE /watchlists/:id` → `204`.
- All three mutating routes: `!isPersistent()` → `501`.

Lost-update note: concurrent whole-array `PATCH`es are last-write-wins. Acceptable for one
user; the frontend additionally serializes writes per list (below). No optimistic-locking
column for v1.

### `index.ts`, `deploy.sh`, `.env.example`

- Mount `app.route('/quotes', quotes)` and `app.route('/watchlists', watchlists)`. The GCF
  `handler` already buffers non-GET bodies and Hono's default CORS already allows
  POST/PATCH/DELETE (both verified in source) — **no handler/CORS changes needed**. For
  future-proofing, set `allowMethods` explicitly on the `cors()` call so a Hono upgrade
  can't change the default.
- `deploy.sh` — **unchanged** (GCP deployment has no Postgres).
- `backend/.env.example` — add `DATABASE_URL=` with a comment: *local mini-PC only; leave
  unset on GCP to use localStorage.*

## Frontend Changes

### `lib/watchlistQuote.ts` (tested)

Pure functions over a `NormalizedQuote` and a `MarketStatus` (`{ market, earlyHours,
afterHours }`). Each returns `{ value: number | null, display: string, sign: -1|0|1 }`;
`null` → `display: '—'`, `sign: 0`. **Check each denominator for `null` before dividing**
(no Infinity/NaN path). **`sign` is derived from the rounded display value**, so a −0.0001
change that renders `0.0%` is neutral, not a red zero.

- **`dayChange(q, s)`** — `ref = s.market === 'open' ? q.price : q.dayClose`;
  `(ref − q.open) / q.open`. Uses the live price during RTH, the frozen `dayClose`
  after 16:00 → the after-hours move never blends in. `—` if `open` or `ref` is null.
- **`preMarket(q, s)`** — if `s.earlyHours` → `(q.price − q.prevClose) / q.prevClose`
  (live pre-market move); else if `q.open != null` → `(q.open − q.prevClose) / q.prevClose`
  (frozen overnight gap); else `—`. `—` if `prevClose` is null.
- **`afterMarket(q, s)`** — shown only when `s.afterHours === true` and `price`/`dayClose`
  are present: `(q.price − q.dayClose) / q.dayClose`; otherwise `—`. Gating on
  `afterHours` (not `market !== 'open'`) prevents a false after-market reading during
  pre-market.

### `composables/useApi.ts`

- `fetchQuotes(symbols: string[]): Promise<QuotesResponse>` → `GET /quotes?symbols=…`.
- `fetchWatchlists()`, and watchlist mutation helpers → `/watchlists` (used only by the
  remote store). `fetchWatchlists` distinguishes `200` (read `persistent`) from `503`
  (throw a typed "persistence unavailable" error).

### `composables/useWatchlists.ts`

Owns all watchlist state, the store binding, and the refresh loop.

- **Store binding (three outcomes, not two).** On init, `GET /watchlists`:
  - `200 persistent:true` → `RemoteWatchlistStore` (API), seed state from the response.
  - `200 persistent:false` → `LocalWatchlistStore` (`useStorage('findata.watchlists', [])`,
    instantiated **only on this path**).
  - `503` **or network error** → **error state** (retriable). Do **not** fall back from a
    configured-remote to local (would diverge). A `storeReady` ref gates the UI: the panel
    shows a loading indicator during the probe and a retry affordance on error — never the
    empty "create a list" prompt until `storeReady` is true (prevents duplicate-create).
  - Both stores implement `{ list, create(name), rename(id,name), remove(id),
    setSymbols(id,symbols) }`.
- **UI state — always localStorage**, key `findata.watchlist-ui`, via `useStorage(...,
  { mergeDefaults: true })`:
  `{ columnOpen: boolean, selectedIds: string[] | null, autoRefresh: boolean,
     collapsed: Record<string, boolean> }`.
  Defaults: `columnOpen: false`, `autoRefresh: true`, `selectedIds: null`, `collapsed: {}`.
  **`selectedIds` model:** `null` = show all (default/first run); `[]` = show none;
  non-empty = explicit set. On load and whenever `list` changes, intersect an explicit set
  with live ids and drop dead ones. Deleting a list prunes its id from the set and its key
  from `collapsed`; if pruning empties an explicit set, revert to `null` (show all).
- **Symbol handling:** validate `^[A-Z.]{1,6}$`, uppercase, dedupe within a list (mirrors
  the server cap of ≤ 100). Unknown symbols just render `—`.
- **Remote mutations:** optimistic update with rollback on failure (snappier than awaiting,
  given the 15s poll); **serialize writes per list id** via a small promise chain so
  out-of-order whole-array PATCHes can't drop a symbol.
- **Refresh loop — one predicate, one timer:**
  - `symbolUnion` = deduped union of symbols across the **selected** lists (respecting the
    `null` = all rule).
  - `shouldPoll = computed(() => columnOpen && autoRefresh && documentVisible)`
    (`useDocumentVisibility` from `@vueuse/core`, already a dependency).
  - A **single** `watch(shouldPoll, …, { immediate: true })` drives one function-local
    recursive timer (`let timer` + `clearTimer()` + `scheduleTick()` that schedules the
    next fetch *after* the current resolves — like `useExplorer`'s pattern, so a slow fetch
    never overlaps). Cleanup with `onScopeDispose(clearTimer)`. Interval: **15s** when
    `market` is `open`/`extended-hours`, **60s** when `market === 'closed'` (a slow
    heartbeat so a session opened overnight still notices the open — no dead-poll
    deadlock). Also fetch once immediately when the tab becomes visible and when
    `autoRefresh` goes off→on.
  - If `symbolUnion` is empty, **skip** the fetch (backend 400s on empty) — don't schedule,
    don't clear last-good.
  - **Stale-request guard:** module-level `let quotesSeq = 0` (alongside
    `strikesSeq`/`optionSeq`); `const seq = ++quotesSeq` before the await, `if (seq !==
    quotesSeq) return` after — in **both** the success and catch branches. **Merge** results
    into a `Map<symbol, NormalizedQuote>` (don't replace) and derive displayed rows from the
    current union, so changing selection doesn't flash every row to `—`.
  - Poll errors: keep the last-good Map, log to console only (never `errorMsg`), let the
    next tick retry — matching the MC fire-and-forget convention.

### `composables/useSettings.ts`

No change — watchlist UI state lives in its own `findata.watchlist-ui` key.

### Components

- **`TopBar.vue`** — add a `Watchlist` toggle button (styled like the MC/Replay toggles)
  emitting `update:watchlist-open`; add the emit type.
- **`WatchlistPanel.vue`** (new) — the far-right column (~280px):
  - Header: multi-select dropdown (which lists to display) · auto-refresh toggle ·
    a small **market-status label** (`open`/`pre-market`/`after-hours`/`closed`, from the
    last response — contextualizes price freshness without per-row staleness badges) ·
    `+ New watchlist`.
  - Loading state while `!storeReady`; retry affordance on probe error.
  - Per selected list: header row (collapse chevron · name · rename · delete); when
    expanded, an add-symbol input and one row per symbol:
    ```
    AAPL              312.40   +0.8%     ← price + day change
    PM +0.3% · AH −0.1%                  ← dim secondary; each part only when defined
    ```
    `×` per row removes the symbol; sign drives red/green coloring.
  - Empty states (only once `storeReady`): no lists → prompt to create; lists exist but
    selection resolves to none → prompt to pick from the dropdown.
- **`App.vue`** — instantiate `useWatchlists`; render `<WatchlistPanel>` to the right of
  `.sidebar` when `columnOpen`; wire the TopBar toggle. Mobile (`<1024px`): the column
  stacks below the sidebar via the existing breakpoint.

## Persistence Behavior Summary

| Data | mini-PC (`DATABASE_URL` set) | GCP (unset) |
|------|------------------------------|-------------|
| Watchlists (name + symbols) | Postgres | localStorage (`findata.watchlists`) |
| Selected lists, auto-refresh, collapse, column-open | localStorage (`findata.watchlist-ui`) | localStorage (`findata.watchlist-ui`) |

Note: a user who built lists in localStorage (GCP) and later runs the mini-PC does not see
them auto-migrated (YAGNI). The local key is never wiped, so they remain recoverable.

## Testing

- `backend/tests/quotes.test.ts` — `app.request('/quotes?…')` with a `fetch` double-mock
  (snapshot `{tickers}` + marketstatus). Assert a symbol is actually parsed from `tickers`,
  the `0 → null` normalization, the `price` fallback chain, the empty → 400 case, and that a
  union larger than the batch size is chunked across multiple snapshot calls (not truncated).
- `backend/tests/watchlists.test.ts` — `persistent:false` path with no `DATABASE_URL`
  (GET returns the flag; mutations 501); CRUD path against a mocked `pg` `Pool` (assert
  parameterized calls and `position = MAX+1`); `503` when the pool query rejects.
- `frontend/src/lib/watchlistQuote.test.ts` — the three metrics across regular-open,
  pre-market (`earlyHours`), after-hours (`afterHours`), and closed/weekend (all-zero)
  states — including the freeze-at-close day change, live→frozen pre-market, the
  `afterHours`-gated after-market, every `—` case, and sign-from-rounded.

## Out of Scope (YAGNI)

- Per-user/multi-tenant watchlists (single trusted user).
- Auto-migration of localStorage lists into Postgres.
- Drag-to-reorder; configurable refresh interval; per-row staleness badges (the header
  market-status label suffices).
- Cloud SQL connector / Secret Manager / serverless pool tuning (Postgres is local-only).
- Optimistic-locking column, server-computed percentages, `lastTrade`-based pricing,
  migration tooling.
