# Live refresh — design

**Status:** revised after gate 1 (four reviewers). Ready for plan.
**Branch:** `feat/live-refresh`
**Date:** 2026-09-07

## Goal

A per-tab **Live** toggle on all three tab kinds. When on:

1. the tab's date control is disabled and the tab follows the current session,
2. price data refetches every 30 s,
3. the chart updates only the datapoints that changed — no wholesale redraw.

The user's words: *"When on, the date input (if any) is disabled and it refreshes
the price and chart every 30sec. It shouldn't redraw the all chart everytime,
ideally it's redraw only the datapoints that changed."*

---

## Decisions taken without the user

The user went AFK with "you know what the goal is". Each is cheap to reverse.
**Struck-through entries were rejected at gate 1 and are kept so the reasoning is
not re-litigated.**

- **D1 (revised) — Live pins the tab to `maxAvailableDate()`, re-evaluated on
  every tick. Switching Live off leaves you on the live date; nothing is
  restored and nothing is persisted.**
  ~~Live records the previous date and restores it on switch-off.~~ Rejected:
  all three tab defaults start on `todayISO()`, so the common case is enabling
  Live while *already* on the latest date — switch-off would then jump backwards
  to a day the user never chose. Persisting the field is worse still: a date
  recorded in August and consumed in September restores something meaningless.
  Dropping it also deletes an allow-list trap (C5) and a whole persisted field.
- **D2 — Live is a separate switch from the existing `ui.autoRefresh` quotes
  toggle.** Different data, cadence and scope. Neither implies the other.
- **D3 (revised) — On a replay tab, Live and replay are mutually exclusive via
  `:disabled` + a `:title` reason on BOTH buttons.**
  ~~Enabling replay silently turns Live off.~~ Rejected: composed with the old
  D1 it made clicking *Replay* silently change the date and reload a different
  session. `TopBar.vue:148` already establishes the convention — Replay is
  disabled with `:title="'Replay is minute-only'"` when the timeframe forbids
  it. Reuse it in both directions. No silent state changes.
- **D4 (revised) — When the market is closed, Live stays armed but polls
  `/market-status` only; bar polling resumes at the open.**
  ~~Slow-poll bars at 60 s while closed.~~ Rejected: intraday `/series` is
  session-filtered (`backend/src/lib/session.ts`), so outside 09:30–16:00 ET
  there is nothing new to return *by construction*. Polling bars overnight burns
  the F3 scan budget ~1,400× per tab for zero information.
- **D5 — No `since`/incremental parameter on any backend route.** See F7–F9.
- **D6 (new) — A live tick refetches the tab's option-series pane too**, not
  price only. `showOption` defaults to `true`, so price-only would tick one pane
  and freeze the pane beside it: two panes, one screen, two clocks.
- **D7 (new) — Toggling Live on fetches immediately, then schedules.** Mirrors
  `useWatchlists.ts:188`. Also applies on unhide after the window was hidden,
  which otherwise waits a full cadence after an 8-hour minimise.
- **D8 (new) — On a market-status fetch failure, keep the last known status; if
  none is known, assume open.** The seed is `'closed'`, so a failing route would
  otherwise silently halve the cadence for the whole session.
- **D9 (new) — `/market-status` is not cached.** It is one cheap upstream call
  and it gates everything else.

**Resolved: O1 (the "stateless sidecar" question).** Both the rigour and
concurrency reviewers ruled the same way, independently: a bounded in-process
memo does not violate CLAUDE.md's "stateless proxy … owns no storage", which is
about the durable-ownership split with Rust. It survives no restart, forks no
source of truth, and changes no wire contract. **Conditions:** correctness must
never depend on it (a cold sidecar behaves identically), it needs an exported
reset for the test suite, and it must resolve B-CACHE below.

**Still for the user (deliberately not decided):** a per-tab cadence override.
One number for now; `/index` at 15 members costs ~1040 ms while a Quick View
pane costs one small call, so a uniform 30 s is the expensive default.

---

## Verified facts

**EXEC** = an agent executed it. **READ** = read from source. ✓ = I checked it
myself as well. Facts corrected at gate 1 are marked **(corrected)**.

### lightweight-charts 5.2.0

- **L1 (EXEC)** `update(bar, historicalUpdate?)` — equal time replaces the last
  bar; newer time appends; **older time throws** `Cannot update oldest data`,
  leaving state intact. Production build throws too.
- **L2 (EXEC)** A real fast path exists: an existing time returns early
  (`firstChangedPointIndex = -1`) and skips the timescale rebuild; an append
  splices one point and re-indexes only the tail. `setData` rebuilds the whole
  point map.
- **L3 (EXEC, corrected)** `historicalUpdate: true` does not merely rewrite the
  wrong bar — it **destroys** one. With `a = [t0, t120, t240]` beside a dense
  series `b`, `a.update({time: t60}, true)` yields `[t0, t60, t240]`: the t120
  row is gone. Front-truncated case: `[t0, t180, t240]`, first bar destroyed.
  Same on candlesticks. **Exact condition: the timestamp exists chart-wide but
  not in this series** — which is precisely our MC (front-truncated by
  `projectStepwise`, `ChartStack.vue:619`) and option series. If the timestamp is
  absent chart-wide it throws cleanly with no mutation.
  **⇒ `historicalUpdate: true` is banned in this codebase.**
- **L4 (EXEC)** A throw mid-diff leaves a half-applied series.
- **L5 (EXEC)** `pop(n)` removes from the end only. There is no API to drop bars
  from the front.
- **L6 (EXEC, corrected)** Three corrections to the pre-gate claim:
  - An append fires **both** range subscriptions and shifts the visible range one
    bar under the default `shiftVisibleRangeOnNewBar: true`.
  - **`setData` that extends the time domain does exactly the same** — the
    earlier claim that it "fired neither" was wrong. **Consequence: the drifted-
    viewport defect is pre-existing on `main`,** not something Live introduces:
    `applySpyData()`'s unwrapped `setData` plus the 400 ms emit already persists
    a drifted range on every reload today.
  - A wholesale MC `setData` fires no subscription **only if it does not extend
    the chart-wide domain**. Apply price first, then MC.
  - `shiftVisibleRangeOnNewBar: false` still fires two events; the option
    controls the shift, not the event.
- **L7 (EXEC)** Autoscale re-runs on `update()`.
- **L8 (EXEC)** Markers and price lines survive `update()`; markers are keyed by
  time, so one whose bar the window trimmed simply stops drawing.
- **L9 (EXEC)** `panes().length` and `paneSize(0)` are identical across
  `update()`, so `paneTops()` needs no re-measure on a live tick.
- **L10 (EXEC)** `{value: NaN}` throws an assertion in the **development** build
  and is silently coerced to `null` in production.
- **L11 (EXEC)** `setData` and `update` agree byte-for-byte when the diff is
  last-bar-mutate plus appends.
- **L12 (EXEC, new)** `series.data()` round-trips per-point `color` /
  `lineColor` / `topColor`, so it is a valid `prev` source and volume/MC/pre-entry
  colours diff correctly.
- **L13 (EXEC, new)** Duplicate-timestamp `update()` calls **silently collapse**
  into one row — the chart ends shorter than `next` with no error.
- **L14 (EXEC, new) — the build divergence.** `node --conditions=development`
  resolves `lightweight-charts.development.mjs`; a production build resolves the
  production bundle. **Vite/Vitest serve mode sets `development`, so library
  assertions are ON in every test and OFF in the shipped `.deb`.** Any chart test
  is evidence about a build the user never runs unless it says otherwise.

### Codebase constraints

- **C1 (READ ✓, corrected)** `market.value` is written at exactly one place,
  `useWatchlists.ts:170`, inside `refresh()` — which returns early at **`:162`**
  on an empty symbol union, *before* that write. So changing only the poll
  **gate** does not fix it: a Live tab with no watchlist panel open would still
  sit on the seeded `'closed'` (`:15`) and poll at the closed cadence all day.
  **Market status must be its own fetch on its own path, not routed through
  `refresh()`.**
- **C2 (READ)** `useCompare` holds one `AbortController` slot per fetch kind;
  `loadIndex` bumps `indexSeq` and calls `indexAbort?.abort()`
  (`useCompare.ts:120`).
- **C3 (READ, corrected)** `useExplorer.ts:~229` re-clamps the replay cursor
  **only when `settings().replay.enabled`**. A live tick on a non-replaying tab
  does not rewind. D3's conclusion stands; the original mechanism claim did not.
- **C4 (READ, corrected)** `ChartStack.vue:310`, `CompareChart.vue:371`,
  `QuickViewChart.vue:350` subscribe `onRangeMoved`, which persists
  `update:range` after 400 ms unless `programmatic > 0`. Per L6 this is a
  **pre-existing** defect, and the 400 ms debounce makes the obvious fix
  insufficient — see B-VIEW.
- **C5 (READ, corrected)** `REPLAY_DEFAULTS` is **not** flat: it spreads
  `DEFAULTS`, which contains `replay: { enabled, speedSec }`. A primitive
  `live: false` is safe, but the blanket flatness claim is false and must not be
  restated. Separately, **replay tabs have no key allow-list at all** —
  `hydrate` filters only watchlist/quickview.
- **C6 (READ ✓)** `massive('/v1/marketstatus/now', {})` is already called at
  `routes/quotes.ts:41` and its result discarded for non-quote callers.
- **C7 (READ)** `massive.ts` already retries: 4 attempts on {429,500,502,503,504},
  exponential backoff with jitter, `RETRY_BUDGET_MS = 8000`,
  `REQUEST_TIMEOUT_MS = 30000`.
- **C8 (READ)** `massive(path, params, signal)` threads the **caller's**
  `AbortSignal` into both `fetch` and `sleep`. This is what makes naive in-flight
  sharing unsafe — see B-CACHE.
- **C9 (READ ✓, corrected — gate 1 was WRONG here)** A reviewer warned that
  `DateField` consults `disabled` only in `openPop()` (`:104`), leaving the text
  input typable. **I checked: it does not.** The `<input type="text">` binds
  `:disabled="disabled"` and so does the calendar `▾` button; the `openPop()`
  check is belt-and-braces. Disabling the field genuinely blocks typing, so no
  fix is needed there. What IS true: `TopBar.vue` already disables field and ◀/▶
  together via `dailyLocked` (`:50`), while `CompareTopBar.vue:114` and
  `QuickViewTopBar.vue:73` have no `:disabled` binding at all.
- **C10 (READ)** Tabs lazy-load on first activation (`WatchlistTab.vue:79`).
- **C11 (READ, new)** `maxAvailableDate()` is captured **once at setup**:
  `CompareTopBar.vue:46` and `QuickViewTopBar.vue:42` are plain `const`;
  `TopBar.vue:33` is a `computed` with no reactive dependency and a comment
  admitting it. A tab left Live on Friday still shows Friday on Monday.
- **C12 (READ, new)** `CompareChart` has **three independent time grids** —
  `symbolBars`, `indexBars` (a quorum grid that holds timestamps the symbol
  lacks) and `optBars`. One shared plan is invalid there. It also does a full
  `chart.remove()` + `createChart()` when `optBars.length` flips 0↔N.
- **C13 (READ, new)** In `QuickViewChart`, `mode === 'mc'` means the pane series
  **is** the MC series. A blanket "MC is always `setData`" rule would give the
  20-pane tab — where redraw cost is highest — zero diffing.
- **C14 (READ)** Every route currently does `.slice().reverse()`
  (`series.ts:35`, `basket-route.ts:136`, `optionSeries.ts:41`), so cache
  aliasing is contained *today*; one future route dropping `.slice()` would
  corrupt every other tab's bars into descending order.

### Measured cost

- **F1 (EXEC)** `/series` full window, SPY:

  | tf | bars | raw JSON | upstream scan | latency |
  |---|---|---|---|---|
  | 1m | 4290 | 612 KB | 9,437 | 310 ms |
  | 15m | 1170 | 172 KB | **39,757** | 262 ms |
  | 1h | 315 | 46 KB | **39,757** | 531 ms |
  | 1d | 1254 | 177 KB | 1,254 | 69 ms |
  | 7d | 261 | 37 KB | 1,254 | 58 ms |
  | 30d | 61 | 8 KB | 1,254 | 43 ms |

  `/index` at 15 members: 1m = 719 KB / 749 ms; 1h = 53 KB / **1040 ms**.
- **F2 (EXEC)** Bytes are a non-issue — loopback, no compression needed.
- **F3 (EXEC)** The scan budget is the real cost: `15m`/`1h` burn 39,757 of
  `AGG_LIMIT = 50000` per symbol per call; `/index` multiplies by member count.
- **F4 (EXEC)** Upstream returns no rate-limit headers; 12 concurrent identical
  `1m` calls returned 200×12 in 381 ms.
- **F5 (EXEC)** The known options-reference 502 bursts do not apply — a price
  refresh does not touch that endpoint.
- **F6 (EXEC)** MC converges: 500 bars of warmup is bit-identical to 1254.
  Recorded because it will tempt a future reader; it does **not** license `since`.
- **F7 (EXEC)** Intraday and `1d` are grid-safe under a shifted `from`.
- **F8 (EXEC)** `7d`/`30d` are **provably unsafe**: every offset 1–6 from a
  bucket start misaligned **100%** of buckets, and the bars aggregate different
  trading days, so an appending client draws a second interleaved series.
- **F9 (EXEC)** On MC-carrying routes `since` saves nothing upstream anyway.

---

## Design

### 1. The clock — one global scheduler, dumb by construction

`composables/useLiveClock.ts`, a `createGlobalState` store owning a single
**recursive `setTimeout`** (never `setInterval`; the shape at
`useWatchlists.ts:180`).

```ts
registerLiveTab(id: string, tick: () => Promise<void>): () => void  // idempotent
```

The clock knows *when*; each tab runs its own existing loader, so per-instance
seq guards and abort controllers stay where they are.

**B-CLOCK (gate 1, blocking): one rejecting tick must not kill the clock.**
The next timeout is scheduled from completion, so an unhandled rejection means
`schedule()` never re-arms: every live tab stops, every toggle stays lit, and the
"N ago" counters keep counting. Today's loaders happen to swallow all errors, so
this is latent — which is how it would ship. Required: `Promise.allSettled` over
the registered ticks, a per-tick `.catch`, and a `try/finally` around the
reschedule.

Cadence: **30 s** when open. When closed, bars are not polled at all (D4) — only
`/market-status`, at 60 s.

Rejected: per-tab timers (phase drift makes identical requests impossible to
coalesce and `RefreshedAgo` disagrees across tabs over identical data); a
scheduler that owns fetching (it would reimplement the loaders outside the
factory closure and lose the per-instance guards — the stranded-spinner trap at
`useCompare.ts:14`).

### 2. Market status

New backend route `GET /market-status` wrapping the `/v1/marketstatus/now` call
already made at `routes/quotes.ts:41` (C6), returning the same
`{ market, earlyHours, afterHours, serverTime }` shape `/quotes` embeds.

Per **C1**, this is a **separate fetch on its own path** — not `refresh()` with a
different gate. It runs when `quotesConsumers > 0 || liveTabs > 0`, independent
of `ui.autoRefresh`.

**B-MARKET (gate 1, blocking): one writer, or one sequence guard.** `market`
would otherwise have two writers — `refresh()` behind `quotesSeq`, and the new
fetch behind nothing — so a slow status response landing after a fresh quotes
response reverts `market` to an older value and flips the cadence back at 09:30.
Either stop `/quotes` writing `market`, or put both behind one guard. Give the
status fetch an `AbortSignal` (C8 notes `fetchQuotes` has none).

Rejected: computing open/closed frontend-side. `time.ts` knows only weekends
(`:86`); there is no holiday table in the repo. A 13:00 half-day would poll a
dead tape for three hours.

### 3. Per-tab wiring

1. **Inactive tab → unregister; fold the catch-up into the tab's EXISTING dirty
   flags.** **B-DIRTY (gate 1, blocking):** `useCompare.ts:216` and
   `useQuickView.ts:216` already implement exactly this. A second
   `watch(isActive)` in the same factory fires alongside the first, and the
   second bumps `indexSeq` and aborts the first — one wasted 33-member `/index`
   fan-out (~1040 ms) per reactivation. Set `dirtySeries = dirtyIndex = true`;
   do not add a third mechanism.
2. **Window hidden → stop the clock**; on unhide, fetch immediately then schedule
   (D7).
3. **Recursive `setTimeout` scheduled from completion.**
4. **Skip a tick while the tab is busy.** **B-DEBOUNCE (gate 1, blocking):** the
   guard must be `loadingSymbol || loadingIndex || memberTimer !== null`.
   `loadingIndex` is false during the 500 ms member-edit debounce
   (`useCompare.ts:208`, same window at `useQuickView.ts:209`); a tick landing
   inside it fires `loadIndex()`, and the debounce then fires it again 500 ms
   later, aborting the tick's in-flight `/index`.
5. **`onScopeDispose` unregisters**, idempotently (the `done`-flag precedent at
   `useWatchlists.ts:137`).
6. **Date re-pinning (B-DATE, gate 1, blocking).** `useTabs.ts:99` clamps only
   *forward-dated* values (`s.date > max`); it never advances a stale one. So a
   live tab silently goes stale across a rollover — probed: a tab persisted
   `live:true, date:'2026-09-04'` restored under `max='2026-09-07'` hydrates to
   `2026-09-04` and refetches Friday's session forever while the badge reads
   `Live · open`. Required: the tick compares `settings().date` to
   `maxAvailableDate()` and `patchState`s when it moves — which fires the
   existing `watch(() => [date, tf])` and lands correctly on chartDiff's
   `front-trim → setData`. Plus a hydrate rule: `if (s.live) s.date = max`. Plus
   C11: `maxDate` in the three top bars must re-evaluate rather than being
   captured at setup.
7. **Toggling off aborts the in-flight tick**, rather than only unregistering,
   or a late response stamps `lastLiveAt` after the toggle went dark.

### 4. Chart diffing

`frontend/src/lib/chartDiff.ts` — pure, no chart dependency, unit-testable
without a canvas:

```ts
export type Keyed = { time: UTCTimestamp };
export type Plan<T extends Keyed> =
    | { kind: 'setData'; data: T[]; reason: 'first' | 'front-trim' | 'shrink' | 'interior' | 'gap' }
    | { kind: 'update';  tail: T[] }   // ascending, ≤ maxTail
    | { kind: 'skip';    reason: 'invalid' };

export function planSeriesUpdate<T extends Keyed>(
    prev: readonly T[], next: readonly T[], maxTail?: number,   // default 8
): Plan<T>;
```

**B-VALIDATE (gate 1, blocking): validate `next`, and never rely on `catch` as
recovery.** With a non-ascending or duplicate-timestamped `next`, the tail loop
throws `Cannot update oldest data`, and the `catch → setData(next)` recovery
**throws again in the development build** (`data must be asc ordered by time`),
escaping a Vue watcher into the scheduler — the same whole-app flush-queue stall
that `paneTops()` exists to prevent, and that shipped in the Quick View work this
morning. In the **production** build `setData` accepts it silently and the series
ends permanently out of order, poisoning every later `prev`. Neither is safe, and
the two builds fail differently (L14). So: `planSeriesUpdate` returns
`{kind:'skip'}` for non-strictly-ascending input, the tick is dropped, and the
last-good chart stands. Note L13 — duplicate timestamps collapse silently, with
no error to catch.

**B-TAIL (gate 1, blocking): the tail rule.** The obvious `next.slice(prev.length)`
is wrong and drops a mutated last bar: `prev=[b0,b1,b2]`, `next=[b0,b1,b2',b3]`
yields `[b3]` and the chart keeps `b2` forever — and that is *the* live case, an
in-progress bar ticking and then rolling. Correct rule:

```ts
tail = next.filter(b => b.time >= prev[prev.length - 1].time)
```

Fall back to `setData` when: `prev` is empty (`first`); `next[0].time !==
prev[0].time` (`front-trim` — L5 means leading bars cannot be dropped, and the
backend returns a sliding window, so without this the chart accumulates bars the
backend no longer returns); `next.length < prev.length` (`shrink`); any bar
strictly before `prev.at(-1).time` differs (`interior` — an `adjusted` split
rescales every historical close at once); or the tail exceeds `maxTail`. At
`maxTail = 8`, any gap longer than ~4 minutes of 1 m bars is a `setData`, which
is correct and cheap.

**MC goes through the same planner (resolving C13).** The earlier blanket rule —
"MC is always `setData`" — would have given the 20-pane Quick View tab zero
diffing. The planner's `interior` check already detects a recomputed MC window
and falls back on its own, so the rule is unnecessary and actively harmful. What
*is* required: **never `historicalUpdate`** (L3), and **apply price before MC**
so MC cannot extend the chart-wide domain first (L6).

**B-SHAPE (gate 1, blocking): one signature does not fit three components.**
- `ChartStack` — `applyLiveBars(bars, mc, volume)`: one plan for price, reused
  for volume so the two can never diverge.
- `CompareChart` — **three independent plans**, one per grid (C12): `symbolBars`,
  the quorum-gridded `indexBars`, and `optBars`. A shared plan is invalid. Note
  its rebuild-on-`optBars.length`-0↔N watcher does a full `chart.remove()` +
  `createChart()`; that fires once at the transition, not per tick, and is
  accepted.
- `QuickViewChart` — `applyLivePanes(panes: PaneData[])`, one plan per pane,
  preserving the existing `applied[i] === p` identity diffing and
  `ensureView(dataChanged)`. Per L9, `updateGeometry()` can be skipped on the
  update path.

**B-VIEW (gate 1, blocking): `runProgrammatic` is necessary but insufficient.**
`onRangeMoved` evaluates `currentRange()` *inside* its 400 ms timeout, not at
schedule time. So: user pans → timer armed for +400 ms → a live tick lands inside
that window → the append shifts the range one bar → `programmatic > 0` suppresses
the *new* event but does not cancel the *pending* one → at +400 ms the timer
reads the drifted range and persists it. Fix: cancel and re-arm the emit timer
inside `runProgrammatic`, or snapshot the range at schedule time. Per L6 this
defect is **pre-existing on `main`** for `setData` and should be fixed there
regardless of Live.

### 5. Backend — a short-TTL upstream cache

**This is the last task in the plan and is independently revertable.** Correctness
must not depend on it (O1 condition (a)).

In `massive.ts`, keyed on `path` + **canonicalised** params (sorted keys —
`URLSearchParams` preserves insertion order, so `{tf,symbol}` and `{symbol,tf}`
would otherwise key differently for the identical request), GET-only, bounded by
entry count, with an **exported reset** for the test suite (tests import
`src/app.js` per file, so a module-level cache is cross-test state).

**B-CACHE (gate 1, blocking — the two reviewers contradicted each other, and both
were right).**
- Concurrency measured that a **results-only** cache dedupes *nothing* here: TTL
  25 s under a 30 s cadence means sequential ticks never hit, and because §1
  synchronises every tab to one phase, every duplicate is **concurrent** — so all
  N callers miss while the first response is still in flight. Simulated 3 tabs ×
  4 ticks: **12 upstream calls, ideal 4**. It must memoise the **in-flight
  promise**.
- Rigour then showed naive in-flight sharing is unsafe: `massive()` threads the
  **caller's** `AbortSignal` into `fetch` (C8), and callers abort aggressively
  (C2), so caller A's abort rejects caller B's request.

**Resolution:** the cached in-flight request runs on its **own** `AbortController`
and carries no caller's signal. Each caller races its own signal against the
shared promise, so a caller that walks away stops waiting without cancelling work
others still need. Evict on settle; do not retain rejections. Freeze or shallow-
copy on read (C14). A **user-initiated reload must bypass the cache** —
`QuickViewTopBar.vue:115` is the only manual reload in the app, and memoised
bytes would make it a lie for 25 s.

### 6. State

- **Per tab, persisted:** `live: boolean`, defaulted `false` in all three
  `*_DEFAULTS`. Defaulted, not optional, so it lands in `Object.keys(...)` and
  passes the allow-lists automatically. No `dateBeforeLive` (D1 revised) — the
  field, and its allow-list trap, are gone.
- **Session-only:** `lastLiveAt`, the in-flight guard. Catch-up reuses the tab's
  existing dirty flags (B-DIRTY).
- **Module constants:** the cadences.
- **Global store state:** `market`, unchanged in location, single-writer
  (B-MARKET).
- Expected and harmless: adding `live` to the defaults makes
  `JSON.stringify(repaired.state) !== r.state` for every stored tab, so `init()`
  schedules one repair-persist per tab at first boot (`useTabs.ts:202`).

### 7. UI

A `.tog` **Live** button in each top bar, matching the existing convention.

- **Freshness stamps.** Quick View already renders `RefreshedAgo :at="oldestFetchAt"`
  (`QuickViewTopBar.vue:126`); a live tick refetches the panes, so that stamp
  already moves — **bind Live to it and add none**. On replay and watchlist tabs
  the two stamps are ~150 px apart in different regions and neither says what it
  refreshed: prefix them `bars` and `quotes`.
- **Closed label:** `Live · waiting for open`, not `Live · closed`. The market
  state is already on screen at `WatchlistPanel.vue:227`; the question a user
  actually has at 20:00, looking at a four-hour-old chart, is *is this broken*.
- **Date controls** disable while Live is on: extend `dailyLocked` in
  `TopBar.vue` (it already covers ◀/▶) and add the missing `:disabled` bindings
  at `CompareTopBar.vue:114` and `QuickViewTopBar.vue:73`. `DateField` needs no
  change — per C9 it already disables both its text input and its calendar
  button.
- **Replay/Live mutual exclusion** as D3: `:disabled` + `:title` on both.

---

## Testing — the instrument

Every item names the mutation that must turn it red. **Per L14, every chart test
must state its build**; the default under Vitest is the *development* build, with
library assertions ON, which the shipped `.deb` does not have.

- `chartDiff.test.ts` (pure, no canvas). Last-bar mutation → tail of 1; N appends
  → ascending tail; **mutate-last AND append in one step** (B-TAIL's permanently-
  wrong-bar case); front-trim / shrink / interior / over-`maxTail` → the right
  `setData` reason; non-ascending and duplicate `next` → `skip` (B-VALIDATE).
  **Red when:** the front-trim guard is removed, the interior scan is dropped, or
  the tail rule reverts to `slice(prev.length)`.
- A **property test**: `planSeriesUpdate` applied to `prev` reproduces `next`
  exactly, over random sequences in which **a single step may both mutate the
  last bar and append**.
- `useLiveClock.test.ts`. **The overlap test as originally specced cannot go
  red** — measured: reference and a guard-removed mutant both give `calls=4,
  maxConcurrent=1`, because rule 3 already makes clock-level overlap impossible
  and rule 4 lives in the *tab*, which a clock test's injected stub never
  exercises. So: rule 4 is tested in `useCompare.test.ts` — a tick during a
  pending `memberTimer` or in-flight load must issue **no** `fetchIndex`. And
  **every timer test here must use `advanceTimersByTimeAsync`**; naive
  `advanceTimersByTime` fires exactly one tick against a completion-scheduled
  recursion and is green on everything.
- Clock: a tick that **rejects** must not stop the clock (red on B-CLOCK).
  Unregister on scope dispose. One catch-up pass after N missed ticks — asserted
  on the tab's **fetch count**, not a flag value, or B-DIRTY's double-fire is
  invisible.
- Market status: `market` must update with `ui.autoRefresh === false` **and an
  empty symbol union**. The mutation that must turn it red is *routing the fetch
  back through `refresh()`* — not merely deleting the route, which would be red
  for absence and prove nothing about C1.
- Viewport (B-VIEW). **Assert the emitted `update:range` event, not the visible
  range** — the range genuinely does move; what must not happen is the persist.
  The test must advance fake timers past 400 ms **and flush at least one rAF**,
  or `programmatic` never decrements and the test passes for the wrong reason.
  Include the pan-then-tick sequence, which the naive wrapper fails.
  Note: under this repo's jsdom there is no `canvas`, so `createChart` works and
  the data model works, but every rAF render throws at
  `PriceAxisWidget._internal_optimalWidth` and `setVisibleLogicalRange` is a
  no-op. The test asserts on events and emissions only; it cannot construct a
  real viewport. Precedent: `chartPanes.test.ts` stubs a fake chart.
- Backend: `market-status.test.ts` on the existing single-`fetch`-mock pattern.
  Cache: **two concurrent** identical calls issue one upstream fetch (red on
  B-CACHE — the sequential-only test the pre-gate spec proposed covers a case the
  25 s/30 s relationship guarantees never happens); TTL expiry re-fetches; a
  rejection is not retained; one caller aborting does not reject the other;
  manual-reload bypass.

## Out of scope

- A `tail=1` intraday-only flag on `/series` (F7-safe, ~44× scan reduction) — the
  next lever if the cache proves insufficient, cheaper to add later than to
  unpick.
- Holiday-aware scheduling beyond upstream `/v1/marketstatus/now`.
- Per-tab cadence override (left for the user).

## Unverified

- Whether WebKitGTK reports `visibilityState === 'hidden'` when the Tauri window
  is minimised — rule 2's entire basis. Not answerable from source; must be run
  in the real shell before rule 2 is trusted.
- Whether `/series` or `/index` can actually emit duplicate or non-ascending
  timestamps (the routes reverse a `sort:'desc'` page, and Polygon-compatible
  aggregates can at page boundaries). B-VALIDATE stands regardless, since the
  design gap is a `catch` that throws.
