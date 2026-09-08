# Quick View Tab — Design

Status: revised after gate 1 (four-lens review)
Date: 2026-09-07
Branch: `feat/quick-view-tab` (off `feat/watchlist-options`)

## Goal

A third tab kind for scanning many symbols at once. One plot per symbol, symbols
coming from the watchlists selected in the sidebar, all sharing a time axis. A
single toggle switches every plot between price candles and MarketCycle. Clicking
any plot drops a vertical marker across all of them, for reading the same instant
across symbols. No option chain, no replay, no trading.

The tab answers one question: *what is the market doing across the names I care
about, at one glance.*

## Locked decisions

Settled with the user. Challenge only if unimplementable or self-contradictory.

1. **One chart, one pane per symbol.** Not N charts.
2. **Single column.** Panes stack vertically; the library offers nothing else.
3. **Fit the viewport, never scroll.** Panes divide the height. No cap.
4. **No symbol input.** Controls are date, timeframe, Price/MC.
5. **Single-line MarketCycle** at the chart's own timeframe.
6. **Price/MC refetches nothing** — `/series` carries both.
7. **Price mode is candles only.** No volume sub-pane.
8. **Pane order is watchlist order**, groups in selection order, symbols in group
   order, duplicates collapsed to the first occurrence.
9. **No auto-refresh timer.** (Manual reload is in scope — see §Reload.)
10. **Per-pane name badges land on all three tabs.**

## Verified library behaviour

Gate 1 read `frontend/node_modules/lightweight-charts/dist/lightweight-charts.development.mjs`
(5.2.0, unminified). These are measured facts, not API guesses, and several
invert the first draft of this spec.

### L1. `pane.setHeight()` is the wrong API — do not use it

`PaneApi.setHeight` (`:12490`) delegates to `_internal_changePanesHeight` (`:6897`), which:

- **returns early when `panes.length < 2`** (`:6898`) — a silent no-op at one symbol;
- clamps against `MIN_PANE_HEIGHT = 30` (`:5225`) via
  `height = Math.min(totalHeight - 30*(n-1), Math.max(30, height))`. At n=20 the
  first term goes **negative** whenever the pane area is under 570px. A 1366×768
  laptop gives ~553px. The negative value is multiplied into the stretch factor,
  the two sign errors cancel in `_private__adjustSizeImpl`, and the result is
  ~26px for panes 0..18 with the last pane at ~53px — one double-height pane at
  the bottom, no error logged. At the user's real 33-symbol group it is worse;
- **redistributes the delta across all other panes** (`:6912-6920`), so looping
  `setHeight(H/N)` over N panes never converges on N equal panes;
- reads *measured* heights, which are `0` until the first paint pass
  (`Pane._private__height = 0` at `:5230`; heights are assigned only by
  `_private__adjustSizeImpl` from `_private__syncGuiWithModel` at `:11189`).
  `addSeries(..., paneIndex)` triggers only `_internal_lightUpdate()` (`:7157`),
  no synchronous geometry pass — so a same-tick loop reads N−1 zeros.

**Use `pane.setStretchFactor(1)` instead** (`:12498`). No clamp, no dependence on
measured heights, and equal stretch *is* equal height.

### L2. Pane 0 is created with stretch factor 2

`ChartModel` ctor (`:6755-6756`): with `addDefaultPane`, pane 0 gets
`DEFAULT_STRETCH_FACTOR * 2`. Every later pane gets 1. So "the defaults are
already equal" is false — the first symbol's pane would be permanently twice as
tall. **Every pane, pane 0 included, is explicitly set to stretch factor 1.**

### L3. Locked decision 3 is viable — the real floor is 2px, not 30

`MIN_PANE_HEIGHT` is enforced in `changePanesHeight` and in the separator drag,
but **not** in `_private__adjustSizeImpl`, which floors at
`Math.max(calculatedPaneHeight, 2)`. Twenty panes render; they are simply small.
Measured: a 900px pane area → 42.6px per pane, ~30px of plot after scale margins;
a 768p laptop → ~27.6px per pane, ~19px of plot.

### L4. `addSeries(..., paneIndex)` silently clamps an out-of-range index

`_private__getOrCreatePane` (`:7300`) does `index = Math.min(panes.length, index)`.
Requesting pane 7 when 3 exist puts the series in pane 3 — **candles under the
wrong symbol's badge**, no error. With concurrency 6 and an upstream that 502s in
bursts, responses arrive out of order, so an implementation that adds each series
as its data lands hits this routinely.

**All N panes are created up front, in symbol order, with `chart.addPane(true)`,
before any `addSeries`.**

### L5. Empty panes are culled unless preserved

`_private__cleanupIfPaneIsEmpty` (`:7351`) splices out a pane with zero *data
sources* unless `preserveEmptyPane`. A text watermark is a *primitive*, not a data
source, so a pane holding only a `loading` badge is deleted and everything below
jumps up — exactly what §Empty and error states forbids. `addPane(true)` sets the
flag. The Price/MC swap must also **add the new series before removing the old**,
or the pane is culled between the two calls and the re-add lands elsewhere per L4.

### L6. `createTextWatermark` renders *below* the series — rejected

`TextWatermarkPaneView` is collected by `_internal_bottomPaneViews()` (`:3676`)
and its wrapper returns `zOrder() { return 'bottom' }` (`:15257`). Candles draw
over it. Geometry is fixed too: `horzAlign:'left'` uses a hardcoded
`lineHeight / 2` offset (`TextWatermarkRenderer.draw`, `:14997`), so at 11px the
text occupies y 0..13, while the default `scaleMargins.top` of 0.2 leaves only
~8.5px guaranteed clear in a 42px pane — and ~5.5px on a 768p screen.

**Badges are DOM, not watermarks** — an absolutely-positioned span per pane,
the same mechanism as the existing `.vline` overlay. Always on top, styles with
the existing CSS vars, no canvas repaint, and it survives a chart rebuild.
Positioned as an overlay inside `.wrapper` from `chart.paneSize(i)` (`:1830`):
`top(i) = Σ over k<i of (paneSize(k).height + 1)`, the `1` being
`SeparatorConstants.SeparatorHeight`; `left = 4`. `paneSize` returns the pane's
plot size excluding both axes, which is the right basis.

**Not** `pane.getHTMLElement()` (`:2049`), which the first revision named: it
returns `PaneWidget._rowElement`, a `<tr>` holding three `<td>`s (left axis, pane
cell, right axis). A span appended there lands in an anonymous cell after the
price axis, and `position: relative` on a `display: table-row` is not a reliable
containing block. It is also recycled **by index** in `_syncGuiWithModel`
(`:11147-11189`), so DOM attached to it follows the widget slot rather than the
symbol and silently mismatches after any membership change.

### L7. Pane separators are draggable by default and eat ~21% of a pane

`layout.panes.enableResize` defaults to `true` (`:12317`). The handle
(`PaneSeparator._private__addResizableHandle`, `:8639`) is a 9px-tall div at
`z-index: 50` straddling 4px into each neighbouring pane. At 42px panes, ~9 of
every 42 vertical pixels swallow the click — `subscribeClick` never fires, the
cursor turns to `row-resize`, and a stray drag permanently rewrites the stretch
factors with no reset path.

**Quick View sets `layout: { panes: { enableResize: false } }`.**

### L8. Sparse MC needs no join

A line series connects the points it has across gaps; `CompareChart` already maps
`McPoint[]` straight to `LineData[]` with no join. The first draft's "join `mc` to
`bars` by timestamp" describes work that should not exist, and its test could only
go red against an implementation nobody should write. **Removed.** The real
consequence of NaN-stripping is L9.

### L9. MC and price have different extents, so the toggle is not a pure swap

`series.ts:39-41` strips the RSI warmup, so MC starts later than the candles, by a
different amount per symbol. The preserved time range can land partly outside the
MC data; at 30d with few bars the warmup can eat most of the window. Specified
behaviour: **on switching to MC, if the preserved range contains no MC points for
any symbol, fit content instead of restoring the range.**

## Verified codebase constraints

### C1. A third tab kind is rejected by SQLite, and the version constant is the trap

`src-tauri/src/db.rs:52`: `kind TEXT NOT NULL CHECK (kind IN ('replay','watchlist'))`.
SQLite cannot `ALTER` a `CHECK`, so schema **v4** rebuilds the table.

**`SCHEMA_VERSION` at `db.rs:7` must go to 4 in the same commit as the DDL.**
`db.rs:43` early-returns on `current >= SCHEMA_VERSION`; leave the constant at 3
and the v4 step never runs on any existing database, Quick View fails at the
SQLite boundary forever, and — the part that makes this the CLAUDE.md incident in
mirror image — **the obvious tests stay green**, because the `mem()` helper
(`db.rs:126-131`) starts an empty in-memory database at version 0, which does not
early-return.

If the constant and the DDL are ever split across commits, **the constant goes
first**. Constant-first is self-correcting (the ladder commits an empty
transaction and the version lags); DDL-first is the silent one.

### C2. The migration runs inside an already-open transaction

`db.rs:47` opens `conn.unchecked_transaction()` **before any step**, committing
once at `:101`. Therefore, verified against sqlite3 3.45.3:

- an inner `BEGIN` is a hard error ("cannot start a transaction within a
  transaction") → `migrate()` returns `Err` → `open()` fails → `main.rs:45-57`
  shows the fatal dialog and the app does not start;
- `PRAGMA foreign_keys = OFF` inside an open transaction is a **silent no-op**
  (verified: `pragma_foreign_keys` still reads 1).

Both are also pointless here: `grep -rniE "create (index|trigger|view)|references |foreign key" src-tauri/src/`
returns **nothing**. The schema has no foreign keys, no explicit indexes, no
triggers, no views — only the four tables and their `sqlite_autoindex_*` PK
indexes. There is **no index on `tabs.position`** and **no DEFAULT on any `tabs`
column**, so a test asserting either is asserting nothing.

The existing single-transaction runner already makes the rebuild and its
`user_version` stamp atomic under SIGKILL (verified by rolling one back: version
stayed 3, `tabs` intact, no orphan `tabs_new`). **Do not add explicit transaction
control "hardening" — that is what would destroy the property.**

### C3. `App.vue`'s render switch falls through

`App.vue:101-115` is `v-if` / `v-else`; an unrecognised kind renders as a
`WatchlistTab` with a state blob of the wrong shape. Becomes an explicit `v-if`
per kind with **no `v-else`**.

### C4. `GET /series` carries candles and MC together

`backend/src/routes/series.ts:17-44`. Params `symbol`, `date`, `tf`. Returns
`{ bars: Bar[], mc: McPoint[], truncated: boolean }` with `t` in **ms**. `mc` is
NaN-stripped (`:39-41`) and computed from bar *opens* (`:37`).

`truncated` is currently consumed by nothing. Across 20 panes a truncated symbol
shows a visibly shorter window and reads as "this name stopped trading", so Quick
View surfaces it in that pane's badge.

### C5. Things that do not exist and must be created

- `CANDLE_COLORS` is **not shared** — it is a private const in `CompareChart.vue:93`.
  It moves to `frontend/src/lib/chartColors.ts` and both call sites import it.
- `parseTicker` (`lib/ticker.ts:19`) captures the underlying but **drops it** from
  its return type. It gains a `symbol` field (additive).
- `frontend/src/lib/ticker.test.ts` **does not exist**; `buildTicker`/`parseTicker`
  are untested today. The formatter's tests create that file.
- `frontend/src/lib/session.ts` does not exist; there is no frontend market-hours
  helper. Irrelevant here given decision 9, but do not go looking for one.
- No `.vue` test harness exists (no `vue/test-utils`, no `@testing-library`).

### C6. Chart setup is duplicated across two components

`ChartStack.vue:199` and `CompareChart.vue:294` each hold their own `makeChart()`.
**This spec does not refactor them** — the user asked that existing tabs not be
restructured. Quick View is a third copy by decision. (Note `CompareChart.vue:98-160`
is `mountSeries()`, not `rebuild()`; `rebuild()` is at `:346` and the
series-bind-to-pane comment is at `:341-345`.)

## Architecture

### Files

| File | Status |
|---|---|
| `src-tauri/src/db.rs` | v4 migration + tests |
| `frontend/src/components/QuickViewTab.vue` | new — shell: top bar, chart, sidebar |
| `frontend/src/components/QuickViewTopBar.vue` | new — `CompareTopBar` cannot be reused (typed to `WatchlistTabState`, ten watchlist-specific emits, hard-renders the symbol input decision 4 forbids) |
| `frontend/src/components/QuickViewChart.vue` | new — the chart |
| `frontend/src/composables/useQuickView.ts` | new — data |
| `frontend/src/lib/paneOrder.ts` | new — pure ordered-set logic, unit-tested |
| `frontend/src/lib/chartColors.ts` | new — extracted `CANDLE_COLORS` |
| `frontend/src/lib/ticker.ts` | `parseTicker` gains `symbol`; new readable formatter |
| `useDesktop.ts`, `useSettings.ts`, `useTabs.ts`, `App.vue`, `TabBar.vue` | plumbing |
| `WatchlistPanel.vue` | one additive optional prop (see §Sidebar) |
| `ChartStack.vue`, `CompareChart.vue` | badges only |

### Rust — schema v4

`SCHEMA_VERSION` → 4, and in the same commit:

```rust
if current < 4 {
    tx.execute_batch(
        "CREATE TABLE tabs_new (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL CHECK (kind IN ('replay','watchlist','quickview')),
            position INTEGER NOT NULL,
            state TEXT NOT NULL
         );
         INSERT INTO tabs_new (id, kind, position, state)
            SELECT id, kind, position, state FROM tabs;
         DROP TABLE tabs;
         ALTER TABLE tabs_new RENAME TO tabs;",
    )?;
    tx.pragma_update(None, "user_version", 4)?;
}
```

Columns named on **both** sides of the `INSERT` — a bare `SELECT *` misassigns
silently if the column sets ever diverge. No pragma toggle, no `BEGIN`/`COMMIT`,
no `DROP TABLE IF EXISTS tabs_new` guard (it would only mask a real bug). The
exact column list is copied from the live v1 DDL at `db.rs:50-55`, not from memory.

Note after `RENAME`, SQLite stores the DDL **quoted** as `CREATE TABLE "tabs"`, so
tests must not grep `sqlite_master.sql` for `CREATE TABLE tabs`.

**Downgrade is a real risk and gets an operational note, not code.** Several
branches are built against one `app.db`. An old binary against a v4 database
early-returns cleanly, hands back the `kind='quickview'` row, `hydrate` falls
through to `WATCHLIST_DEFAULTS` (the `WATCHLIST_KEYS` filter is gated on
`kind === 'watchlist'` and does not run), `App.vue`'s `v-else` renders it as a
watchlist tab titled `☰ SPY`, and `useTabs.ts:149-152` then **persists the mongrel
blob back**. The round trip itself is recoverable — the new `QUICKVIEW_KEYS`
allow-list strips the junk. The loss path is the user deleting what looks like a
stray duplicate tab. Mitigations: back up `app.db` before the first v4 launch, and
narrow `r.kind` at runtime in `useTabs.init()` rather than trusting the TS type on
`TabRow.kind`.

### Frontend plumbing

| File | Change |
|---|---|
| `useDesktop.ts:5` | `TabKind` gains `'quickview'` |
| `useSettings.ts` | `QuickViewTabState` + `QUICKVIEW_DEFAULTS`, **flat** |
| `useTabs.ts:11` | union gains the new state |
| `useTabs.ts:19-21` | `defaultsFor` ternary → lookup keyed by kind; **on a miss, log and fall back to replay defaults** — `{ ...undefined }` is `{}`, which would yield a stateless tab with no error |
| `useTabs.ts:36,47-51` | `QUICKVIEW_KEYS` allow-list |
| `useTabs.ts:61` | **`isCompareTf` validation is gated on `kind === 'watchlist'` and must be extended** — otherwise a stale `tf` reaches `windowFor` and 400s on every pane |
| `useTabs.ts` hydrate | normalise `watchlistSelectedIds` to `[]` for quickview when it is not an array. `null` means "all groups" = 181 symbols = 181 panes for this user |
| `useTabs.ts:162-177` | `createTab` gives quickview a fresh `[]`; **on a rejected insert, splice the tab back out** — today `App.vue:79` is `void tabs.createTab(kind)` with no catch, so a rejection leaves an active tab with no row that silently vanishes on restart |
| `useTabs.ts:201` | `patchState` signature gains `& Partial<QuickViewTabState>` |
| `useTabs.ts:208-212` | `title()` branch — `◫` plus the selected group names (resolved through the `useWatchlists` singleton — `title()` sees only ids), so two Quick View tabs each watching one group are distinguishable |
| `App.vue:101-115` | explicit `v-if` per kind, no `v-else`; an unrecognised kind renders a one-line "created by a newer version" notice, not a blank pane |
| `TabBar.vue:31-37` | third entry, `◫ Quick View` |

### Tab state

```ts
export interface QuickViewTabState {
    date: string;                          // right edge of the window
    tf: CompareTf;                         // '1m'|'15m'|'1h'|'1d'|'7d'|'30d'
    mode: 'price' | 'mc';
    watchlistOpen: boolean;
    watchlistSelectedIds: string[] | null; // normalised to [] on hydrate
    chartRange?: ChartRange;
    markerTs?: number | null;              // SECONDS, matching ChartRange and param.time
}

const QUICKVIEW_DEFAULTS: QuickViewTabState = {
    date: todayISO(),
    tf: '15m',            // a "right now" tab; the watchlist tab's '1d' is the wrong default here
    mode: 'price',
    watchlistOpen: true,  // both existing defaults sets ship true; the empty state points at this panel
    watchlistSelectedIds: null,  // createTab assigns a fresh []; hydrate normalises
    markerTs: null,
};
```

`markerTs` is **seconds**, not ms: `ChartRange` persists seconds and
`MouseEventParams.time` is a `UTCTimestamp` in seconds. CLAUDE.md's standing
s-vs-ms warning applies; storing ms here would mean two conversions and one bug.

### `composables/useQuickView.ts`

Built on the `useCompare` template, with one deliberate divergence.

- Sequence guards **inside the factory closure**, never at module scope
  (`useExplorer.ts` documents why: at module scope a fetch in tab B invalidates
  tab A's in-flight response, and because the `finally` that clears `loading` sits
  behind the same check, tab A hangs on a spinner with no error).
- An `AbortController` per fetch generation — a seq guard discards a response but
  does not stop the work.
- `isActive` suspension with a dirty-flag catch-up on reactivation.
- In-flight `/series` requests capped at 6, matching `basket-route.ts:15`.
- Per-symbol state: `{ status: 'loading'|'ok'|'error', bars, mc, truncated, error }`.
  A failing symbol never fails the tab.

**The divergence: membership changes fetch incrementally.** `useCompare` refetches
everything on a member change because one member changes the whole index. Here
panes are independent. Copying that behaviour means typing `AMD` into a group's
`+ symbol` box blanks all 20 panes, fires 20 requests in four waves, and — by this
spec's own constraint on upstream flakiness — returns some as `failed` that were
fine a second ago. **Added symbols are fetched; removed symbols are dropped;
untouched symbols keep their data.** The 500 ms debounce still applies to the
membership diff itself.

### `components/QuickViewChart.vue`

Construction order matters and is not negotiable (L4, L5):

1. `createChart` with `layout: { panes: { enableResize: false } }` (L7).
2. `chart.addPane(true)` × N, in `paneOrder` sequence, **before any series**.
3. `pane.setStretchFactor(1)` on **every** pane including pane 0 (L2).
4. Add each symbol's series to its pre-assigned pane index.

- Price mode: one candlestick series per pane, `CANDLE_COLORS` from the new lib.
- MC mode: one line series per pane, `gradientColor` from `lib/mcColor.ts`, mapped
  straight from `McPoint[]` — no join (L8). Scale margins are reduced from the
  0.2/0.1 default, which would otherwise spend ~30% of a 27px pane on padding.
- **Mode switch replaces series per pane, add-before-remove** (L5). Not
  `chart.remove()` + `createChart()`: at ~2 canvases per pane plus the axis
  widget, 20 panes is ~80 canvases and ~64MB of backing store at dpr 2, and a full
  rebuild pays that twice on every toggle — which is not the instant swap
  decision 6 promises. Time range is preserved, with the L9 fallback.
- Marker: the `.vline` DOM overlay pattern (`CompareChart.vue:437-447`, CSS
  `:466-488`). It **must** carry the guard at `CompareChart.vue:162-171` —
  `timeToCoordinate` *extrapolates* past the visible range rather than returning
  null (2717px on a 1140px chart, per that comment), so without
  `x === null || x < 0 || x > width` a scrolled-away marker paints a stray line
  across the layout.
- `subscribeClick` sets `markerTs` **only when `param.time` is defined** — it is
  `undefined` outside the data range, which is easy to hit in the right-edge
  padding of a short pane.
- A restored `markerTs` outside the new window after a date/tf change is
  **dropped**, not kept. Keeping it means the top bar reads "marker 14:32" with no
  line anywhere on screen.
- Badges are recreated inside the mount path, like `createPriceLine` — they do not
  survive a chart teardown.

### Badges

A DOM span per pane (L6). Text:

| Tab | Pane | Badge |
|---|---|---|
| Quick View | each | `SYM`, or `SYM · loading` / `SYM · failed` / `SYM · partial` |
| Watchlist | symbol price | `SPY` |
| Watchlist | aggregate | `Index` or `Portfolio`, following `state.aggregate` |
| Watchlist | MC symbol | `SPY · MC` |
| Watchlist | MC aggregate | `Index · MC` / `Portfolio · MC` |
| Watchlist | option | the contract, readable |
| Replay | price | the underlying |
| Replay | volume | `Volume` |
| Replay | MC tiers | `MC fast` / `MC mid` / `MC slow` |
| Replay | option | the contract, readable |

The first draft gave the watchlist price pane and its MC pane the *same* badge,
which defeats the point. Fixed above.

Readable contract: `SPY 600C 19 Dec`, with the year appended when it is not the
current one — option aggregates reach two years back and the reference chain five.
One shared formatter in `lib/ticker.ts`.

### Sidebar

`QuickViewTab` mounts `WatchlistPanel` exactly as the other two tabs do, with
`watchlistOpen: true` by default — the empty state points at it, so it cannot be
absent on first open.

`WatchlistPanel` gains **one additive optional prop** (`selectable`, default true).
Quick View passes `false`. Without it, every row keeps
`:title="'Show ' + sym + ' chart'"` and emits `select-symbol` into a tab with no
current symbol: the tooltip promises something that does not happen, and no row is
ever `.active`. This is the minimum change to that component; nothing else in it
moves.

### Reload

Decision 9 rules out a *timer*. It does not rule out a manual trigger, and without
one the tab is unusable: partial failure is the expected case (the Massive
reference endpoint 502s in bursts, up to ~52% under load), and the only recourse
would be toggling the timeframe — which refetches all N symbols into the endpoint
that just failed.

The top bar carries a **Reload** control that refetches only `status === 'error'`
symbols, with a modifier (or a second affordance) to refetch all, plus an
**as-of stamp** showing when the data was last fetched. The per-symbol state map
makes the selective retry trivial, and the retry precedent already exists
(`EntryPanel`'s `@retry`).

The as-of stamp is not cosmetic: with quote rows ticking every 15 s beside candles
that are an hour old, prices moving over a static chart is actively misleading.

### Density readout

Decision 3 declined a *cap*; it did not decline *feedback*. The top bar shows
`N symbols · ~Hpx per pane`, turning to an explicit "panes below readable height —
deselect a group" past a threshold. Measured practical ceiling: ~8-9 panes in
price mode, ~14-15 in MC, on a 1000px window. Without this, ticking a second group
turns the screen to grey static with nothing indicating it is the selection rather
than a rendering bug.

### Empty and error states

- No group selected, or selected groups hold no symbols → no chart, one line
  directing the user to the sidebar. Only one message shows; `WatchlistPanel`'s
  own empty text is suppressed when the tab is already showing one.
- Loading / failed / truncated symbols keep their pane, annotated in the badge.
  Panes never disappear — which is exactly why `addPane(true)` (L5) is load-bearing
  rather than incidental.

### Interaction details

- Escape clears the marker. The handler **must** skip editable targets (copy
  `App.vue`'s `isEditableTarget` — `WatchlistPanel`'s qty editor binds
  `@keydown.esc` without stopping propagation, so a bubble-phase window listener
  would cancel a qty edit and clear the marker in one press) and **must** be scoped
  to the active tab (under `v-show` every Quick View tab stays mounted, so a plain
  window listener clears the marker in every open Quick View tab at once).
- Escape is not the only exit: the top-bar timestamp renders as a dismissible chip.
- The marker is alignment-only — it does not read out per-symbol values.
- Global watchlist UI (`ui.collapsed`, `ui.autoRefresh`, `ui.showPortfolio`) stays
  global and bleeds across tabs. Pre-existing and intended; noted so nobody "fixes"
  it. What is per-tab (`watchlistSelectedIds`) is correct and needs no change.
- Collapsing a group in the panel does **not** remove its panes; membership reads
  `listsFor(selectedIds)` and ignores `ui.collapsed`.

## Testing

Every row states the build on which it goes **red**. A test that cannot fail is
worse than no test — gate 1 found two of those in the first draft.

| Test | Goes red when |
|---|---|
| `db.rs` — v3 fixture migrates to 4 | **the load-bearing one.** Fixture must build v1 DDL + `positions`, stamp `PRAGMA user_version = 3`, insert rows of both existing kinds, then call `migrate`. Asserts the **literal 4**, not `SCHEMA_VERSION` — asserting the constant goes green if someone "fixes" the constant instead of the DDL. Catches the `SCHEMA_VERSION`-not-bumped build, which every fresh-`mem()` test misses |
| `db.rs` — quickview accepted | the rebuild did not run *on a fresh DB* |
| `db.rs` — a third string still rejected | the rebuild "worked" by dropping the CHECK |
| `db.rs` — structural round-trip | behavioural, not schema-text: 4 columns in order, `id` PK, NOT NULL on `kind`/`position`/`state` (**not** `id` — `PRIMARY KEY` does not imply `NOT NULL` on a rowid table, and a CHECK evaluating to NULL passes, so the NULL-`kind` case needs its own assertion), asserted via `PRAGMA table_info`, duplicate `id` rejected, NULL `state`/`position` rejected, all pre-existing rows byte-identical, and `app_state`/`watchlists`/`positions` all still present (a mistyped `DROP` is otherwise invisible). **No assertion about a `position` index or column defaults — neither exists** |
| `useTabs.test.ts` — quickview defaults | `defaultsFor` falls through |
| `useTabs.test.ts` — unknown kind | the lookup returns `{}` silently instead of falling back and logging |
| `useTabs.test.ts` — key allow-list | `hydrate` passes unknown keys, or drops `mode` / `markerTs` |
| `useTabs.test.ts` — `tf` validation | the `kind === 'watchlist'` gate at `:61` was not extended |
| `useTabs.test.ts` — `selectedIds` normalised | a `null` survives hydrate and becomes 181 panes |
| `useTabs.test.ts` — fresh `[]` per tab | two tabs share one array |
| `useTabs.test.ts` — title branch | not extended |
| `useQuickView.test.ts` — two instances, neither stuck loading | guards written at module scope. Asserts **both** end `loading === false`, so a half-fix clearing `loading` unconditionally cannot pass |
| `useQuickView.test.ts` — abort on rapid tf change | superseded requests discarded but not aborted (template: `useCompare.test.ts:127-142`) |
| `useQuickView.test.ts` — one symbol fails, others `ok` | a rejection collapses the tab |
| `useQuickView.test.ts` — **incremental membership** | adding one symbol refetches the others. Asserts exactly one fetch for the added symbol and zero for the rest |
| `useQuickView.test.ts` — concurrency cap | the cap is removed; asserts never more than 6 in flight against a 20-symbol set |
| `paneOrder.test.ts` — order and dedup | group order, symbol order, or first-occurrence dedup breaks. Pure function, no `.vue` harness needed |
| `ticker.test.ts` — readable contract | new file; the formatter mangles a contract or drops the year when needed |

**Not covered by CI, and therefore browser-verified:** everything in §Verified
library behaviour. Specifically — badge legibility and z-order at 5/12/20 panes
(L6 is the finding most likely to be wrong in practice), equal pane heights
including pane 0, that clicking anywhere in a pane sets the marker with resize
disabled (L7), and that a failed pane holds its slot (L5). Build green is not
evidence a frontend change works; that is recorded practice in this project.

## Sequencing

Four commits. The forbidden order is any in which the `+` menu entry precedes the
Rust CHECK — `TabBar` emitting `create: 'quickview'` against a v3 table hits the
constraint, and by the `createTab` gap above that failure is silent.

1. **Rust only.** `SCHEMA_VERSION` → 4 and the rebuild body, together. Tests.
   `cargo test`. The database now tolerates a kind nothing creates — safe to run
   and safe to ship.
2. **Frontend types and state.** `TabKind`, state, defaults, `defaultsFor`,
   `QUICKVIEW_KEYS`, `tf` gate, normalisation, `createTab`, `patchState`,
   `title()`, plus `useTabs.test.ts`. Still uncreatable.
3. **`App.vue` explicit `v-if` + `QuickViewTab` / top bar / chart / composable.**
   A quickview row renders correctly if one exists.
4. **`TabBar` `+` entry.** The only change that lets a row be created.

Badges on the other two tabs, and the `CANDLE_COLORS` / `parseTicker` extractions
they depend on, land as a fifth commit — independent of the tab.

## Out of scope

- Auto-refresh on a timer, on any tab.
- Extracting a shared `useChart()` composable.
- Any restructuring of the replay or watchlist tabs beyond badges.
- A pinned reference symbol, multi-column layout, virtualisation, a symbol cap.
- Option data of any kind in Quick View.
- Fixing the pre-existing `.vline` right-edge bug (`x > clientWidth` ignores the
  price-axis width), which Quick View inherits.
