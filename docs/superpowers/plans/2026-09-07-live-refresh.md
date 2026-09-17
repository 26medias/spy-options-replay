# Live refresh — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Status:** revised after gate 2 (same four reviewers). **Ten tasks — the upstream cache was cut, see "Cut from scope".**

**Goal:** A per-tab **Live** toggle on all three tab kinds that disables the date control, follows the current session, refetches every 30 s, and updates only the chart datapoints that changed.

**Architecture:** One global `setTimeout` clock registers per-tab tick callbacks; each tab runs its *existing* loader **in a silent mode** so per-instance seq guards stay put and background refreshes never present as foreground loads. A pure `lib/chartDiff.ts` planner decides per series between an `update()` tail, a full `setData()`, or skipping an invalid payload. Market status moves onto its own route and its own fetch path.

**Tech stack:** Vue 3 + `lightweight-charts` 5.2.0 + Vitest/jsdom; Hono on Node; Tauri 2.

**Spec:** `docs/superpowers/specs/2026-09-07-live-refresh-design.md`. Fact IDs (L*, C*, F*) and blocker IDs (B-*) refer to it.

## Cut from scope

**The `massive.ts` TTL cache is cut.** Gate 2 measured three independent defects: `evict-on-settle` leaves the shared promise's rejection **unhandled**, and since `massive()` throws on every 5xx and upstream 502s in bursts, Node terminates the sidecar — which respawns on a new ephemeral port and fails every open chart; evict-on-settle and a 25 s TTL are mutually exclusive, so the TTL was dead code (two sequential calls 20 ms apart → two upstream calls); and a shared request carrying no caller signal never trips `massive.ts:104`'s aborted check, so an abandoned request runs its full 8 s retry chain — clicking through six timeframes would run six `/index` fan-outs to completion where today all six abort. The fix is refcounted waiters with a delete-before-abort ordering seam. That is three layers of repair on an optimisation the user never asked for, whose benefit is unproven at one user, and F4 measured no upstream throttle at 12 concurrent identical calls. **If the scan budget ever bites, the `tail=1` intraday flag (F7-safe, ~44× reduction, no abort semantics) is the better lever.**

## Global constraints

- **Indentation: match the file you are editing.** The repo is mixed. Do not reindent.
- `strict: true`; frontend enforces `noUnusedLocals`/`noUnusedParameters`.
- Backend imports keep `.js` suffixes. No native addons, no CJS-only deps.
- **After any `vue-tsc -b` or `npm run build`, delete the `.js` twins** or later edits are silently inert: `find frontend/src -name '*.js' -delete && rm -f frontend/vite.config.js frontend/vite.config.d.ts`. The `rtk` shell hook drops `find … -delete`; if it does, use a python loop and assert the remaining count is 0.
- **`historicalUpdate: true` is banned everywhere** (L3 — it destroys a neighbouring row).
- **Every timer test uses `advanceTimersByTimeAsync`.** Naive `advanceTimersByTime` fires exactly one tick against a completion-scheduled recursion and is green on everything.
- **`useCompare.test.ts` uses real `setTimeout(600)` sleeps.** Any `vi.useFakeTimers()` must be scoped to its own test, or the existing tests in that file hang. Live-tick tests invoke the registered tick callback directly rather than waiting out a cadence.
- **Every chart test states its build.** Vitest resolves the *development* bundle (assertions ON); the `.deb` runs production (assertions OFF) — L14.
- Do not `git add -A`. Do not commit unless the user asks.

## The silent-tick rule (applies to Tasks 7, 8, 9)

A live tick must be **invisible unless it changes the chart**. The existing loaders set `loading`, which is wired into the chrome — `TopBar.vue:188` renders `Loading…`, `:79`/`:95` disable ◀/▶, `CompareTopBar.vue:157` renders `loading…`. Without this rule, "Loading…" strobes in the header every 30 s and the nav buttons blink, on a tab the user is watching.

1. **Loaders take a `silent` flag — pinned, not a choice.** The loader still sets `loading`; the chrome reads a *derived foreground-only* ref. The rejected alternative (a separate `ticking` ref) is inconsistent with the busy guard in Task 8, which is pinned as `loadingSymbol || loadingIndex || memberTimer !== null` — under a separate ref those first two terms would no longer observe a tick at all, and the two sections would silently disagree. A tick sets neither the foreground ref nor the user-facing error refs.
1b. **A silent tick must NOT bump `dataVersion`** (`useCompare.ts:91`). `CompareChart.vue:317` refits when the current range no longer overlaps the new span. Ordinary appends overlap, so most ticks are safe — but a user scrolled back past a sliding intraday window no longer overlaps, and `fitNow()` would snap them to the right edge **every 30 s**. Its own comment calls `dataVersion` "a fresh symbol load" marker; a tick is not one.
2. **A failed tick keeps the last-good chart and does NOT raise the existing error banner** — but it IS visible. **User decision (2026-09-08): "show me when it fails".** The existing banners (`TopBar.vue:189`, `CompareTopBar.vue:158`) are dismissible and render unconditionally, so routing ticks through them means a 502 burst pops an error over a still-correct chart, the user clears it, and it returns 30 s later. Instead:
   - The **Live button itself takes a `warn` state** on the first failed or skipped tick — visible immediately, not after N.
   - The freshness stamp keeps counting from the last **success**, so it visibly goes stale. It never advances on a failure.
   - `:title` carries the reason (the HTTP status, or `skip`'s `invalid payload`) for hover.
   - The warn state clears on the next successful tick. Nothing to dismiss, nothing that steals focus, and nothing that hides a chart which is still correct.
3. This is per tab: a failing watchlist tab does not mark a healthy Quick View tab.

## The skip rule (applies to Tasks 7, 8, 9, 10)

`skip` is **terminal, not transient**. Every skip condition is a property of `next` alone, so if upstream keeps returning the same payload the planner skips on *every* tick, forever, and the chart sits frozen at last-good. Duplicate timestamps at an aggregate page boundary are a stable property of a given `(symbol, tf, window)`, not a blip.

1. **A `skip` on ANY series fails the WHOLE tick.** Task 8 computes three independent plans; applying two while one skips leaves the index pane frozen beside a ticking symbol pane — two panes describing different instants on one shared axis, which is worse than not updating at all.
2. **The freshness stamp does NOT advance on a skipped or failed tick.** This is the codebase's existing rule: `useWatchlists.lastRefreshAt` is stamped on a successful poll only, because "2 s ago" over frozen data is exactly the lie it exists to prevent.
3. **After N consecutive skips the header must show the stale state.** Silence is right for one failure and wrong for a permanent one. Task 11 Step 4 exercises a single forced failure; add a repeated one.

---

### Task 1: The diff planner

**Files:** Create `frontend/src/lib/chartDiff.ts`, `frontend/src/lib/chartDiff.test.ts`

**Produces:**
```ts
export type Keyed = { time: number };
export type PlanReason = 'first' | 'front-trim' | 'shrink' | 'interior' | 'gap';
export type Plan<T extends Keyed> =
    | { kind: 'setData'; data: T[]; reason: PlanReason }
    | { kind: 'update';  tail: T[] }
    | { kind: 'skip';    reason: 'invalid' };
export function planSeriesUpdate<T extends Keyed>(prev, next, fields, maxTail?): Plan<T>;
export const DEFAULT_MAX_TAIL = 8;
```

**`prev` PROVENANCE — mandatory, and the single most important line in this plan.** `prev` is the component's **own shadow copy of the last array it applied**, held in a ref. It is **never** `series.data()`. Gate 2 measured that `series.data()` returns keys in a different order than authored rows, so a `JSON.stringify` comparison marks every row changed, every tick returns `setData/interior`, and the feature becomes a wholesale redraw every 30 s — with every test still green, because both sides of a test comparison are built by the same factory.

- [ ] **Step 1: Write the failing tests.** All of Task 1's previous cases (last-bar mutation → tail of 1; N appends; **mutate-last AND append in one step**; front-trim; shrink; interior; over-`maxTail`; first paint; non-ascending → `skip`; duplicate timestamps → `skip`) **plus these five, each of which exists because a gate-2 reviewer broke the previous draft:**

```ts
// Test helpers used by every snippet in this task.
const b = (t: number, v = t) => ({ time: t, value: v });
/** Exactly the key set `b()` emits, minus `time` — see the `fields` rule in Step 3.
 *  Component tests pass their own mapper's full key set, never a subset. */
const FIELDS = ['value'] as const;

// G1: equal length, front unchanged, interior loop stops one short — so the
// planner said `update` and the chart kept t3 FOREVER. Reachable on the
// watchlist tab: the quorum grid can drop its newest point below quorum while a
// newer timestamp arrives.
it('setDatas when the last known bar was withdrawn', () => {
    expect(planSeriesUpdate([b(1), b(2), b(3)], [b(1), b(2), b(4)], FIELDS))
        .toMatchObject({ kind: 'setData', reason: 'interior' });
});

// G2: the killer. Two sides built by DIFFERENT mappers, so key order diverges
// exactly as series.data() does against authored rows. With JSON.stringify this
// is red; with field-wise comparison it is green.
it('compares by field, not by key order', () => {
    const authored = [{ time: 1, value: 10 }, { time: 2, value: 20 }];
    const reordered = [{ value: 10, time: 1 }, { value: 20, time: 2 }] as typeof authored;
    expect(planSeriesUpdate(reordered, authored, ['value']))
        .toEqual({ kind: 'update', tail: [{ time: 2, value: 20 }] });
});

// G2-4: L10 — a NaN value THROWS in the dev build and is silently coerced to
// null in production: two different failures on two builds.
// NOTE the rationale carefully. MC payloads are already NaN-free on the wire
// (`routes/marketcycle.ts:109` strips them); CLAUDE.md's "NaN for warmup slots"
// is the INTERNAL number[] contract, not the response. So this guard is defence
// in depth, not a live bug — but do not delete it believing the strip is
// permanent, and do not relax the strip believing the planner absorbs it. If a
// NaN ever reaches here, every MC pane skips forever (see the skip rule).
it('skips a payload containing a non-finite value', () => {
    expect(planSeriesUpdate([b(1)], [b(1), { time: 2, value: NaN }], FIELDS))
        .toEqual({ kind: 'skip', reason: 'invalid' });
});

// N2: one transient empty upstream response would otherwise blank a live chart
// (setData([], 'shrink')) and the next tick redraws it via 'first'.
it('skips an empty payload against a non-empty series', () => {
    expect(planSeriesUpdate([b(1), b(2)], [], FIELDS)).toEqual({ kind: 'skip', reason: 'invalid' });
});

// N9: `tail` includes prev.at(-1), so maxTail=8 permits SEVEN appends.
// R4: verified both sides — prev=[b(1)] plus 7 appends is `update`, plus 8 is
// `setData/gap`, because `tail` includes prev.at(-1).
it('permits exactly maxTail-1 appends', () => {
    const prev = [b(1)];
    const seven = [b(1), ...Array.from({ length: 7 }, (_, i) => b(i + 2))];
    const eight = [...seven, b(9)];
    expect(planSeriesUpdate(prev, seven, FIELDS)).toMatchObject({ kind: 'update' });
    expect(planSeriesUpdate(prev, eight, FIELDS)).toMatchObject({ kind: 'setData', reason: 'gap' });
});
```

Rename the misleading `'treats an unchanged payload as an empty update'` — it asserts `tail: [b(2)]`, which is not empty. An unchanged tick still rewrites the last bar; that is harmless (L2 fast path, no range event) but no tick is ever a true no-op.

**The property test must generate every branch.** Gate 2 measured the previous one producing `update` on **2000 of 2000** steps — zero `setData`, zero `skip`. It could not go red if any fallback guard were deleted; it was the tail rule tested twice under the name of an equivalence proof. Add generators for front-trim, shrink, interior revision, withdrawal and duplicates, assert the *distribution* covers each branch at least once, and drive at least one sequence through a **real** series — the hand-written `apply()` model disagrees with the library, which collapses duplicate `update()`s silently.

- [ ] **Step 2: Run — red.**

- [ ] **Step 3: Implement.** Changes from the pre-gate draft:
  - `planSeriesUpdate(prev, next, fields: readonly string[], maxTail = DEFAULT_MAX_TAIL)` — an explicit field list; **no `JSON.stringify` anywhere**. Compare `time` plus each named field with `!==`.
  - **`fields` MUST be exactly the mapper's emitted key set** — verified across candle `['open','high','low','close']`, histogram/line `['value','color']`, and Area rows whose colour keys are conditionally present (`undefined === undefined` compares correctly). Two failures follow from omitting a key, both invisible: an interior colour-only change is never detected, and the finite check scans only *listed* fields, so a NaN in an omitted key reaches the chart and L10's dev-throws / prod-coerces divergence returns. The cost of listing them all is zero.
  - Reject non-finite values in the ascending/validity pass.
  - Empty `next` against non-empty `prev` → `skip`, not `setData/shrink`.
  - **After the interior loop, add the withdrawal check:**
    ```ts
    if (next[prev.length - 1].time !== lastPrev) {
        return { kind: 'setData', data: [...next], reason: 'interior' };
    }
    ```
  - Keep the tail rule `next.filter(b => b.time >= lastPrev)` — `next.slice(prev.length)` drops a mutated last bar, which is *the* live case.

- [ ] **Step 4: Run tests — green.**

- [ ] **Step 5: Mutation-check every guard.** Each must go red, then revert: remove `front-trim`; use `slice(prev.length)`; remove the ascending check; remove the interior loop; **remove the withdrawal check**; **swap field-wise comparison back to `JSON.stringify`** (the key-order test must go red); remove the finite check. Record results in the commit message. A guard whose test does not go red is not a guard.
  Expect one piece of collateral: the `slice(prev.length)` mutation also reddens the `gap` test (slice yields 8 where filter yields 9). That is correct, not a surprise.

---

### Task 2: Stop the chart persisting a drifted viewport (pre-existing bug)

**Files:** Modify `ChartStack.vue`, `CompareChart.vue`, `QuickViewChart.vue`; Test: `frontend/src/components/chartRangeEmit.test.ts` *(new)*

Per L6 this already happens on `main` whenever `setData` extends the time domain. Fixing it first means Tasks 7–9 cannot be blamed for it.

**The mechanism is mandated, not chosen: SNAPSHOT THE RANGE AT SCHEDULE TIME.** Gate 2 measured that the alternative — clearing the pending timer — satisfies the naive assertion while silently discarding the user's pan:

```
user zoom          {1700002400, 1700003540}
[today]    emitted {1700002460, 1700003600}   ← the drift bug
[cancel]   emitted null                       ← user's zoom DISCARDED (new regression)
[snapshot] emitted {1700002400, 1700003540}   ← correct
```

- [ ] **Step 1: Write the failing test.** Assert the **emitted `update:range` event equals the pre-tick user range** — not merely that it differs from the drifted one, which the discarding variant also satisfies. Sequence: right-anchored user zoom → 100 ms later a tick appends inside the 400 ms debounce. Must mount the component, advance fake timers past 400 ms, **and flush ≥1 rAF**, or `programmatic` never decrements and it passes for the wrong reason. Comment that this runs against the *development* bundle.

- [ ] **Step 2: Run — red on today's build.**

- [ ] **Step 3: Implement snapshot-at-schedule in all three components**, then wrap the existing `setData` paths (`applySpyData`, `applyAll`, `applyData`) in `runProgrammatic`.

- [ ] **Step 4: Full frontend suite.**

- [ ] **Step 5: Mutation-check both variants** — the drift bug (no fix) and the cancel variant. Both must go red. If the cancel variant passes, the test is still measuring the wrapper rather than the behaviour.

---

### Task 3: `GET /market-status`

**Files:** Create `backend/src/routes/marketStatus.ts`, `backend/tests/market-status.test.ts`; Modify `backend/src/app.ts`

**Produces:** `GET /market-status` → `{ market, earlyHours, afterHours, serverTime }`, the shape `/quotes` already embeds.

- [ ] **Step 1: Write the failing test.** Follow `backend/tests/quotes.test.ts`. Mock `fetch` with an **implementation** returning a fresh `Response` per call — a body reads once. Assert the upstream path is `/v1/marketstatus/now` and that a non-2xx surfaces as `HTTPException`.
- [ ] **Step 2: Run — red.**
- [ ] **Step 3: Implement**, mirroring `routes/quotes.ts:41`, `.js` suffixes intact, registered in `app.ts`.
- [ ] **Step 4: `cd backend && npm test`.**

---

### Task 4: Market status onto its own fetch path

**Files:** Modify `frontend/src/composables/useWatchlists.ts`, `useApi.ts`; Test: `useWatchlists.test.ts`

**Produces — PINNED, not a choice:** `registerLiveConsumer(): () => void`, exported from **`useWatchlists`**. The clock imports it one-way. Gate 2 flagged the previous "`registerLiveConsumer()` **or** an exported `liveTabs` count" as an unmade decision: the second branch makes `useWatchlists` import `useLiveClock` which imports `useWatchlists` — an ESM cycle between two module-scope `createGlobalState` singletons where evaluation order decides which side sees `undefined`, and it breaks the plan's own rule that each task can be left green.

- [ ] **Step 1: Write the failing tests.**
  - `market` becomes `'open'` with `ui.autoRefresh === false` **and an empty symbol union**. **The mutation that must turn this red is routing the fetch back through `refresh()`** — not deleting the route, which is red merely for absence.
  - **D8:** with the status fetch failing and no prior status, the cadence is the **open** one. The seed is `'closed'` (`useWatchlists.ts:15`), so without this a slow route at boot silently reproduces the original bug. Name the mutation: "fall back to the seed".
- [ ] **Step 2: Run — red.**
- [ ] **Step 3: Implement.** `fetchMarketStatus(signal)` in `useApi.ts` (with an `AbortSignal` — `fetchQuotes` has none, C8). A separate poll in `useWatchlists` gated on `quotesConsumers > 0 || liveConsumers > 0`, independent of `ui.autoRefresh`. **Do not put the write inside `refresh()`** — its empty-union early return at `:162` precedes the `market` write, which is the entire bug. **Single writer (B-MARKET):** remove the `market` write from `refresh()` (preferred) or place both behind one sequence guard.
- [ ] **Step 4: Frontend suite.**
- [ ] **Step 5: Mutation-check** both mutations named in Step 1.

---

### Task 5: The clock

**Files:** Create `frontend/src/composables/useLiveClock.ts`, `useLiveClock.test.ts`

**Consumes:** `registerLiveConsumer` and `market` from Task 4 (one-way). **Produces:**
```ts
registerLiveTab(id: string, tick: () => Promise<void>, intervalMs: () => number): () => void  // idempotent
liveCount: ComputedRef<number>;
export const LIVE_INTERVALS_MS = [15_000, 30_000, 60_000, 300_000] as const;  // the offered choices
export const LIVE_MS_DEFAULT = 30_000;
export const LIVE_MS_CLOSED  = 60_000;   // market-status poll only; bars do not tick while closed
export const CLOCK_BASE_MS   = 5_000;    // see below
```

**Per-tab cadence, ONE timer (user decision, 2026-09-08).** Each tab supplies its own `intervalMs` **getter** (reactive — the user can change it while live). The clock keeps a **single** recursive `setTimeout` at `CLOCK_BASE_MS` granularity and fires each tab whose own interval is due (`now - lastRanAt >= intervalMs()`).

N per-tab timers was rejected at gate 1 and stays rejected: three tabs on the same symbol drift out of phase, so `RefreshedAgo` reads "2 s ago" on one and "28 s ago" on the next over identical data. A single base tick keeps every tab phase-aligned while still honouring different intervals, and a 5 s wakeup that usually does nothing costs nothing. **`intervalMs` must be read through the getter on every evaluation** — capturing it at registration makes changing the cadence take effect only after a tab reload, which is exactly the kind of silent staleness this plan keeps finding.

- [ ] **Step 1: Write the failing tests**, all with `advanceTimersByTimeAsync`.
  - **Two tabs with DIFFERENT intervals** (15 s and 60 s) over 150 s: assert exactly 10 and 2 respectively. This is the per-tab cadence contract, and it also subsumes the exact-count check below.
  - **Changing a tab's `intervalMs` while registered takes effect on the next due evaluation** — red if the implementation captures the interval at registration.
  - **An exact tick count over a long window, with TWO tabs registered** — `await vi.advanceTimersByTimeAsync(150_000)`, then assert both tabs ticked exactly 5 times. Two, not one, and this is load-bearing: the re-gate measured that a mutant dropping the `if (!timer)` guard in `register()` is **indistinguishable from the reference with one tab** (`[5]` vs `[5]`) and only separates with two (`[5,5]` vs `[10,10]`). In the app that mutant multiplies the tick rate by the number of live tabs — four live tabs polling every 7.5 s. The reschedule-side mutant (reschedule called twice in the `finally`) fires **31 ticks against a correct 5** while every other listed test stays green.
  - A tick that **rejects** must not stop the clock (B-CLOCK).
  - Unregister is idempotent; `onScopeDispose` unregisters.
  - Hidden stops the clock; unhide fetches immediately then schedules (D7).
  - Closed market → **no bar ticks at all**, while `/market-status` continues at `LIVE_MS_CLOSED`. Assert the 60 s cadence explicitly: without that assertion, changing `LIVE_MS_CLOSED` to `30_000` passes every test, and the spec's "stays armed and slow-polls at 60 s" and the plan's "no bar ticks" read as a contradiction. They are not — bars stop, status keeps polling — but only if this is written down.
  - **No clock-level overlap test** — it cannot go red (rule 3 makes clock-level overlap impossible, and the busy-guard lives in the tab). That rule is tested in Task 8.
- [ ] **Step 2: Run — red.**
- [ ] **Step 3: Implement.** `createGlobalState`, one recursive `setTimeout` (never `setInterval`), `Promise.allSettled`, a per-tick `.catch`, reschedule in `try/finally` — **called exactly once**.
- [ ] **Step 4: Run tests.**
- [ ] **Step 5: Mutation-check** — double-schedule in the `finally`; **drop the `if (!timer)` guard in `register()`** (both must turn the two-tab exact-count test red); remove the `.catch`/`finally` (rejection test red); change `LIVE_MS_CLOSED` to `30_000` (cadence test red); swap one test to `advanceTimersByTime` and confirm it goes green-on-everything, then revert. Record all five.

---

### Task 6: Tab state, date pinning, cadence, reactive `maxDate`

**Files:** Modify `useSettings.ts`, `useTabs.ts`, `TopBar.vue`, `CompareTopBar.vue`, `QuickViewTopBar.vue`; Test: `useTabs.test.ts`

- [ ] **Step 1: Write the failing tests.**
  - `live: false` round-trips on all three kinds. It is **defaulted**, not optional, so it passes the allow-lists automatically — assert it anyway; that trap has bitten three times.
  - **B-DATE:** a tab persisted `{ live: true, date: '2026-09-04' }`, restored when `maxAvailableDate()` is `'2026-09-07'`, must hydrate to `'2026-09-07'`. The clamp at `useTabs.ts:99` only rejects *forward*-dated values and never advances a stale one, so this is red today.
- [ ] **Step 2: Run — red.**
- [ ] **Step 3: Implement.** `live: false` **and `liveMs: LIVE_MS_DEFAULT`** in all three `*_DEFAULTS` — both defaulted primitives, so both pass the allow-lists automatically. Clamp a persisted `liveMs` to `LIVE_INTERVALS_MS` on hydrate: a value outside the offered set (a hand-edited blob, or a future build's option) would otherwise drive an arbitrary cadence with no UI able to show or correct it. Hydrate rule `if (s.live) s.date = max`. Note C5: `REPLAY_DEFAULTS` is **not** flat (it spreads `DEFAULTS`, which holds a `replay` object) — a primitive `live` is safe, but do not restate the flatness claim. Make `maxDate` **reactive** in all three top bars (C11).
- [ ] **Step 4: Frontend suite.**

---

### Task 7: Replay tab goes live

**Files:** Modify `ChartStack.vue`, `TopBar.vue`, `useExplorer.ts`, `ReplayTab.vue`

**Consumes:** Task 1, Task 5, Task 6. **Produces:** `applyLiveBars(bars, mcFast, mcMid, mcSlow)` on `ChartStack`.

- [ ] **Step 1: Write the failing tests** — a tick that appends one bar issues `update()` and not `setData` on the price series; the persisted `chartRange` does not change; **the tick sets neither `loading` nor the error refs** (the silent-tick rule).
- [ ] **Step 2: Run — red.**
- [ ] **Step 3: Implement.**
  - **Volume reuses the plan's KIND and TAIL TIMESTAMPS, not its rows** — `plan.tail` holds candle rows; the volume series needs histogram rows whose colour flips on `b.c >= b.o`.
  - **MC is THREE plans, not one** — `fast` is native, `mid`/`slow` go through `projectStepwise`. Expect MC to hit `front-trim` more often than price: `routes/series.ts:40` drops warmup points, so the MC series' first timestamp moves as the window slides. A smaller win, not a broken one.
  - **Apply price before MC** (L6) so MC cannot extend the chart-wide domain first.
  - Never `historicalUpdate`. Wrap in `runProgrammatic`. On `skip`, drop the tick and keep the last-good chart.
  - Maintain the `prev` shadow ref per series. Never read `series.data()` for it.
  - **Mutual exclusion (D3):** add `settings.live` to Replay's `:disabled` with a `:title` reason and the reverse on Live, matching `TopBar.vue:148`.
  - **`dateLocked = dailyLocked || live`, with the title branching on which fired.** Reusing `dailyLocked` alone makes `TopBar.vue:90` tell a minute-timeframe live user that "Daily view shows the last year".
  - Place the Live button **before** Replay — after it, the button shifts horizontally every time `.replay-ctrls` mounts and unmounts.
- [ ] **Step 4: Frontend suite + `vue-tsc -b`; delete the `.js` twins.**

---

### Task 8: Watchlist tab goes live

**Files:** Modify `CompareChart.vue`, `CompareTopBar.vue`, `useCompare.ts`, `WatchlistTab.vue`; Test: `useCompare.test.ts`

- [ ] **Step 1: Write the failing tests.** (`useCompare.test.ts` already mocks `./useApi` as a factory and asserts `expect(index).toHaveBeenCalledTimes(n)`, with an inactive/catch-up test at `:145`. It uses **real** 600 ms sleeps — scope any fake timers to their own test and invoke the tick callback directly.)
  - **B-DEBOUNCE:** a tick arriving while `memberTimer !== null` issues **no** `fetchIndex`. `loadingIndex` is false during that 500 ms window (`useCompare.ts:208`), so a guard of `loadingSymbol || loadingIndex` alone lets the tick through and the debounce then aborts its in-flight `/index`.
  - **B-DIRTY:** reactivating an inactive live tab issues **one** `/index` fan-out, not two. Assert the **fetch count**, not a flag.
  - **G2-2 (gate 2), and note WHERE it must live.** Reactivating a live tab whose date has gone stale must **re-pin the date**. Folding live catch-up into the existing `dirtySeries`/`dirtyIndex` flags routes it through `loadIndex()` directly, bypassing the tick — so the re-pin never runs and the tab refetches Monday's session on Tuesday. This is B-DATE re-entering through the reactivation door, introduced by the fix for B-DIRTY.
    **`useCompare` cannot do this as it stands:** it receives `settings` as a **getter only** (`useCompare.ts:23`) and has no way to write tab state — the writer is `patch()` in `WatchlistTab.vue:116`. So the test as originally filed asserts a behaviour no listed file can produce, and its mutation has nothing to remove. **Resolution: inject `repin: (date: string) => void` into `useCompare`**, so the composable owns the decision and the test asserts the callback fires with the new date. Do not instead move catch-up into `WatchlistTab`'s `watch(isActive)` — that splits suspension logic across two layers, which is the defect B-DIRTY exists to prevent.
  - Toggling Live off aborts an in-flight tick, so a late response cannot stamp `lastLiveAt` after the toggle went dark.
- [ ] **Step 2: Run — red.**
- [ ] **Step 3: Implement.** Guard is `loadingSymbol || loadingIndex || memberTimer !== null`. Fold catch-up into the **existing** dirty flags — and re-pin the date on that path too.
  - **Three independent plans** (C12): `symbolBars`, the quorum-gridded `indexBars`, `optBars`. A shared plan is invalid. **Expect the index pane to fall back to `setData` often** — `basket.ts` chain-links from base 100, so one late member bar changes every later value → `interior`. The symbol and option panes still diff; say so in a comment so a future reader does not think it is broken.
  - **Wrap `CompareChart` in `runProgrammatic`** — `indexBars`' `setData` extends the domain and fires both range subscriptions.
  - Its rebuild-on-`optBars.length`-0↔N watcher does a full `chart.remove()`+`createChart()`; that fires once at the transition, not per tick. Comment it.
  - **D6:** the tick refetches the option series too.
  - Add the Live `.tog` and the missing `:disabled` at `CompareTopBar.vue:114`. `DateField` needs no change (C9).
- [ ] **Step 4: Frontend suite.**
- [ ] **Step 5: Mutation-check** — narrow the guard to `loadingSymbol || loadingIndex` (debounce test red); remove the re-pin from the reactivation path (G2-2 test red).

---

### Task 9: Quick View goes live

**Files:** Modify `QuickViewChart.vue`, `QuickViewTopBar.vue`, `useQuickView.ts`, `QuickViewTab.vue`; Test: `useQuickView.test.ts`

- [ ] **Step 1: Write the failing test** — a tick over N panes issues `update()` on unchanged-front panes and does not re-run pane geometry (L9).
- [ ] **Step 2: Run — red.**
- [ ] **Step 3: Implement.** `applyLivePanes(panes: PaneData[])` — one plan per pane, preserving the existing `applied[i] === p` identity diffing and `ensureView(dataChanged)`. **State explicitly whether it reuses or bypasses `applyData(force = false)` (`QuickViewChart.vue:205`)** — reuse it, passing the plan through, so the two paths cannot diverge. In `mode === 'mc'` the pane series **is** the MC series (C13), so it goes through the planner like any other.
  - Add the Live button and the missing `:disabled` at `QuickViewTopBar.vue:73`. **No second `RefreshedAgo`** — the tab already renders one bound to `oldestFetchAt` (`:126`) and a tick moves it.
- [ ] **Step 4: Frontend suite + `vue-tsc -b`; delete the `.js` twins.**

---

### Task 10: UI polish across the three headers

**Files:** Modify `TopBar.vue`, `CompareTopBar.vue`, `QuickViewTopBar.vue`

Small, but each item is a concrete gate-2 finding and they are cheap to get wrong.

- [ ] **Step 0:** A **cadence control** beside the Live button — a compact select or segmented `.tog` group over `LIVE_INTERVALS_MS` (15s / 30s / 1m / 5m), bound to the tab's `liveMs`, disabled when Live is off. Per-tab, persisted. Its default reads 30s. Keep it to one small control: the watchlist tab's header is already the densest of the three.
- [ ] **Step 0b:** The **failure state** from the silent-tick rule: a `warn` class on the Live button, a `:title` carrying the reason, and the stamp still counting from the last success. Give `warn` a colour distinct from both `.tog.on` (solid accent) and the closed/armed outline state, so "ticking", "armed but closed" and "failing" are three visibly different things rather than two plus some text.
- [ ] **Step 1:** The closed-market suffix is a **dim sibling span**, not part of the button label. `Live · waiting for open` inside a 12 px `.tog` is ~150 px, so the header resizes when the market closes — and `CompareTopBar` is `flex-wrap: wrap` (`:165`), which can reflow a line.
- [ ] **Step 2:** Give armed-but-not-polling a **third visual state** (outlined/dimmed `on`). `.tog.on` is a solid accent fill (`TopBar.vue:246`), so "armed, market closed" currently looks identical to "actively ticking" and D4's whole answer rests on text the user must read.
- [ ] **Step 3:** The `bars` stamp is a **plain sibling placed before** `.hint`/`.err` (`TopBar.vue:250,261`) and `.basis` (`CompareTopBar.vue:187`) — do not give it `margin-left: auto`; two auto-margin siblings split the free space and the error stops being right-aligned.
- [ ] **Step 4:** Prefix the two stamps `bars` and `quotes` on the replay and watchlist tabs, so it is clear what each refreshed.
- [ ] **Step 5:** Frontend suite + `vue-tsc -b`; delete the `.js` twins.

---

### Task 11: Verify in the real shell

- [ ] **Step 1:** `./scripts/build-sidecar.sh && npm run build`; delete the `.js` twins.
- [ ] **Step 2:** **Back up `~/.local/share/com.kaihive.findata/app.db` before first launch** — `live` is added to every tab's state, so `init()` schedules one repair-persist per tab at first boot.
- [ ] **Step 3: Resolve the spec's one unverified fact** — does WebKitGTK report `visibilityState === 'hidden'` when the Tauri window is minimised? Rule 2's entire basis, unanswerable from source. Log it from the running app. **If it does not, say so and state the fallback** — the rule is inert, the app polls all night, and the double-schedule risk is no longer bounded by a hidden window.
- [ ] **Step 4:** Exercise: Live on each tab kind; date control disabled with the right tooltip; Replay and Live mutually disabled with visible reasons; **a chart left live 5+ minutes keeps its zoom exactly**; no "Loading…" strobe in any header; **a forced tick failure shows the `warn` state and no dismissible banner, and clears on the next success**; **two tabs at different cadences (15 s and 5 m) both honoured from one clock**; the closed-market visual state; two live tabs on the same symbol.
- [ ] **Step 5:** Report what was verified and what was not. Do not commit.

---

## Suggested commits

`feat(lib): chart diff planner`, `fix(charts): snapshot the range so a redraw cannot persist a drifted viewport`, `feat(api): market-status route`, `fix(watchlists): market status independent of the quotes toggle`, `feat(live): global refresh clock`, `feat(tabs): live flag and date pinning`, `feat(live): replay tab`, `feat(live): watchlist tab`, `feat(live): quick view tab`, `feat(live): header states`.
