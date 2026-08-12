# Options on the Watchlist tab + modernized option panel — design

**Date:** 2026-08-11
**Branch:** `feat/watchlist-options` (off `f08f237`)
**Status:** revised after review gate 1; pending gate 2 (plan review)

## 1. Goal

Bring the replay tab's option-selection feature to the Watchlist tab: clicking a
candle sets an entry point and opens an option panel for **the tab's selected
symbol**. While there, modernize the shared panel:

- Replace the single auto-chosen expiration with an explicit selector:
  **0DTE** or **Future**.
- **Future** lists every available expiration after the entry date that is not
  0DTE, labelled with both the date and the distance from the entry date:
  `August 30, 2026 - in 20 days`.
- Selecting an expiration loads **all** available strikes for it.
- Re-clicking the chart keeps compatible selections and resets incompatible ones.
- Fix: the panel's header hardcodes `SPY` and never shows the selected symbol.

## 2. Locked decisions

Answered by the user before this spec was written; not open for re-litigation.

| # | Decision |
|---|---|
| D1 | A click before the options history wall sets the entry pin, replaces the panel controls with an explanatory notice naming the wall date, and issues **no** upstream request. |
| D2 | The strike list shows **all** strikes for the expiration, in a fixed-height scroll box, with the ATM strike highlighted and auto-scrolled into view. |
| D3 | The Watchlist tab gets **full parity**: the option price plotted as its own chart pane (a 5th toggle) plus the StatsPanel, in addition to the picker. |
| D4 | The new expiration selector ships on **both** tabs from one shared component. Defaults must reproduce today's replay behaviour. |

## 3. Verified upstream constraints

Every row was measured against the live Massive API on 2026-08-10/11, not
inferred from documentation. Rows marked ★ drive a design decision.

| # | Finding | Evidence |
|---|---|---|
| V1 ★ | **Option aggregates are walled at exactly `today − 2 calendar years`, inclusive**, and the wall moves daily. | `O:SPY241220C00550000` 1/day: `2024-08-10` → 403; `2024-08-11` → 200 (0 rows, Sunday); `2024-08-12` → 200, 1 row. Today is 2026-08-11. |
| V2 ★ | That wall returns **HTTP 403**, so `massive()` already throws `HTTPException(403)`. Not a 200 with an empty body. | `curl -w '%{http_code}'` → `403`, body `{"status":"NOT_AUTHORIZED","message":"Your plan doesn't include this data timeframe…"}`, `results` absent. |
| V3 ★ | The **reference chain works ~5 years back**, well past the aggregate wall. Listing expirations for a 2021 click succeeds; loading one bar for it cannot. | `as_of=2021-09-01` → 1000 rows, 12 expirations. |
| V4 ★ | A range **straddling** the wall is silently **clipped**. A range **entirely before** it is rejected. | `2023-01-01..2026-08-10` → OK, 481 rows. `2023-01-01..2024-01-01` → 403. |
| V5 ★ | Listing expirations **requires a strike window**; without one the row limit is consumed by the nearest few expirations' strikes. | SPY unwindowed `limit=1000` → **6** expirations, `next_url` set. Same query at ±6% → **34**. |
| V6 ★ | A **±2% window with a $2.50 absolute floor** returned the same expiration count as an unwindowed query on every name tested, across a 300× price range, without truncating. | F ($14) 16=16 · SOFI ($18) 17=17 · PLUG ($2.11) 11=11 · RMBS ($95) 6=6 · AMD ($469) **24** vs unwindowed **6 (truncated)**. |
| V7 | ±6% **does** truncate on a historical SPY date and silently loses long-dated expirations; ±2% does not. | `as_of=2024-03-15`: ±6% → 1000 rows, 20 exps, last `2024-07-19`. ±2% → 486 rows, **33** exps, last `2026-12-18`. |
| V8 ★ | Calls and puts share an **identical expiration set**, so discovery may filter `contract_type=call` and halve the rows. | SPY 6=6, NVDA 15=15, RMBS 6=6, PLUG 11=11 — byte-identical sorted arrays. |
| V9 ★ | Calls and puts share an **identical strike set** for a given expiration. Today's `/strikes` accepts `type` and **never sends it upstream**. | SPY 321=321, RMBS 24=24. Merged (no `contract_type`) = 321 unique strikes but **642 rows**. |
| V10 | Strike counts per expiration are bounded well under 1000. | SPY 321 (300→1000 vs ~640 spot), NVDA 77, RMBS 24. |
| V11 | All six comparison timespans return option data. | `O:SPY260220C00600000` 2026-02-02..20: 1/day 13, 1/hour 78, 15/minute 146, 1/minute 221, 7/day 3, 30/day 1. |
| V12 ★ | **`as_of` is mandatory, not merely useful.** An expired contract is not "current" today, so omitting it empties the strike list for every historical expiration. | Expiration `2025-03-21`: `as_of=2025-01-15` → **129 strikes** (180..820); `as_of=2026-08-10` → **0 strikes**. |
| V13 | The chain is genuinely **point-in-time**, so the Future list is honest when exploring history. | SPY exps ≥2025-01-15: `as_of=2025-01-15` → 35 (last `2027-12-17`); `as_of=2026-08-10` → 34 (last `2028-12-15`); 32 historical-only, 31 today-only. |
| V14 ★ | **No-0DTE is the common case.** Daily expirations are a mega-cap feature. | 2026-08-05: SPY ✓ QQQ ✓ NVDA ✓ AMD ✓ · RMBS ✗ PLUG ✗ F ✗ |
| V15 ★ | **Multi-day aggregate buckets anchor to `from`, not to `to`.** Buckets start at `from` and step forward by the multiplier in calendar days. Intraday is clock-anchored and immune. Clipping `to` is safe — it changes which buckets return, not where they start. | SPY 7/day, `to`=2026-08-11 fixed: from=06-01 → last bucket 08-10; 06-02 → 08-11; 06-03 → 08-05; 06-04 → 08-06. 30/day identical. 15/minute → 08:00/08:15/08:30 regardless of `from`. `to`=08-04/05/07 all end at bucket 08-03. |
| V16 | Full click chain latency is ~0.5s warm / ~0.9s cold, so sequential loading needs no optimistic-rendering machinery. | 3 runs each: expirations 0.48/0.25/0.31 · strikes(321) 0.31/0.11/0.11 · bars(1d) 0.12/0.07/0.10 · bars(1m,14d) 0.17/0.13/0.21. |

### Consequences that shape the design

- **V1+V3 are the trap.** The chain endpoint will list expirations for a click in
  2022; every subsequent bar request 403s. The gate must be on the **entry date**,
  evaluated before any request (D1). Listing first and failing later is the
  failure mode to avoid.
- **V4** means the gate cannot be "did we get bars back". A straddling request
  succeeds with a truncated series whose entry bar is missing, so the entry price
  would be read from the wrong bar.
- **V5+V6+V7** make the strike window load-bearing for *correctness of the
  expiration list*, not performance. Widening past ~2% loses LEAPS silently.
- **V15 killed the original `/option-series` contract.** See §4.1.
- **V12** makes `as_of` a correctness requirement on both reference routes. Its
  failure mode is the nastiest kind: present-day clicks work perfectly and every
  historical click silently shows an empty strike list with no error.
- **The replay tab is NOT immune to V1** (corrected at gate 1). `TopBar.vue`'s
  date input has `:max` but no `:min`, and `navigate(-1)` (`previousTradingDay`)
  is unbounded, while `/underlying` serves five years. A minute chart on
  2024-01-15 loads fine, and clicking it would list expirations and then 403 on
  bars. The gate ships on **both** tabs.

## 4. Architecture

### 4.1 Backend routes

#### `GET /expirations` (new)

    ?symbol=<TICKER>&date=<YYYY-MM-DD>&near=<number>

`near` is the underlying price at the entry bar; it positions the discovery
window only and never filters the response.

Window: `half = max(near * 0.02, 2.50)`, `lo = max(0.01, near - half)`,
`hi = near + half`.

Upstream `/v3/reference/options/contracts` with `underlying_ticker`,
`contract_type=call` (V8), `expiration_date.gte=date`, `strike_price.gte=lo`,
`strike_price.lte=hi`, **`as_of=date` (V12 — load-bearing)**, `limit=1000`,
`sort=expiration_date`, `order=asc`.

Escalation — at most **one** retry total, never both:

1. Truncated (`results.length >= 1000` or `next_url` present) → retry once at
   **half** the window width; report `truncated` from the retry's own result.
2. Zero rows → retry once with **no** strike window, and report
   **`truncated: true`** whenever that retry is itself at the limit or carries
   `next_url` (V5: an unwindowed SPY query returns 6 expirations with `next_url`
   set, which is the worst outcome to report silently).

Response: `{ expirations: string[], truncated: boolean }` — deduped, sorted
ascending, defensively filtered to `>= date`.

Validation → 400: missing/!ISO `date`; missing/non-finite/non-positive `near`;
`symbol` failing the shared `SYMBOL_RE`.

#### `GET /option-series` (new)

    ?ticker=<OCC>&date=<YYYY-MM-DD>&tf=<CompareTf>

**Takes `date` + `tf`, not `from`/`to`, and derives the window server-side via
`windowFor(tf, date)` — the same call `/series` makes.** This is the gate-1 fix
for V15. The original contract took `from = entryDate`, which for 7d/30d anchors
the option's buckets at the entry date while the symbol pane's are anchored at
`date − 1826d`, landing every option bar *between* symbol bars. Because the panes
share one time scale, lightweight-charts takes the union of timestamps and the
candles interleave rather than stacking. Worse, `entryOptPrice` is read as the
open of the first bar at-or-after the entry timestamp, so with an offset grid it
comes from a bucket starting up to 6 (7d) or 29 (30d) days later — the exact
"entry price from the wrong bar" failure V4's bullet exists to prevent.

Deriving the window server-side also makes parity **structural**: the frontend
mirror (`frontend/src/lib/timeframes.ts`) carries only the type, `COMPARE_TFS`,
`isIntradayTf` and `TF_LABEL` — no `TF_SPEC`, no `lookbackDays`, no `windowFor` —
so a frontend-computed window would need a third hand-synced mirror whose drift
silently misaligns the panes.

`expiry` is parsed from the OCC ticker; `effectiveTo = min(windowTo, expiry)`.
Clipping `to` is safe per V15 — it changes which buckets return, not where they
start.

Upstream `aggPath(ticker, tf, from, effectiveTo)` with `limit: AGG_LIMIT`,
`sort: 'desc'`, `adjusted: 'true'`, reversed to ascending. Intraday passes
through `filterSession`, matching `/series` so the option pane shares the symbol
pane's grid.

Response: `{ bars: Bar[], expiry: string, truncated: boolean }`.
`from > effectiveTo` → `{ bars: [], expiry, truncated: false }` with 200: a
contract that expired before the window is empty, not an error.

Validation → 400: `ticker` failing `OCC_RE`; non-ISO `date`; `tf` not in
`COMPARE_TFS`. A 403 (V1) propagates unchanged; the D1 gate should make it
unreachable, and it stays correct if a stale request slips through.

#### `GET /strikes` (changed)

- Drops the ±6% clamp; returns **every** strike for the expiration (D2).
- **`limit: 250` → `limit: 1000`.** Left at 250, SPY's 321 strikes (V10) return
  as the lowest 250 ascending — the list stops in the mid-500s, so the ATM strike
  near 640 is absent entirely and `truncated` reads `false`. Silently short list,
  no caveat, ATM highlight computed over a set that excludes the money.
- Sends `contract_type` upstream. Today's route accepts `type` and discards it
  (V9) — a latent no-op and a 2× row cost that halves truncation headroom.
- Keeps `as_of=date` (V12).
- `near` leaves the contract entirely; the frontend computes ATM from the entry
  price.
- Response `number[]` → `{ strikes: number[], truncated: boolean }`, where
  `truncated` is `results.length >= 1000`.

#### `GET /expiry` (retired)

Its only job — choose one expiration — becomes a pure frontend function over the
`/expirations` list, so the default cannot drift from the list it is chosen from.
Route, `tests/expiry.test.ts`, `app.ts` mount, `useApi.fetchExpiry`, the
`useExplorer` import and the CLAUDE.md route list all go. Gate 1 confirmed those
are the complete reference set.

#### Shared validation

One `SYMBOL_RE` and one `OCC_RE` in `backend/src/lib/` , used by every route.
Today `/series` and `/index` use `^[A-Z.]{1,6}$` while the draft used
`^[A-Z.]{1,10}$`. `OCC_RE` must match what `buildTicker` actually emits —
`parseTicker`'s current regex is `^O:([A-Z]+)…` with no dot, so the two disagree
for a dotted symbol.

### 4.2 `useOptionChain` — the shared composable

Extracted rather than duplicated so both tabs behave identically (D4).
`useExplorer` delegates its option half to it; `useCompare` gains it.

    export interface OptionChainDeps {
        symbol:       () => string;
        /** Chooses the default expiration when no prior intent survives. */
        prefer:       () => 'near' | 'far';
        /** Earliest entry date whose bars are authorized. NOT nullable. */
        historyStart: () => string;
        /** Replay supplies defaultReplayStrike; the Watchlist tab supplies nothing. */
        autoStrike?:  (type: ContractType, near: number, strikes: number[]) => number | null;
        fetchBars:    (ticker: string, entry: EntryPoint, signal?: AbortSignal)
                          => Promise<{ bars: Bar[]; expiry: string; truncated: boolean }>;
    }

`historyStart` is **not** nullable. A nullable gate is an invitation to disable
it, and per §3 neither tab may.

`fetchBars` takes the whole `EntryPoint` and lets each tab choose its own window:
replay calls `/option` with the entry date, the Watchlist tab calls
`/option-series` with its own `settings.date`/`tf`. The entry date alone is not
enough to build the Watchlist tab's request (§4.1).

State returned: `entry`, `ctype`, `expiryMode`, `expirations`, `expiry`,
`strikes`, `strike`, `ticker`, `optBars`, `entryOptPrice`, `nContracts`,
`capital`, `strikesTruncated`, `expirationsTruncated`, `barsTruncated`,
`beforeHistoryStart`, `loadingChain`, `loadingBars`, `chainError`.

`nContracts` and `capital` live here (B7): they are pure functions of
`entryOptPrice` and `StatsPanel` requires both on either tab.

Actions: `setEntry(entry, ctype?)`, `setType(t)`, `setExpiryMode(m)`,
`selectExpiry(d)`, `selectStrike(k)`, `reset()`.

**Guard discipline — non-negotiable.** `chainSeq`, `strikesSeq` and `barsSeq`
live **inside the factory closure**, never at module scope, and each fetch kind
owns an `AbortController`. This is the trap `useExplorer` and `useCompare`
already document: at module scope a fetch in tab B invalidates tab A's in-flight
response, and because the `finally` that clears `loading` sits behind the same
check, tab A strands on a permanent spinner with no error and no recovery path.
Two Watchlist tabs and a replay tab are all live simultaneously under `v-show`.

**Every `catch` must exclude aborts**, copying `useCompare`'s
`isAbort = (e) => e instanceof DOMException && e.name === 'AbortError'`. Without
it a second click while `/expirations` is in flight aborts the first, whose
`catch` writes "The operation was aborted." into `chainError` — and since the
abort settles *before* the winner lands, that error sits visible under correct
data.

**`setEntry(entry, ctype?)` load order:**

0. Reset `chainError` and `beforeHistoryStart`. Apply `ctype` if supplied — the
   optional argument exists so `beginReplayTrade` can set type and entry
   atomically instead of calling `setType` then `setEntry`, which would fire a
   chain load against the *old* entry and double every replay trade's upstream
   calls.
1. If `entryDate < historyStart()` → set `beforeHistoryStart`, clear downstream,
   **return without fetching** (D1).
2. `GET /expirations` with `near = entry.price`.
3. If `expirations` is empty → stop with an empty-chain message. `defaultExpiry`
   returns `null` here and `buildTicker(symbol, k, type, null)` would otherwise
   emit `O:SYMNaNNaNNaN…`.
4. Reconcile mode + expiry (§5).
5. `GET /strikes` for the resolved expiry.
6. Reconcile strike (§5), then apply `autoStrike` if supplied and nothing
   survived.
7. If a strike is set, build the ticker and fetch bars. Otherwise stop; the user
   picks a strike and step 7 runs from `selectStrike`.

**`selectExpiry(d)`** sets mode from `d` (0DTE iff `d === entryDate`), refetches
`/strikes` — strike sets differ *across* expirations; V9 only proves call/put
parity *within* one — then re-runs the §5 strike rule and step 7.

**`setType(t)`** rebuilds the ticker and refetches **bars only**. It does *not*
refetch `/strikes`: V9 proves the strike set is type-invariant, so today's
refetch is provably redundant. The selected strike is kept.

**`selectStrike` / `selectExpiry` re-check the D1 gate** before fetching.
`optionsHistoryStart()` advances at midnight and this is a long-lived desktop
app, so a pin sitting exactly at the wall becomes unauthorized while on screen.

### 4.3 `lib/optionExpiry.ts` — pure, fully unit-tested

    export type ExpiryMode = '0dte' | 'future';

    /** today − 2 years (V1). Computed, never derived from a response: the wall
     *  moves daily and a pre-wall request 403s rather than reporting the wall. */
    export function optionsHistoryStart(): string;

    /** Calendar days between two YYYY-MM-DD, UTC-noon anchored like time.ts. */
    export function daysBetween(from: string, to: string): number;

    /** "August 30, 2026 - in 20 days" — singular at 1. */
    export function formatExpiryLabel(expiry: string, from: string): string;

    /** Expirations strictly after entryDate (0DTE excluded by definition). */
    export function futureExpirations(all: string[], entryDate: string): string[];

    export function defaultExpiry(all: string[], entryDate: string,
        prefer: 'near' | 'far'): { mode: ExpiryMode; expiry: string } | null;

    export function reconcileExpiry(
        prev: { mode: ExpiryMode; expiry: string | null },
        all: string[], entryDate: string, prefer: 'near' | 'far',
    ): { mode: ExpiryMode; expiry: string } | null;

    export function reconcileStrike(
        prevStrike: number | null, strikes: number[]): number | null;

Distance is measured from the **entry** date, not today: the tab exists to
explore history, where "today" is meaningless. Dates are UTC-noon anchored to
stay clear of DST and midnight edges, matching `lib/time.ts`.

`defaultExpiry` for a **cold chain** (no prior intent):

- `prefer: 'near'` (replay minute, watchlist 1m/15m/1h) → first expiration
  `>= entryDate`; mode `'0dte'` when that equals `entryDate`, else `'future'`.
  Per V14 the `'future'` branch is the **ordinary** outcome, not a fallback —
  only mega-caps have dailies.
- `prefer: 'far'` (replay daily, watchlist 1d/7d/30d) → first expiration
  `>= entryDate + 30 calendar days`, falling back to the **last available**
  expiration when none is that far out.

This is *close to* but deliberately **not identical to** today's `/expiry`
(gate-1 correction to the earlier "reproduces exactly" claim). Today's daily
branch ends `data.results?.[0]?.expiration_date ?? minExp`, returning the
**synthetic** `date + 30d` when nothing is far enough out — usually not a real
expiration, and `buildTicker` then emits a ticker for a contract that does not
exist. Falling back to the last real expiration is a deliberate bug fix; it must
not be "faithfully" reimplemented.

### 4.4 Panel

`EntryPanel.vue` gains the expiration section and loses its hardcoded `SPY`.

    ┌─ ENTRY POINT ────────────────────────┐
    │ Time  14:32        RMBS      $95.89  │  ← symbol prop
    ├──────────────────────────────────────┤
    │     [   CALL   ]  [    PUT    ]      │
    │                                      │
    │ EXPIRATION                           │
    │     [  0DTE  ]  [   Future   ]       │  ← 0DTE disabled when absent
    │  ┌────────────────────────────────┐  │
    │  │ August 14, 2026 - in 3 days    │  │
    │  │ August 21, 2026 - in 10 days   │  │
    │  └────────────────────────────────┘  │
    │                                      │
    │ STRIKE              321 available    │
    │  ┌────────────────────────────────┐  │
    │  │  $90   $92.5  [$95]  $97.5     │  │  ← ATM auto-centered
    │  └────────────────────────────────┘  │
    └──────────────────────────────────────┘

- **0DTE** renders disabled — never hidden — when `expirations[0] !== entryDate`,
  with a `title` naming the reason ("no contract expires on 2026-08-05 for
  RMBS"). Per V14 this is the common state for ordinary names, so that copy is
  load-bearing UI, not a nicety.
- **Future** reveals the scrollable expiration list; selecting a date sets mode
  `'future'`.
- The strike box is fixed-height with `overflow: auto`; on strike-list change the
  ATM element is `scrollIntoView({ block: 'center' })` after `nextTick`.
- **The replay-mode Above/Below grid gets the same treatment.** D2 promises ATM
  highlight + auto-scroll, but that branch today applies only
  `:class="{ active: k === strike }"` — no `atm` class, no scroll. With the ±6%
  clamp dropped it lists all 321 SPY strikes in a 260px box.
- `beforeHistoryStart` replaces the CALL/PUT, expiration and strike sections with
  the D1 notice naming the computed wall date.
- `expirationsTruncated` / `strikesTruncated` render as a visible caveat, copying
  `CompareTopBar`'s existing truncation pattern. V7's hazard is that a truncated
  chain silently loses long-dated expirations; computing the flag and not showing
  it leaves the hazard fully intact.
- **The `timeframe` prop** (typed `'minute' | 'daily'`, feeding
  `etFormat(displayTsSec, props.timeframe)`) becomes a preformatted `timeLabel`
  string supplied by each tab. `settings.tf` on the Watchlist tab is a
  `CompareTf`, so the shared component would not otherwise typecheck.

`StatsPanel.vue`: `timeframe` → `entryDate`. Line 38 labels a contract `0DTE`
whenever the timeframe is `minute` — it *infers* rather than checks. Once a
Future expiry is selectable in minute mode (D4) that label is wrong. It becomes
`p.expiry === entryDate ? '0DTE' : p.expiry`, which also decouples the panel from
the replay tab's two-value timeframe.

### 4.5 Watchlist tab wiring

`CompareChart.vue` gains:

- `subscribeClick` → emit `select-entry`, mapping time → index with
  **`ChartStack`'s `timeToBarIdx` pattern** (exact-timestamp `findIndex` over
  `symbolBars`), **not** `param.logical`. The chart's logical axis is the union
  of symbol + index + option timestamps — and the index runs on a quorum grid
  that can contain points the symbol lacks — so `param.logical` is not a
  `symbolBars` index. `timeToBarIdx` also no-ops correctly (`idx < 0`) on a click
  at an index-only timestamp.
- Entry and strike price lines on the symbol pane, **created inside
  `mountSeries()`**. `rebuild()` does `chart.remove(); clearRefs(); makeChart();
  applyAll()` on every pane toggle and every `tf` change; lines created in a
  watcher vanish at the next toggle. The existing MC level lines survive
  precisely because they are created in `mountSeries`.
- An option `Area` series in its own pane, mirroring `ChartStack`.

`chartPanes.ts`: `ComparePaneVisibility` gains `showOption`, `ComparePaneLayout`
gains `option`, allocated last; the pure-function tests extend to five panes.

`WatchlistTab.vue` grows a sidebar between chart and watchlist panel:
chart (flex) · sidebar 340px · watchlist 280px, matching the replay tab. The
existing 1023px media query stacks all three.

`useSettings.ts`: `WatchlistTabState` gains `ctype`, `expiryMode`, `showOption`;
`ReplayTabState` gains `expiryMode`. `expiryMode` is declared **optional**
(`expiryMode?: ExpiryMode`) — see §6 — which also matches the `mergeDefaults`
tolerance CLAUDE.md relies on for `tabs.state`. All are flat scalars;
`WATCHLIST_DEFAULTS` **must stay flat**, since `defaultsFor()` shallow-spreads it
and any object or array literal would be shared by every tab in the session.

`showOption` defaults to **false**. The other four panes always have data; this
one has data only after a click, and a restored tab would otherwise boot showing
an empty fifth pane. When on with no contract chosen, the pane mounts and renders
empty — mounting it lazily on strike selection would force a full chart rebuild
mid-interaction.

Persistence follows the replay tab's split: `ctype`, `expiryMode`, `showOption`
persist; the entry pin, resolved expiry, strike and bars are session-only.

**Entry-pin lifecycle.** `useCompare` already reloads on `symbol` and on
`date|tf`. The chain is `reset()` on **any** of those three, hooked to the same
watchers. Without this: pin an entry on SPY, click AMD in the watchlist column,
and the chart reloads for AMD while `chain.ticker` is still `O:SPY26…` — the 5th
pane keeps plotting SPY's contract and StatsPanel keeps pricing it, with nothing
indicating the mismatch. `useExplorer` avoids this because `loadUnderlying()`
does `entry.value = null; resetEntryDownstream()`. A `tf` change additionally
invalidates `entry.idx` (an index into the old `symbolBars`), re-anchors the grid
(V15), flips `prefer()` between `near`/`far`, and moves the D1 gate's reachable
range (1m spans 14 days, 1d spans 1826) — reset covers all four. Consequently
`prefer` is evaluated once per `setEntry`, and a `tf` change re-resolves it by
clearing the pin rather than by re-running `defaultExpiry` under it.

## 5. Re-click compatibility rules

Evaluated in order on every `setEntry`. `E` is the new entry date.

| Field | Rule |
|---|---|
| `chainError`, `beforeHistoryStart` | **Cleared first**, before any branch. |
| `ctype` | Always kept, unless `setEntry`'s optional `ctype` argument overrides it. |
| `expiryMode` | Kept as an intent. `'0dte'` re-resolves to `E`'s own 0DTE; if `E` has none (the common case, V14), falls back to `'future'`. |
| `expiry` | Kept iff mode is `'future'` **and** present in the new list **and** strictly `> E`. Otherwise resolved **within `futureExpirations(all, E)`**, keeping `mode = 'future'`. |
| `strike` | Kept iff the exact value is present in the new strike list. Otherwise `autoStrike` if the tab supplies one, else cleared with ATM highlighted. |
| `optBars` / `entryOptPrice` | Always refetched — entry-relative by construction. |

**Why resolution stays inside `futureExpirations` (gate-1 fix).** The draft sent
an invalid Future expiry to `defaultExpiry`, whose `prefer: 'near'` branch returns
mode `'0dte'` whenever the symbol has one — every trading day for SPY. A user in
Future mode who re-clicked a candle on their chosen expiration date would be
silently flipped to 0DTE, which is exactly what the `> E` guard was written to
prevent; the guard bought nothing and just routed the same outcome through
another function. It also contradicted the `expiryMode` row's "kept as an
intent", and since `expiryMode` persists to `tabs.state`, the losing reading
would silently rewrite the user's saved preference on a chart click. Mode falls
to `'0dte'` only when `futureExpirations` is empty. `defaultExpiry`'s own mode
wins only for a **cold chain** — a `setEntry` with no prior intent.

A cleared strike is auto-replaced only via `autoStrike` (replay). Otherwise
silently substituting a different contract while the pane keeps rendering is
worse than an empty pane the user resolves in one click.

## 6. Testing

**Backend** (vitest, `app.request()` + `vi.spyOn(global, 'fetch')`):

- `/expirations`: window arithmetic including the $2.50 floor on a $2.11 stock;
  `as_of` present (V12); dedupe + ascending sort; truncation → exactly one
  half-width retry; zero rows → exactly one unwindowed retry reporting
  `truncated: true` at the limit; **never both retries**; 403 propagates; the
  four 400 cases.
- `/option-series`: window derived from `windowFor(tf, date)` and **byte-identical
  to `/series`'s for the same date and tf** (the V15 regression gate);
  `effectiveTo` clipped to the ticker's expiry; the three load-bearing upstream
  params; descending reversed to ascending; intraday session-filtered and
  non-intraday not; `from > expiry` → empty 200.
- `/strikes`: all strikes, no clamp; `limit: 1000`; sends `contract_type`; keeps
  `as_of`; `truncated` at the limit.

**Frontend** (vitest/jsdom):

- `optionExpiry.ts` exhaustively — label singular/plural, both `prefer` branches
  including `'far'`'s last-expiration fallback, and each §5 row as its own case.
- `useOptionChain`: re-entry keeps a compatible expiry and strike; an entry past
  a kept expiry resets it; **0DTE→Future fallback on a no-0DTE symbol** (V14 hot
  path); a pre-wall entry issues **zero** fetches (asserted on the fetch spy's
  call count, not on resulting state); `setType` issues **no** `/strikes` call;
  an aborted request never writes `chainError`; two instances stay isolated,
  asserting **both** end with `loading === false` — the shape
  `useExplorer.test.ts` uses, so a half-fix cannot pass.
- `chartPanes.ts` five-pane allocation.

**Regression gate.** `useExplorer.test.ts` and `useTabs.test.ts` must pass
`vitest` **unmodified**; a **type-only** widening is permitted where unavoidable.
The absolute "unmodified" phrasing was unachievable (gate 1): `frontend/tsconfig.json`
includes `src/**/*.ts`, so `vue-tsc -b` typechecks `useExplorer.test.ts`, which
builds a `Settings` object literal and calls `useExplorer(fn, fn)` with two
arguments. Adding a required `expiryMode` to `Settings` gives TS2739; widening the
parameter to `ReplayTabState` gives TS2345; a third argument gives TS2554. Hence
`expiryMode?: ExpiryMode` in §4.5.

Baseline: **backend 98 − `expiry.test.ts`'s cases + the new suites**; frontend 86
+ new; rust 16 unchanged. The bare "98" would read as a failure the moment
`/expiry` retires.

## 7. Out of scope

- **No trading on the Watchlist tab**: no trade records, no Confirm Buy, no open
  position, no TradesTable. It does get `StatsPanel` with `nContracts`/`capital`
  (D3) — that panel *is* the $1,000 budget math, so the earlier blanket "budget
  math stays on replay" was contradictory and is narrowed here.
- No weighting UI; the index stays equal-weight.
- No greeks, implied volatility, or open-interest/volume filtering.
- No partial-window fallback or chart clamping around the 2-year wall beyond D1.
- No pagination of the reference chain; escalation is bounded at one retry (V6).
- `EntryPoint.spy` → `EntryPoint.price` rename **is** in scope (it is the same
  "SPY is never replaced" complaint that motivated this work) and touches
  `useExplorer`, `EntryPanel`, `ChartStack`, `TradesTable.entrySpy`. Renaming
  `ChartStack`'s internal `entrySpyLn`/`spySeries` identifiers is **not**.
- `:min="minAvailableDate()"` on TopBar's date input is in scope as the symmetry
  fix that pairs with the D1 gate.

## 8. Revisions after review gate 1

Nine blocking findings, all accepted:

1. **`/option-series` window contract** — took `from = entryDate`; V15 proves
   multi-day buckets anchor to `from`, so option bars would interleave with
   symbol bars and `entryOptPrice` would read from a bucket up to 29 days late.
   Now takes `date` + `tf` and derives the window server-side. *(§4.1)*
2. **Entry-pin lifecycle** was undefined across symbol/date/tf change, leaving a
   SPY contract plotted and priced on an AMD chart. Now `reset()` on all
   three. *(§4.5)*
3. **Replay auto-strike** would have been lost, leaving "Confirm $1,000 Buy"
   permanently disabled — a direct D4 violation. Added the `autoStrike` dep, and
   extended D2's ATM treatment to the replay Above/Below branch. *(§4.2, §4.4)*
4. **The `> E` rule was self-defeating** — its fallback flipped Future to 0DTE,
   the very thing it existed to prevent, and contradicted "mode kept as intent"
   while persisting to `tabs.state`. Resolution now stays inside
   `futureExpirations`. *(§5)*
5. **`beforeHistoryStart` latched** — never cleared, so the wall notice covered a
   live chain after a valid second click. Aborts were also not excluded from
   `chainError`. Both fixed at the top of `setEntry`. *(§4.2, §5)*
6. **"The replay tab is immune to the wall" was false** — TopBar's date input has
   no `:min` and `navigate(-1)` is unbounded. The gate now ships on both tabs and
   `historyStart` is no longer nullable. *(§3, §4.2)*
7. **D3 vs §7 contradicted each other on StatsPanel** — that panel *is* the
   budget math §7 excluded. `nContracts`/`capital` move into the composable and
   §7 is narrowed. *(§4.2, §7)*
8. **The "unmodified test" gate was unachievable** under `vue-tsc` — three
   candidate changes, three distinct TS errors. `expiryMode` is optional and the
   gate is restated. *(§4.5, §6)*
9. **`/strikes` at `limit: 250`** would drop SPY's ATM strike silently while
   reporting `truncated: false`. Raised to 1000. *(§4.1)*

Eleven non-blocking findings accepted: `/expiry`'s synthetic-date fallback is a
bug not to reimplement; truncation flags must render; `fetchBars` widened to
carry `truncated`; `EntryPanel.timeframe` → preformatted label; `EntryPoint.spy`
rename scoped; price lines inside `mountSeries`; `timeToBarIdx` not
`param.logical`; empty-expirations branch; escalation branch 2's `truncated`;
shared `SYMBOL_RE`/`OCC_RE`; test-baseline arithmetic.

Five undecided items resolved: `setType` keeps the strike and skips `/strikes`
(V9); `selectExpiry` refetches strikes and re-runs the strike rule;
`setEntry(entry, ctype?)` makes `beginReplayTrade` atomic; `showOption` defaults
false and mounts empty; `prefer` is evaluated once per `setEntry` because a `tf`
change clears the pin.

Also fixed in shipped code during this gate: `backend/src/lib/timeframes.ts:67`
asserted that multi-day bars anchor to the range END — the opposite of V15. The
shipped `/series` and `/index` remain correct because `windowFor` gives every
member the same `from` *and* `to`, but the stated reason was false and would
license exactly finding 1 for any caller deriving its own `from`.
