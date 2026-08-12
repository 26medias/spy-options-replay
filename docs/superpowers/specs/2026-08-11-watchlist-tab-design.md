# Watchlist Tab — Design

**Date:** 2026-08-11
**Branch:** `feat/watchlist-tab`
**Status:** revised after review gate 1

## Goal

Turn the placeholder Watchlist tab into a comparison workspace: chart a selected
symbol against an equal-weight index built from the symbols in that tab's active
watchlist groups, with MarketCycle for both, across six timeframes, ending at a
user-chosen date.

The question the tab answers: *is this name leading or lagging its sector, and
where is each in its cycle?*

## Locked decisions

Chosen by the user; not open for relitigation. Execution is reviewable, the
choices are not.

1. **Four separate panes**, not overlaid.
2. **Single-tier MarketCycle** at the chart's cadence, not fast/mid/slow.
3. **`7/day` and `30/day` multiplier aggregates**, not weekly/monthly.
4. **Chain-linked average returns**, not rebase-and-average.

## Verified upstream constraints

Measured against the live Massive API on 2026-08-11. Load-bearing — several
shape the design directly.

### 1. Five-year history wall

Every timeframe bottoms out at **2021-08-12**, five years before today,
regardless of how far back `from` reaches. `7/day` from 2020-01-01 and `30/day`
from 2005-01-01 both return their first bar on 2021-08-12.

"Maximum data the API will reply with" therefore means **five years**.

The wall **moves daily**, so it is computed as `todayISO() − 5 years`, never
derived from a response. Deriving it is impossible in the one case it exists
for: a `date` before the wall returns *zero* bars, leaving no earliest bar to
read. It would also be wrong for late listings — ARM's earliest bar is
2023-09-14, which is ARM's IPO, not a wall.

### 2. `limit` caps base aggregates scanned, not bars returned

`limit` bounds the number of *base* aggregates scanned upstream, reported as
`queryCount`. For `minute` and `hour` timespans the base unit is the minute; for
`day`/`week`/`month` it is the day.

This is why a probe with `limit=5` over a wide range returned `resultsCount: 0`
for `1/hour` and `15/minute` — five base minutes were scanned, none in a
populated window. **`limit` must always be 50000.** A small limit silently
yields an empty series rather than an error.

Budget consumption is **~905 base minutes per trading day**, derived from
`1/hour` over 2026-06-01..2026-08-08 → `queryCount 43457` across ~48 trading
days. A single-day count of SPY 1-minute bars gives 844, which is a *floor*, not
a safe divisor: it understates by ~7% and varies with extended-hours activity.
All intraday window sizing uses **905**.

### 3. Overflow direction — why every request sorts `desc`

Because `limit` is a scan budget, a window that exceeds it gets truncated. With
`sort=asc` the budget is consumed from the **oldest** end, so overflow silently
drops the **most recent** bars — precisely the ones the chart is about.

Every aggregate request therefore uses **`sort: 'desc'`** and the route reverses
to ascending before use. Overflow then costs the oldest bars, which is benign and
visible. `lightweight-charts.setData()` requires ascending unique times, so the
reversal is mandatory, not stylistic.

Truncation is also **detected**, not merely avoided: `massive()` exposes
`queryCount` and `next_url`, and a response with `queryCount >= limit` or a
present `next_url` sets `truncated: true` on the route response, which the top
bar surfaces. This converts a silently short chart into a stated caveat, and it
stays inside the "no pagination" scope line.

### 4. Multi-day bars anchor to the range END

`7/day` and `30/day` grids build backwards from `to`. SPY (history from
2021-08-12) and ARM (IPO 2023-09-14) both land their final `7/day` bar on
2026-08-06 and step back in exact 7-day multiples, so their grids coincide.

**Members of one index request align for free, provided every symbol is fetched
with an identical `to`.** No timestamp snapping needed. This is a correctness
dependency: per-symbol `to` values would interleave grids so that almost no two
members share a timestamp, and the chain-link would degenerate to a flat line.

That degeneracy is not merely hypothetical — it is the same failure the coverage
reporting in §"Index math" is designed to expose, so a future upstream change to
this anchoring behaviour shows up as collapsed contribution rather than as a
plausible-looking wrong chart.

### 5. `adjusted=true` is load-bearing

NVDA reads continuously (~$121) across its 10:1 split on 2024-06-10 with
`adjusted=true`; with `adjusted=false` it shows $1208 → $121.

Dropping it on any member injects a **−90% single-bar return** into the index —
across 10 equal-weight members, a −9% one-bar drop that never happened, sitting
mid-chart looking entirely plausible.

The repo is currently inconsistent: `routes/marketcycle.ts` sends
`adjusted:'true'` on every tier, `routes/underlying.ts` sends it for daily but
**not** for minute. Both new routes send identical upstream params —
`limit: 50000, sort: 'desc', adjusted: 'true'` — and they must stay identical to
each other, or the symbol pane and the index pane disagree about the same
company.

### 6. Intraday bar density is wildly uneven outside the regular session

Measured for 2026-08-07 across one sector list:

| Symbol | Total 1m bars | Regular-session bars |
|---|---|---|
| NVDA | 927 | 390 |
| INTC | 914 | 390 |
| MRVL | 806 | 390 |
| AMD  | 768 | 390 |
| QCOM | 518 | 390 |
| ARM  | 536 | 389 |
| MPWR | 431 | 382 |
| RMBS | 399 | 382 |

The regular session is dense for everyone (382–390). Extended hours is not:
NVDA prints 537 extended bars to RMBS's 17. See §"The session filter" for why
this dictates a filter rather than a tolerance.

### 7. Hourly bars are ET-aligned year-round

`1/hour` runs 04:00→19:00 **ET** on both 2026-01-15 and 2026-08-07; only the UTC
offset shifts (09:00Z winter, 08:00Z summer). The session filter therefore
operates in ET via `Intl`, and the 09:00 ET bar carrying the 9:30 open exists in
both seasons.

## Architecture

Backend computes; frontend presents. The webview receives two series regardless
of how many symbols back the index, so member count costs upstream requests and
sidecar memory, never wire payload.

### Timeframes

```ts
export type CompareTf = '1m' | '15m' | '1h' | '1d' | '7d' | '30d';
```

`CompareTf` is **duplicated** in `backend/src/lib/timeframes.ts` and
`frontend/src/composables/useSettings.ts`. There is no shared types package —
`useApi.ts` already redeclares `Bar` — so this mirrors the existing
`lib/ticker.ts` ↔ `routes/option.ts` arrangement and must be kept in sync by
hand. Both files carry a comment saying so.

One shared window function, used by **both** routes so the symbol and index panes
always cover the same span:

```ts
windowFor(tf: CompareTf, date: string): { from: string; to: string }
```

`to` is always `date`. `from` is `date` minus:

| tf | Lookback | Binding constraint |
|---|---|---|
| `1m`  | 14 calendar days | Memory (~10 trading days × 390 bars × 100 members) |
| `15m` | 60 calendar days | Scan budget, with headroom |
| `1h`  | 60 calendar days | Scan budget, with headroom |
| `1d`  | 5 years | The wall |
| `7d`  | 5 years | The wall |
| `30d` | 5 years | The wall |

Lookbacks live in one exported constant table.

`15m`/`1h` sit at 60 calendar days ≈ 42 trading days ≈ 38 000 base minutes,
comfortably inside the 50 000 ceiling. A 90-day window was tried first, on the
reasoning that `sort: 'desc'` makes overflow benign; measurement killed it —
90 days is ~62 trading days ≈ 56 000 base minutes, so **every** request would
truncate and the caveat would be permanently lit, which communicates nothing.

`desc` is still correct and still used: it makes truncation cost the oldest bars
rather than the newest whenever it does occur. But the window is sized so that
truncation is genuinely exceptional, which is what makes the flag meaningful.

The cost is real and worth stating: `1h` at 42 trading days is ~294 bars. Going
deeper needs `next_url` pagination, which is out of scope.

### The session filter

Intraday timeframes keep only regular-session bars, for **both** series:

- `1m`, `15m` — bar start in **[09:30, 16:00) ET**
- `1h` — bar start in **[09:00, 16:00) ET** (the 09:00 bar contains the open)

`1d`/`7d`/`30d` are unfiltered.

**Why filter rather than tolerate.** On a union grid, an "equal-weight" index is
really weighted by print frequency. A member printing on a fraction *p* of grid
points contributes to only ~*p²* of bars, because the chain-link needs a bar at
both endpoints. Extended hours is roughly ⅔ of the raw `1m` grid and is where
*p* collapses for everything but the top few names — so a pre-market sector
index would be driven by two or three liquid symbols while reporting the full
member list as its basis.

Inside the regular session *p* ≈ 0.98 even for the thinnest names above, so
*p²* ≈ 0.96 and the equal weighting holds. The filter costs pre-market and
after-hours on this tab and cuts memory ~2.2×.

Implemented in `backend/src/lib/session.ts` using `Intl.DateTimeFormat` with
`timeZone: 'America/New_York'`, so DST needs no special handling.

### Route: `GET /series`

```
/series?symbol=NVDA&date=2026-08-10&tf=1h
→ { bars: Bar[], mc: McPoint[], truncated: boolean }
```

Single symbol. `mc` is `marketCycle(bars.map(b => b.o))` with NaN warmup entries
dropped — the emit shape of the existing `/marketcycle` route, so the frontend
reuses `projectNative`.

Exported as `SeriesResponse`. **Not** reusing `McResponse`, which is
`{fast,mid,slow}`.

No `date_start` trim. `/marketcycle` trims native-cadence tiers to the requested
day because it overlaps a chart built elsewhere; here the window *is* the view.

Split from `/index` so changing symbol costs one cheap request instead of
refetching every member.

### Route: `GET /index`

```
/index?symbols=NVDA,AMD,AVGO&date=2026-08-10&tf=1h
→ { bars, mc, members: MemberInfo[], skipped: SkippedEntry[], truncated: boolean }
```

```ts
type MemberInfo   = { symbol: string; bars: number; contributed: number };
type SkippedEntry = { symbol: string; reason: 'cap' | 'no-data' | 'error';
                      status?: number; message?: string };
```

**Member selection is deterministic.** `selectedIds` order is the user's
checkbox-toggle order, so ordering by it would let the same visual selection
produce different indices. Order by each group's `position`, then by symbol order
within the group; dedupe preserving first occurrence; **then** cap.

**Member cap 100.** The user's 14 groups hold 181 unique symbols, and the largest
single group holds 33, so 100 admits any realistic multi-group selection while
refusing "everything". Overflow is reported in `skipped` with reason `cap` and
stated in the UI — never silently dropped.

**Concurrency 6, via a worker pool**, not fixed `Promise.all` rounds: one slow
member must not gate five fast ones. The per-member `try/catch` sits **inside**
the pooled task — wrapping the pool instead means one rejection fails everything.

**Failure is not uniformly swallowed.** `massive()` throws `HTTPException`, so
per-member swallowing would turn a bad `MASSIVE_API_KEY` into a 200 response with
`bars: []` and 100 `error` entries, while `/series` — which does not swallow —
surfaces the real 401. The two panes would tell contradictory stories. Rule: if
**every** member failed with the same non-404 status, return that status and the
upstream message instead of a 200.

**Cancellation and timeouts.** `massive()` takes an `AbortSignal`.
`/index` threads `c.req.raw.signal` through and checks `signal.aborted` between
pool tasks, so an abandoned request stops issuing work. Every request also
carries `AbortSignal.timeout(30_000)`. Without this, Node's global fetch defaults
to a 300 s timeout and one stalled member can hang a whole load with no error
path.

Both routes 400 on: missing/malformed `date` (not `YYYY-MM-DD`), unknown `tf`,
empty symbol set.

### Index math — `src/lib/basket.ts`

Pure and independently testable:

```ts
buildIndex(series: Map<string, Bar[]>, weights?: Map<string, number>)
    : { bars: Bar[]; contributed: Map<string, number> }
```

`weights` defaults to 1 per member and is **the extension point for the future
weighting feature** — it exists now, unused by any caller, because retrofitting
it would mean touching every line of the accumulation loop.

```
QUORUM = max(2, ceil(memberCount / 2))

grid = sorted unique timestamps where >= QUORUM members have a bar
       (leading below-quorum points trimmed before anchoring)
byTs = per-symbol Map<timestamp, Bar>

out[0] = { t: grid[0], o:100, h:100, l:100, c:100, v: Σ v at grid[0] }

for i in 1 .. grid.length-1:
    t, tPrev = grid[i], grid[i-1]
    contributors = { s : byTs[s] has bars at BOTH t and tPrev
                         AND o,h,l,c at t are all finite
                         AND c at tPrev is finite and non-zero }

    if contributors is empty:
        c = o = h = l = out[i-1].c      # carry forward; MC emits NaN here
    else:
        W  = Σ weights[s] over contributors
        rX = Σ ( weights[s] × (X_s[t] / c_s[tPrev] − 1) ) / W   for X in {o,h,l,c}
        prevC = out[i-1].c
        o,h,l,c = prevC × (1 + rO), prevC × (1 + rH), prevC × (1 + rL), prevC × (1 + rC)
        h = max(h, o, c)
        l = min(l, o, c)

    v = Σ v_s[t] over members having a bar at t
    out[i] = { t, o, h, l, c, v }
```

**Why a quorum grid, not a union grid.** On a union grid the *p²* effect above
silently deletes members. Three measured degeneracies it prevents:

- A dense member plus a thin member whose price **doubles**: the thin name
  contributes to **zero** bars and the index tracks the dense member exactly.
- Two thin members with disjoint print times: contribution is zero for both and
  the index is **dead flat at 100.00** while one rose 33% and the other fell 60%.
- A lone early bar from one member sets `grid[0]`, so the first return comes from
  that member alone and **multiplicatively rescales the entire chain** — measured
  as a permanent +40% shift, landing inside the MC warmup where it also distorts
  the first ~30 MC points.

Trimming leading below-quorum points before anchoring `out[0]` fixes the third.

**Requiring a bar at both `t` and `tPrev`** is what makes a halt or late IPO
harmless: a member halted for one bar is excluded from **two** bars (the missing
one, and the next, which needs `tPrev`), so its catch-up move never lands as a
one-bar spike. This rule is verified and must survive the quorum change.

**The high/low clamp guards malformed upstream bars only.** An earlier draft of
this spec claimed the averaged high can fall below the averaged close because
"the average of member highs is not the high of the average". That is true for
rebase-and-average and **false for this chain-link**: every member shares the
same denominator `c_s[tPrev]` and the same weight, so

```
rH = Σ w·(h_s/p_s − 1)/W  ≥  Σ w·(c_s/p_s − 1)/W = rC   whenever h_s ≥ c_s
```

and the index candle is well-formed by construction. `Math.max`/`Math.min` stay
as defence against a member bar that arrives already inverted (`h < c`), which is
the only way the clamp can fire.

**The finite guard is two-sided.** Guarding only `c_s[tPrev]` lets a null `h` at
`t` produce `NaN` for the whole index bar. That is worse than one bad bar:
`rollingMin`/`rollingMax`/`sma` return NaN for *any window containing a NaN*, so
one poisoned bar removes ~15 MC points around it — and since NaN entries are
dropped from `mc`, they vanish silently instead of showing a gap.

**Carry-forward bars emit NaN MarketCycle, not a value.** `marketCycle()` on a
flat input returns exactly **50.0** (DCO and stochastic ranges collapse to zero;
RSI up=down=0), which renders as a confident neutral cycle where there is
actually no data. `contributed` counts feed the UI so a low-coverage index is
stated rather than implied.

`v` is summed across members, including on carry-forward bars where OHLC is flat.
Summed volume across differently-priced names has no economic meaning; it is
carried only so the `Bar` shape stays uniform, and no pane consumes it.

Guards: empty grid returns `[]`; a single grid point returns the single base-100
bar.

### MarketCycle

One tier at the chart's native cadence, so `mc` maps 1:1 onto `bars` and the
existing `projectNative` path applies unchanged. The replay tab's fast/mid/slow
tiering is deliberately **not** carried over: it would triple upstream calls for
every index member.

Warmup is **15 bars** — measured by running `marketCycle()`, not reasoned. The
binding chain is DCO's `rollingMax(14) → sma(3)`, first valid at index 15. The
RSI chain resolves earlier, at index 11, because pandas-style `ewm(adjust=True)`
yields a value from the first observation, so `rsi(20)` does not need 20 bars.

At `30d` that leaves **46 usable MC points of 61**. Thin, and surfaced rather
than padded.

MC input is bar **opens**, matching the existing `/marketcycle` route.

## Frontend

### Tab state

```ts
export interface WatchlistTabState {
    symbol: string;
    date:   string;
    tf:     CompareTf;
    showSymbolPrice: boolean;
    showIndexPrice:  boolean;
    showSymbolMc:    boolean;
    showIndexMc:     boolean;
    watchlistOpen:        boolean;
    watchlistSelectedIds: string[] | null;
}

export const WATCHLIST_DEFAULTS: WatchlistTabState = {
    symbol: 'SPY',
    date:   todayISO(),        // clamped by createTab/hydrate
    tf:     '1d',
    showSymbolPrice: true, showIndexPrice: true,
    showSymbolMc:    true, showIndexMc:    true,
    watchlistOpen: true,
    watchlistSelectedIds: null,
};
```

`watchlistOpen` / `watchlistSelectedIds` intentionally mirror `ReplayTabState`,
so `WatchlistPanel.vue` is reused **unmodified** and group selection is per-tab
exactly as on the replay page.

**`WATCHLIST_DEFAULTS` must stay flat.** `defaultsFor()` does a shallow spread,
so any array or object literal in it is *shared across every tab created in the
session*. `watchlistSelectedIds` stays `null` here for that reason.

**`createTab` assigns a fresh `[]` for watchlist tabs.** `null` means "all
groups", which for this user is 181 symbols — an index that would hit the cap and
silently represent a third of the selection as the whole. A fresh array literal
in the create path avoids the aliasing hazard while making a new tab start with
nothing selected and the index pane inviting a choice. `null` retains its "all"
meaning for the panel itself, so a restored tab behaves as before.

The existing `name` field is dropped; the tab title becomes `{icon} {symbol}`.
Because `hydrate` does `{ ...defaultsFor(kind), ...parsed }`, the live DB row's
`{"name":"Watchlist"}` would otherwise survive as a stray key and be written back
on the next persist. `hydrate` gets an explicit whitelist for watchlist state.

### `useTabs.ts` — two guards that key on `kind === 'replay'`

Both must now cover watchlist tabs, which have a `date` and a `tf`:

- `createTab` (`useTabs.ts:144`) — `date = maxAvailableDate()`
- `hydrate` (`useTabs.ts:37`) — `if (!s.date || s.date > max) s.date = max`

Without this a tab created on a Saturday, or before the ~22:00 ET publish, gets a
`date` with no data and shows an empty chart with no explanation — the exact
failure the clamp exists to prevent.

`hydrate` also **clamps `tf` to the known six**. It currently does
`{ ...defaults, ...parsed }` with no validation, so a persisted `tf` that is
later renamed or removed survives restore and reaches `windowFor`, which 400s.

### `composables/useCompare.ts`

One instance per watchlist tab. Two independent stale-request guards
(`seriesSeq`, `indexSeq`) declared **inside the factory closure**, not at module
scope — the same per-instance discipline `useExplorer` documents, for the same
reason: at module scope a fetch in tab B invalidates tab A's in-flight response,
and since the `finally` clearing `loading` sits behind the same check, tab A
strands on a permanent spinner.

Reloads on symbol change (series only), date/tf change (both), member-set change
(index only).

**Suspension is required, not optional.** `WatchlistPanel` offers inline add
symbol / remove symbol / delete list on every visible group. Without gating,
typing one ticker into a group that three watchlist tabs have selected fires
3 × 100 upstream requests. When `!isActive`, set a `dirty` flag and reload on
next activation — mirroring `useExplorer`, and mirroring what `WatchlistPanel`
already does for its quotes consumer.

The member-set watcher is **debounced ~500 ms** and keyed on the joined symbol
string, so a burst of edits collapses to one fetch. The member list is
**deduped** before keying — `listsFor(ids).flatMap(w => w.symbols)` does not
dedupe, so the same symbol in two selected groups makes the key change whenever
either group is edited.

**Cancellation.** A sequence guard discards a response but does not stop the
work. Clicking through the six timeframes would leave 6 × 100 requests in flight.
`useCompare` holds an `AbortController` per fetch kind and aborts the previous
before starting the next; `useApi`'s shared `get<T>()` gains an optional
`AbortSignal`. Tf/date changes are debounced.

### Components

- **`CompareChart.vue`** — four panes on one shared time axis: symbol candles,
  index candles, symbol MC, index MC. Pane indices come from
  `comparePaneLayout()` beside the existing `chartPaneLayout()`.

  **Toggling a pane rebuilds the chart.** `chart.addSeries(..., paneIndex)` binds
  a series to its pane at creation, so recomputing indices does nothing to
  existing series — flipping a toggle would move the wrong series. All four
  toggles follow `ChartStack.vue:579-596`: full `rebuildChart()` preserving the
  visible logical range. With all four off, `createChart` still makes pane 0, so
  the result is an empty chart, not a crash — accepted as-is.

  Reactivation applies the same `autoSize` cycling `ChartStack.vue` documents, or
  a background tab comes back collapsed after a window resize.

  **Refit policy:** `/series` and `/index` land independently, so refitting on
  each would jump the axis twice. `fitContent()` fires once per load, keyed on
  the *series* dataVersion only; index arrival calls `setData` without refitting.
  Both share one window, so fitting to the symbol series is correct.

- **`CompareTopBar.vue`** — title, symbol, date, six-way timeframe selector, four
  plot toggles, loading/error state, and an index basis line that states real
  coverage: `"index: 9 of 11 · 2 skipped · 3 names under 50% coverage"`, plus a
  truncation caveat when `truncated` is set. Reporting "9 of 11" while three
  members contribute to almost nothing would be a false statement about the
  basis.

- **`lib/mcColor.ts`** — `gradientColor` (with `lerpColor` and
  `C_LOW`/`C_MID`/`C_HIGH`) extracted from `ChartStack.vue` so both chart
  components share one definition. This is the **only** change to
  `ChartStack.vue`: an import replacing a local definition, no behavioural
  change. The rest of the replay path is untouched.

- **`lib/time.ts`** — `etFormat` currently takes `'minute' | 'daily'`. It gains a
  `CompareTf` mapping: `1m`/`15m`/`1h` format as time, `1d`/`7d`/`30d` as date.

- **`WatchlistTab.vue`** — must keep a **single root element**. Vue silently
  drops `v-show` on a multi-root component and every tab renders stacked.

- **`useApi.ts`** — gains `fetchSeries` / `fetchIndex` and the `AbortSignal`
  parameter on `get<T>()`.

### Empty and error states

- `watchlistSelectedIds` empty, or selected groups hold no symbols → index panes
  show "select a watchlist group to build an index"; symbol panes still render.
- Request succeeds but **zero members contributed** (all skipped, or grid shorter
  than quorum) → index panes show "not enough overlapping data to build an
  index", not an empty chart.
- `date` before the wall (`today − 5 years`) → the date input is clamped to the
  wall, so this is prevented rather than reported.
- Index request fails entirely → symbol panes still render; index panes show the
  error. The two fetches are independent and must fail independently.
- The selected symbol may also be a member of its own index. Not a bug — it damps
  the comparison slightly, and the basis line notes it.

## Testing

**Backend**
- `tests/basket.test.ts` — the math, and the suite that matters most:
  hand-computed two-symbol equal-weight case; a mid-window halt contributing to
  neither adjacent bar; a late listing entering without a step; the high/low
  clamp firing on a constructed inversion; a null `h` at `t` excluding that
  member from that bar only, with **zero non-finite values** in the output; a
  zero/non-finite previous close skipped; a thin member below quorum excluded
  from the grid; leading below-quorum points trimmed so a lone early bar cannot
  rescale the chain; empty and single-point grids.
- `tests/session.test.ts` — the ET filter across a DST boundary, and the `1h`
  09:00 ET inclusion.
- `tests/timeframes.test.ts` — `windowFor` boundaries.
- `tests/series-route.test.ts`, `tests/index-route.test.ts` — `app.request()`
  with a mocked `fetch`, following `marketcycle-route.test.ts`. Coverage: cap
  overflow lands in `skipped`; **one member 500s → 200 with 1 skipped**; **all
  members 401 → 401**, not a 200 with an empty index; `truncated` set when
  `queryCount >= limit`; bad `tf` and bad `date` 400; response bars strictly
  ascending after the `desc` reversal.

**Frontend**
- `useCompare.test.ts` — regression gate on the per-instance guards, asserting
  **both** instances finish with `loading === false`, so a half-fix that clears
  `loading` unconditionally cannot pass (mirroring `useExplorer.test.ts`). Plus:
  an inactive tab does not fetch on member-set change, and fetches once on
  reactivation.
- `useTabs.test.ts` — **`useTabs.test.ts:107` currently asserts
  `'☰ Watchlist'` and will fail**; update it for `{icon} {symbol}`. Add: a
  watchlist tab's `date` is clamped on create and on hydrate; an unknown
  persisted `tf` is clamped to a known value.
- `chartPanes.test.ts` — extended for `comparePaneLayout` renumbering.
- `time.test.ts` — extended for the six-timeframe `etFormat` mapping.

**Mechanical**: after any `vue-tsc -b`, the new `lib/basket.ts` and
`lib/mcColor.ts` get `.js` twins that Vite resolves first —
`find frontend/src -name '*.js' -delete`.

## Out of scope

- Custom weights UI. The backend parameter exists; nothing sets it.
- Volume pane.
- Replay on this tab.
- Pagination past the 50 000 base-unit ceiling via `next_url` — truncation is
  detected and reported, not worked around.
- Any behavioural change to the replay tab. `ChartStack.vue` changes by one
  import only.
