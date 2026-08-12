# Watchlist Comparison Tab — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Watchlist tab — a selected symbol charted against an equal-weight index computed from that tab's watchlist groups, with MarketCycle for both, over six timeframes.

**Architecture:** Two new stateless backend routes (`/series` for one symbol, `/index` for the basket) over a pure `buildIndex()` chain-link. The backend does all aggregation, so the webview receives exactly two series regardless of member count. The frontend adds a per-tab `useCompare` composable and a 4-pane `CompareChart`, reusing `WatchlistPanel.vue` unmodified for the right column.

**Tech Stack:** Hono + Node 24 sidecar, TypeScript strict, Vue 3 + `lightweight-charts` 5.2, vitest (backend: node; frontend: jsdom).

**Spec:** `docs/superpowers/specs/2026-08-11-watchlist-tab-design.md` — read it before Task 1. The "Verified upstream constraints" section is measured evidence and is load-bearing.

## Global Constraints

- **Indentation: match the file you are editing.** The repo is mixed — most files are 4 spaces, a few `lib/` files use literal tabs. Never reindent lines you are not otherwise changing. Keep diffs to the lines you actually touch.
- TypeScript `strict: true` both sides. Frontend also enforces `noUnusedLocals` / `noUnusedParameters` — dead code is a build failure.
- Backend imports use `.js` suffixes (ESM-emit requirement). Do not strip them.
- Backend tests import `src/app.js`, **never** `src/index.js` — importing the entry binds a real socket and hangs the vitest worker.
- Every upstream aggregate request sends exactly `limit: 50000, sort: 'desc', adjusted: 'true'`. `/series` and `/index` must send identical values.
- All MC arrays are `number[]` with `NaN` (not `null`) for warmup/missing slots.
- **Do not `git commit`.** The user is the commit gate. Steps that say "commit" mean: stage nothing, stop, and report. Leave the working tree for review.
- After any `vue-tsc -b` or `npm run build`, delete the `.js` twins or later edits go silently inert:
  ```bash
  find frontend/src -name '*.js' -delete && rm -f frontend/vite.config.js frontend/vite.config.d.ts
  ```

## File Structure

**Backend (new)**
- `src/lib/timeframes.ts` — `CompareTf`, `TF_SPEC`, `windowFor`, `aggPath`, `isCompareTf`
- `src/lib/session.ts` — ET regular-session filter
- `src/lib/basket.ts` — `buildIndex` (pure; the correctness core)
- `src/routes/series.ts` — `GET /series`
- `src/routes/basket-route.ts` — `GET /index` (filename avoids reading as a barrel `index.ts`)

**Backend (modified)**
- `src/massive.ts` — `AbortSignal` param, expose `queryCount`/`next_url`, `isTruncated`
- `src/app.ts` — mount the two routes

**Frontend (new)**
- `src/lib/timeframes.ts` — `CompareTf` mirror + `isIntradayTf`
- `src/lib/mcColor.ts` — `gradientColor` extracted from `ChartStack.vue`
- `src/composables/useCompare.ts` — per-tab fetch orchestration
- `src/components/CompareChart.vue` — 4 panes
- `src/components/CompareTopBar.vue` — controls + basis line

**Frontend (modified)**
- `src/lib/chartPanes.ts` — `comparePaneLayout`
- `src/lib/time.ts` — `etFormatTf`
- `src/components/ChartStack.vue` — import `gradientColor` (only change)
- `src/composables/useSettings.ts` — `WatchlistTabState`, `WATCHLIST_DEFAULTS`
- `src/composables/useTabs.ts` — date/tf clamps, title, hydrate whitelist, fresh `[]` on create
- `src/composables/useApi.ts` — `fetchSeries`, `fetchIndex`, `AbortSignal` on `get<T>`
- `src/components/WatchlistTab.vue` — full rewrite

---

## Task 0: Baseline and twin sweep

**Files:** none modified.

- [ ] **Step 1: Delete any stale `.js` twins**

```bash
cd /home/julien/Projects/Fin/spy-options-replay
find frontend/src -name '*.js' -delete
rm -f frontend/vite.config.js frontend/vite.config.d.ts
```

- [ ] **Step 2: Confirm all three suites are green before touching anything**

```bash
cd backend && npx vitest run 2>&1 | tail -3
cd ../frontend && npx vitest run 2>&1 | tail -3
cd ../src-tauri && cargo test 2>&1 | tail -3
```
Expected: backend 44 pass, frontend 66 pass, rust 16 pass. **If any fail, stop and report** — do not build on a red baseline.

---

## Task 1: `massive()` gains cancellation, timeout and truncation detection

**Files:**
- Modify: `backend/src/massive.ts`
- Test: `backend/tests/massive.test.ts` (create)

**Interfaces:**
- Produces: `massive<T>(path, params, signal?): Promise<MassiveResponse<T>>`; `MassiveResponse` gains `queryCount?: number` and `next_url?: string`; `isTruncated(res, limit): boolean`; `REQUEST_TIMEOUT_MS = 30_000`.

- [ ] **Step 1: Write the failing test**

Create `backend/tests/massive.test.ts`:

```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { massive, isTruncated, REQUEST_TIMEOUT_MS } from '../src/massive.js';

afterEach(() => { vi.restoreAllMocks(); process.env.MASSIVE_API_KEY = 'test-key'; });

describe('massive()', () => {
    it('passes an abort signal through to fetch and rejects when aborted', async () => {
        process.env.MASSIVE_API_KEY = 'test-key';
        const ac = new AbortController();
        vi.spyOn(global, 'fetch').mockImplementation((_url, init) =>
            new Promise((_res, rej) => {
                const sig = (init as RequestInit).signal!;
                sig.addEventListener('abort', () => rej(new Error('aborted')));
            }));
        const p = massive('/v2/aggs/x', { limit: 1 }, ac.signal);
        ac.abort();
        await expect(p).rejects.toThrow('aborted');
    });

    it('always attaches a signal even when the caller passes none', async () => {
        process.env.MASSIVE_API_KEY = 'test-key';
        let seen: AbortSignal | null = null;
        vi.spyOn(global, 'fetch').mockImplementation((_url, init) => {
            seen = (init as RequestInit).signal ?? null;
            return Promise.resolve(new Response(JSON.stringify({ results: [] }), { status: 200 }));
        });
        await massive('/v2/aggs/x', { limit: 1 });
        expect(seen).toBeInstanceOf(AbortSignal);
        expect(REQUEST_TIMEOUT_MS).toBe(30_000);
    });

    it('surfaces queryCount and next_url', async () => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.spyOn(global, 'fetch').mockResolvedValue(new Response(
            JSON.stringify({ results: [], queryCount: 50000, next_url: 'https://x/y' }),
            { status: 200 }));
        const r = await massive('/v2/aggs/x', { limit: 50000 });
        expect(r.queryCount).toBe(50000);
        expect(r.next_url).toBe('https://x/y');
    });
});

describe('isTruncated()', () => {
    it('is true when the scan budget was exhausted or a cursor came back', () => {
        expect(isTruncated({ queryCount: 50000 }, 50000)).toBe(true);
        expect(isTruncated({ next_url: 'https://x' }, 50000)).toBe(true);
    });
    it('is false for a comfortably-inside response', () => {
        expect(isTruncated({ queryCount: 1200 }, 50000)).toBe(false);
        expect(isTruncated({}, 50000)).toBe(false);
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/massive.test.ts`
Expected: FAIL — `isTruncated` and `REQUEST_TIMEOUT_MS` are not exported.

- [ ] **Step 3: Implement**

In `backend/src/massive.ts`, extend the response type and the function. Keep the existing `HTTPException` conversion exactly as-is:

```ts
export type MassiveResponse<T = unknown> = {
    results?: T[];
    status?: string;
    message?: string;
    /** Base aggregates scanned upstream — compared against `limit` to detect truncation. */
    queryCount?: number;
    next_url?: string;
};

/** Wall-clock ceiling per upstream call. Node's global fetch defaults to 300s,
 *  which would let one stalled member hang a whole chart load with no error path. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** `limit` is a scan budget, not a row cap: hitting it means bars were dropped. */
export function isTruncated(res: MassiveResponse, limit: number): boolean {
    return Boolean(res.next_url) || (res.queryCount ?? 0) >= limit;
}

export async function massive<T = unknown>(
    path: string,
    params: Record<string, string | number>,
    signal?: AbortSignal,
): Promise<MassiveResponse<T>> {
    const key = process.env.MASSIVE_API_KEY;
    if (!key) {
        throw new HTTPException(500, { message: 'MASSIVE_API_KEY not set' });
    }
    const qs = new URLSearchParams(
        Object.entries(params).map(([k, v]) => [k, String(v)]),
    );
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const r = await fetch(`https://api.massive.com${path}?${qs}`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: sig,
    });
    // ...rest unchanged
}
```

`AbortSignal.any` requires Node 20+; the sidecar vendors Node 24.

- [ ] **Step 4: Run tests**

Run: `cd backend && npx vitest run tests/massive.test.ts`
Expected: PASS (5 tests). Then `npx vitest run` — all 49 must pass; the existing routes call `massive()` with two args and are unaffected.

- [ ] **Step 5: Verify `sort=desc` against the live API**

This is the one upstream behaviour the design depends on that mocks cannot prove. Run:

```bash
KEY=$(grep -oP '(?<=MASSIVE_API_KEY=).*' backend/.env | tr -d '"'"'"'' | head -1)
curl -s -H "Authorization: Bearer $KEY" \
  "https://api.massive.com/v2/aggs/ticker/SPY/range/1/day/2026-06-01/2026-08-07?sort=desc&limit=50000&adjusted=true" \
  | python3 -c "
import sys,json,datetime
r=json.load(sys.stdin)['results']
f=lambda ms: datetime.datetime.fromtimestamp(ms/1000, datetime.UTC).strftime('%Y-%m-%d')
print('desc first',f(r[0]['t']),'last',f(r[-1]['t']),'n',len(r))
rev=list(reversed(r)); ts=[b['t'] for b in rev]
print('reversed ascending & unique:', ts==sorted(ts) and len(set(ts))==len(ts))
"
```
Expected: `desc first 2026-08-07 last 2026-06-01` (newest first) and `reversed ascending & unique: True`. **If desc returns oldest-first instead, stop and report** — the overflow-direction argument in the spec would be void.

- [ ] **Step 6: Report, do not commit**

---

## Task 2: `lib/timeframes.ts` — the six timeframes and their windows

**Files:**
- Create: `backend/src/lib/timeframes.ts`
- Test: `backend/tests/timeframes.test.ts`

**Interfaces:**
- Produces: `CompareTf`, `COMPARE_TFS`, `isCompareTf(v): v is CompareTf`, `AGG_LIMIT = 50000`, `TF_SPEC`, `windowFor(tf, date)`, `aggPath(symbol, tf, from, to)`.

- [ ] **Step 1: Write the failing test**

Create `backend/tests/timeframes.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { windowFor, aggPath, isCompareTf, TF_SPEC, AGG_LIMIT } from '../src/lib/timeframes.js';

describe('isCompareTf', () => {
    it('accepts the six and rejects everything else', () => {
        for (const tf of ['1m', '15m', '1h', '1d', '7d', '30d']) expect(isCompareTf(tf)).toBe(true);
        for (const bad of ['minute', 'daily', '5m', '', 'D1']) expect(isCompareTf(bad)).toBe(false);
    });
});

describe('windowFor', () => {
    it('always ends on the requested date', () => {
        for (const tf of ['1m', '15m', '1h', '1d', '7d', '30d'] as const) {
            expect(windowFor(tf, '2026-08-10').to).toBe('2026-08-10');
        }
    });
    it('uses a 14-day intraday window for 1m and 60 for 15m/1h', () => {
        expect(windowFor('1m',  '2026-08-10').from).toBe('2026-07-27');
        expect(windowFor('15m', '2026-08-10').from).toBe('2026-06-11');
        expect(windowFor('1h',  '2026-08-10').from).toBe('2026-06-11');
    });

    it('keeps intraday windows inside the 50k base-minute scan budget', () => {
        // ~905 base minutes per trading day, ~0.7 trading days per calendar day.
        // Truncation must be exceptional, or the "history truncated" caveat is
        // permanently lit and stops meaning anything.
        for (const tf of ['15m', '1h'] as const) {
            const days = TF_SPEC[tf].lookbackDays * 0.7;
            expect(days * 905).toBeLessThan(AGG_LIMIT);
        }
    });
    it('uses five years for the day-based timeframes', () => {
        // 1826 days back covers 5 years including one leap day.
        expect(windowFor('1d',  '2026-08-10').from).toBe('2021-08-10');
        expect(windowFor('7d',  '2026-08-10').from).toBe('2021-08-10');
        expect(windowFor('30d', '2026-08-10').from).toBe('2021-08-10');
    });
    it('crosses a month and a year boundary correctly', () => {
        expect(windowFor('1m', '2026-01-05').from).toBe('2025-12-22');
    });
});

describe('aggPath', () => {
    it('maps each timeframe to its multiplier and timespan', () => {
        const w = { from: '2026-01-01', to: '2026-02-01' };
        expect(aggPath('SPY', '1m',  w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/1/minute/2026-01-01/2026-02-01');
        expect(aggPath('SPY', '15m', w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/15/minute/2026-01-01/2026-02-01');
        expect(aggPath('SPY', '1h',  w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/1/hour/2026-01-01/2026-02-01');
        expect(aggPath('SPY', '1d',  w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/1/day/2026-01-01/2026-02-01');
        expect(aggPath('SPY', '7d',  w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/7/day/2026-01-01/2026-02-01');
        expect(aggPath('SPY', '30d', w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/30/day/2026-01-01/2026-02-01');
    });
});

describe('TF_SPEC', () => {
    it('marks exactly the sub-daily timeframes intraday', () => {
        expect(TF_SPEC['1m'].intraday).toBe(true);
        expect(TF_SPEC['15m'].intraday).toBe(true);
        expect(TF_SPEC['1h'].intraday).toBe(true);
        expect(TF_SPEC['1d'].intraday).toBe(false);
        expect(TF_SPEC['7d'].intraday).toBe(false);
        expect(TF_SPEC['30d'].intraday).toBe(false);
    });
    it('pins the scan budget', () => { expect(AGG_LIMIT).toBe(50000); });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/timeframes.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Create `backend/src/lib/timeframes.ts`:

```ts
/**
 * The six timeframes of the Watchlist comparison tab.
 *
 * MIRRORED in `frontend/src/lib/timeframes.ts` — there is no shared types
 * package (useApi.ts already redeclares `Bar`), so the two must be kept in sync
 * by hand, exactly as `lib/ticker.ts` mirrors `routes/option.ts`.
 */
export type CompareTf = '1m' | '15m' | '1h' | '1d' | '7d' | '30d';

export const COMPARE_TFS: readonly CompareTf[] = ['1m', '15m', '1h', '1d', '7d', '30d'];

export function isCompareTf(v: string): v is CompareTf {
    return (COMPARE_TFS as readonly string[]).includes(v);
}

/**
 * Upstream `limit` is a budget of BASE aggregates scanned, not a row cap — for
 * minute/hour timespans the base unit is the minute. A small value silently
 * returns an empty series instead of erroring, so this is always 50000.
 */
export const AGG_LIMIT = 50000;

export interface TfSpec {
    multiplier: number;
    timespan: 'minute' | 'hour' | 'day';
    /** Calendar days subtracted from `date` to get the window start. */
    lookbackDays: number;
    intraday: boolean;
}

/**
 * Lookbacks. Intraday budget burns ~905 base minutes per trading day (measured:
 * 1/hour over 2026-06-01..2026-08-08 → queryCount 43457 across ~48 trading days).
 *
 * 1m is MEMORY-bound, not budget-bound: the index holds every member's bars at
 * once to build the grid, so 14 days × ~390 session bars × 100 members is the
 * ceiling.
 *
 * 15m/1h are budget-bound at 60 days ≈ 42 trading days ≈ 38k base minutes. A
 * 90-day window was tried and rejected: ~62 trading days ≈ 56k would truncate on
 * EVERY request, leaving the caveat permanently lit. `sort: 'desc'` still makes
 * truncation cost the oldest bars when it happens — the window is just sized so
 * that it does not happen routinely. The cost is real: 1h yields only ~294 bars.
 */
export const TF_SPEC: Record<CompareTf, TfSpec> = {
    '1m':  { multiplier: 1,  timespan: 'minute', lookbackDays: 14,   intraday: true },
    '15m': { multiplier: 15, timespan: 'minute', lookbackDays: 60,   intraday: true },
    '1h':  { multiplier: 1,  timespan: 'hour',   lookbackDays: 60,   intraday: true },
    '1d':  { multiplier: 1,  timespan: 'day',    lookbackDays: 1826, intraday: false },
    '7d':  { multiplier: 7,  timespan: 'day',    lookbackDays: 1826, intraday: false },
    '30d': { multiplier: 30, timespan: 'day',    lookbackDays: 1826, intraday: false },
};

/** YYYY-MM-DD `days` before `date`. Noon UTC pins the arithmetic clear of DST edges. */
function minusDays(date: string, days: number): string {
    const [y, m, d] = date.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d - days, 12, 0, 0));
    return [
        dt.getUTCFullYear(),
        String(dt.getUTCMonth() + 1).padStart(2, '0'),
        String(dt.getUTCDate()).padStart(2, '0'),
    ].join('-');
}

/**
 * The window both routes share. `to` is always the requested date, which is what
 * makes 7d/30d grids align across members: multi-day bars anchor to the range
 * END, so a shared `to` gives every symbol the same grid for free.
 */
export function windowFor(tf: CompareTf, date: string): { from: string; to: string } {
    return { from: minusDays(date, TF_SPEC[tf].lookbackDays), to: date };
}

export function aggPath(symbol: string, tf: CompareTf, from: string, to: string): string {
    const { multiplier, timespan } = TF_SPEC[tf];
    return `/v2/aggs/ticker/${symbol}/range/${multiplier}/${timespan}/${from}/${to}`;
}
```

- [ ] **Step 4: Run tests**

Run: `cd backend && npx vitest run tests/timeframes.test.ts`
Expected: all pass.

- [ ] **Step 5: Report, do not commit**

---

## Task 3: `lib/session.ts` — the ET regular-session filter

**Files:**
- Create: `backend/src/lib/session.ts`
- Test: `backend/tests/session.test.ts`

**Interfaces:**
- Consumes: `CompareTf`, `TF_SPEC` from `./timeframes.js`; `Bar` from `../massive.js`.
- Produces: `etMinutes(ms): number`, `inSession(ms, tf): boolean`, `filterSession(bars, tf): Bar[]`.

- [ ] **Step 1: Write the failing test**

Create `backend/tests/session.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { etMinutes, inSession, filterSession } from '../src/lib/session.js';
import type { Bar } from '../src/massive.js';

const bar = (t: number): Bar => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 });
const ms = (iso: string) => Date.parse(iso);

describe('etMinutes', () => {
    it('converts to minutes since ET midnight on both sides of DST', () => {
        expect(etMinutes(ms('2026-08-07T13:30:00Z'))).toBe(9 * 60 + 30);  // EDT, UTC-4
        expect(etMinutes(ms('2026-01-15T14:30:00Z'))).toBe(9 * 60 + 30);  // EST, UTC-5
    });
    it('reads ET midnight as 0, not 1440', () => {
        expect(etMinutes(ms('2026-08-07T04:00:00Z'))).toBe(0);
    });
});

describe('inSession', () => {
    it('keeps 09:30 and excludes 16:00 for minute timeframes', () => {
        expect(inSession(ms('2026-08-07T13:30:00Z'), '1m')).toBe(true);   // 09:30 ET
        expect(inSession(ms('2026-08-07T19:59:00Z'), '1m')).toBe(true);   // 15:59 ET
        expect(inSession(ms('2026-08-07T20:00:00Z'), '1m')).toBe(false);  // 16:00 ET
        expect(inSession(ms('2026-08-07T13:29:00Z'), '1m')).toBe(false);  // 09:29 ET
        expect(inSession(ms('2026-08-07T12:00:00Z'), '15m')).toBe(false); // 08:00 ET
    });
    it('keeps the 09:00 ET hourly bar, which contains the open', () => {
        expect(inSession(ms('2026-08-07T13:00:00Z'), '1h')).toBe(true);   // 09:00 ET
        expect(inSession(ms('2026-08-07T12:00:00Z'), '1h')).toBe(false);  // 08:00 ET
        expect(inSession(ms('2026-08-07T19:00:00Z'), '1h')).toBe(true);   // 15:00 ET
        expect(inSession(ms('2026-08-07T20:00:00Z'), '1h')).toBe(false);  // 16:00 ET
    });
    it('passes everything through for day-based timeframes', () => {
        for (const tf of ['1d', '7d', '30d'] as const) {
            expect(inSession(ms('2026-08-07T04:00:00Z'), tf)).toBe(true);
        }
    });
});

describe('filterSession', () => {
    it('drops extended-hours bars and preserves order', () => {
        const bars = [
            bar(ms('2026-08-07T12:00:00Z')),  // 08:00 ET — pre
            bar(ms('2026-08-07T13:30:00Z')),  // 09:30 ET — in
            bar(ms('2026-08-07T18:00:00Z')),  // 14:00 ET — in
            bar(ms('2026-08-07T22:00:00Z')),  // 18:00 ET — post
        ];
        const out = filterSession(bars, '1m');
        expect(out).toHaveLength(2);
        expect(out.map((b) => b.t)).toEqual([bars[1].t, bars[2].t]);
    });
    it('is identity for day timeframes', () => {
        const bars = [bar(ms('2026-08-07T04:00:00Z')), bar(ms('2026-08-08T04:00:00Z'))];
        expect(filterSession(bars, '1d')).toHaveLength(2);
    });

    it('filters a realistic 1m load without blocking the event loop', () => {
        // 100 members × 14 days × ~900 raw bars is the real shape of a 1m index
        // request. An Intl call per bar costs ~1.1s here, which stalls the
        // concurrent /series fetch too.
        const day = ms('2026-08-07T08:00:00Z');
        const bars = Array.from({ length: 200_000 }, (_, i) => bar(day + i * 60_000));
        const t0 = performance.now();
        filterSession(bars, '1m');
        expect(performance.now() - t0).toBeLessThan(500);
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/session.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Create `backend/src/lib/session.ts`:

```ts
import type { Bar } from '../massive.js';
import { TF_SPEC, type CompareTf } from './timeframes.js';

const ET_HM = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
});

/**
 * ET offset in minutes for a UTC day, memoised.
 *
 * Calling Intl per bar costs ~1.1 s of blocking event loop for one 100-member
 * `1m` index request (1.26M bars, measured on Node 24) — which also stalls the
 * concurrent /series call for the symbol pane. One Intl call per calendar day
 * plus integer arithmetic is ~100-1000× cheaper.
 */
const offsetCache = new Map<number, number>();

function etOffsetMinutes(ms: number): number {
    const utcDay = Math.floor(ms / 86_400_000);
    const hit = offsetCache.get(utcDay);
    if (hit !== undefined) return hit;
    // Probe at 18:00 UTC: inside the US session under both EST and EDT, and well
    // clear of the 06:00/07:00 UTC transition instant, so a changeover day still
    // resolves to the offset its session bars actually use.
    const probe = utcDay * 86_400_000 + 18 * 3_600_000;
    const parts = ET_HM.formatToParts(new Date(probe));
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24; // en-US emits "24" at midnight
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    const off = h * 60 + m - 18 * 60;
    offsetCache.set(utcDay, off);
    return off;
}

/** Minutes since ET midnight. */
export function etMinutes(ms: number): number {
    const utcMin = Math.floor(ms / 60_000) % 1440;
    return ((utcMin + etOffsetMinutes(ms)) % 1440 + 1440) % 1440;
}

const OPEN_MIN  = 9 * 60 + 30;   // 09:30 ET
const CLOSE_MIN = 16 * 60;       // 16:00 ET
const HOUR_OPEN_MIN = 9 * 60;    // the 09:00 ET hourly bar contains the open

/**
 * Regular-session membership by bar START.
 *
 * Intraday bars are filtered because an "equal-weight" index on a union grid is
 * really weighted by print frequency: a member printing on a fraction p of grid
 * points contributes to only ~p² of bars (the chain-link needs both endpoints).
 * Extended hours is where p collapses — measured 2026-08-07, NVDA printed 537
 * extended-hours minute bars against RMBS's 17, while the regular session held
 * 382-390 for every name in the same list.
 */
export function inSession(ms: number, tf: CompareTf): boolean {
    if (!TF_SPEC[tf].intraday) return true;
    const m = etMinutes(ms);
    const start = TF_SPEC[tf].timespan === 'hour' ? HOUR_OPEN_MIN : OPEN_MIN;
    return m >= start && m < CLOSE_MIN;
}

export function filterSession(bars: Bar[], tf: CompareTf): Bar[] {
    if (!TF_SPEC[tf].intraday) return bars;
    return bars.filter((b) => inSession(b.t, tf));
}
```

- [ ] **Step 4: Run tests**

Run: `cd backend && npx vitest run tests/session.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Report, do not commit**

---

## Task 4: `lib/basket.ts` — the chain-linked quorum index

This is the correctness core. A bug here produces a wrong chart that still looks like a chart, so the tests are the deliverable as much as the code.

**Files:**
- Create: `backend/src/lib/basket.ts`
- Test: `backend/tests/basket.test.ts`

**Interfaces:**
- Consumes: `Bar` from `../massive.js`.
- Produces: `buildIndex(series: Map<string, Bar[]>, weights?: Map<string, number>): IndexResult` where `IndexResult = { bars: Bar[]; contributed: Map<string, number>; carried: Set<number> }`.
  `carried` holds timestamps of carry-forward bars, so the route can NaN their MarketCycle.

- [ ] **Step 1: Write the failing test**

Create `backend/tests/basket.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { buildIndex } from '../src/lib/basket.js';
import type { Bar } from '../src/massive.js';

/** Flat bar at price p; o=h=l=c keeps hand-computation obvious. */
const b = (t: number, p: number): Bar => ({ t, o: p, h: p, l: p, c: p, v: 10 });

describe('buildIndex — base case', () => {
    it('anchors at 100 and chain-links the equal-weight average return', () => {
        // A: 100 → 110 (+10%).  B: 50 → 55 (+10%).  Equal weight → +10%.
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 110)]],
            ['B', [b(1, 50),  b(2, 55)]],
        ]));
        expect(bars).toHaveLength(2);
        expect(bars[0].c).toBe(100);
        expect(bars[1].c).toBeCloseTo(110, 10);
    });

    it('averages divergent moves rather than following either', () => {
        // A: +20%, B: -10% → mean +5%.
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 120)]],
            ['B', [b(1, 100), b(2, 90)]],
        ]));
        expect(bars[1].c).toBeCloseTo(105, 10);
    });

    it('honours explicit weights', () => {
        // A weight 3 (+20%), B weight 1 (-20%) → (3*0.2 + 1*-0.2)/4 = +10%.
        const { bars } = buildIndex(
            new Map([['A', [b(1, 100), b(2, 120)]], ['B', [b(1, 100), b(2, 80)]]]),
            new Map([['A', 3], ['B', 1]]),
        );
        expect(bars[1].c).toBeCloseTo(110, 10);
    });
});

describe('buildIndex — gaps', () => {
    it('excludes a halted member from BOTH adjacent bars so its catch-up never spikes', () => {
        // B is missing at t=2. Its t=2→t=3 move must not land anywhere.
        const { bars, contributed } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 100), b(3, 100), b(4, 100)]],
            ['B', [b(1, 100),            b(3, 200), b(4, 200)]],
            ['C', [b(1, 100), b(2, 100), b(3, 100), b(4, 100)]],
        ]));
        // A and C are flat throughout; B contributes to neither t=2 nor t=3.
        expect(bars.map((x) => x.c)).toEqual([100, 100, 100, 100]);
        expect(contributed.get('B')).toBe(1);   // only t=4
    });

    it('lets a late listing join without a step change', () => {
        // Three members so the grid survives quorum; B first prints at t=3.
        const { bars, contributed } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 110), b(3, 121)]],
            ['C', [b(1, 100), b(2, 110), b(3, 121)]],
            ['B', [                       b(3, 500)]],
        ]));
        // B has no t=2 bar, so it cannot contribute at t=3; the index tracks A and C.
        expect(bars[1].c).toBeCloseTo(110, 10);
        expect(bars[2].c).toBeCloseTo(121, 10);
        expect(contributed.get('B')).toBe(0);
    });
});

describe('buildIndex — chain-link vs rebase', () => {
    it('chain-links rather than rebasing — they differ once a move reverses', () => {
        // A: 100 → 200 → 100.  B: flat 100.
        //   chain-link:         +50%, then −25%  → 100, 150, 112.5
        //   rebase-and-average:                  → 100, 150, 100    ← a wrong impl
        //
        // EVERY single-step test is blind to this: with one contributing step the
        // two methods are algebraically identical. This is the only thing guarding
        // the user's locked decision, and the reason basket.ts is its own module.
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 200), b(3, 100)]],
            ['B', [b(1, 100), b(2, 100), b(3, 100)]],
        ]));
        expect(bars[1].c).toBeCloseTo(150, 10);
        expect(bars[2].c).toBeCloseTo(112.5, 10);
    });
});

describe('buildIndex — quorum grid', () => {
    it('drops timestamps below quorum instead of letting one member drive them', () => {
        // 4 members. QUORUM = max(2, ceil(4/2)) = 2. t=2 has only A → dropped.
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 999), b(3, 100)]],
            ['B', [b(1, 100),            b(3, 100)]],
            ['C', [b(1, 100),            b(3, 100)]],
            ['D', [b(1, 100),            b(3, 100)]],
        ]));
        expect(bars.map((x) => x.t)).toEqual([1, 3]);
        expect(bars[1].c).toBeCloseTo(100, 10);   // A's 999 outlier never enters
    });

    it('trims leading below-quorum points so a lone early bar cannot rescale the chain', () => {
        // ODD prints alone at t=1 and jumps +40%. Anchoring there would rescale
        // the entire index permanently.
        const { bars } = buildIndex(new Map([
            ['ODD', [b(1, 100), b(2, 140), b(3, 140)]],
            ['X',   [           b(2, 100), b(3, 100)]],
            ['Y',   [           b(2, 100), b(3, 100)]],
        ]));
        expect(bars[0].t).toBe(2);          // grid starts at quorum, not at t=1
        expect(bars[0].c).toBe(100);
        expect(bars[1].c).toBeCloseTo(100, 10);
    });

    it('is dead-flat-proof: two members with disjoint prints yield no grid, not a fake line', () => {
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), b(3, 133)]],
            ['B', [b(2, 100), b(4, 40)]],
        ]));
        expect(bars).toHaveLength(0);   // no timestamp reaches quorum
    });
});

describe('buildIndex — malformed data', () => {
    it('excludes a member with a non-finite field at t, from that bar only', () => {
        const bad: Bar = { t: 2, o: 100, h: NaN, l: 100, c: 100, v: 1 };
        const { bars, contributed } = buildIndex(new Map([
            ['A', [b(1, 100), bad,       b(3, 100)]],
            ['B', [b(1, 100), b(2, 110), b(3, 110)]],
            ['C', [b(1, 100), b(2, 110), b(3, 110)]],
        ]));
        // No NaN may reach the output: rollingMin/rollingMax/sma return NaN for any
        // window containing one, so a single poisoned bar silently removes ~15 MC
        // points — dropped, not gapped, so it never looks like missing data.
        for (const x of bars) {
            for (const v of [x.o, x.h, x.l, x.c]) expect(Number.isFinite(v)).toBe(true);
        }
        // Excluded at t=2 only. The bad bar's CLOSE is valid, so it remains a legal
        // denominator at t=3 — "from that bar only" is the intended behaviour.
        expect(contributed.get('A')).toBe(1);
    });

    it('skips a member whose previous close is zero', () => {
        const zero: Bar = { t: 1, o: 0, h: 0, l: 0, c: 0, v: 1 };
        const { bars } = buildIndex(new Map([
            ['A', [zero,      b(2, 100)]],
            ['B', [b(1, 100), b(2, 110)]],
            ['C', [b(1, 100), b(2, 110)]],
        ]));
        expect(bars[1].c).toBeCloseTo(110, 10);   // A contributes nothing; B and C are +10%
        expect(Number.isFinite(bars[1].c)).toBe(true);
    });
});

describe('buildIndex — candle shape', () => {
    it('repairs a malformed member bar whose high is below its close', () => {
        // With WELL-FORMED members the clamp can never fire: every member shares
        // the denominator c[tPrev] and the same weight, so rH >= rC whenever
        // h_s >= c_s, and the index candle is valid by construction. An inverted
        // member bar from upstream is the only case this guards — so that is what
        // the test feeds it, rather than asserting a condition already true.
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), { t: 2, o: 100, h: 90, l: 80, c: 120, v: 1 }]],
            ['B', [b(1, 100), { t: 2, o: 100, h: 90, l: 80, c: 120, v: 1 }]],
        ]));
        const x = bars[1];
        expect(x.c).toBeCloseTo(120, 10);
        expect(x.h).toBe(Math.max(x.o, x.c));       // raw high was 90 — clamped up to 120
        expect(x.l).toBeLessThanOrEqual(Math.min(x.o, x.c));
    });

    it('carries forward flat and records the timestamp when nobody contributes', () => {
        // t=2 reaches quorum (A and B both print) but both have a zero prev close,
        // so no member can produce a return.
        const z = (t: number): Bar => ({ t, o: 0, h: 0, l: 0, c: 0, v: 1 });
        const { bars, carried } = buildIndex(new Map([
            ['A', [z(1), b(2, 100)]],
            ['B', [z(1), b(2, 100)]],
        ]));
        expect(bars[1].c).toBe(bars[0].c);
        expect(carried.has(bars[1].t)).toBe(true);
    });
});

describe('buildIndex — degenerate inputs', () => {
    it('indexes a single-member group instead of rendering it empty forever', () => {
        // quorum must never exceed the member count. A group holding one symbol —
        // or a selection where only one member returns data — is a real case.
        const { bars } = buildIndex(new Map([['A', [b(1, 100), b(2, 130)]]]));
        expect(bars).toHaveLength(2);
        expect(bars[1].c).toBeCloseTo(130, 10);
    });

    it('returns nothing for an empty map', () => {
        expect(buildIndex(new Map()).bars).toEqual([]);
    });
    it('returns the single anchor bar for a one-point grid', () => {
        const { bars } = buildIndex(new Map([['A', [b(1, 100)]], ['B', [b(1, 50)]]]));
        expect(bars).toHaveLength(1);
        expect(bars[0].c).toBe(100);
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/basket.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Create `backend/src/lib/basket.ts`:

```ts
import type { Bar } from '../massive.js';

export interface IndexResult {
    bars: Bar[];
    /** Bars each member actually moved. Low coverage is reported, not hidden. */
    contributed: Map<string, number>;
    /** Timestamps of carry-forward bars — their MarketCycle must be NaN, not 50. */
    carried: Set<number>;
}

const finite = (n: number) => Number.isFinite(n);

/**
 * Equal-weight (or explicitly weighted) index, chain-linked from base 100.
 *
 * Two rules carry the correctness:
 *
 * 1. QUORUM GRID. Only timestamps where at least half the members printed become
 *    grid points, and leading below-quorum points are trimmed before anchoring.
 *    On a raw union grid a member printing on a fraction p of points contributes
 *    to only ~p² of bars, so thin names silently vanish: a member that DOUBLES
 *    can move the index by nothing, two thin members with disjoint prints yield a
 *    dead-flat 100 line, and one member's lone early bar becomes grid[0] and
 *    multiplicatively rescales the whole chain.
 *
 * 2. BOTH ENDPOINTS. A member contributes only if it has a bar at t AND at the
 *    previous grid point. That is what makes halts and late listings harmless — a
 *    member out for one bar is excluded from two, so its catch-up move never
 *    lands as a one-bar spike.
 *
 * `weights` is the extension point for the future weighting feature. It defaults
 * to 1 per member and is renormalised over whoever actually contributes.
 */
export function buildIndex(
    series: Map<string, Bar[]>,
    weights?: Map<string, number>,
): IndexResult {
    const symbols = [...series.keys()];
    const contributed = new Map<string, number>(symbols.map((s) => [s, 0]));
    const carried = new Set<number>();
    if (symbols.length === 0) return { bars: [], contributed, carried };

    const byTs = new Map<string, Map<number, Bar>>();
    const counts = new Map<number, number>();
    for (const [sym, bars] of series) {
        const m = new Map<number, Bar>();
        for (const bar of bars) {
            m.set(bar.t, bar);
            counts.set(bar.t, (counts.get(bar.t) ?? 0) + 1);
        }
        byTs.set(sym, m);
    }

    // Never exceed the member count. A one-symbol group would otherwise have no
    // timestamp reaching quorum and render "not enough overlapping data" forever,
    // when the right answer is simply that member's own chain-linked return.
    const quorum = Math.min(symbols.length, Math.max(2, Math.ceil(symbols.length / 2)));
    const grid = [...counts.entries()]
        .filter(([, n]) => n >= quorum)
        .map(([t]) => t)
        .sort((a, b) => a - b);

    if (grid.length === 0) return { bars: [], contributed, carried };

    const w = (s: string) => weights?.get(s) ?? 1;
    const volAt = (t: number) => {
        let v = 0;
        for (const sym of symbols) v += byTs.get(sym)!.get(t)?.v ?? 0;
        return v;
    };

    const out: Bar[] = [{ t: grid[0], o: 100, h: 100, l: 100, c: 100, v: volAt(grid[0]) }];

    for (let i = 1; i < grid.length; i++) {
        const t = grid[i];
        const tPrev = grid[i - 1];
        const prevC = out[i - 1].c;

        let W = 0;
        let rO = 0, rH = 0, rL = 0, rC = 0;
        for (const sym of symbols) {
            const cur = byTs.get(sym)!.get(t);
            const prev = byTs.get(sym)!.get(tPrev);
            if (!cur || !prev) continue;
            // Two-sided guard. Checking only the previous close lets a null high at
            // t produce NaN for the whole index bar — and NaN then removes ~15 MC
            // points around it, silently, because NaN entries are dropped not gapped.
            if (!finite(prev.c) || prev.c === 0) continue;
            if (!finite(cur.o) || !finite(cur.h) || !finite(cur.l) || !finite(cur.c)) continue;

            const ws = w(sym);
            W  += ws;
            rO += ws * (cur.o / prev.c - 1);
            rH += ws * (cur.h / prev.c - 1);
            rL += ws * (cur.l / prev.c - 1);
            rC += ws * (cur.c / prev.c - 1);
            contributed.set(sym, (contributed.get(sym) ?? 0) + 1);
        }

        if (W === 0) {
            carried.add(t);
            out.push({ t, o: prevC, h: prevC, l: prevC, c: prevC, v: volAt(t) });
            continue;
        }

        const o = prevC * (1 + rO / W);
        const h = prevC * (1 + rH / W);
        const l = prevC * (1 + rL / W);
        const c = prevC * (1 + rC / W);
        // The average of member highs is not the high of the average, so the raw
        // arithmetic can yield high < close, which renders as an inverted candle.
        out.push({
            t,
            o, c,
            h: Math.max(h, o, c),
            l: Math.min(l, o, c),
            v: volAt(t),
        });
    }

    return { bars: out, contributed, carried };
}
```

- [ ] **Step 4: Run tests**

Run: `cd backend && npx vitest run tests/basket.test.ts`
Expected: all pass. Every one matters — if the quorum, the chain-link-vs-rebase or the finite-guard tests fail, the index is wrong in a way no later test catches.

- [ ] **Step 5: Report, do not commit**

---

## Task 5: `GET /series`

**Files:**
- Create: `backend/src/routes/series.ts`
- Modify: `backend/src/app.ts`
- Test: `backend/tests/series-route.test.ts`

**Interfaces:**
- Consumes: `windowFor`, `aggPath`, `isCompareTf`, `AGG_LIMIT`; `filterSession`; `massive`, `isTruncated`; `marketCycle`.
- Produces: `GET /series?symbol=&date=&tf=` → `{ bars: Bar[]; mc: {t,v}[]; truncated: boolean }`.

- [ ] **Step 1: Write the failing test**

Create `backend/tests/series-route.test.ts`:

```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { app } from '../src/app.js';

afterEach(() => vi.restoreAllMocks());

/** 40 ascending daily bars — comfortably past the 15-bar MC warmup. */
function makeBars(n: number) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const p = 100 + i;
        out.push({ t: Date.UTC(2026, 0, 5 + i, 5, 0, 0), o: p, h: p + 1, l: p - 1, c: p + 0.5, v: 1000 });
    }
    return out;
}

function mockAgg(results: unknown[], extra: Record<string, unknown> = {}) {
    return vi.spyOn(global, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ results, ...extra }), { status: 200 }),
    );
}

describe('GET /series', () => {
    it('returns ascending bars and MarketCycle points', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        // Upstream is queried with sort=desc, so the mock answers newest-first.
        mockAgg([...makeBars(40)].reverse(), { queryCount: 40 });
        const res = await app.request('/series?symbol=SPY&date=2026-03-01&tf=1d');
        expect(res.status).toBe(200);
        const body = await res.json();
        const ts = body.bars.map((b: { t: number }) => b.t);
        expect(ts).toEqual([...ts].sort((a, b) => a - b));
        expect(new Set(ts).size).toBe(ts.length);
        expect(body.mc.length).toBeGreaterThan(0);
        expect(body.truncated).toBe(false);
    });

    it('requests sort=desc, adjusted=true and the full scan budget', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = mockAgg(makeBars(5));
        await app.request('/series?symbol=SPY&date=2026-03-01&tf=1d');
        const url = String(spy.mock.calls[0][0]);
        expect(url).toContain('/range/1/day/');
        expect(url).toContain('sort=desc');
        expect(url).toContain('adjusted=true');
        expect(url).toContain('limit=50000');
    });

    it('flags truncation when the scan budget was exhausted', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockAgg([...makeBars(40)].reverse(), { queryCount: 50000 });
        const body = await (await app.request('/series?symbol=SPY&date=2026-03-01&tf=1d')).json();
        expect(body.truncated).toBe(true);
    });

    it('filters intraday bars to the regular session', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const t = (iso: string) => Date.parse(iso);
        mockAgg([
            { t: t('2026-08-07T22:00:00Z'), o: 1, h: 1, l: 1, c: 1, v: 1 },  // 18:00 ET
            { t: t('2026-08-07T18:00:00Z'), o: 1, h: 1, l: 1, c: 1, v: 1 },  // 14:00 ET
            { t: t('2026-08-07T12:00:00Z'), o: 1, h: 1, l: 1, c: 1, v: 1 },  // 08:00 ET
        ]);
        const body = await (await app.request('/series?symbol=SPY&date=2026-08-07&tf=1m')).json();
        expect(body.bars).toHaveLength(1);
        expect(body.bars[0].t).toBe(t('2026-08-07T18:00:00Z'));
    });

    it('400s on a bad timeframe and a bad date', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        expect((await app.request('/series?symbol=SPY&date=2026-03-01&tf=5m')).status).toBe(400);
        expect((await app.request('/series?symbol=SPY&date=nope&tf=1d')).status).toBe(400);
        expect((await app.request('/series?date=2026-03-01&tf=1d')).status).toBe(400);
    });

    it('returns empty arrays rather than erroring when upstream has no data', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockAgg([]);
        const body = await (await app.request('/series?symbol=SPY&date=2026-03-01&tf=1d')).json();
        expect(body.bars).toEqual([]);
        expect(body.mc).toEqual([]);
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/series-route.test.ts`
Expected: FAIL — 404, route not mounted.

- [ ] **Step 3: Implement the route**

Create `backend/src/routes/series.ts`:

```ts
import { Hono } from 'hono';
import { massive, isTruncated, type Bar } from '../massive.js';
import { marketCycle } from '../lib/marketcycle.js';
import { windowFor, aggPath, isCompareTf, AGG_LIMIT } from '../lib/timeframes.js';
import { filterSession } from '../lib/session.js';

export const series = new Hono();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Same rule /index applies. `symbol` is interpolated into the upstream path,
 *  which carries MASSIVE_API_KEY — an unvalidated value is a path-injection
 *  surface onto other upstream endpoints. */
const SYMBOL_RE = /^[A-Z.]{1,6}$/;

export type McPoint = { t: number; v: number };

series.get('/', async (c) => {
    const symbol = (c.req.query('symbol') ?? '').trim().toUpperCase();
    const date = c.req.query('date') ?? '';
    const tf = c.req.query('tf') ?? '';

    if (!SYMBOL_RE.test(symbol)) return c.json({ message: 'symbol required' }, 400);
    if (!DATE_RE.test(date)) return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    if (!isCompareTf(tf)) return c.json({ message: 'unknown timeframe' }, 400);

    const { from, to } = windowFor(tf, date);
    const res = await massive<Bar>(
        aggPath(symbol, tf, from, to),
        { limit: AGG_LIMIT, sort: 'desc', adjusted: 'true' },
        c.req.raw.signal,
    );

    // Upstream sorts desc so that overflow costs the OLDEST bars rather than the
    // newest; lightweight-charts needs ascending, so reverse before anything else.
    const bars = filterSession((res.results ?? []).slice().reverse(), tf);

    const values = marketCycle(bars.map((b) => b.o));
    const mc: McPoint[] = [];
    for (let i = 0; i < bars.length; i++) {
        if (!Number.isNaN(values[i])) mc.push({ t: bars[i].t, v: values[i] });
    }

    return c.json({ bars, mc, truncated: isTruncated(res, AGG_LIMIT) });
});
```

- [ ] **Step 4: Mount it**

In `backend/src/app.ts`, add the import beside the others and the route beside the others:

```ts
import { series } from './routes/series.js';
```
```ts
app.route('/series', series);
```

- [ ] **Step 5: Run tests**

Run: `cd backend && npx vitest run tests/series-route.test.ts`
Expected: PASS (6 tests). Then `npx vitest run` — everything green.

- [ ] **Step 6: Report, do not commit**

---

## Task 6: `GET /index`

**Files:**
- Create: `backend/src/routes/basket-route.ts`
- Modify: `backend/src/app.ts`
- Test: `backend/tests/index-route.test.ts`

**Interfaces:**
- Consumes: `buildIndex`; `windowFor`, `aggPath`, `isCompareTf`, `AGG_LIMIT`; `filterSession`; `massive`, `isTruncated`; `marketCycle`.
- Produces: `GET /index?symbols=&date=&tf=` → `{ bars, mc, members: MemberInfo[], skipped: SkippedEntry[], truncated }`.
  `MemberInfo = { symbol: string; bars: number; contributed: number }`
  `SkippedEntry = { symbol: string; reason: 'cap' | 'no-data' | 'error'; status?: number; message?: string }`

- [ ] **Step 1: Write the failing test**

Create `backend/tests/index-route.test.ts`:

```ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { app } from '../src/app.js';

afterEach(() => vi.restoreAllMocks());

function barsFor(n: number, base: number) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const p = base * (1 + i * 0.01);
        out.push({ t: Date.UTC(2026, 0, 5 + i, 5, 0, 0), o: p, h: p, l: p, c: p, v: 100 });
    }
    return out.reverse();   // upstream answers desc
}

/** Routes fetch per symbol; dispatch the mock on the ticker in the URL. */
function mockPerSymbol(handler: (sym: string) => Response | Promise<Response>) {
    return vi.spyOn(global, 'fetch').mockImplementation((url) => {
        const m = /\/ticker\/([A-Z.]+)\//.exec(String(url));
        return Promise.resolve(handler(m ? m[1] : '?')).then((r) => r);
    });
}

describe('GET /index', () => {
    it('builds an index and reports per-member contribution', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol((sym) => new Response(JSON.stringify({
            results: barsFor(40, sym === 'AAA' ? 100 : 50), queryCount: 40,
        }), { status: 200 }));
        const res = await app.request('/index?symbols=AAA,BBB&date=2026-03-01&tf=1d');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.bars[0].c).toBe(100);
        expect(body.members.map((m: { symbol: string }) => m.symbol).sort()).toEqual(['AAA', 'BBB']);
        for (const m of body.members) expect(m.contributed).toBeGreaterThan(0);
        expect(body.skipped).toEqual([]);
    });

    it('caps membership at 100 and reports the overflow', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        // 120 distinct symbols: AA..  generated as three-letter names.
        const syms = Array.from({ length: 120 }, (_, i) =>
            `S${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);
        const body = await (await app.request(
            `/index?symbols=${syms.join(',')}&date=2026-03-01&tf=1d`)).json();
        expect(body.members).toHaveLength(100);
        const capped = body.skipped.filter((s: { reason: string }) => s.reason === 'cap');
        expect(capped).toHaveLength(20);
    });

    it('dedupes symbols', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        const body = await (await app.request('/index?symbols=AAA,BBB,AAA&date=2026-03-01&tf=1d')).json();
        expect(body.members).toHaveLength(2);
    });

    it('isolates a single failing member instead of failing the request', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol((sym) => sym === 'BAD'
            ? new Response(JSON.stringify({ message: 'boom' }), { status: 500 })
            : new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        const res = await app.request('/index?symbols=AAA,BBB,BAD&date=2026-03-01&tf=1d');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.members).toHaveLength(2);
        expect(body.skipped).toEqual([
            expect.objectContaining({ symbol: 'BAD', reason: 'error', status: 500 }),
        ]);
    });

    it('reports a member with no bars as no-data', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol((sym) => new Response(JSON.stringify({
            results: sym === 'EMPTY' ? [] : barsFor(40, 100),
        }), { status: 200 }));
        const body = await (await app.request('/index?symbols=AAA,BBB,EMPTY&date=2026-03-01&tf=1d')).json();
        expect(body.skipped).toEqual([
            expect.objectContaining({ symbol: 'EMPTY', reason: 'no-data' }),
        ]);
    });

    it('propagates the status when EVERY member fails the same way', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        // A bad API key must not read as "an index of nothing" with a 200.
        mockPerSymbol(() => new Response(JSON.stringify({ message: 'unauthorized' }), { status: 401 }));
        const res = await app.request('/index?symbols=AAA,BBB&date=2026-03-01&tf=1d');
        expect(res.status).toBe(401);
    });

    it('reports an invalid symbol instead of quietly dropping it', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        const body = await (await app.request('/index?symbols=AAA,BB99BB,CCC&date=2026-03-01&tf=1d')).json();
        expect(body.members).toHaveLength(2);
        expect(body.skipped).toEqual([
            expect.objectContaining({ symbol: 'BB99BB', reason: 'invalid' }),
        ]);
    });

    it('issues the SAME window as /series for the same date and tf', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        // Grid alignment across members depends on an identical `to` (spec §4), and
        // the symbol pane must share it too. A divergence degrades to a flat line
        // rather than to an error, so nothing else would catch it.
        const spy = mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        await app.request('/series?symbol=AAA&date=2026-03-01&tf=1d');
        await app.request('/index?symbols=BBB,CCC&date=2026-03-01&tf=1d');
        const windows = new Set(spy.mock.calls.map((call) => {
            const m = /\/range\/\d+\/[a-z]+\/([\d-]+)\/([\d-]+)/.exec(String(call[0]))!;
            return `${m[1]}..${m[2]}`;
        }));
        expect(spy.mock.calls.length).toBe(3);
        expect(windows.size).toBe(1);
    });

    it('400s on bad input', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        expect((await app.request('/index?symbols=AAA&date=2026-03-01&tf=5m')).status).toBe(400);
        expect((await app.request('/index?symbols=AAA&date=nope&tf=1d')).status).toBe(400);
        expect((await app.request('/index?symbols=&date=2026-03-01&tf=1d')).status).toBe(400);
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/index-route.test.ts`
Expected: FAIL — 404.

- [ ] **Step 3: Implement**

Create `backend/src/routes/basket-route.ts`. Filename is `basket-route.ts`, **not** `index.ts`, so it does not read as a barrel file; the mounted path is still `/index`.

```ts
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { massive, isTruncated, type Bar } from '../massive.js';
import { marketCycle } from '../lib/marketcycle.js';
import { buildIndex } from '../lib/basket.js';
import { windowFor, aggPath, isCompareTf, AGG_LIMIT, type CompareTf } from '../lib/timeframes.js';
import { filterSession } from '../lib/session.js';

export const basket = new Hono();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SYMBOL_RE = /^[A-Z.]{1,6}$/;
/** The user's 14 groups hold 181 unique symbols; the largest single group is 33. */
const MEMBER_CAP = 100;
const CONCURRENCY = 6;

export type MemberInfo = { symbol: string; bars: number; contributed: number };
export type SkippedEntry = {
    symbol: string;
    reason: 'cap' | 'no-data' | 'error' | 'invalid';
    status?: number;
    message?: string;
};

type Fetched =
    | { symbol: string; ok: true; bars: Bar[]; truncated: boolean }
    | { symbol: string; ok: false; status?: number; message?: string };

/**
 * Worker pool. Deliberately not `Promise.all` over fixed chunks: that gates five
 * fast members behind one slow one, and at 100 members the stalls compound.
 */
async function pool<T, R>(
    items: T[],
    size: number,
    fn: (item: T) => Promise<R>,
    signal?: AbortSignal,
): Promise<R[]> {
    const out = new Array<R>(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
        for (;;) {
            if (signal?.aborted) return;
            const i = next++;
            if (i >= items.length) return;
            out[i] = await fn(items[i]);
        }
    });
    await Promise.all(workers);
    return out.filter((r) => r !== undefined);
}

basket.get('/', async (c) => {
    const raw = c.req.query('symbols') ?? '';
    const date = c.req.query('date') ?? '';
    const tf = c.req.query('tf') ?? '';

    if (!DATE_RE.test(date)) return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    if (!isCompareTf(tf)) return c.json({ message: 'unknown timeframe' }, 400);

    // Dedupe FIRST, then cap, so the same visual selection always yields the same
    // index regardless of the order the user ticked the groups.
    const requested = [...new Set(
        raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
    )];
    const all = requested.filter((s) => SYMBOL_RE.test(s));
    // Rejected symbols are REPORTED, not quietly removed: a smaller membership with
    // no explanation is the same silent misstatement of the basis the cap rule exists
    // to prevent. (Note SYMBOL_RE also rejects any ticker containing a digit.)
    const skipped: SkippedEntry[] = requested
        .filter((s) => !SYMBOL_RE.test(s))
        .map((symbol) => ({ symbol, reason: 'invalid' as const }));
    if (all.length === 0) return c.json({ message: 'symbols required' }, 400);

    const members = all.slice(0, MEMBER_CAP);
    for (const symbol of all.slice(MEMBER_CAP)) skipped.push({ symbol, reason: 'cap' });

    const { from, to } = windowFor(tf as CompareTf, date);
    const signal = c.req.raw.signal;

    const results = await pool<string, Fetched>(members, CONCURRENCY, async (symbol) => {
        // The try/catch sits INSIDE the pooled task on purpose. Wrapping the pool
        // instead would let one rejection fail the whole request.
        try {
            const res = await massive<Bar>(
                aggPath(symbol, tf as CompareTf, from, to),
                { limit: AGG_LIMIT, sort: 'desc', adjusted: 'true' },
                signal,
            );
            const bars = filterSession((res.results ?? []).slice().reverse(), tf as CompareTf);
            return { symbol, ok: true, bars, truncated: isTruncated(res, AGG_LIMIT) };
        } catch (e) {
            const status = e instanceof HTTPException ? e.status : undefined;
            const message = e instanceof Error ? e.message : String(e);
            return { symbol, ok: false, status, message };
        }
    }, signal);

    const failures = results.filter((r): r is Extract<Fetched, { ok: false }> => !r.ok);
    // A bad MASSIVE_API_KEY or a rate limit hits every member identically. Swallowing
    // that per-member would return 200 with an empty index and no hint of the cause,
    // while /series — which does not swallow — surfaces the real status. The two
    // panes would then contradict each other about the same failure.
    if (results.length > 0 && failures.length === results.length) {
        const first = failures[0];
        // "the SAME status" — without this, one delisted ticker returning 404 at
        // index 0 alongside 99 × 401 would escalate as a 404, or not at all.
        const uniform = failures.every((f) => f.status === first.status);
        if (uniform && first.status && first.status !== 404) {
            throw new HTTPException(first.status as 400 | 401 | 403 | 429 | 500, {
                message: first.message ?? 'upstream request failed',
            });
        }
    }

    const series = new Map<string, Bar[]>();
    let truncated = false;
    for (const r of results) {
        if (!r.ok) {
            skipped.push({ symbol: r.symbol, reason: 'error', status: r.status, message: r.message });
            continue;
        }
        if (r.bars.length === 0) {
            skipped.push({ symbol: r.symbol, reason: 'no-data' });
            continue;
        }
        series.set(r.symbol, r.bars);
        truncated = truncated || r.truncated;
    }

    const { bars, contributed, carried } = buildIndex(series);

    // Carry-forward bars must NOT emit a MarketCycle value: marketCycle() on a flat
    // run returns exactly 50.0, which reads as a confident neutral cycle where
    // there is actually no data.
    const values = marketCycle(bars.map((b) => b.o));
    const mc: { t: number; v: number }[] = [];
    for (let i = 0; i < bars.length; i++) {
        if (Number.isNaN(values[i])) continue;
        if (carried.has(bars[i].t)) continue;
        mc.push({ t: bars[i].t, v: values[i] });
    }

    const memberInfo: MemberInfo[] = [...series.entries()].map(([symbol, b]) => ({
        symbol,
        bars: b.length,
        contributed: contributed.get(symbol) ?? 0,
    }));

    return c.json({ bars, mc, members: memberInfo, skipped, truncated });
});
```

- [ ] **Step 4: Mount it**

In `backend/src/app.ts`:

```ts
import { basket } from './routes/basket-route.js';
```
```ts
app.route('/index', basket);
```

- [ ] **Step 5: Run tests**

Run: `cd backend && npx vitest run`
Expected: all pass, including the 7 new `/index` tests.

- [ ] **Step 6: Report, do not commit**

---

## Task 7: Extract `gradientColor` into `lib/mcColor.ts`

**Files:**
- Create: `frontend/src/lib/mcColor.ts`
- Modify: `frontend/src/components/ChartStack.vue:29-50`
- Test: `frontend/src/lib/mcColor.test.ts`

**Interfaces:**
- Produces: `gradientColor(v: number): string`.

This is the **only** change to `ChartStack.vue` — an import replacing a local definition, no behavioural change.

- [ ] **Step 1: Write the failing test**

Create `frontend/src/lib/mcColor.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { gradientColor } from './mcColor';

describe('gradientColor', () => {
    it('clamps the low and high ends', () => {
        expect(gradientColor(0)).toBe('rgb(49,206,83)');
        expect(gradientColor(10)).toBe('rgb(49,206,83)');
        expect(gradientColor(90)).toBe('rgb(235,51,51)');
        expect(gradientColor(100)).toBe('rgb(235,51,51)');
    });
    it('lands on the mid anchor at 50', () => {
        expect(gradientColor(50)).toBe('rgb(38,92,153)');
    });
    it('interpolates on both sides of the mid anchor', () => {
        expect(gradientColor(30)).toBe('rgb(44,149,118)');
        expect(gradientColor(70)).toBe('rgb(137,72,102)');
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd frontend && npx vitest run src/lib/mcColor.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Create the module**

Create `frontend/src/lib/mcColor.ts` by moving the constants and both functions verbatim out of `ChartStack.vue:29-50`:

```ts
// Gradient: green → blue → red, anchored at v=10 (low), v=50 (mid), v=90 (high).
// Shared by ChartStack (replay) and CompareChart (watchlist) so the two cannot drift.
const C_LOW:  readonly [number, number, number] = [49, 206, 83];
const C_MID:  readonly [number, number, number] = [38, 92, 153];
const C_HIGH: readonly [number, number, number] = [235, 51, 51];

function lerpColor(
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    t: number,
): string {
    const r = Math.round(a[0] + (b[0] - a[0]) * t);
    const g = Math.round(a[1] + (b[1] - a[1]) * t);
    const bl = Math.round(a[2] + (b[2] - a[2]) * t);
    return `rgb(${r},${g},${bl})`;
}

export function gradientColor(v: number): string {
    if (v <= 10) return `rgb(${C_LOW[0]},${C_LOW[1]},${C_LOW[2]})`;
    if (v >= 90) return `rgb(${C_HIGH[0]},${C_HIGH[1]},${C_HIGH[2]})`;
    if (v <= 50) return lerpColor(C_LOW, C_MID, (v - 10) / 40);
    return lerpColor(C_MID, C_HIGH, (v - 50) / 40);
}
```

- [ ] **Step 4: Update `ChartStack.vue`**

Delete lines 29-50 (the `C_LOW`/`C_MID`/`C_HIGH` constants, `lerpColor` and `gradientColor`) and add to the existing import block:

```ts
import { gradientColor } from '../lib/mcColor';
```

Change nothing else in the file.

- [ ] **Step 5: Run tests**

Run: `cd frontend && npx vitest run && npx vue-tsc -b --noEmit && find src -name '*.js' -delete`
Expected: all pass, typecheck clean. `noUnusedLocals` catches a missed constant.

- [ ] **Step 6: Report, do not commit**

---

## Task 8: Frontend `lib/timeframes.ts`, `comparePaneLayout`, `etFormatTf`

**Files:**
- Create: `frontend/src/lib/timeframes.ts`
- Modify: `frontend/src/lib/chartPanes.ts`, `frontend/src/lib/time.ts`
- Test: `frontend/src/lib/chartPanes.test.ts` (extend), `frontend/src/lib/time.test.ts` (extend)

**Interfaces:**
- Produces: `CompareTf`, `COMPARE_TFS`, `isCompareTf`, `isIntradayTf`; `comparePaneLayout(v): ComparePaneLayout`; `etFormatTf(unixSec, tf): string`.

`CompareTf` lives in `lib/timeframes.ts`, **not** `useSettings.ts`, because `time.ts` needs it and `useSettings.ts` already imports `time.ts` — putting it there would be a cycle.

**Note on indentation:** `chartPanes.ts` uses **literal tabs**. Match it. `time.ts` uses 4 spaces.

- [ ] **Step 1: Write the failing tests**

Append to `frontend/src/lib/chartPanes.test.ts`:

```ts
import { comparePaneLayout } from './chartPanes';

describe('comparePaneLayout', () => {
    it('numbers all four panes in order when everything is shown', () => {
        expect(comparePaneLayout({
            showSymbolPrice: true, showIndexPrice: true, showSymbolMc: true, showIndexMc: true,
        })).toEqual({ symbolPrice: 0, indexPrice: 1, symbolMc: 2, indexMc: 3 });
    });
    it('renumbers the survivors rather than leaving a gap', () => {
        expect(comparePaneLayout({
            showSymbolPrice: false, showIndexPrice: true, showSymbolMc: false, showIndexMc: true,
        })).toEqual({ symbolPrice: null, indexPrice: 0, symbolMc: null, indexMc: 1 });
    });
    it('nulls everything when all four are hidden', () => {
        expect(comparePaneLayout({
            showSymbolPrice: false, showIndexPrice: false, showSymbolMc: false, showIndexMc: false,
        })).toEqual({ symbolPrice: null, indexPrice: null, symbolMc: null, indexMc: null });
    });
});
```

Append to `frontend/src/lib/time.test.ts`:

```ts
import { etFormatTf, minAvailableDate, maxAvailableDate, todayISO } from './time';

describe('etFormatTf', () => {
    const ts = Math.floor(Date.parse('2026-08-07T18:00:00Z') / 1000);  // 14:00 ET
    it('formats intraday timeframes as ET time', () => {
        for (const tf of ['1m', '15m', '1h'] as const) expect(etFormatTf(ts, tf)).toBe('14:00');
    });
    it('formats day timeframes as a date', () => {
        for (const tf of ['1d', '7d', '30d'] as const) expect(etFormatTf(ts, tf)).toBe('2026-08-07');
    });
});

describe('minAvailableDate', () => {
    it('is five years before today', () => {
        const year = Number(todayISO().slice(0, 4));
        expect(minAvailableDate().slice(0, 4)).toBe(String(year - 5));
    });
    it('sits below maxAvailableDate, so the two bound a usable range', () => {
        expect(minAvailableDate() < maxAvailableDate()).toBe(true);
    });
});
```

- [ ] **Step 2: Run and confirm they fail**

Run: `cd frontend && npx vitest run src/lib/chartPanes.test.ts src/lib/time.test.ts`
Expected: FAIL — `comparePaneLayout` and `etFormatTf` are not exported.

- [ ] **Step 3: Create `frontend/src/lib/timeframes.ts`**

```ts
/**
 * MIRROR of `backend/src/lib/timeframes.ts`. There is no shared types package
 * (useApi.ts already redeclares `Bar`), so the two must be kept in sync by hand,
 * exactly as `lib/ticker.ts` mirrors `routes/option.ts`.
 *
 * Lives in lib/ rather than useSettings.ts because time.ts needs it and
 * useSettings.ts imports time.ts — the other placement is an import cycle.
 */
export type CompareTf = '1m' | '15m' | '1h' | '1d' | '7d' | '30d';

export const COMPARE_TFS: readonly CompareTf[] = ['1m', '15m', '1h', '1d', '7d', '30d'];

export function isCompareTf(v: unknown): v is CompareTf {
    return typeof v === 'string' && (COMPARE_TFS as readonly string[]).includes(v);
}

export function isIntradayTf(tf: CompareTf): boolean {
    return tf === '1m' || tf === '15m' || tf === '1h';
}

/** Labels for the timeframe selector. */
export const TF_LABEL: Record<CompareTf, string> = {
    '1m': '1m', '15m': '15min', '1h': '1h', '1d': '1d', '7d': '7 days', '30d': '30 days',
};
```

- [ ] **Step 4: Add `comparePaneLayout` to `chartPanes.ts`**

Append (using **literal tabs**, matching the file):

```ts
export interface ComparePaneVisibility {
	showSymbolPrice: boolean;
	showIndexPrice:  boolean;
	showSymbolMc:    boolean;
	showIndexMc:     boolean;
}

export interface ComparePaneLayout {
	symbolPrice: number | null;
	indexPrice:  number | null;
	symbolMc:    number | null;
	indexMc:     number | null;
}

export function comparePaneLayout(visibility: ComparePaneVisibility): ComparePaneLayout {
	let nextPane = 0;

	const symbolPrice = visibility.showSymbolPrice ? nextPane++ : null;
	const indexPrice  = visibility.showIndexPrice  ? nextPane++ : null;
	const symbolMc    = visibility.showSymbolMc    ? nextPane++ : null;
	const indexMc     = visibility.showIndexMc     ? nextPane++ : null;

	return { symbolPrice, indexPrice, symbolMc, indexMc };
}
```

- [ ] **Step 5: Add `etFormatTf` to `time.ts`**

Append (4 spaces, matching the file):

```ts
/** Axis/crosshair label for a comparison timeframe: time intraday, date otherwise. */
export function etFormatTf(unixSec: number, tf: CompareTf): string {
    return etFormat(unixSec, isIntradayTf(tf) ? 'minute' : 'daily');
}

/**
 * Earliest date upstream serves. The account holds five years of history and the
 * wall MOVES daily, so it is computed, never derived from a response — a date
 * before the wall returns zero bars, leaving no earliest bar to read from.
 */
export function minAvailableDate(): string {
    const [y, m, d] = todayISO().split('-').map(Number);
    // Noon UTC pins the arithmetic clear of DST/midnight edges, as elsewhere here.
    const dt = new Date(Date.UTC(y - 5, m - 1, d, 12, 0, 0));
    return [
        dt.getUTCFullYear(),
        String(dt.getUTCMonth() + 1).padStart(2, '0'),
        String(dt.getUTCDate()).padStart(2, '0'),
    ].join('-');
}
```

and at the top of the file:

```ts
import { isIntradayTf, type CompareTf } from './timeframes';
```

- [ ] **Step 6: Run tests**

Run: `cd frontend && npx vitest run && npx vue-tsc -b --noEmit && find src -name '*.js' -delete`
Expected: all pass, typecheck clean.

- [ ] **Step 7: Report, do not commit**

---

## Task 9: Tab state — `WatchlistTabState`, clamps, title, hydrate whitelist

**Files:**
- Modify: `frontend/src/composables/useSettings.ts:49-58`, `frontend/src/composables/useTabs.ts:18-43,141-150,181-185`
- Test: `frontend/src/composables/useTabs.test.ts` (extend; **line 107 currently fails**)

**Interfaces:**
- Consumes: `CompareTf`, `isCompareTf` from `../lib/timeframes`.
- Produces: `WatchlistTabState` with `symbol/date/tf/showSymbolPrice/showIndexPrice/showSymbolMc/showIndexMc/watchlistOpen/watchlistSelectedIds`; `WATCHLIST_DEFAULTS`.

- [ ] **Step 1: Write the failing tests**

In `frontend/src/composables/useTabs.test.ts`, **replace** the existing assertion at line 107:

```ts
        expect(t.title(t.tabs.value.find((x) => x.id === w)!)).toBe('☰ Watchlist');
```

with:

```ts
        expect(t.title(t.tabs.value.find((x) => x.id === w)!)).toBe('☰ SPY');
```

Then append a new describe block:

```ts
describe('watchlist tab state', () => {
    it('clamps the date on create, like a replay tab', async () => {
        const { useTabs } = await fresh();
        const { maxAvailableDate } = await import('../lib/time');
        const t = useTabs();
        await t.init();
        const id = await t.createTab('watchlist');
        const s = t.tabs.value.find((x) => x.id === id)!.state as { date: string };
        expect(s.date).toBe(maxAvailableDate());
    });

    it('gives each new watchlist tab its OWN empty selection array', async () => {
        // defaultsFor() shallow-spreads, so a literal [] in the defaults object
        // would be shared by every tab created in the session.
        const { useTabs } = await fresh();
        const t = useTabs();
        await t.init();
        const a = await t.createTab('watchlist');
        const b = await t.createTab('watchlist');
        const sa = t.tabs.value.find((x) => x.id === a)!.state as { watchlistSelectedIds: string[] };
        const sb = t.tabs.value.find((x) => x.id === b)!.state as { watchlistSelectedIds: string[] };
        expect(sa.watchlistSelectedIds).toEqual([]);
        expect(sb.watchlistSelectedIds).toEqual([]);
        expect(sa.watchlistSelectedIds).not.toBe(sb.watchlistSelectedIds);
    });

    it('clamps a stale persisted date and an unknown tf on hydrate', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        const { maxAvailableDate } = await import('../lib/time');
        // vi.spyOn, NOT vi.mocked: this file does not vi.mock('./useDesktop'), and
        // vi.mocked is only an identity cast — it type-checks and then throws
        // "mockResolvedValue is not a function" at runtime. Matches line 31's pattern.
        vi.spyOn(desktop, 'tabsList').mockResolvedValue([
            { id: 'w1', kind: 'watchlist', position: 0,
              state: JSON.stringify({ symbol: 'NVDA', date: '2099-01-01', tf: 'gone' }) },
        ]);
        const t = useTabs();
        await t.init();
        const s = t.tabs.value[0].state as { date: string; tf: string; symbol: string };
        expect(s.date).toBe(maxAvailableDate());
        expect(s.tf).toBe('1d');
        expect(s.symbol).toBe('NVDA');   // valid persisted fields survive
    });

    it('drops the legacy `name` key from a migrated watchlist tab', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        vi.spyOn(desktop, 'tabsList').mockResolvedValue([
            { id: 'w1', kind: 'watchlist', position: 0, state: JSON.stringify({ name: 'Watchlist' }) },
        ]);
        const t = useTabs();
        await t.init();
        expect(t.tabs.value[0].state).not.toHaveProperty('name');
        expect(t.title(t.tabs.value[0])).toBe('☰ SPY');
    });
});
```

- [ ] **Step 2: Run and confirm they fail**

Run: `cd frontend && npx vitest run src/composables/useTabs.test.ts`
Expected: FAIL — the title assertion, the clamps and the whitelist.

- [ ] **Step 3: Update `useSettings.ts`**

Replace `WatchlistTabState` and `WATCHLIST_DEFAULTS` (lines 49 and 58):

```ts
export interface WatchlistTabState {
    symbol: string;
    date:   string;
    tf:     CompareTf;
    showSymbolPrice: boolean;
    showIndexPrice:  boolean;
    showSymbolMc:    boolean;
    showIndexMc:     boolean;
    /** Mirrors ReplayTabState so WatchlistPanel.vue is reused unmodified. */
    watchlistOpen: boolean;
    watchlistSelectedIds: string[] | null;
}
```

```ts
/**
 * MUST STAY FLAT. defaultsFor() shallow-spreads this, so any array or object
 * literal here is shared by every tab created in the session. `null` is safe;
 * createTab() assigns a fresh [] for watchlist tabs.
 */
export const WATCHLIST_DEFAULTS: WatchlistTabState = {
    symbol: 'SPY',
    date:   todayISO(),
    tf:     '1d',
    showSymbolPrice: true,
    showIndexPrice:  true,
    showSymbolMc:    true,
    showIndexMc:     true,
    watchlistOpen: true,
    watchlistSelectedIds: null,
};
```

Add the import at the top:

```ts
import { type CompareTf } from '../lib/timeframes';
```

- [ ] **Step 4: Update `useTabs.ts`**

Add the import:

```ts
import { isCompareTf } from '../lib/timeframes';
```

Replace `hydrate` (lines 27-43):

```ts
/** Keys a watchlist tab is allowed to persist. Anything else — notably the legacy
 *  `name` — is dropped, or the spread below would keep writing it back forever. */
const WATCHLIST_KEYS = new Set(Object.keys(WATCHLIST_DEFAULTS));

function hydrate(kind: TabKind, raw: string): TabState {
    let parsed: Record<string, unknown> = {};
    try {
        const v = JSON.parse(raw);
        if (v && typeof v === 'object') parsed = v as Record<string, unknown>;
    } catch {
        // Unparseable state hydrates from defaults and KEEPS the tab — dropping
        // it would lose the workspace permanently once the shorter list persists.
    }
    if (kind === 'watchlist') {
        parsed = Object.fromEntries(
            Object.entries(parsed).filter(([k]) => WATCHLIST_KEYS.has(k)),
        );
    }
    const state = { ...defaultsFor(kind), ...parsed } as TabState;

    // Both kinds carry a date now. A tab restored on a Saturday, or before the
    // ~22:00 ET publish, would otherwise open on a date with no data.
    const s = state as ReplayTabState & WatchlistTabState;
    const max = maxAvailableDate();
    if (!s.date || s.date > max) s.date = max;

    // A persisted tf that was later renamed or removed would reach windowFor and 400.
    if (kind === 'watchlist' && !isCompareTf(s.tf)) s.tf = WATCHLIST_DEFAULTS.tf;

    return state;
}
```

Replace `createTab`'s body (lines 141-150) so the clamp and the fresh array cover watchlist tabs:

```ts
    async function createTab(kind: TabKind): Promise<string> {
        const id = crypto.randomUUID();
        const state = defaultsFor(kind);
        (state as ReplayTabState & WatchlistTabState).date = maxAvailableDate();
        if (kind === 'watchlist') {
            // A fresh array per tab: the defaults object is shallow-spread, and
            // `null` would mean "all groups" — 181 symbols for this user, which
            // would hit the member cap and misrepresent a third of them as the whole.
            (state as WatchlistTabState).watchlistSelectedIds = [];
        }
        tabs.value = [...tabs.value, { id, kind, state }];
        setActive(id);
        // Structural writes are immediate — they must survive a hard kill.
        await desktop.tabsCreate(id, kind, JSON.stringify(state));
        return id;
    }
```

Replace `title` (lines 181-185):

```ts
    function title(tab: Tab): string {
        return tab.kind === 'replay'
            ? `▶ ${(tab.state as ReplayTabState).symbol}`
            : `☰ ${(tab.state as WatchlistTabState).symbol}`;
    }
```

- [ ] **Step 5: Run tests**

Run: `cd frontend && npx vitest run && npx vue-tsc -b --noEmit && find src -name '*.js' -delete`
Expected: all pass. `WatchlistTab.vue` still compiles — it only reads `tab`.

- [ ] **Step 6: Report, do not commit**

---

## Task 10: `useApi.ts` — `fetchSeries`, `fetchIndex`, `AbortSignal`

**Files:**
- Modify: `frontend/src/composables/useApi.ts:6-22`

**Interfaces:**
- Produces:
  ```ts
  type McPoint = { t: number; v: number }                     // already exported
  type SeriesResponse = { bars: Bar[]; mc: McPoint[]; truncated: boolean }
  type MemberInfo = { symbol: string; bars: number; contributed: number }
  type SkippedEntry = { symbol: string; reason: 'cap'|'no-data'|'error'; status?: number; message?: string }
  type IndexResponse = SeriesResponse & { members: MemberInfo[]; skipped: SkippedEntry[] }
  fetchSeries(symbol, date, tf, signal?): Promise<SeriesResponse>
  fetchIndex(symbols, date, tf, signal?): Promise<IndexResponse>
  ```

- [ ] **Step 1: Add the signal parameter to `get<T>`**

```ts
async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
    // Resolved per request: the sidecar port is ephemeral and changes on every
    // respawn, so this must not be captured once at module load.
    const base = await apiBase();
    const r = await fetch(`${base}${path}`, { signal });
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

- [ ] **Step 2: Append the new types and fetchers**

```ts
export type SeriesResponse = { bars: Bar[]; mc: McPoint[]; truncated: boolean };
export type MemberInfo = { symbol: string; bars: number; contributed: number };
/** Mirrors the type in `backend/src/routes/basket-route.ts` — hand-synced pair. */
export type SkippedEntry = {
    symbol: string;
    reason: 'cap' | 'no-data' | 'error' | 'invalid';
    status?: number;
    message?: string;
};
export type IndexResponse = SeriesResponse & { members: MemberInfo[]; skipped: SkippedEntry[] };

export function fetchSeries(
    symbol: string, date: string, tf: CompareTf, signal?: AbortSignal,
): Promise<SeriesResponse> {
    return get<SeriesResponse>(
        `/series?symbol=${encodeURIComponent(symbol)}&date=${date}&tf=${tf}`, signal);
}

export function fetchIndex(
    symbols: string[], date: string, tf: CompareTf, signal?: AbortSignal,
): Promise<IndexResponse> {
    return get<IndexResponse>(
        `/index?symbols=${encodeURIComponent(symbols.join(','))}&date=${date}&tf=${tf}`, signal);
}
```

Add to the imports:

```ts
import type { CompareTf } from '../lib/timeframes';
```

- [ ] **Step 3: Typecheck**

Run: `cd frontend && npx vue-tsc -b --noEmit && npx vitest run && find src -name '*.js' -delete`
Expected: clean; existing callers pass one argument and are unaffected.

- [ ] **Step 4: Report, do not commit**

---

## Task 11: `useCompare.ts`

**Files:**
- Create: `frontend/src/composables/useCompare.ts`
- Test: `frontend/src/composables/useCompare.test.ts`

**Interfaces:**
- Consumes: `fetchSeries`, `fetchIndex`, `SeriesResponse`, `IndexResponse`; `WatchlistTabState`.
- Produces:
  ```ts
  useCompare(settings: () => WatchlistTabState, members: () => string[], isActive: () => boolean)
  ```
  returning `{ symbolBars, symbolMc, indexBars, indexMc, members: memberInfo, skipped, truncated,
  loadingSymbol, loadingIndex, errorSymbol, errorIndex, dataVersion, loadSymbol, loadIndex, loadAll }`.

- [ ] **Step 1: Write the failing test**

Create `frontend/src/composables/useCompare.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref, nextTick, effectScope, type EffectScope } from 'vue';
import { fetchSeries, fetchIndex } from './useApi';
import type { WatchlistTabState } from './useSettings';

vi.mock('./useApi', () => ({ fetchSeries: vi.fn(), fetchIndex: vi.fn() }));

const series = vi.mocked(fetchSeries);
const index = vi.mocked(fetchIndex);

const BASE: WatchlistTabState = {
    symbol: 'SPY', date: '2026-08-10', tf: '1d',
    showSymbolPrice: true, showIndexPrice: true, showSymbolMc: true, showIndexMc: true,
    watchlistOpen: true, watchlistSelectedIds: [],
};

const bar = (t: number) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 });

beforeEach(() => {
    series.mockReset();
    index.mockReset();
    series.mockResolvedValue({ bars: [bar(1)], mc: [], truncated: false });
    index.mockResolvedValue({ bars: [bar(1)], mc: [], members: [], skipped: [], truncated: false });
});

// Each instance owns four watchers. Without a scope they outlive their test and
// leak into every later one in the file — the reason useExplorer.test.ts wraps
// its instances the same way.
const scopes: EffectScope[] = [];
afterEach(() => { for (const s of scopes.splice(0)) s.stop(); });

function scoped<T>(fn: () => T): T {
    const scope = effectScope();
    scopes.push(scope);
    return scope.run(fn)!;
}

async function mk(state = BASE, members: string[] = ['AAA'], active = true) {
    const { useCompare } = await import('./useCompare');
    const s = ref(state);
    const m = ref(members);
    const a = ref(active);
    const c = scoped(() => useCompare(() => s.value, () => m.value, () => a.value));
    return { c, s, m, a };
}

describe('useCompare', () => {
    it('fetches the symbol series and the index independently', async () => {
        const { c } = await mk();
        await c.loadAll();
        expect(series).toHaveBeenCalledTimes(1);
        expect(index).toHaveBeenCalledTimes(1);
        expect(c.symbolBars.value).toHaveLength(1);
        expect(c.indexBars.value).toHaveLength(1);
    });

    it('does not call /index when the tab has no members', async () => {
        const { c } = await mk(BASE, []);
        await c.loadAll();
        expect(series).toHaveBeenCalledTimes(1);
        expect(index).not.toHaveBeenCalled();
        expect(c.indexBars.value).toEqual([]);
    });

    it('lets the index fail without taking the symbol pane down', async () => {
        index.mockRejectedValue(new Error('upstream 500'));
        const { c } = await mk();
        await c.loadAll();
        expect(c.symbolBars.value).toHaveLength(1);
        expect(c.errorIndex.value).toContain('upstream 500');
        expect(c.errorSymbol.value).toBeNull();
        expect(c.loadingIndex.value).toBe(false);
    });

    // The regression gate. Two instances must not invalidate each other — the
    // seq counters have to live inside the factory closure. Both must end with
    // loading false, so a half-fix that clears it unconditionally cannot pass.
    it('keeps two instances independent and neither stuck loading', async () => {
        let resolveA: (v: unknown) => void = () => {};
        series
            .mockImplementationOnce(() => new Promise((r) => { resolveA = r as never; }))
            .mockImplementationOnce(() => Promise.resolve({ bars: [bar(2)], mc: [], truncated: false }));

        const { useCompare } = await import('./useCompare');
        const a = scoped(() => useCompare(() => BASE, () => [], () => true));
        const b = scoped(() => useCompare(() => ({ ...BASE, symbol: 'QQQ' }), () => [], () => true));

        const pa = a.loadSymbol();
        const pb = b.loadSymbol();
        await pb;
        resolveA({ bars: [bar(1)], mc: [], truncated: false });
        await pa;

        expect(a.loadingSymbol.value).toBe(false);
        expect(b.loadingSymbol.value).toBe(false);
        // Identity, not just length. A module-scope seq counter strands A at
        // loading === true with no bars, which the loading assertions catch — but
        // only these catch the two instances receiving each other's response.
        expect(a.symbolBars.value[0].t).toBe(1);
        expect(b.symbolBars.value[0].t).toBe(2);
    });

    it('aborts a superseded load instead of leaving it in flight', async () => {
        // A seq guard discards the response; only the AbortController stops the work.
        const signals: (AbortSignal | undefined)[] = [];
        series.mockImplementation((_sym, _date, _tf, signal) => {
            signals.push(signal);
            return new Promise((resolve) => {
                signal?.addEventListener('abort',
                    () => resolve({ bars: [], mc: [], truncated: false }));
            });
        });
        const { c } = await mk();
        void c.loadSymbol();
        void c.loadSymbol();
        expect(signals).toHaveLength(2);
        expect(signals[0]!.aborted).toBe(true);
        expect(signals[1]!.aborted).toBe(false);
    });

    it('does not fetch while inactive, and catches up once activated', async () => {
        const { c, m, a } = await mk(BASE, ['AAA'], false);
        await c.loadAll();
        index.mockClear();

        m.value = ['AAA', 'BBB'];       // a watchlist edit while hidden
        await nextTick();
        await new Promise((r) => setTimeout(r, 600));   // past the debounce
        expect(index).not.toHaveBeenCalled();

        a.value = true;                  // reactivated → one catch-up fetch
        await nextTick();
        await new Promise((r) => setTimeout(r, 600));
        expect(index).toHaveBeenCalledTimes(1);
    });
});
```

- [ ] **Step 2: Run and confirm it fails**

Run: `cd frontend && npx vitest run src/composables/useCompare.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

Create `frontend/src/composables/useCompare.ts`:

```ts
import { ref, computed, watch, onScopeDispose } from 'vue';
import {
    fetchSeries, fetchIndex,
    type Bar, type McPoint, type MemberInfo, type SkippedEntry,
} from './useApi';
import type { WatchlistTabState } from './useSettings';

const MEMBER_DEBOUNCE_MS = 500;

/**
 * One instance per watchlist tab.
 *
 * The sequence counters live INSIDE this factory, not at module scope. At module
 * scope a fetch in tab B would invalidate tab A's in-flight response, and since
 * the `finally` that clears `loading` sits behind the same check, tab A would
 * strand on a permanent spinner with no error — the exact trap useExplorer
 * documents.
 */
export function useCompare(
    settings: () => WatchlistTabState,
    members: () => string[],
    isActive: () => boolean,
) {
    let seriesSeq = 0;
    let indexSeq = 0;
    let seriesAbort: AbortController | null = null;
    let indexAbort: AbortController | null = null;
    let memberTimer: ReturnType<typeof setTimeout> | null = null;
    /** Set when a reload was skipped because the tab was hidden. */
    let dirtyIndex = false;
    let dirtySeries = false;

    const symbolBars = ref<Bar[]>([]);
    const symbolMc = ref<McPoint[]>([]);
    const indexBars = ref<Bar[]>([]);
    const indexMc = ref<McPoint[]>([]);
    const memberInfo = ref<MemberInfo[]>([]);
    const skipped = ref<SkippedEntry[]>([]);
    // Tracked per fetch kind, not as one sticky flag: switching from a truncated
    // symbol to a clean one must drop the caveat rather than latch it forever.
    const truncatedSymbol = ref(false);
    const truncatedIndex = ref(false);
    const truncated = computed(() => truncatedSymbol.value || truncatedIndex.value);
    const loadingSymbol = ref(false);
    const loadingIndex = ref(false);
    const errorSymbol = ref<string | null>(null);
    const errorIndex = ref<string | null>(null);
    /** Bumped on a fresh symbol load; CompareChart refits exactly once per bump. */
    const dataVersion = ref(0);

    const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

    async function loadSymbol() {
        const s = settings();
        const seq = ++seriesSeq;
        // A seq guard discards the response but does not stop the work; without the
        // abort, clicking through six timeframes leaves six requests in flight.
        seriesAbort?.abort();
        seriesAbort = new AbortController();
        loadingSymbol.value = true;
        errorSymbol.value = null;
        try {
            const res = await fetchSeries(s.symbol, s.date, s.tf, seriesAbort.signal);
            if (seq !== seriesSeq) return;
            symbolBars.value = res.bars;
            symbolMc.value = res.mc;
            truncatedSymbol.value = res.truncated;
            dataVersion.value++;
        } catch (e) {
            if (seq !== seriesSeq || isAbort(e)) return;
            errorSymbol.value = e instanceof Error ? e.message : String(e);
            symbolBars.value = [];
            symbolMc.value = [];
            truncatedSymbol.value = false;
        } finally {
            if (seq === seriesSeq) loadingSymbol.value = false;
        }
    }

    async function loadIndex() {
        const s = settings();
        const syms = [...new Set(members())];
        const seq = ++indexSeq;
        indexAbort?.abort();
        if (syms.length === 0) {
            indexBars.value = [];
            indexMc.value = [];
            memberInfo.value = [];
            skipped.value = [];
            errorIndex.value = null;
            loadingIndex.value = false;
            return;
        }
        indexAbort = new AbortController();
        loadingIndex.value = true;
        errorIndex.value = null;
        try {
            const res = await fetchIndex(syms, s.date, s.tf, indexAbort.signal);
            if (seq !== indexSeq) return;
            indexBars.value = res.bars;
            indexMc.value = res.mc;
            memberInfo.value = res.members;
            skipped.value = res.skipped;
            truncatedIndex.value = res.truncated;
        } catch (e) {
            if (seq !== indexSeq || isAbort(e)) return;
            // Independent of the symbol pane on purpose: one failing does not blank the other.
            errorIndex.value = e instanceof Error ? e.message : String(e);
            indexBars.value = [];
            indexMc.value = [];
            truncatedIndex.value = false;
        } finally {
            if (seq === indexSeq) loadingIndex.value = false;
        }
    }

    async function loadAll() {
        await Promise.all([loadSymbol(), loadIndex()]);
    }

    watch(() => settings().symbol, () => {
        if (!isActive()) { dirtySeries = true; return; }
        void loadSymbol();
    });

    watch(() => [settings().date, settings().tf].join('|'), () => {
        if (!isActive()) { dirtySeries = dirtyIndex = true; return; }
        void loadAll();
    });

    /**
     * WatchlistPanel offers inline add/remove/delete on every visible group, so
     * without the isActive gate one keystroke in a shared group would fire a full
     * index refetch per open watchlist tab. Debounced so a burst of edits collapses.
     */
    watch(() => [...new Set(members())].join(','), () => {
        if (!isActive()) { dirtyIndex = true; return; }
        if (memberTimer) clearTimeout(memberTimer);
        memberTimer = setTimeout(() => { memberTimer = null; void loadIndex(); }, MEMBER_DEBOUNCE_MS);
    });

    watch(isActive, (active) => {
        if (!active) return;
        if (dirtySeries) { dirtySeries = false; void loadSymbol(); }
        if (dirtyIndex) { dirtyIndex = false; void loadIndex(); }
    });

    // A pending debounce would otherwise fire into a torn-down tab, and an
    // in-flight fetch would run to completion for a tab nobody can see.
    onScopeDispose(() => {
        if (memberTimer) clearTimeout(memberTimer);
        seriesAbort?.abort();
        indexAbort?.abort();
    });

    return {
        symbolBars, symbolMc, indexBars, indexMc,
        members: memberInfo, skipped, truncated,
        loadingSymbol, loadingIndex, errorSymbol, errorIndex, dataVersion,
        loadSymbol, loadIndex, loadAll,
    };
}
```

- [ ] **Step 4: Run tests**

Run: `cd frontend && npx vitest run src/composables/useCompare.test.ts`
Expected: all pass. The two-instance test is the gate — if it fails, the seq counters escaped the closure.

- [ ] **Step 5: Report, do not commit**

---

## Task 12: `CompareChart.vue`

**Files:**
- Create: `frontend/src/components/CompareChart.vue`

**Interfaces:**
- Consumes: `comparePaneLayout`; `gradientColor`; `etFormatTf`; `Bar`, `McPoint`; `CompareTf`.
- Produces: a component taking
  `{ symbolBars, symbolMc, indexBars, indexMc, symbol, tf, showSymbolPrice, showIndexPrice, showSymbolMc, showIndexMc, dataVersion, isActive }`.

No unit test — this is chart rendering, verified in the browser in Task 14. Model it closely on `ChartStack.vue`.

- [ ] **Step 1: Create the component**

```vue
<script setup lang="ts">
import { onMounted, onBeforeUnmount, nextTick, ref, watch } from 'vue';
import {
    createChart, CandlestickSeries, LineSeries, LineStyle,
    type IChartApi, type ISeriesApi, type CandlestickData, type LineData,
    type UTCTimestamp, type LogicalRange,
} from 'lightweight-charts';
import type { Bar, McPoint } from '../composables/useApi';
import type { CompareTf } from '../lib/timeframes';
import { comparePaneLayout } from '../lib/chartPanes';
import { gradientColor } from '../lib/mcColor';
import { etFormatTf } from '../lib/time';

const props = defineProps<{
    symbolBars: Bar[];
    symbolMc:   McPoint[];
    indexBars:  Bar[];
    indexMc:    McPoint[];
    tf:         CompareTf;
    showSymbolPrice: boolean;
    showIndexPrice:  boolean;
    showSymbolMc:    boolean;
    showIndexMc:     boolean;
    dataVersion: number;
    isActive:    boolean;
}>();

const container = ref<HTMLDivElement | null>(null);

let chart: IChartApi | null = null;
let symbolSeries: ISeriesApi<'Candlestick'> | null = null;
let indexSeries:  ISeriesApi<'Candlestick'> | null = null;
let symbolMcSeries: ISeriesApi<'Line'> | null = null;
let indexMcSeries:  ISeriesApi<'Line'> | null = null;

function layout() {
    return comparePaneLayout({
        showSymbolPrice: props.showSymbolPrice,
        showIndexPrice:  props.showIndexPrice,
        showSymbolMc:    props.showSymbolMc,
        showIndexMc:     props.showIndexMc,
    });
}

const MC_OPTIONS = {
    lineWidth: 2 as const,
    priceFormat: { type: 'price' as const, precision: 1, minMove: 0.1 },
    autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
    lastValueVisible: false,
    priceLineVisible: false,
};

function mountSeries() {
    if (!chart) return;
    const l = layout();
    if (l.symbolPrice !== null) {
        symbolSeries = chart.addSeries(CandlestickSeries, {
            upColor: '#22c55e', downColor: '#ef4444', borderVisible: false,
            wickUpColor: '#22c55e', wickDownColor: '#ef4444',
        }, l.symbolPrice);
    }
    if (l.indexPrice !== null) {
        // Muted palette so the index reads as context, not as a second instrument.
        indexSeries = chart.addSeries(CandlestickSeries, {
            upColor: '#60a5fa', downColor: '#a78bfa', borderVisible: false,
            wickUpColor: '#60a5fa', wickDownColor: '#a78bfa',
        }, l.indexPrice);
    }
    if (l.symbolMc !== null) symbolMcSeries = chart.addSeries(LineSeries, MC_OPTIONS, l.symbolMc);
    if (l.indexMc !== null)  indexMcSeries  = chart.addSeries(LineSeries, MC_OPTIONS, l.indexMc);

    for (const s of [symbolMcSeries, indexMcSeries]) {
        if (!s) continue;
        for (const level of [20, 50, 80]) {
            s.createPriceLine({
                price: level, color: 'rgba(148,163,184,0.25)',
                lineStyle: LineStyle.Dotted, lineWidth: 1,
                axisLabelVisible: false, title: '',
            });
        }
    }
}

const candles = (bars: Bar[]): CandlestickData[] => bars.map((b) => ({
    time: Math.floor(b.t / 1000) as UTCTimestamp,
    open: b.o, high: b.h, low: b.l, close: b.c,
}));

// MC is single-tier at the chart's own cadence, so it maps 1:1 — no stepwise
// projection is needed (that is only for the replay tab's higher-timeframe tiers).
const mcLine = (pts: McPoint[]): LineData[] => pts.map((p) => ({
    time: Math.floor(p.t / 1000) as UTCTimestamp,
    value: p.v,
    color: gradientColor(p.v),
}));

let lastFitVersion = -1;

function applyAll() {
    symbolSeries?.setData(candles(props.symbolBars));
    indexSeries?.setData(candles(props.indexBars));
    symbolMcSeries?.setData(mcLine(props.symbolMc));
    indexMcSeries?.setData(mcLine(props.indexMc));
    // /series and /index land independently; refit only on a symbol load, or the
    // axis jumps twice per reload. Both share one window, so this is correct.
    if (props.dataVersion !== lastFitVersion) {
        chart?.timeScale().fitContent();
        lastFitVersion = props.dataVersion;
    }
}

function makeChart() {
    if (!container.value) return;
    chart = createChart(container.value, {
        layout: {
            background: { color: 'transparent' },
            textColor: '#e2e8f0',
            attributionLogo: false,
            panes: { separatorColor: '#252837', separatorHoverColor: 'rgba(99,102,241,0.5)' },
        },
        grid: { vertLines: { color: '#1e2333' }, horzLines: { color: '#1e2333' } },
        rightPriceScale: { borderColor: '#252837' },
        timeScale: {
            borderColor: '#252837', timeVisible: true, secondsVisible: false,
            tickMarkFormatter: (t: number) => etFormatTf(t, props.tf),
        },
        localization: { timeFormatter: (t: number) => etFormatTf(t, props.tf) },
        crosshair: { mode: 0 },
        autoSize: true,
    });
    mountSeries();
}

function clearRefs() {
    chart = null;
    symbolSeries = indexSeries = null;
    symbolMcSeries = indexMcSeries = null;
}

/**
 * addSeries() binds a series to its pane at CREATION, so recomputing indices does
 * nothing to series that already exist — toggling a pane would move the wrong
 * series. Same teardown-and-repopulate ChartStack.vue uses.
 */
function rebuild(preserveRange = true) {
    if (!container.value) return;
    const range: LogicalRange | null = preserveRange
        ? chart?.timeScale().getVisibleLogicalRange() ?? null
        : null;
    chart?.remove();
    clearRefs();
    makeChart();
    applyAll();
    if (range) chart?.timeScale().setVisibleLogicalRange(range);
}

onMounted(() => { makeChart(); applyAll(); });
onBeforeUnmount(() => { chart?.remove(); clearRefs(); });

watch(() => props.symbolBars, applyAll, { deep: false });
watch(() => props.indexBars,  applyAll, { deep: false });
watch(() => props.symbolMc,   applyAll, { deep: false });
watch(() => props.indexMc,    applyAll, { deep: false });

watch(() => [props.showSymbolPrice, props.showIndexPrice, props.showSymbolMc, props.showIndexMc],
    () => { if (chart) rebuild(); });
watch(() => props.tf, () => rebuild(false));

// `v-show` leaves a hidden tab at 0x0, so autoSize's observer records nothing and
// the chart comes back collapsed after a window resize. Explicit sizes are ignored
// while autoSize is on, so it has to be cycled off (with real dimensions) and back.
watch(() => props.isActive, async (active) => {
    if (!active) return;
    await nextTick();
    const el = container.value;
    if (!chart || !el || el.offsetWidth === 0) return;
    chart.applyOptions({ autoSize: false, width: el.offsetWidth, height: el.offsetHeight });
    chart.applyOptions({ autoSize: true });
});
</script>

<template>
    <div class="wrapper">
        <div ref="container" class="chart"></div>
    </div>
</template>

<style scoped>
.wrapper {
    flex: 1; min-height: 0; position: relative; display: flex;
    background: var(--surface); border: 1px solid var(--border);
    border-radius: var(--r); overflow: hidden;
}
.chart { flex: 1; min-height: 0; }

@media (max-width: 1023px) {
    .wrapper { flex: none; height: 45vh; min-height: 280px; }
}
</style>
```

- [ ] **Step 2: Typecheck**

Run: `cd frontend && npx vue-tsc -b --noEmit && find src -name '*.js' -delete`
Expected: clean.

- [ ] **Step 3: Report, do not commit**

---

## Task 13: `CompareTopBar.vue` and `WatchlistTab.vue`

**Files:**
- Create: `frontend/src/components/CompareTopBar.vue`
- Rewrite: `frontend/src/components/WatchlistTab.vue`

**Interfaces:**
- Consumes: `useCompare`, `useWatchlists`, `useTabs`, `WatchlistPanel`, `CompareChart`, `COMPARE_TFS`, `TF_LABEL`.

- [ ] **Step 1: Create `CompareTopBar.vue`**

Mirrors `TopBar.vue`'s class names (`topbar`, `lbl`, `symbol`, `date`, `toggles`, `tog`) so it inherits the existing visual language.

```vue
<script setup lang="ts">
import { computed } from 'vue';
import { COMPARE_TFS, TF_LABEL, type CompareTf } from '../lib/timeframes';
import { minAvailableDate, maxAvailableDate } from '../lib/time';
import type { WatchlistTabState } from '../composables/useSettings';
import type { MemberInfo, SkippedEntry } from '../composables/useApi';

const props = defineProps<{
    settings: WatchlistTabState;
    members:  MemberInfo[];
    skipped:  SkippedEntry[];
    /** Grid length, so coverage is measured against the index, not the best member. */
    indexBarCount: number;
    truncated: boolean;
    loading:  boolean;
    errorSymbol: string | null;
    errorIndex:  string | null;
    watchlistOpen: boolean;
}>();

const emit = defineEmits<{
    'update:symbol': [v: string];
    'update:date':   [v: string];
    'update:tf':     [v: CompareTf];
    'update:showSymbolPrice': [v: boolean];
    'update:showIndexPrice':  [v: boolean];
    'update:showSymbolMc':    [v: boolean];
    'update:showIndexMc':     [v: boolean];
    'update:watchlistOpen':   [v: boolean];
}>();

const minDate = minAvailableDate();
const maxDate = maxAvailableDate();

/** `:min`/`:max` only constrain the picker — a typed or pasted value still
 *  arrives raw, which is how an empty chart with no explanation gets in. */
function onDate(v: string) {
    if (!v) return;
    emit('update:date', v < minDate ? minDate : v > maxDate ? maxDate : v);
}

const selfIncluded = computed(() =>
    props.members.some((m) => m.symbol === props.settings.symbol));

/** Members covering under half the index are named, not averaged away — "9 of 11"
 *  over a chart three names actually drive is a false statement. The denominator
 *  is the index's own step count: measuring against the best member would flag
 *  nobody when every member is thin. */
const basis = computed(() => {
    if (!props.members.length) return 'no index — pick a watchlist group';
    const steps = Math.max(props.indexBarCount - 1, 0);
    const thin = props.members.filter((m) => steps > 0 && m.contributed < steps * 0.5);
    const requested = props.members.length + props.skipped.length;
    const parts = [`index: ${props.members.length} of ${requested}`];
    if (props.skipped.length) parts.push(`${props.skipped.length} skipped`);
    if (thin.length) parts.push(`${thin.length} under 50% coverage`);
    if (selfIncluded.value) parts.push(`${props.settings.symbol} is a member`);
    if (props.truncated) parts.push('history truncated');
    return parts.join(' · ');
});

/** Hover detail: the spec requires skipped names be stated, not just counted. */
const skippedDetail = computed(() =>
    props.skipped.map((s) => `${s.symbol} (${s.reason})`).join(', '));
</script>

<template>
    <header class="topbar">
        <span class="logo">Watchlist</span>

        <span class="lbl">Symbol</span>
        <input
            class="symbol"
            :value="settings.symbol"
            @change="$emit('update:symbol', ($event.target as HTMLInputElement).value.trim().toUpperCase())"
        />

        <span class="lbl">Date</span>
        <input
            class="date"
            type="date"
            :min="minDate"
            :max="maxDate"
            :value="settings.date"
            @change="onDate(($event.target as HTMLInputElement).value)"
        />

        <div class="toggles">
            <button
                v-for="tf in COMPARE_TFS"
                :key="tf"
                class="tog"
                :class="{ on: settings.tf === tf }"
                @click="$emit('update:tf', tf)"
            >{{ TF_LABEL[tf] }}</button>
        </div>

        <div class="toggles">
            <button class="tog" :class="{ on: settings.showSymbolPrice }"
                @click="$emit('update:showSymbolPrice', !settings.showSymbolPrice)">{{ settings.symbol }}</button>
            <button class="tog" :class="{ on: settings.showIndexPrice }"
                @click="$emit('update:showIndexPrice', !settings.showIndexPrice)">Index</button>
            <button class="tog" :class="{ on: settings.showSymbolMc }"
                @click="$emit('update:showSymbolMc', !settings.showSymbolMc)">MC sym</button>
            <button class="tog" :class="{ on: settings.showIndexMc }"
                @click="$emit('update:showIndexMc', !settings.showIndexMc)">MC idx</button>
        </div>

        <button class="tog" :class="{ on: watchlistOpen }"
            @click="$emit('update:watchlistOpen', !watchlistOpen)">Watch</button>

        <span class="basis" :title="skippedDetail">{{ basis }}</span>
        <span v-if="loading" class="basis">loading…</span>
        <span v-if="errorSymbol" class="err">{{ errorSymbol }}</span>
        <span v-if="errorIndex" class="err">index: {{ errorIndex }}</span>
    </header>
</template>

<style scoped>
.topbar {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 8px 12px; border-bottom: 1px solid var(--border); background: var(--surface);
}
.logo { font-weight: 600; font-size: 13px; color: var(--text); }
.lbl { font-size: 11px; color: var(--text-dimmer); text-transform: uppercase; letter-spacing: 0.5px; }
.symbol, .date {
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text); font-size: 12px; padding: 4px 8px; outline: none;
}
.symbol { width: 84px; font-family: var(--mono); text-transform: uppercase; }
.symbol:focus, .date:focus { border-color: var(--accent); }
.toggles { display: flex; gap: 4px; }
.tog {
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text-dim); font-size: 12px; padding: 4px 10px; cursor: pointer;
}
.tog.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.basis { margin-left: auto; font-size: 11px; color: var(--text-dimmer); font-family: var(--mono); }
.err { font-size: 11px; color: var(--red, #ef4444); font-family: var(--mono); }
</style>
```

- [ ] **Step 2: Rewrite `WatchlistTab.vue`**

**Single root element** — Vue silently drops `v-show` on a multi-root component and every tab renders stacked.

```vue
<script setup lang="ts">
import { computed, watch } from 'vue';
import CompareTopBar from './CompareTopBar.vue';
import CompareChart from './CompareChart.vue';
import WatchlistPanel from './WatchlistPanel.vue';
import { useCompare } from '../composables/useCompare';
import { useWatchlists } from '../composables/useWatchlists';
import { useTabs, type Tab } from '../composables/useTabs';
import type { WatchlistTabState } from '../composables/useSettings';

const props = defineProps<{ tab: Tab; isActive: boolean }>();

const tabs = useTabs();
const watchlists = useWatchlists();
const settings = computed(() => props.tab.state as WatchlistTabState);

/** The index basis: every symbol in this tab's selected groups, deduped. */
const memberSymbols = computed(() => [...new Set(
    watchlists.listsFor(settings.value.watchlistSelectedIds).flatMap((w) => w.symbols),
)]);

const compare = useCompare(
    () => settings.value,
    () => memberSymbols.value,
    () => props.isActive,
);

function patch(partial: Partial<WatchlistTabState>) {
    tabs.patchState(props.tab.id, partial);
}

// Lazy first load: a restored tab fetches on first activation, not at boot.
let loadedOnce = false;
watch(() => props.isActive, (active) => {
    if (active && !loadedOnce) {
        loadedOnce = true;
        void compare.loadAll();
    }
}, { immediate: true });

// loadingSymbol is included so the very first load does not flash
// "select a watchlist group" before the index request has even been issued.
const indexEmpty = computed(() =>
    !compare.loadingIndex.value && !compare.loadingSymbol.value
    && !compare.errorIndex.value && compare.indexBars.value.length === 0);
</script>

<template>
    <div class="watchlist-tab">
        <CompareTopBar
            :settings="settings"
            :members="compare.members.value"
            :skipped="compare.skipped.value"
            :index-bar-count="compare.indexBars.value.length"
            :truncated="compare.truncated.value"
            :loading="compare.loadingSymbol.value || compare.loadingIndex.value"
            :error-symbol="compare.errorSymbol.value"
            :error-index="compare.errorIndex.value"
            :watchlist-open="settings.watchlistOpen"
            @update:symbol="(v) => v && patch({ symbol: v })"
            @update:date="(v) => v && patch({ date: v })"
            @update:tf="(v) => patch({ tf: v })"
            @update:show-symbol-price="(v) => patch({ showSymbolPrice: v })"
            @update:show-index-price="(v) => patch({ showIndexPrice: v })"
            @update:show-symbol-mc="(v) => patch({ showSymbolMc: v })"
            @update:show-index-mc="(v) => patch({ showIndexMc: v })"
            @update:watchlist-open="(v) => patch({ watchlistOpen: v })"
        />

        <main class="main">
            <div class="chart-col">
                <CompareChart
                    :symbol-bars="compare.symbolBars.value"
                    :symbol-mc="compare.symbolMc.value"
                    :index-bars="compare.indexBars.value"
                    :index-mc="compare.indexMc.value"
                    :tf="settings.tf"
                    :show-symbol-price="settings.showSymbolPrice"
                    :show-index-price="settings.showIndexPrice"
                    :show-symbol-mc="settings.showSymbolMc"
                    :show-index-mc="settings.showIndexMc"
                    :data-version="compare.dataVersion.value"
                    :is-active="isActive"
                />
                <div v-if="indexEmpty" class="note">
                    {{ memberSymbols.length
                        ? 'not enough overlapping data to build an index'
                        : 'select a watchlist group to build an index' }}
                </div>
            </div>

            <WatchlistPanel
                v-if="settings.watchlistOpen"
                :wl="watchlists"
                :current-symbol="settings.symbol"
                :is-active="isActive"
                :selected-ids="settings.watchlistSelectedIds"
                @select-symbol="(s) => patch({ symbol: s })"
                @update:selected-ids="(ids) => patch({ watchlistSelectedIds: ids })"
            />
        </main>
    </div>
</template>

<style scoped>
/* App.vue's .app is a column flexbox at height:100%, and .main relies on flex:1 —
   without these the chart pane collapses to zero height. */
.watchlist-tab { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.main { flex: 1; display: flex; min-height: 0; padding: 12px; gap: 10px; }
.chart-col { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.note {
    background: var(--surface); border: 1px dashed var(--border); border-radius: var(--r);
    color: var(--text-dimmer); font-size: 12px; padding: 8px 12px; text-align: center;
}

@media (max-width: 1023px) {
    .main { flex-direction: column; overflow-y: auto; padding: 8px; gap: 8px; }
}
</style>
```

- [ ] **Step 3: Typecheck and run the full frontend suite**

Run: `cd frontend && npx vue-tsc -b --noEmit && npx vitest run && find src -name '*.js' -delete`
Expected: clean, all pass.

- [ ] **Step 4: Report, do not commit**

---

## Task 14: Docs, full sweep, live verification

**Files:**
- Modify: `CLAUDE.md`

- [ ] **Step 1: Update `CLAUDE.md`**

In the backend section, extend the route list to `/underlying`, `/expiry`, `/strikes`, `/option`, `/marketcycle`, `/quotes`, `/news`, `/series`, `/index`, and add after the marketcycle paragraph:

```markdown
`src/lib/basket.ts` builds the Watchlist tab's equal-weight index. Two rules carry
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
```

In the frontend section, add:

```markdown
- `composables/useCompare.ts` — one instance **per watchlist tab**, with the same
  per-instance seq-guard discipline as `useExplorer`. It also holds an
  `AbortController` per fetch kind: a seq guard discards a response but does not
  stop the work, so without it clicking through six timeframes leaves six
  requests in flight. The member-set watcher is gated on `isActive` and debounced
  — `WatchlistPanel` offers inline symbol edits, so one keystroke in a shared
  group would otherwise refetch the whole index once per open watchlist tab.
```

- [ ] **Step 2: Full sweep**

```bash
cd backend && npx vitest run 2>&1 | tail -3
cd ../frontend && npx vitest run 2>&1 | tail -3 && npx vue-tsc -b --noEmit && find src -name '*.js' -delete
cd ../src-tauri && cargo test 2>&1 | tail -3
```
Expected: rust exactly 16; backend and frontend all green with zero failures. Do not
assert exact totals — the suites grew during implementation. A **baseline** of 44 / 66
was confirmed at Task 0, so the only acceptable outcome here is 0 failed.

- [ ] **Step 3: Live verification in the running app**

```bash
pgrep -x findata && pkill -x findata; pkill -f 'vite' || true
# Literal path: bash globs redirection targets and errors "ambiguous redirect"
# once more than one session scratchpad exists.
./local.sh > /tmp/findata-wl.log 2>&1 &
```

Then drive the UI and confirm each of these. Report what you actually observed:

1. Open a Watchlist tab. Title reads `☰ SPY`. Index panes prompt for a group.
2. Tick one group (e.g. **AI Chips & Accelerators**). Four panes render: SPY candles, index candles starting at 100, and two MC lines.
3. Switch through all six timeframes. Each redraws; `1m` shows only 09:30–16:00 ET bars.
4. Click a symbol in the right column → the top pane and its MC follow; the index does **not** refetch.
5. Tick a second group → only the index refetches.
6. Toggle each of the four plot toggles off and on → the remaining panes renumber without the wrong series moving.
7. Open a second Watchlist tab with a different group and symbol → the two are independent.
8. Select the largest group (**Power / Utilities / Nuclear**, 33 symbols) at `1m` → it loads without a multi-second freeze, and the top bar states the basis.
9. Try to set the date to `2015-01-01` and to a future date → both clamp into range rather than rendering an empty chart.
10. Select a single-symbol group (create one if needed) → the index renders that symbol's own return, not "not enough overlapping data".
11. Check the sidecar log for errors: `grep -iE 'error|unhandled' /tmp/findata-wl.log`.

- [ ] **Step 4: Report results and stop.** Do not commit — the user is the commit gate.

---

## Self-Review

**Spec coverage.** Every spec section maps to a task: upstream constraints → Tasks 1-3; index math → Task 4; the two routes → Tasks 5-6; frontend state and clamps → Task 9; composable → Task 11; chart and top bar → Tasks 12-13; empty/error states → Tasks 11+13; testing → each task's own suite; docs → Task 14. The `weights` parameter exists in Task 4 and is exercised by a test, with no caller — as the spec requires.

**Placeholders.** None. Every code step carries real code; every test step carries real assertions.

**Type consistency.** `CompareTf` is defined once per side (Tasks 2, 8) and imported everywhere else. `McPoint` is reused from `useApi.ts` rather than redeclared. `MemberInfo`/`SkippedEntry` are declared in Task 6 and mirrored in Task 10 — flagged in both as a hand-sync pair. `buildIndex` returns `{ bars, contributed, carried }` in Task 4 and all three are consumed in Task 6. `useCompare` exposes `members` (the `MemberInfo[]`, not the symbol list), consumed under that name in Task 13.

**Gap found and closed during self-review:** the original draft had no consumer for `carried`, which would have left carry-forward bars emitting MC 50.0 — the exact failure the spec calls out. Task 6's MC loop now skips them.

## Revisions after review gate 2

The reviewer executed `buildIndex` against its own suite rather than reading it. Six blocking fixes landed:

1. **`quorum` capped at the member count** (`Math.min(n, max(2, ceil(n/2)))`). At `n=1` the old formula made a single-symbol index permanently empty.
2. **Two tests in Task 4 failed against Task 4's own code** — the late-listing case threw because 2 members collapse the grid to one point (now 3 members), and the non-finite case asserted `contributed === 0` where the correct answer is `1`, because the poisoned bar's *close* is still a valid denominator.
3. **A chain-link-vs-rebase test was added.** Every arithmetic test had exactly one contributing step, where the two methods are algebraically identical — locked decision #4 was completely unguarded.
4. **`vi.mocked(desktop.tabsList)` throws at runtime** in Task 9 (identity cast on a non-mocked module) — switched to `vi.spyOn`, matching the file's own pattern. It type-checks, so `vue-tsc` would not have caught it.
5. **The date clamps the spec requires existed nowhere.** Added `minAvailableDate()` plus `:min`/`:max` and a clamping handler; the Self-Review's "every spec section maps to a task" claim was wrong.
6. **`15m`/`1h` reverted to 60-day windows.** 90 days ≈ 56k base minutes would truncate on every request, leaving the caveat permanently lit. `sort: 'desc'` remains — it makes truncation benign — but the window is now sized so truncation is exceptional, which is what makes the flag mean anything.

Two corrections to claims rather than code: the **high/low clamp can never fire** for well-formed members (proved algebraically — every member shares the denominator `c[tPrev]`, so `rH ≥ rC`), so the spec's rationale was false and its test tautological; it now feeds an inverted member bar, which is the only case it guards. And the **`Intl`-per-bar session filter cost a measured 1123 ms** of blocking event loop per 100-member `1m` request; the offset is now memoised per UTC day.
