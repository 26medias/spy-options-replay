# Watchlist-tab Options + modernized option panel — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Click a candle on the Watchlist tab to pick and plot an option contract for the selected symbol, driven by a modernized 0DTE/Future expiration selector shared with the replay tab.

**Architecture:** Two new stateless backend routes (`/expirations`, `/option-series`) over the existing `massive()` helper; one new frontend composable (`useOptionChain`) holding all option-selection logic, consumed by both `useExplorer` and `useCompare` with a per-tab bar fetcher injected; one modernized shared `EntryPanel`.

**Tech Stack:** Hono + Node (backend), Vue 3 + lightweight-charts 5 (frontend), vitest both sides, Tauri 2 shell (untouched by this work).

**Spec:** `docs/superpowers/specs/2026-08-11-watchlist-options-design.md` — read §3 (V1–V16) before starting. Task requirements below cite spec sections; the spec is authoritative on *why*.

## Global Constraints

- **Do not `git commit`.** The user is the commit gate. Leave changes in the working tree.
- **Indentation: match the file you are editing.** The repo is mixed — a few `lib/` files use literal tabs, most use 4 spaces. Never reindent wholesale; keep diffs to lines you actually change.
- Backend imports use `.js` suffixes (ESM-emit requirement). Do not strip them.
- Backend tests import `src/app.js`, never `src/index.js` — importing the entry binds a real socket per test file and hangs the vitest worker.
- TypeScript `strict: true` both sides; frontend also enforces `noUnusedLocals`/`noUnusedParameters`, so dead code is a build failure.
- No native addons, no CJS-only dependencies. The sidecar ships as an esbuild ESM bundle.
- All MC arrays are `number[]` with `NaN` (not `null`) for warmup/missing slots.
- After any `vue-tsc -b` or `npm run build`, delete the `.js` twins or later edits go silently inert:
  ```bash
  find frontend/src -name '*.js' -delete && rm -f frontend/vite.config.js frontend/vite.config.d.ts
  ```
- `vue-tsc -b --noEmit` is **invalid** (TS6310: `-b` with composite refs forbids `--noEmit`). The correct command is `./node_modules/.bin/vue-tsc -b`. Run it via the binary directly — `npx vue-tsc -b` is mangled by npm arg parsing into `Unknown cli config "--b"`.
- Sequence guards and `AbortController`s live **inside** composable factory closures, never at module scope (spec §4.2).
- **Every new or rewritten route passes `c.req.raw.signal` as `massive()`'s third argument**, as `series.ts` already does. The frontend now aborts on every re-click, and without this each abandoned click leaves an upstream request running in the sidecar for the full 30s `REQUEST_TIMEOUT_MS`. Applies to Tasks 2, 3 and 4.
- `WATCHLIST_DEFAULTS` must stay flat — `defaultsFor()` shallow-spreads it, so any object/array literal is shared by every tab in the session.

## File Structure

**Backend — create**
- `backend/src/lib/optionRefs.ts` — `SYMBOL_RE`, `OCC_RE`, `expiryFromTicker()`, `discoveryWindow()`. Pure; no I/O.
- `backend/src/routes/expirations.ts` — `GET /expirations`.
- `backend/src/routes/optionSeries.ts` — `GET /option-series`.
- `backend/tests/optionRefs.test.ts`, `expirations.test.ts`, `option-series.test.ts`.

**Backend — modify**
- `backend/src/routes/strikes.ts` — drop clamp, `limit: 1000`, send `contract_type`, new response shape.
- `backend/src/app.ts` — mount two routes, unmount `/expiry`.
- `backend/tests/strikes.test.ts` — rewrite for the new contract.

**Backend — delete**
- `backend/src/routes/expiry.ts`, `backend/tests/expiry.test.ts`.

**Frontend — create**
- `frontend/src/lib/optionExpiry.ts` + `.test.ts` — pure date/mode logic.
- `frontend/src/composables/useOptionChain.ts` + `.test.ts` — all option-selection state.

**Frontend — modify**
- `useApi.ts` (drop `fetchExpiry`, add three fetchers, change `fetchStrikes` shape)
- `useExplorer.ts` (delegate option half), `useCompare.ts` (gain chain + reset lifecycle)
- `useSettings.ts` (`expiryMode?`, `ctype`, `showOption`)
- `EntryPanel.vue`, `StatsPanel.vue`, `CompareChart.vue`, `WatchlistTab.vue`, `TopBar.vue`, `ReplayTab.vue`
- `lib/chartPanes.ts` + `.test.ts`
- `CLAUDE.md`

---

### Task 1: Backend option reference helpers

**Files:**
- Create: `backend/src/lib/optionRefs.ts`
- Test: `backend/tests/optionRefs.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `SYMBOL_RE`, `OCC_RE`, `expiryFromTicker(ticker: string): string | null`, `discoveryWindow(near: number): { lo: number; hi: number }`.

- [ ] **Step 1: Write the failing test**

```ts
// backend/tests/optionRefs.test.ts
import { describe, it, expect } from 'vitest';
import { SYMBOL_RE, OCC_RE, expiryFromTicker, discoveryWindow } from '../src/lib/optionRefs.js';

describe('SYMBOL_RE', () => {
    it('accepts plain and dotted tickers', () => {
        for (const s of ['SPY', 'BRK.B', 'F', 'GOOGL']) expect(SYMBOL_RE.test(s)).toBe(true);
    });
    it('rejects lowercase, digits and overlong input', () => {
        for (const s of ['spy', 'BB99BB', 'TOOLONGSYMBOL', '']) expect(SYMBOL_RE.test(s)).toBe(false);
    });
});

describe('OCC_RE / expiryFromTicker', () => {
    it('accepts what buildTicker emits, including a dotted underlying', () => {
        expect(OCC_RE.test('O:SPY260918C00600000')).toBe(true);
        // frontend buildTicker interpolates the symbol verbatim, so a dotted
        // underlying reaches the route as-is. parseTicker's own regex omits the
        // dot; the two must not disagree about what is valid.
        expect(OCC_RE.test('O:BRK.B260918C00600000')).toBe(true);
    });
    it('rejects malformed tickers', () => {
        for (const t of ['SPY260918C00600000', 'O:SPY26091C00600000', 'O:SPY260918X00600000', 'O:SPY260918C0060000'])
            expect(OCC_RE.test(t)).toBe(false);
    });
    it('extracts the expiry as an ISO date', () => {
        expect(expiryFromTicker('O:SPY260918C00600000')).toBe('2026-09-18');
        expect(expiryFromTicker('O:BRK.B240105P00400000')).toBe('2024-01-05');
    });
    it('returns null rather than a bogus date for junk', () => {
        expect(expiryFromTicker('nonsense')).toBeNull();
    });
});

describe('discoveryWindow', () => {
    it('uses 2% when that exceeds the $2.50 floor', () => {
        expect(discoveryWindow(640)).toEqual({ lo: 627.2, hi: 652.8 });
    });
    it('uses the $2.50 floor on a cheap stock, where 2% would be $0.04', () => {
        // PLUG at $2.11: +/-2% is +/-$0.04 and would miss every listed strike.
        expect(discoveryWindow(2.11)).toEqual({ lo: 0.01, hi: 4.61 });
    });
    it('never returns a non-positive lower bound', () => {
        expect(discoveryWindow(1).lo).toBeGreaterThan(0);
    });
    it('rounds to cents so the query string stays stable', () => {
        const w = discoveryWindow(95.89);
        expect(w).toEqual({ lo: 93.39, hi: 98.39 });
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/optionRefs.test.ts`
Expected: FAIL — `Cannot find module '../src/lib/optionRefs.js'`.

- [ ] **Step 3: Implement**

```ts
// backend/src/lib/optionRefs.ts

/**
 * Shared ticker validation. `/series` and `/index` previously inlined
 * `^[A-Z.]{1,6}$` each; one definition keeps them from drifting apart.
 */
export const SYMBOL_RE = /^[A-Z.]{1,6}$/;

/**
 * OCC option ticker: O:{underlying}{YYMMDD}{C|P}{strike x 1000, 8 digits}.
 *
 * The underlying class allows `.` because the frontend's `buildTicker`
 * interpolates the symbol verbatim. `parseTicker` in `frontend/src/lib/ticker.ts`
 * uses `[A-Z]+` and would disagree for a dotted underlying — this is the
 * permissive side of that pair on purpose: the route must not reject a ticker
 * the client can legitimately construct.
 */
export const OCC_RE = /^O:([A-Z.]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

/** ISO expiry encoded in an OCC ticker, or null when it does not parse. */
export function expiryFromTicker(ticker: string): string | null {
    const m = OCC_RE.exec(ticker);
    if (!m) return null;
    return `20${m[2]}-${m[3]}-${m[4]}`;
}

/**
 * Strike window used to DISCOVER expirations (spec V5-V7). Without a window the
 * 1000-row limit is consumed by the nearest few expirations' strikes: SPY
 * unwindowed returns 6 expirations, the same query at 2% returns 34.
 *
 * The $2.50 floor is what makes it work across the price range — 2% of a $2.11
 * stock is $0.04 and would straddle no listed strike at all. Measured against
 * unwindowed queries, this window found the identical expiration count on every
 * name from PLUG ($2.11) to SPY ($640).
 */
export function discoveryWindow(near: number): { lo: number; hi: number } {
    const half = Math.max(near * 0.02, 2.5);
    const round = (n: number) => Math.round(n * 100) / 100;
    return { lo: Math.max(0.01, round(near - half)), hi: round(near + half) };
}
```

- [ ] **Step 4: Run the test and confirm it passes**

Run: `cd backend && npx vitest run tests/optionRefs.test.ts`
Expected: PASS (all cases).

---

### Task 2: `GET /expirations`

**Files:**
- Create: `backend/src/routes/expirations.ts`
- Modify: `backend/src/app.ts`
- Test: `backend/tests/expirations.test.ts`

**Interfaces:**
- Consumes: `massive()`, `isTruncated()` from `../massive.js`; `SYMBOL_RE`, `discoveryWindow` from `../lib/optionRefs.js`.
- Produces: route returning `{ expirations: string[]; truncated: boolean }`.

- [ ] **Step 1: Write the failing test**

```ts
// backend/tests/expirations.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { app } from '../src/app.js';

afterEach(() => vi.restoreAllMocks());

const contracts = (dates: string[]) =>
    new Response(JSON.stringify({ results: dates.map((d) => ({ expiration_date: d })) }), { status: 200 });

const params = (url: string) => Object.fromEntries(new URL(String(url)).searchParams);

describe('GET /expirations', () => {
    it('dedupes, sorts ascending, and reports the window it used', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(
            contracts(['2026-09-18', '2026-08-14', '2026-09-18', '2026-08-21']));
        const res = await app.request('/expirations?symbol=SPY&date=2026-08-11&near=640');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            expirations: ['2026-08-14', '2026-08-21', '2026-09-18'], truncated: false,
        });
        const p = params(spy.mock.calls[0][0] as string);
        expect(p['strike_price.gte']).toBe('627.2');
        expect(p['strike_price.lte']).toBe('652.8');
        expect(p.contract_type).toBe('call');
        // as_of is load-bearing (spec V12): without it every historical
        // expiration resolves against today's chain and returns nothing.
        expect(p.as_of).toBe('2026-08-11');
        expect(p['expiration_date.gte']).toBe('2026-08-11');
    });

    it('retries ONCE at half width when the first query truncates', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const full = Array.from({ length: 1000 }, () => '2026-08-14');
        const spy = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(contracts(full))
            .mockResolvedValueOnce(contracts(['2026-08-14', '2026-09-18']));
        const body = await (await app.request('/expirations?symbol=SPY&date=2026-08-11&near=640')).json();
        expect(spy).toHaveBeenCalledTimes(2);
        expect(body.expirations).toEqual(['2026-08-14', '2026-09-18']);
        expect(body.truncated).toBe(false);
        const p = params(spy.mock.calls[1][0] as string);
        expect(p['strike_price.gte']).toBe('633.6');   // half of 12.8 = 6.4
        expect(p['strike_price.lte']).toBe('646.4');
    });

    it('retries ONCE unwindowed when the first query is empty, and flags truncation there', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const full = Array.from({ length: 1000 }, (_, i) => `2026-08-${String((i % 20) + 10)}`);
        const spy = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(contracts([]))
            .mockResolvedValueOnce(contracts(full));
        const body = await (await app.request('/expirations?symbol=ZZZ&date=2026-08-11&near=50')).json();
        expect(spy).toHaveBeenCalledTimes(2);
        const p = params(spy.mock.calls[1][0] as string);
        expect(p['strike_price.gte']).toBeUndefined();
        expect(p['strike_price.lte']).toBeUndefined();
        // An unwindowed query at the limit is the worst outcome to report silently.
        expect(body.truncated).toBe(true);
    });

    it('never fires both retries', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const full = Array.from({ length: 1000 }, () => '2026-08-14');
        const spy = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(contracts(full))
            .mockResolvedValueOnce(contracts([]));       // half-width retry comes back empty
        await app.request('/expirations?symbol=SPY&date=2026-08-11&near=640');
        expect(spy).toHaveBeenCalledTimes(2);
    });

    it('propagates a 403 rather than reporting an empty chain', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ message: 'not authorized' }), { status: 403 }));
        expect((await app.request('/expirations?symbol=SPY&date=2026-08-11&near=640')).status).toBe(403);
    });

    it('drops any expiration before the requested date', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        vi.spyOn(global, 'fetch').mockResolvedValue(contracts(['2026-08-01', '2026-08-14']));
        const body = await (await app.request('/expirations?symbol=SPY&date=2026-08-11&near=640')).json();
        expect(body.expirations).toEqual(['2026-08-14']);
    });

    it('400s on bad input', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        for (const q of [
            '?symbol=SPY&date=2026-08-11',              // near missing
            '?symbol=SPY&date=2026-08-11&near=0',       // near non-positive
            '?symbol=SPY&date=2026-08-11&near=abc',     // near non-finite
            '?symbol=SPY&date=nope&near=640',           // date not ISO
            '?symbol=bb99&date=2026-08-11&near=640',    // symbol invalid
        ]) expect((await app.request(`/expirations${q}`)).status).toBe(400);
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/expirations.test.ts`
Expected: FAIL — every case 404s, because the route is not mounted yet.

- [ ] **Step 3: Implement the route**

```ts
// backend/src/routes/expirations.ts
import { Hono } from 'hono';
import { massive, isTruncated } from '../massive.js';
import { SYMBOL_RE, discoveryWindow } from '../lib/optionRefs.js';

export const expirations = new Hono();

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const LIMIT = 1000;

type Contract = { expiration_date: string };

expirations.get('/', async (c) => {
    const symbol = (c.req.query('symbol') ?? '').toUpperCase();
    const date = c.req.query('date') ?? '';
    const near = Number(c.req.query('near'));

    if (!SYMBOL_RE.test(symbol)) return c.json({ message: 'invalid symbol' }, 400);
    if (!ISO_RE.test(date)) return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    if (!Number.isFinite(near) || near <= 0) return c.json({ message: 'near must be a positive number' }, 400);

    const base = {
        underlying_ticker: symbol,
        // Calls and puts share an identical expiration set (spec V8), so
        // filtering halves the rows and doubles the headroom before truncation.
        contract_type: 'call',
        'expiration_date.gte': date,
        // Load-bearing (spec V12): an expired contract is not "current" today, so
        // without as_of every historical expiration resolves to an empty chain.
        as_of: date,
        limit: LIMIT,
        sort: 'expiration_date',
        order: 'asc',
    } as const;

    const { lo, hi } = discoveryWindow(near);
    let res = await massive<Contract>('/v3/reference/options/contracts', {
        ...base, 'strike_price.gte': lo, 'strike_price.lte': hi,
    });
    let truncated = isTruncated(res, LIMIT) || (res.results?.length ?? 0) >= LIMIT;

    const firstCount = res.results?.length ?? 0;

    // At most ONE retry, and the two branches are mutually exclusive.
    if (truncated) {
        // Narrower window, same discovery goal: fewer strikes per expiration
        // means more distinct expirations fit under the row limit.
        const half = (hi - lo) / 4;
        const mid = (hi + lo) / 2;
        const round = (n: number) => Math.round(n * 100) / 100;
        res = await massive<Contract>('/v3/reference/options/contracts', {
            ...base,
            'strike_price.gte': Math.max(0.01, round(mid - half)),
            'strike_price.lte': round(mid + half),
        });
        truncated = isTruncated(res, LIMIT) || (res.results?.length ?? 0) >= LIMIT;
        // A narrowed retry that comes back empty would otherwise report
        // `{ expirations: [], truncated: false }` and render "no listed options"
        // for a symbol that demonstrably has them.
        if ((res.results?.length ?? 0) === 0 && firstCount > 0) truncated = true;
    } else if (firstCount === 0) {
        // Unobserved in measurement, but cheap insurance for a name whose listed
        // strikes do not straddle spot at all.
        res = await massive<Contract>('/v3/reference/options/contracts', base);
        truncated = isTruncated(res, LIMIT) || (res.results?.length ?? 0) >= LIMIT;
    }

    const seen = new Set<string>();
    for (const r of res.results ?? []) {
        if (r.expiration_date >= date) seen.add(r.expiration_date);
    }
    return c.json({ expirations: [...seen].sort(), truncated });
});
```

- [ ] **Step 4: Mount it**

In `backend/src/app.ts`, add the import alongside the others and mount it next to the existing option routes:

```ts
import { expirations } from './routes/expirations.js';
// ...
app.route('/expirations', expirations);
```

- [ ] **Step 5: Run the test and confirm it passes**

Run: `cd backend && npx vitest run tests/expirations.test.ts`
Expected: PASS (7 cases).

---

### Task 3: `GET /option-series`

**Files:**
- Create: `backend/src/routes/optionSeries.ts`
- Modify: `backend/src/app.ts`
- Test: `backend/tests/option-series.test.ts`

**Interfaces:**
- Consumes: `massive()`, `isTruncated()`, `type Bar`; `windowFor`, `aggPath`, `AGG_LIMIT`, `isCompareTf`, `TF_SPEC` from `../lib/timeframes.js`; `filterSession` from `../lib/session.js`; `OCC_RE`, `expiryFromTicker` from `../lib/optionRefs.js`.
- Produces: route returning `{ bars: Bar[]; expiry: string; truncated: boolean }`.

**Read first:** spec §4.1 `/option-series` and V15. The window is derived server-side *because* multi-day buckets anchor to `from`; taking `from` from the caller is the bug this route exists to avoid.

- [ ] **Step 1: Write the failing test**

```ts
// backend/tests/option-series.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { app } from '../src/app.js';

afterEach(() => vi.restoreAllMocks());

/** Descending, as upstream answers. 13:30 UTC = 09:30 ET in August. */
const bars = (n: number, startMs: number, stepMs: number) =>
    Array.from({ length: n }, (_, i) => ({
        t: startMs + i * stepMs, o: 1, h: 2, l: 0.5, c: 1.5, v: 10,
    })).reverse();

const ok = (results: unknown[], extra: Record<string, unknown> = {}) =>
    new Response(JSON.stringify({ results, ...extra }), { status: 200 });

const pathOf = (url: unknown) => new URL(String(url)).pathname;

describe('GET /option-series', () => {
    it('derives the SAME window as /series for the same date and tf', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        // The V15 regression gate. Multi-day buckets anchor to `from`, so a
        // divergent `from` silently interleaves the option pane with the symbol
        // pane instead of erroring — nothing else would catch it.
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(ok([]));
        await app.request('/series?symbol=SPY&date=2026-08-11&tf=7d');
        await app.request('/option-series?ticker=O:SPY261218C00600000&date=2026-08-11&tf=7d');
        const win = (p: string) => /\/range\/\d+\/[a-z]+\/([\d-]+)\/([\d-]+)/.exec(p)!;
        const a = win(pathOf(spy.mock.calls[0][0]));
        const b = win(pathOf(spy.mock.calls[1][0]));
        expect(b[1]).toBe(a[1]);          // identical `from`
        expect(b[2]).toBe(a[2]);          // identical `to` (expiry is later than the window)
    });

    it('clips `to` down to the contract expiry, leaving `from` alone', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(ok([]));
        await app.request('/option-series?ticker=O:SPY260220C00600000&date=2026-08-11&tf=1d');
        const m = /\/range\/1\/day\/([\d-]+)\/([\d-]+)/.exec(pathOf(spy.mock.calls[0][0]))!;
        expect(m[2]).toBe('2026-02-20');                  // clipped to expiry
        expect(m[1]).toBe('2021-08-11');                  // 1826 days before 2026-08-11
    });

    it('sends the three load-bearing upstream params and reverses to ascending', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const t0 = Date.UTC(2026, 1, 2, 14, 0, 0);
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(ok(bars(3, t0, 86400000)));
        const body = await (await app.request(
            '/option-series?ticker=O:SPY260220C00600000&date=2026-02-20&tf=1d')).json();
        const p = Object.fromEntries(new URL(String(spy.mock.calls[0][0])).searchParams);
        expect(p.limit).toBe('50000');
        expect(p.sort).toBe('desc');
        expect(p.adjusted).toBe('true');
        expect(body.bars.map((b: { t: number }) => b.t)).toEqual([t0, t0 + 86400000, t0 + 2 * 86400000]);
        expect(body.expiry).toBe('2026-02-20');
    });

    it('session-filters intraday and leaves daily alone', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const preMarket = Date.UTC(2026, 1, 17, 12, 0, 0);   // 07:00 ET
        const inSession = Date.UTC(2026, 1, 17, 15, 0, 0);   // 10:00 ET
        vi.spyOn(global, 'fetch').mockResolvedValue(ok([
            { t: inSession, o: 1, h: 1, l: 1, c: 1, v: 1 },
            { t: preMarket, o: 1, h: 1, l: 1, c: 1, v: 1 },
        ]));
        const intra = await (await app.request(
            '/option-series?ticker=O:SPY260220C00600000&date=2026-02-20&tf=15m')).json();
        expect(intra.bars.map((b: { t: number }) => b.t)).toEqual([inSession]);

        const daily = await (await app.request(
            '/option-series?ticker=O:SPY260220C00600000&date=2026-02-20&tf=1d')).json();
        expect(daily.bars).toHaveLength(2);
    });

    it('returns an empty 200 when the contract expired before the window opens', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(ok([]));
        // 1m looks back 14 days from 2026-08-11; this contract expired in February.
        const res = await app.request('/option-series?ticker=O:SPY260220C00600000&date=2026-08-11&tf=1m');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ bars: [], expiry: '2026-02-20', truncated: false });
        expect(spy).not.toHaveBeenCalled();     // no pointless upstream call
    });

    it('reports truncation', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        vi.spyOn(global, 'fetch').mockResolvedValue(ok([], { queryCount: 50000 }));
        const body = await (await app.request(
            '/option-series?ticker=O:SPY261218C00600000&date=2026-08-11&tf=1m')).json();
        expect(body.truncated).toBe(true);
    });

    it('400s on bad input', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        for (const q of [
            '?ticker=SPY&date=2026-08-11&tf=1d',                            // not OCC
            '?ticker=O:SPY261218C00600000&date=nope&tf=1d',                 // bad date
            '?ticker=O:SPY261218C00600000&date=2026-08-11&tf=5m',           // bad tf
            '?date=2026-08-11&tf=1d',                                       // no ticker
        ]) expect((await app.request(`/option-series${q}`)).status).toBe(400);
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/option-series.test.ts`
Expected: FAIL — route not mounted.

- [ ] **Step 3: Implement the route**

```ts
// backend/src/routes/optionSeries.ts
import { Hono } from 'hono';
import { massive, isTruncated, type Bar } from '../massive.js';
import { AGG_LIMIT, TF_SPEC, aggPath, isCompareTf, windowFor } from '../lib/timeframes.js';
import { filterSession } from '../lib/session.js';
import { OCC_RE, expiryFromTicker } from '../lib/optionRefs.js';

export const optionSeries = new Hono();

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

optionSeries.get('/', async (c) => {
    const ticker = c.req.query('ticker') ?? '';
    const date = c.req.query('date') ?? '';
    const tf = c.req.query('tf') ?? '';

    if (!OCC_RE.test(ticker)) return c.json({ message: 'invalid option ticker' }, 400);
    if (!ISO_RE.test(date)) return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    if (!isCompareTf(tf)) return c.json({ message: 'invalid tf' }, 400);

    const expiry = expiryFromTicker(ticker)!;   // OCC_RE already matched
    const { from, to } = windowFor(tf, date);

    // Clipping `to` is safe: multi-day buckets start at `from` and step forward,
    // so a smaller `to` changes which buckets return, not where they start.
    const effectiveTo = to < expiry ? to : expiry;

    // A contract that expired before the window opens has nothing to return, and
    // asking upstream for an inverted range is a wasted round trip.
    if (from > effectiveTo) return c.json({ bars: [], expiry, truncated: false });

    const res = await massive<Bar>(aggPath(ticker, tf, from, effectiveTo), {
        limit: AGG_LIMIT, sort: 'desc', adjusted: 'true',
    });

    // `desc` makes scan overflow cost the OLDEST bars; setData demands ascending.
    const asc = (res.results ?? []).slice().reverse();
    const bars = TF_SPEC[tf].intraday ? filterSession(asc, tf) : asc;

    return c.json({ bars, expiry, truncated: isTruncated(res, AGG_LIMIT) });
});
```

**Note:** confirm `filterSession`'s exact signature in `backend/src/lib/session.ts` before writing this line and match it; it is called the same way by `routes/series.ts`, which is the reference.

- [ ] **Step 4: Mount it**

```ts
import { optionSeries } from './routes/optionSeries.js';
// ...
app.route('/option-series', optionSeries);
```

- [ ] **Step 5: Run the test and confirm it passes**

Run: `cd backend && npx vitest run tests/option-series.test.ts`
Expected: PASS (7 cases).

---

### Task 4: `/strikes` returns every strike

**Files:**
- Modify: `backend/src/routes/strikes.ts`
- Test: `backend/tests/strikes.test.ts` (rewrite)

**Interfaces:**
- Consumes: `SYMBOL_RE` from `../lib/optionRefs.js`.
- Produces: response shape changes from `number[]` to `{ strikes: number[]; truncated: boolean }`.

- [ ] **Step 1: Write the failing test**

```ts
// backend/tests/strikes.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import { app } from '../src/app.js';

afterEach(() => vi.restoreAllMocks());

const strikesRes = (ks: number[]) =>
    new Response(JSON.stringify({ results: ks.map((k) => ({ strike_price: k })) }), { status: 200 });

describe('GET /strikes', () => {
    it('returns every strike, deduped and ascending, with no band around spot', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(strikesRes([300, 640, 300, 1000]));
        const body = await (await app.request(
            '/strikes?symbol=SPY&date=2026-08-11&expiry=2026-09-18&type=call')).json();
        expect(body).toEqual({ strikes: [300, 640, 1000], truncated: false });
        const p = Object.fromEntries(new URL(String(spy.mock.calls[0][0])).searchParams);
        // The +/-6% clamp is gone: a band around spot excluded far strikes the
        // user explicitly asked for, and for a long expiry it excluded most of them.
        expect(p['strike_price.gte']).toBeUndefined();
        expect(p['strike_price.lte']).toBeUndefined();
        // limit 250 would return SPY's lowest 250 of 321 strikes -- the list stops
        // in the mid-500s and the ATM strike near 640 is absent, silently.
        expect(p.limit).toBe('1000');
        // Previously accepted and never forwarded, costing 2x the rows.
        expect(p.contract_type).toBe('call');
        expect(p.as_of).toBe('2026-08-11');
        expect(p.expiration_date).toBe('2026-09-18');
    });

    it('forwards put as the contract type', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(strikesRes([100]));
        await app.request('/strikes?symbol=SPY&date=2026-08-11&expiry=2026-09-18&type=put');
        const p = Object.fromEntries(new URL(String(spy.mock.calls[0][0])).searchParams);
        expect(p.contract_type).toBe('put');
    });

    it('flags truncation at the limit', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        vi.spyOn(global, 'fetch').mockResolvedValue(
            strikesRes(Array.from({ length: 1000 }, (_, i) => i + 1)));
        const body = await (await app.request(
            '/strikes?symbol=SPY&date=2026-08-11&expiry=2026-09-18&type=call')).json();
        expect(body.truncated).toBe(true);
    });

    it('400s on bad input', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        for (const q of [
            '?symbol=SPY&date=2026-08-11&type=call',                     // no expiry
            '?symbol=SPY&expiry=2026-09-18&type=call',                   // no date
            '?symbol=SPY&date=2026-08-11&expiry=2026-09-18&type=x',      // bad type
            '?symbol=bb99&date=2026-08-11&expiry=2026-09-18&type=call',  // bad symbol
        ]) expect((await app.request(`/strikes${q}`)).status).toBe(400);
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/strikes.test.ts`
Expected: FAIL — response is a bare array; `strike_price.gte` is present; `limit` is `250`; `contract_type` is absent.

- [ ] **Step 3: Rewrite the route**

```ts
// backend/src/routes/strikes.ts
import { Hono } from 'hono';
import { massive, isTruncated } from '../massive.js';
import { SYMBOL_RE } from '../lib/optionRefs.js';

export const strikes = new Hono();

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const LIMIT = 1000;

strikes.get('/', async (c) => {
    const symbol = (c.req.query('symbol') ?? 'SPY').toUpperCase();
    const date = c.req.query('date') ?? '';
    const expiry = c.req.query('expiry') ?? '';
    const type = c.req.query('type') ?? 'call';

    if (!SYMBOL_RE.test(symbol)) return c.json({ message: 'invalid symbol' }, 400);
    if (!ISO_RE.test(date)) return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    if (!ISO_RE.test(expiry)) return c.json({ message: 'expiry must be YYYY-MM-DD' }, 400);
    if (type !== 'call' && type !== 'put') return c.json({ message: 'type must be call or put' }, 400);

    const res = await massive<{ strike_price: number }>(
        '/v3/reference/options/contracts',
        {
            underlying_ticker: symbol,
            expiration_date: expiry,
            contract_type: type,
            // Load-bearing (spec V12): the same expiration returns 129 strikes at
            // as_of=2025-01-15 and 0 at as_of=2026-08-10, because an expired
            // contract is not "current". Dropping this empties every historical
            // strike list with no error.
            as_of: date,
            limit: LIMIT,
            sort: 'strike_price',
            order: 'asc',
        },
    );

    const seen = new Set<number>();
    for (const r of res.results ?? []) seen.add(r.strike_price);
    return c.json({
        strikes: [...seen].sort((a, b) => a - b),
        truncated: isTruncated(res, LIMIT) || (res.results?.length ?? 0) >= LIMIT,
    });
});
```

- [ ] **Step 4: Run the test and confirm it passes**

Run: `cd backend && npx vitest run tests/strikes.test.ts`
Expected: PASS (4 cases).

---

### Task 5: Retire `/expiry`

**Files:**
- Delete: `backend/src/routes/expiry.ts`, `backend/tests/expiry.test.ts`
- Modify: `backend/src/app.ts`, `CLAUDE.md`

**Interfaces:**
- Consumes: nothing.
- Produces: nothing. Frontend callers are removed in Task 8.

- [ ] **Step 1: Confirm the reference set before deleting**

Run:
```bash
cd /home/julien/Projects/Fin/spy-options-replay
grep -rn "expiry" backend/src/app.ts
grep -rln "fetchExpiry" frontend/src
```
Expected: `app.ts` import + `app.route`, and `frontend/src/composables/useApi.ts` + `useExplorer.ts`. If anything else appears, stop and report it — the plan assumed this set.

- [ ] **Step 2: Delete and unmount**

```bash
rm backend/src/routes/expiry.ts backend/tests/expiry.test.ts
```
Remove the `expiry` import and `app.route('/expiry', expiry)` line from `backend/src/app.ts`.

- [ ] **Step 2b: Actually share `SYMBOL_RE`**

Task 1 introduced it and its doc comment claims `/series` and `/index` were
migrated off their inlined copies. Deliver that: replace the literal
`/^[A-Z.]{1,6}$/` in `backend/src/routes/series.ts` and
`backend/src/routes/basket-route.ts` with an import from `../lib/optionRefs.js`.
Behaviour is identical — that is the point; leaving three copies in place
recreates exactly the drift the shared constant exists to prevent.

- [ ] **Step 3: Update the route list in CLAUDE.md**

In the Backend section, change the sentence listing routes so `/expiry` is replaced by the two new routes:

> Routes: `/underlying`, `/expirations`, `/strikes`, `/option`, `/option-series`, `/marketcycle`, `/quotes`, `/news`, `/series`, `/index`.

- [ ] **Step 4: Run the whole backend suite**

Run: `cd backend && npx vitest run`
Expected: PASS. `expiry.test.ts`'s cases are gone; the new suites more than replace them.

---

### Task 6: `frontend/src/lib/optionExpiry.ts`

**Files:**
- Create: `frontend/src/lib/optionExpiry.ts`, `frontend/src/lib/optionExpiry.test.ts`

**Interfaces:**
- Consumes: nothing (pure).
- Produces: `ExpiryMode`, `optionsHistoryStart()`, `daysBetween()`, `formatExpiryLabel()`, `futureExpirations()`, `defaultExpiry()`, `reconcileExpiry()`, `reconcileStrike()`.

**Read first:** spec §4.3 and §5.

- [ ] **Step 1: Write the failing test**

```ts
// frontend/src/lib/optionExpiry.test.ts
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    optionsHistoryStart, daysBetween, formatExpiryLabel,
    futureExpirations, defaultExpiry, reconcileExpiry, reconcileStrike,
} from './optionExpiry';

afterEach(() => vi.useRealTimers());

describe('optionsHistoryStart', () => {
    it('is exactly two calendar years before today', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-11T15:00:00Z'));
        expect(optionsHistoryStart()).toBe('2024-08-11');
    });
    it('handles a leap day without drifting', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2028-02-29T15:00:00Z'));
        expect(optionsHistoryStart()).toBe('2026-03-01');   // 2026-02-29 does not exist
    });
});

describe('daysBetween', () => {
    it('counts calendar days', () => {
        expect(daysBetween('2026-08-10', '2026-08-30')).toBe(20);
        expect(daysBetween('2026-08-10', '2026-08-11')).toBe(1);
        expect(daysBetween('2026-08-10', '2026-08-10')).toBe(0);
    });
    it('is unaffected by the DST boundary', () => {
        // 2026-11-01 is the US fall-back; a naive local-time diff yields 30.958…
        expect(daysBetween('2026-10-25', '2026-11-24')).toBe(30);
    });
});

describe('formatExpiryLabel', () => {
    it('renders the date and the distance from the entry date', () => {
        expect(formatExpiryLabel('2026-08-30', '2026-08-10')).toBe('August 30, 2026 - in 20 days');
    });
    it('uses the singular at one day', () => {
        expect(formatExpiryLabel('2026-08-11', '2026-08-10')).toBe('August 11, 2026 - in 1 day');
    });
});

describe('futureExpirations', () => {
    it('excludes the entry date itself, which is 0DTE by definition', () => {
        expect(futureExpirations(['2026-08-10', '2026-08-14', '2026-08-21'], '2026-08-10'))
            .toEqual(['2026-08-14', '2026-08-21']);
    });
});

describe('defaultExpiry', () => {
    const all = ['2026-08-10', '2026-08-14', '2026-08-21', '2026-09-18', '2026-12-18'];

    it("near: picks 0DTE when the symbol has one", () => {
        expect(defaultExpiry(all, '2026-08-10', 'near')).toEqual({ mode: '0dte', expiry: '2026-08-10' });
    });
    it("near: picks the nearest future expiry when it does not -- the ordinary case", () => {
        // Daily expirations are a mega-cap feature; most watchlist names land here.
        expect(defaultExpiry(all, '2026-08-11', 'near')).toEqual({ mode: 'future', expiry: '2026-08-14' });
    });
    it('far: picks the first expiry at least 30 days out', () => {
        expect(defaultExpiry(all, '2026-08-10', 'far')).toEqual({ mode: 'future', expiry: '2026-09-18' });
    });
    it('far: falls back to the LAST real expiry when nothing is 30 days out', () => {
        // Today's /expiry returns a synthetic date+30 here, and buildTicker then
        // emits a ticker for a contract that does not exist. Deliberate bug fix.
        expect(defaultExpiry(['2026-08-14', '2026-08-21'], '2026-08-10', 'far'))
            .toEqual({ mode: 'future', expiry: '2026-08-21' });
    });
    it('returns null for an empty chain', () => {
        expect(defaultExpiry([], '2026-08-10', 'near')).toBeNull();
    });
});

describe('reconcileExpiry', () => {
    const all = ['2026-08-12', '2026-08-14', '2026-08-21', '2026-09-18'];

    it('keeps a future expiry that is still listed and still ahead', () => {
        expect(reconcileExpiry({ mode: 'future', expiry: '2026-09-18' }, all, '2026-08-12', 'near'))
            .toEqual({ mode: 'future', expiry: '2026-09-18' });
    });
    it('re-resolves 0DTE to the new entry date', () => {
        expect(reconcileExpiry({ mode: '0dte', expiry: '2026-08-10' }, all, '2026-08-12', 'near'))
            .toEqual({ mode: '0dte', expiry: '2026-08-12' });
    });
    it('falls back to future when the new entry date has no 0DTE -- the hot path', () => {
        expect(reconcileExpiry({ mode: '0dte', expiry: '2026-08-12' }, all, '2026-08-13', 'near'))
            .toEqual({ mode: 'future', expiry: '2026-08-14' });
    });
    it('STAYS in future mode when the kept expiry equals the new entry date', () => {
        // The trap: routing this through defaultExpiry would return mode '0dte'
        // for any symbol with dailies, silently reclassifying the contract and
        // rewriting the persisted expiryMode preference on a chart click.
        expect(reconcileExpiry({ mode: 'future', expiry: '2026-08-14' }, all, '2026-08-14', 'near'))
            .toEqual({ mode: 'future', expiry: '2026-08-21' });
    });
    it('drops to 0DTE only when no future expiry remains', () => {
        expect(reconcileExpiry({ mode: 'future', expiry: '2026-09-18' }, ['2026-08-14'], '2026-08-14', 'near'))
            .toEqual({ mode: '0dte', expiry: '2026-08-14' });
    });
    it('uses defaultExpiry for a cold chain', () => {
        expect(reconcileExpiry({ mode: 'future', expiry: null }, all, '2026-08-12', 'far'))
            .toEqual({ mode: 'future', expiry: '2026-09-18' });
    });
    it('returns null for an empty chain', () => {
        expect(reconcileExpiry({ mode: 'future', expiry: '2026-09-18' }, [], '2026-08-12', 'near')).toBeNull();
    });
});

describe('reconcileStrike', () => {
    it('keeps an exact match', () => expect(reconcileStrike(95, [90, 95, 100])).toBe(95));
    it('clears rather than substituting a neighbour', () =>
        expect(reconcileStrike(93, [90, 95, 100])).toBeNull());
    it('clears when nothing was selected', () =>
        expect(reconcileStrike(null, [90, 95])).toBeNull());
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd frontend && npx vitest run src/lib/optionExpiry.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// frontend/src/lib/optionExpiry.ts

export type ExpiryMode = '0dte' | 'future';

const ET_DATE_FULL = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

const LONG_DATE = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric',
});

/** Noon UTC pins day arithmetic clear of DST and midnight edges, as time.ts does. */
function noonUtc(dateStr: string): number {
    const [y, m, d] = dateStr.split('-').map(Number);
    return Date.UTC(y, m - 1, d, 12, 0, 0);
}

function toISO(ms: number): string {
    const dt = new Date(ms);
    return [
        dt.getUTCFullYear(),
        String(dt.getUTCMonth() + 1).padStart(2, '0'),
        String(dt.getUTCDate()).padStart(2, '0'),
    ].join('-');
}

/**
 * Earliest date whose option AGGREGATES are authorized: today minus two calendar
 * years. Measured 2026-08-11 — 2024-08-10 returns 403, 2024-08-11 returns 200.
 *
 * Computed, never derived from a response: the wall moves daily, and a request
 * behind it 403s rather than reporting where the wall is. The reference chain
 * happily lists expirations ~5 years back, which is exactly why this gate has to
 * run BEFORE any request rather than being inferred from a failure.
 */
export function optionsHistoryStart(): string {
    const [y, m, d] = ET_DATE_FULL.format(new Date()).split('-').map(Number);
    return toISO(Date.UTC(y - 2, m - 1, d, 12, 0, 0));
}

/** Calendar days from `from` to `to`. Negative when `to` precedes `from`. */
export function daysBetween(from: string, to: string): number {
    return Math.round((noonUtc(to) - noonUtc(from)) / 86_400_000);
}

/** "August 30, 2026 - in 20 days". Distance is from the ENTRY date, not today. */
export function formatExpiryLabel(expiry: string, from: string): string {
    const n = daysBetween(from, expiry);
    return `${LONG_DATE.format(noonUtc(expiry))} - in ${n} ${n === 1 ? 'day' : 'days'}`;
}

/** Expirations strictly after the entry date; the entry date itself is 0DTE. */
export function futureExpirations(all: string[], entryDate: string): string[] {
    return all.filter((e) => e > entryDate);
}

export function defaultExpiry(
    all: string[], entryDate: string, prefer: 'near' | 'far',
): { mode: ExpiryMode; expiry: string } | null {
    const usable = all.filter((e) => e >= entryDate).sort();
    if (!usable.length) return null;

    if (prefer === 'near') {
        const first = usable[0];
        return { mode: first === entryDate ? '0dte' : 'future', expiry: first };
    }

    // 'far' — a longer-dated contract, matching the replay tab's daily intent.
    const cutoff = toISO(noonUtc(entryDate) + 30 * 86_400_000);
    const far = usable.find((e) => e >= cutoff);
    // Falling back to the LAST real expiration is deliberate. The retired /expiry
    // returned a synthetic entryDate+30 here, which is usually not a listed
    // expiration at all, and buildTicker then produced a ticker for a contract
    // that does not exist. Do not "restore" that behaviour.
    const expiry = far ?? usable[usable.length - 1];
    return { mode: expiry === entryDate ? '0dte' : 'future', expiry };
}

/**
 * Apply the re-click compatibility rules (spec §5) to the expiration.
 *
 * A stale FUTURE selection resolves within futureExpirations, keeping the mode.
 * Sending it to defaultExpiry instead would return '0dte' for any symbol with
 * dailies — silently reclassifying the contract, contradicting "mode is kept as
 * an intent", and rewriting the persisted expiryMode preference on a chart click.
 */
export function reconcileExpiry(
    prev: { mode: ExpiryMode; expiry: string | null },
    all: string[], entryDate: string, prefer: 'near' | 'far',
): { mode: ExpiryMode; expiry: string } | null {
    if (!all.length) return null;

    // Cold chain: no prior intent to honour.
    if (prev.expiry === null) return defaultExpiry(all, entryDate, prefer);

    if (prev.mode === '0dte') {
        if (all.includes(entryDate)) return { mode: '0dte', expiry: entryDate };
        const future = futureExpirations(all, entryDate);
        // The common case: only mega-caps list daily expirations.
        return future.length
            ? { mode: 'future', expiry: future[0] }
            : defaultExpiry(all, entryDate, prefer);
    }

    if (all.includes(prev.expiry) && prev.expiry > entryDate) {
        return { mode: 'future', expiry: prev.expiry };
    }

    const future = futureExpirations(all, entryDate);
    if (future.length) {
        const cutoff = toISO(noonUtc(entryDate) + 30 * 86_400_000);
        const pick = prefer === 'far' ? (future.find((e) => e >= cutoff) ?? future[future.length - 1]) : future[0];
        return { mode: 'future', expiry: pick };
    }
    // Nothing ahead: 0DTE is the only remaining contract class.
    return defaultExpiry(all, entryDate, prefer);
}

/** Keep an exact strike or clear it. Never substitute a neighbour (spec §5). */
export function reconcileStrike(prevStrike: number | null, strikes: number[]): number | null {
    return prevStrike !== null && strikes.includes(prevStrike) ? prevStrike : null;
}
```

- [ ] **Step 4: Run the test and confirm it passes**

Run: `cd frontend && npx vitest run src/lib/optionExpiry.test.ts`
Expected: PASS (all cases).

---

### Task 7: Rename `EntryPoint.spy` → `EntryPoint.price`

**Files:**
- Modify: `frontend/src/composables/useExplorer.ts`, `frontend/src/components/EntryPanel.vue`, `frontend/src/components/ChartStack.vue`, `frontend/src/components/TradesTable.vue`, `frontend/src/components/ReplayTab.vue`

**Interfaces:**
- Consumes: nothing.
- Produces: `EntryPoint = { idx: number; tsSec: number; price: number }`; `TradeRecord.entryPrice` replaces `entrySpy`; `TradeRecord.exitPrice` replaces `exitSpy`.

This is mechanical and lands before the composable work so later tasks use the new names. It is the same "SPY is never replaced by the actual selected symbol" complaint that motivated this feature.

- [ ] **Step 1: Find every reference**

```bash
cd /home/julien/Projects/Fin/spy-options-replay/frontend
grep -rn "\.spy\b\|entrySpy\|exitSpy\|currentSpyPrice\|displaySpyPrice" src/ | grep -v "spySeries\|entrySpyLn"
```

- [ ] **Step 2: Rename the type fields**

In `useExplorer.ts`: `EntryPoint.spy` → `price`; `TradeRecord.entrySpy` → `entryPrice`, `exitSpy` → `exitPrice`. Update every construction and read site in that file (`selectEntry`, `beginReplayTrade`, `loadStrikes`, `confirmReplayTrade`, `closeReplayTrade`).

In `EntryPanel.vue`: prop `currentSpyPrice` → `currentPrice`; local `displaySpyPrice` → `displayPrice`; `props.entry.spy` → `props.entry.price`.

In `ChartStack.vue`: `props.entry.spy` → `props.entry.price`; `selectedTrade.entrySpy`/`exitSpy` → `entryPrice`/`exitPrice`. **Leave the chart-internal identifiers `spySeries` and `entrySpyLn` alone** — renaming those is out of scope and would balloon the diff.

In `TradesTable.vue`: `entrySpy`/`exitSpy` column reads → `entryPrice`/`exitPrice`.

In `ReplayTab.vue`: the `:current-spy-price` binding → `:current-price`.

- [ ] **Step 3: Typecheck and test**

Run:
```bash
cd frontend && ./node_modules/.bin/vue-tsc -b --force && npx vitest run
find src -name '*.js' -delete && rm -f vite.config.js vite.config.d.ts
```
Expected: typecheck exit 0; all 86 frontend tests still pass. No behaviour changed.

---

### Task 8: `useApi` — new fetchers, retire `fetchExpiry`

**Files:**
- Modify: `frontend/src/composables/useApi.ts`

**Interfaces:**
- Consumes: `CompareTf` from `../lib/timeframes`.
- Produces: `fetchExpirations()`, `fetchOptionSeries()`, changed `fetchStrikes()`; `fetchExpiry` removed.

- [ ] **Step 1: Apply the changes**

Delete `fetchExpiry` entirely. Change `fetchStrikes` and add the two new fetchers:

```ts
export type ExpirationsResponse = { expirations: string[]; truncated: boolean };
export type StrikesResponse = { strikes: number[]; truncated: boolean };
export type OptionSeriesResponse = { bars: Bar[]; expiry: string; truncated: boolean };

export function fetchExpirations(
    symbol: string, date: string, near: number, signal?: AbortSignal,
): Promise<ExpirationsResponse> {
    return get<ExpirationsResponse>(
        `/expirations?symbol=${encodeURIComponent(symbol)}&date=${date}&near=${near}`, signal);
}

export function fetchStrikes(
    symbol: string, date: string, expiry: string, type: 'call' | 'put', signal?: AbortSignal,
): Promise<StrikesResponse> {
    // `near` is gone: the route no longer bands around spot, and ATM is computed
    // on this side from the entry price.
    return get<StrikesResponse>(
        `/strikes?symbol=${encodeURIComponent(symbol)}&date=${date}&expiry=${expiry}&type=${type}`, signal);
}

export function fetchOptionSeries(
    ticker: string, date: string, tf: CompareTf, signal?: AbortSignal,
): Promise<OptionSeriesResponse> {
    return get<OptionSeriesResponse>(
        `/option-series?ticker=${encodeURIComponent(ticker)}&date=${date}&tf=${tf}`, signal);
}
```

Also widen `fetchOption` to accept an `AbortSignal` and pass it through, so the replay tab's bar fetch can be aborted like every other:

```ts
export function fetchOption(
    ticker: string, fromDate: string, timeframe: 'minute' | 'daily', signal?: AbortSignal,
): Promise<OptionResponse> {
    return get<OptionResponse>(
        `/option?ticker=${encodeURIComponent(ticker)}&from_date=${fromDate}&timeframe=${timeframe}`, signal);
}
```

- [ ] **Step 2: Typecheck**

Run: `cd frontend && ./node_modules/.bin/vue-tsc -b --force`
Expected: FAIL, in `useExplorer.ts` only — it still imports `fetchExpiry` and calls `fetchStrikes` with the old signature. Task 9 fixes it. Do not patch `useExplorer` here.

---

### Task 9: `useOptionChain`

**Files:**
- Create: `frontend/src/composables/useOptionChain.ts`, `frontend/src/composables/useOptionChain.test.ts`

**Interfaces:**
- Consumes: `fetchExpirations`, `fetchStrikes`, `type Bar` from `./useApi`; `buildTicker` from `../lib/ticker`; everything from `../lib/optionExpiry`.
- Produces: `useOptionChain(deps: OptionChainDeps)` returning the state and actions in spec §4.2, **and the `EntryPoint` interface itself**.

**`EntryPoint` moves here.** It currently lives in `useExplorer.ts`, but `useExplorer` will import `useOptionChain`, so leaving it there makes the pair circular. A type-only import would erase at build time and work by accident; moving the interface to the module that actually owns the concept removes the cycle instead of hiding it. `useExplorer.ts` re-exports it (`export type { EntryPoint } from './useOptionChain';`) so the existing imports in `EntryPanel.vue` and `ChartStack.vue` keep resolving unchanged.

**Read first:** spec §4.2 and §5 in full. The guard discipline paragraph is not optional.

- [ ] **Step 1: Write the failing test**

```ts
// frontend/src/composables/useOptionChain.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useOptionChain, type EntryPoint } from './useOptionChain';
import * as api from './useApi';

const entryAt = (date: string, price = 100): EntryPoint => ({
    idx: 0, tsSec: Math.floor(Date.parse(`${date}T18:00:00Z`) / 1000), price,
});

const CHAIN = ['2026-08-12', '2026-08-14', '2026-08-21', '2026-09-18'];

function deps(over: Partial<Parameters<typeof useOptionChain>[0]> = {}) {
    return {
        symbol: () => 'SPY',
        prefer: () => 'near' as const,
        historyStart: () => '2024-08-11',
        initial: () => ({ ctype: 'call' as const, expiryMode: 'future' as const }),
        fetchBars: vi.fn(async () => ({
            bars: [{ t: Date.parse('2026-08-12T18:00:00Z'), o: 2, h: 3, l: 1, c: 2.5, v: 9 }] as Bar[],
            expiry: '2026-08-14', truncated: false,
        })),
        ...over,
    };
}
type Bar = api.Bar;

beforeEach(() => {
    vi.spyOn(api, 'fetchExpirations').mockResolvedValue({ expirations: CHAIN, truncated: false });
    vi.spyOn(api, 'fetchStrikes').mockResolvedValue({ strikes: [90, 95, 100, 105], truncated: false });
});
afterEach(() => vi.restoreAllMocks());

describe('useOptionChain', () => {
    it('loads a cold chain and resolves a default expiry', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        expect(c.expirations.value).toEqual(CHAIN);
        expect(c.expiry.value).toBe('2026-08-12');
        expect(c.expiryMode.value).toBe('0dte');
    });

    it('keeps a compatible expiry and strike across a re-click', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        c.setExpiryMode('future');
        await c.selectExpiry('2026-09-18');
        await c.selectStrike(95);
        expect(c.ticker.value).toBe('O:SPY260918C00095000');

        await c.setEntry(entryAt('2026-08-14'));
        expect(c.expiry.value).toBe('2026-09-18');     // still listed, still ahead
        expect(c.strike.value).toBe(95);               // still available
    });

    it('resets an expiry the new entry has moved past', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        c.setExpiryMode('future');
        await c.selectExpiry('2026-08-14');
        await c.setEntry(entryAt('2026-08-21'));
        expect(c.expiry.value).toBe('2026-09-18');     // 08-14 is in the past now
        expect(c.expiryMode.value).toBe('future');     // NOT silently flipped to 0DTE
    });

    it('clears a strike the new expiration does not list', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        await c.selectStrike(95);
        vi.mocked(api.fetchStrikes).mockResolvedValue({ strikes: [200, 205], truncated: false });
        await c.setEntry(entryAt('2026-08-14'));
        expect(c.strike.value).toBeNull();
    });

    it('issues ZERO requests for an entry before the history wall', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2023-05-05'));
        expect(c.beforeHistoryStart.value).toBe(true);
        expect(api.fetchExpirations).not.toHaveBeenCalled();
        expect(api.fetchStrikes).not.toHaveBeenCalled();
    });

    it('clears the wall notice when a later entry is picked', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2023-05-05'));
        await c.setEntry(entryAt('2026-08-12'));
        // Latching this leaves the notice covering a live chain.
        expect(c.beforeHistoryStart.value).toBe(false);
        expect(c.expiry.value).toBe('2026-08-12');
    });

    it('does NOT refetch strikes on a type flip', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        await c.selectStrike(95);
        const before = vi.mocked(api.fetchStrikes).mock.calls.length;
        await c.setType('put');
        // Call and put strike sets are identical, so the refetch is provably dead work.
        expect(vi.mocked(api.fetchStrikes).mock.calls.length).toBe(before);
        expect(c.strike.value).toBe(95);
        expect(c.ticker.value).toBe('O:SPY260812P00095000');
    });

    it('applies autoStrike when nothing survives, and only then', async () => {
        const autoStrike = vi.fn(() => 105);
        const c = useOptionChain(deps({ autoStrike }));
        await c.setEntry(entryAt('2026-08-12'));
        expect(c.strike.value).toBe(105);
        expect(autoStrike).toHaveBeenCalledOnce();

        await c.setEntry(entryAt('2026-08-14'));
        // 105 is still listed, so it is kept and autoStrike is not consulted again.
        expect(autoStrike).toHaveBeenCalledOnce();
        expect(c.strike.value).toBe(105);
    });

    it('never writes an abort into chainError', async () => {
        const c = useOptionChain(deps());
        vi.mocked(api.fetchExpirations).mockRejectedValueOnce(
            new DOMException('The operation was aborted.', 'AbortError'));
        await c.setEntry(entryAt('2026-08-12'));
        expect(c.chainError.value).toBeNull();
    });

    it('reports an empty chain instead of building a NaN ticker', async () => {
        const c = useOptionChain(deps());
        vi.mocked(api.fetchExpirations).mockResolvedValue({ expirations: [], truncated: false });
        await c.setEntry(entryAt('2026-08-12'));
        expect(c.expiry.value).toBeNull();
        expect(c.ticker.value).toBeNull();
        expect(c.chainError.value).toMatch(/no listed options/i);
    });

    it('seeds ctype and expiryMode from the tab\'s persisted preferences', async () => {
        // Hardcoding 'call' here reopens a tab saved as PUT showing CALL.
        const c = useOptionChain(deps({
            initial: () => ({ ctype: 'put' as const, expiryMode: 'future' as const }),
        }));
        expect(c.ctype.value).toBe('put');
        await c.setEntry(entryAt('2026-08-12'));
        await c.selectStrike(95);
        expect(c.ticker.value).toBe('O:SPY260812P00095000');
    });

    it('discards bars belonging to a chain that has been superseded', async () => {
        // The race: setEntry supersedes an in-flight bar fetch, then resolves to a
        // strike that does not survive -- so it calls no loadBars and never bumps
        // barsSeq. Guarding on barsSeq alone lets the OLD response land, leaving
        // ticker/strike null but entryOptPrice populated. StatsPanel mounts on
        // entryOptPrice and would price the old contract against the new entry.
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const fetchBars = vi.fn(async () => {
            await gate;
            return { bars: [{ t: 1, o: 7, h: 7, l: 7, c: 7, v: 1 }] as Bar[], expiry: '2026-08-12', truncated: false };
        });
        const c = useOptionChain(deps({ fetchBars }));
        await c.setEntry(entryAt('2026-08-12'));
        const pending = c.selectStrike(95);

        vi.mocked(api.fetchStrikes).mockResolvedValue({ strikes: [500, 505], truncated: false });
        await c.setEntry(entryAt('2026-08-14'));
        release();
        await pending;

        expect(c.strike.value).toBeNull();
        expect(c.ticker.value).toBeNull();
        expect(c.entryOptPrice.value).toBeNull();
        expect(c.optBars.value).toEqual([]);
    });

    it('lands no data underneath the pre-wall notice', async () => {
        // setEntry's gated() early return happens BEFORE chainAbort is replaced,
        // so without cancelBars() an in-flight fetch repopulates optBars on the
        // one path the spec promises issues nothing at all.
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const fetchBars = vi.fn(async () => {
            await gate;
            return { bars: [{ t: 1, o: 7, h: 7, l: 7, c: 7, v: 1 }] as Bar[], expiry: '2026-08-12', truncated: false };
        });
        const c = useOptionChain(deps({ fetchBars }));
        await c.setEntry(entryAt('2026-08-12'));
        const pending = c.selectStrike(95);

        await c.setEntry(entryAt('2023-05-05'));      // before the wall
        release();
        await pending;

        expect(c.beforeHistoryStart.value).toBe(true);
        expect(c.entryOptPrice.value).toBeNull();
        expect(c.optBars.value).toEqual([]);
    });

    it('keeps the expiration list when only the strike fetch fails', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        vi.mocked(api.fetchStrikes).mockRejectedValueOnce(new Error('upstream 500'));
        await c.selectExpiry('2026-09-18');
        expect(c.chainError.value).toMatch(/upstream 500/);
        expect(c.expirations.value).toEqual(CHAIN);   // still readable
    });

    it('keeps two instances isolated', async () => {
        // The trap this guards: module-scope counters let tab B invalidate tab A's
        // in-flight response, and because the finally that clears loading sits
        // behind the same check, tab A strands on a permanent spinner.
        const a = useOptionChain(deps());
        const b = useOptionChain(deps());
        await Promise.all([a.setEntry(entryAt('2026-08-12')), b.setEntry(entryAt('2026-08-14'))]);
        expect(a.loadingChain.value).toBe(false);
        expect(b.loadingChain.value).toBe(false);
        expect(a.expiry.value).toBe('2026-08-12');
        expect(b.expiry.value).toBe('2026-08-14');
    });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd frontend && npx vitest run src/composables/useOptionChain.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// frontend/src/composables/useOptionChain.ts
import { computed, ref } from 'vue';
import { fetchExpirations, fetchStrikes, type Bar } from './useApi';
import { buildTicker } from '../lib/ticker';
import { etFormat } from '../lib/time';
import {
    reconcileExpiry, reconcileStrike, type ExpiryMode,
} from '../lib/optionExpiry';
import type { ContractType } from './useSettings';

/** Owned here, not in useExplorer, so the two modules do not import each other. */
export interface EntryPoint {
    /** Bar index in the owning tab's price series. */ idx: number;
    /** Unix seconds. */                               tsSec: number;
    /** Underlying price at entry, used for strike discovery. */ price: number;
}

export interface OptionChainDeps {
    symbol: () => string;
    prefer: () => 'near' | 'far';
    /** Earliest entry date whose bars are authorized. Deliberately NOT nullable. */
    historyStart: () => string;
    /**
     * Persisted preferences, read ONCE when the chain is constructed. Without
     * this the chain hardcodes `call`/`future` and a tab saved with `ctype: 'put'`
     * silently reopens on CALL — a regression against shipped behaviour that
     * `useExplorer.test.ts` does not cover.
     */
    initial: () => { ctype: ContractType; expiryMode: ExpiryMode };
    /** Replay supplies defaultReplayStrike; the Watchlist tab supplies nothing. */
    autoStrike?: (type: ContractType, near: number, strikes: number[]) => number | null;
    fetchBars: (ticker: string, entry: EntryPoint, signal?: AbortSignal)
        => Promise<{ bars: Bar[]; expiry: string; truncated: boolean }>;
}

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * All option-selection state for ONE tab. Consumed by useExplorer (replay) and
 * useCompare (watchlist) so the two tabs cannot drift apart.
 *
 * The sequence counters live INSIDE this factory, never at module scope. At
 * module scope a fetch in tab B invalidates tab A's in-flight response, and
 * because the `finally` that clears `loading` sits behind the same check, tab A
 * strands on a permanent spinner with no error and no recovery path. Two
 * watchlist tabs and a replay tab are all live at once under `v-show`.
 */
export function useOptionChain(deps: OptionChainDeps) {
    let chainSeq = 0;
    let barsSeq = 0;
    let chainAbort: AbortController | null = null;
    let barsAbort: AbortController | null = null;

    const seed = deps.initial();
    const entry = ref<EntryPoint | null>(null);
    const ctype = ref<ContractType>(seed.ctype);
    const expiryMode = ref<ExpiryMode>(seed.expiryMode);
    const expirations = ref<string[]>([]);
    const expiry = ref<string | null>(null);
    const strikes = ref<number[]>([]);
    const strike = ref<number | null>(null);
    const ticker = ref<string | null>(null);
    const optBars = ref<Bar[]>([]);
    const entryOptPrice = ref<number | null>(null);

    const expirationsTruncated = ref(false);
    const strikesTruncated = ref(false);
    const barsTruncated = ref(false);
    const beforeHistoryStart = ref(false);
    const loadingChain = ref(false);
    const loadingBars = ref(false);
    const chainError = ref<string | null>(null);

    const nContracts = computed(() => {
        if (entryOptPrice.value === null) return 0;
        const cost = entryOptPrice.value * 100;
        // Always at least one contract; the deficit surfaces on the panel's
        // "Over budget" row rather than zeroing out the stats.
        return cost > 0 ? Math.max(1, Math.floor(1000 / cost)) : 0;
    });
    const capital = computed(() =>
        entryOptPrice.value === null ? 0 : nContracts.value * entryOptPrice.value * 100);

    const entryDate = () => (entry.value ? etFormat(entry.value.tsSec, 'daily') : null);

    function clearContract() {
        strike.value = null;
        ticker.value = null;
        optBars.value = [];
        entryOptPrice.value = null;
        barsTruncated.value = false;
    }

    function clearAll() {
        expirations.value = [];
        expiry.value = null;
        strikes.value = [];
        expirationsTruncated.value = false;
        strikesTruncated.value = false;
        clearContract();
    }

    /** True when the pinned entry has fallen behind the (daily-moving) wall. */
    function gated(): boolean {
        const d = entryDate();
        if (d === null) return true;
        if (d < deps.historyStart()) {
            beforeHistoryStart.value = true;
            return true;
        }
        return false;
    }

    async function loadStrikesFor(exp: string, seq: number, signal: AbortSignal): Promise<boolean> {
        const res = await fetchStrikes(deps.symbol(), entryDate()!, exp, ctype.value, signal);
        if (seq !== chainSeq) return false;
        strikes.value = res.strikes;
        strikesTruncated.value = res.truncated;

        let next = reconcileStrike(strike.value, res.strikes);
        if (next === null && deps.autoStrike && res.strikes.length && entry.value) {
            next = deps.autoStrike(ctype.value, entry.value.price, res.strikes);
        }
        if (next === null) { clearContract(); return false; }
        strike.value = next;
        return true;
    }

    /** Invalidate any in-flight bar fetch. Called wherever the CHAIN is
     *  superseded, not only where another bar fetch starts — see loadBars. */
    function cancelBars() {
        barsSeq++;
        barsAbort?.abort();
        barsAbort = null;
    }

    async function loadBars() {
        if (!ticker.value || !entry.value) return;
        if (gated()) return;                 // re-checked: the wall moves at midnight
        // Captured so a superseded CHAIN discards these bars. Guarding on barsSeq
        // alone is not enough: setEntry can supersede this fetch and then resolve
        // to a strike that does not survive, which calls no loadBars at all and
        // leaves barsSeq untouched. This response would then write optBars and
        // entryOptPrice for the PREVIOUS contract, with ticker/strike already
        // null — StatsPanel mounts on entryOptPrice and prices the old contract
        // against the new entry, and the same path repopulates data underneath
        // the pre-wall notice that promises no request was made.
        const myChain = chainSeq;
        const seq = ++barsSeq;
        barsAbort?.abort();
        barsAbort = new AbortController();
        loadingBars.value = true;
        try {
            const res = await deps.fetchBars(ticker.value, entry.value, barsAbort.signal);
            if (seq !== barsSeq || myChain !== chainSeq) return;
            optBars.value = res.bars;
            barsTruncated.value = res.truncated;
            if (!res.bars.length) {
                entryOptPrice.value = null;
                chainError.value = 'No option data for this contract.';
                return;
            }
            const entryMs = entry.value.tsSec * 1000;
            const bar = res.bars.find((b) => b.t >= entryMs) ?? res.bars[0];
            entryOptPrice.value = bar.o;
        } catch (e) {
            if (seq !== barsSeq || myChain !== chainSeq || isAbort(e)) return;
            chainError.value = msg(e);
            optBars.value = [];
            entryOptPrice.value = null;
        } finally {
            if (seq === barsSeq) loadingBars.value = false;
        }
    }

    function applyTicker(): void {
        ticker.value = expiry.value !== null && strike.value !== null
            ? buildTicker(deps.symbol(), strike.value, ctype.value, expiry.value)
            : null;
    }

    async function setEntry(next: EntryPoint, forceType?: ContractType) {
        // Cleared FIRST, before any branch: latching either leaves stale UI over
        // live state.
        chainError.value = null;
        beforeHistoryStart.value = false;
        entry.value = next;
        if (forceType) ctype.value = forceType;

        const seq = ++chainSeq;
        chainAbort?.abort();
        cancelBars();          // MUST precede the gated() early return

        if (gated()) { clearAll(); return; }

        chainAbort = new AbortController();
        const signal = chainAbort.signal;
        loadingChain.value = true;
        try {
            const date = entryDate()!;
            const res = await fetchExpirations(deps.symbol(), date, next.price, signal);
            if (seq !== chainSeq) return;
            expirations.value = res.expirations;
            expirationsTruncated.value = res.truncated;

            if (!res.expirations.length) {
                expiry.value = null;
                strikes.value = [];
                clearContract();
                chainError.value = `No listed options for ${deps.symbol()} on ${date}.`;
                return;
            }

            const resolved = reconcileExpiry(
                { mode: expiryMode.value, expiry: expiry.value },
                res.expirations, date, deps.prefer(),
            );
            if (!resolved) { clearAll(); return; }
            expiryMode.value = resolved.mode;
            expiry.value = resolved.expiry;

            const haveStrike = await loadStrikesFor(resolved.expiry, seq, signal);
            if (seq !== chainSeq) return;
            applyTicker();
            if (haveStrike) await loadBars();
        } catch (e) {
            if (seq !== chainSeq || isAbort(e)) return;
            chainError.value = msg(e);
            // NOT clearAll(): a transient /strikes failure must not blank the
            // expiration list the user is reading. Today's loadStrikes catch
            // only empties `strikes`, and that restraint is worth keeping.
            strikes.value = [];
            clearContract();
        } finally {
            if (seq === chainSeq) loadingChain.value = false;
        }
    }

    /** Type flip: rebuild the ticker and refetch bars. Strike sets are
     *  type-invariant, so refetching /strikes here is provably dead work. */
    async function setType(t: ContractType) {
        if (ctype.value === t) return;
        ctype.value = t;
        applyTicker();
        if (ticker.value) await loadBars();
    }

    function setExpiryMode(m: ExpiryMode) { expiryMode.value = m; }

    async function selectExpiry(d: string) {
        if (!entry.value || gated()) return;
        const seq = ++chainSeq;
        chainAbort?.abort();
        cancelBars();
        chainAbort = new AbortController();
        loadingChain.value = true;
        chainError.value = null;
        try {
            expiry.value = d;
            expiryMode.value = d === entryDate() ? '0dte' : 'future';
            // Strike sets differ ACROSS expirations, so this refetch is required
            // even though a type flip's is not.
            const haveStrike = await loadStrikesFor(d, seq, chainAbort.signal);
            if (seq !== chainSeq) return;
            applyTicker();
            if (haveStrike) await loadBars();
        } catch (e) {
            if (seq !== chainSeq || isAbort(e)) return;
            chainError.value = msg(e);
        } finally {
            if (seq === chainSeq) loadingChain.value = false;
        }
    }

    async function selectStrike(k: number) {
        if (!entry.value || expiry.value === null || gated()) return;
        strike.value = k;
        applyTicker();
        await loadBars();
    }

    function reset() {
        chainSeq++;
        chainAbort?.abort();
        chainAbort = null;
        cancelBars();
        entry.value = null;
        beforeHistoryStart.value = false;
        chainError.value = null;
        loadingChain.value = false;
        loadingBars.value = false;
        clearAll();
    }

    function dispose() {
        chainAbort?.abort();
        barsAbort?.abort();
    }

    return {
        entry, ctype, expiryMode, expirations, expiry, strikes, strike, ticker,
        optBars, entryOptPrice, nContracts, capital,
        expirationsTruncated, strikesTruncated, barsTruncated,
        beforeHistoryStart, loadingChain, loadingBars, chainError,
        setEntry, setType, setExpiryMode, selectExpiry, selectStrike, reset, dispose,
    };
}
```

- [ ] **Step 4: Run the test and confirm it passes**

Run: `cd frontend && npx vitest run src/composables/useOptionChain.test.ts`
Expected: PASS (12 cases).

---

### Task 10: `useExplorer` delegates to the chain

**Files:**
- Modify: `frontend/src/composables/useExplorer.ts`, `frontend/src/components/ReplayTab.vue`, `frontend/src/composables/useSettings.ts`

**Interfaces:**
- Consumes: `useOptionChain`, `optionsHistoryStart`, `type ExpiryMode`.
- Produces: `useExplorer` keeps its existing public surface, re-exporting the chain's refs so `ReplayTab.vue` template bindings keep working.

**This is the highest-risk task in the plan.** The regression gate is that `useExplorer.test.ts` and every other existing frontend test pass with **no edits to their bodies**.

- [ ] **Step 1: Add `expiryMode` to settings as OPTIONAL**

In `useSettings.ts`:

```ts
import { type ExpiryMode } from '../lib/optionExpiry';

export interface Settings {
    // ...existing fields unchanged...
    /** Optional so useExplorer.test.ts's Settings literal still typechecks —
     *  and so mergeDefaults tolerates a tab persisted before this field existed. */
    expiryMode?: ExpiryMode;
}
```

Add `expiryMode: 'future'` to `DEFAULTS`, and `ctype: 'call'`, `expiryMode: 'future'`, `showOption: false` to `WATCHLIST_DEFAULTS` with the corresponding `WatchlistTabState` fields (`ctype: ContractType; expiryMode?: ExpiryMode; showOption: boolean`). Keep `WATCHLIST_DEFAULTS` flat.

- [ ] **Step 2: Wire the chain into `useExplorer`**

Delete from `useExplorer.ts`: the `expiry`/`strikes`/`strike`/`ticker`/`optBars`/`entryOptPrice`/`hoverPrice`-adjacent option refs it now delegates, `strikesSeq`, `optionSeq`, `loadStrikes`, `selectStrike`, `loadOption`, `resetEntryDownstream`, `nContracts`, `capital`. Keep `underlyingSeq`, `tradeSeq`, all replay/trade logic, and `hoverPrice`.

Construct the chain near the top of the factory:

```ts
const chain = useOptionChain({
    symbol: () => settings().symbol,
    prefer: () => (settings().timeframe === 'daily' ? 'far' : 'near'),
    // The replay tab is NOT exempt: TopBar's date input has :max but no :min and
    // navigate(-1) is unbounded, so minute mode reaches arbitrarily far back
    // while /underlying serves five years.
    historyStart: optionsHistoryStart,
    // Restores what useExplorer.ts:60 restores today. Hardcoding 'call' would
    // reopen a tab saved as PUT showing CALL.
    initial: () => ({ ctype: settings().ctype, expiryMode: settings().expiryMode ?? 'future' }),
    // Only fires in replay mode: outside it, spec section 5 forbids substituting
    // a strike the user did not pick.
    autoStrike: (type, near, ks) =>
        settings().replay.enabled ? defaultReplayStrike(type, near, ks) : null,
    fetchBars: async (ticker, entryPoint, signal) => {
        const res = await fetchOption(
            ticker, etFormat(entryPoint.tsSec, 'daily'), settings().timeframe, signal);
        return { bars: res.bars, expiry: res.expiry, truncated: false };
    },
});

// TopBar renders the banner from errorMsg and clears it by assigning null, so
// errorMsg must stay a writable ref -- mirroring is what keeps ReplayTab.vue's
// existing @clear-error binding working untouched. Without this bridge a failing
// /expirations or /strikes produces no banner and no panel message, and
// EntryPanel sits on "loading strikes..." forever.
watch(chain.chainError, (v) => { if (v) errorMsg.value = v; });

// resetEntryDownstream() ended with `hoverPrice.value = null`, and loadOption()
// nulled it on every successful load. Both are gone, so without this a stale
// hovered price carries onto the NEXT contract: StatsPanel reads
// `hoverPrice ?? lastClose`, labels it "Value at hover" with the cursor nowhere
// near the chart, and every number in the panel is wrong until the user moves
// the mouse over the pane.
watch(chain.ticker, () => { hoverPrice.value = null; });

/** chain.reset() plus the state that stayed behind in useExplorer. */
function resetChain() {
    chain.reset();
    hoverPrice.value = null;
}
```

Use `resetChain()` — not bare `chain.reset()` — at all three reset sites.

Rewrite the call sites:
- `selectEntry(barIdx)` → build the `EntryPoint` as today (`price: bar.o` — "Open of the entry bar, what you'd realistically pay"), then `void chain.setEntry(point)`.
- `beginReplayTrade(t)` → `void chain.setEntry(point, t)` with `price: bar.c` (matching today). The second argument is why it exists; calling `setType` then `setEntry` would fire a chain load against the old entry and double the upstream calls.
- `setType(t)` → `void chain.setType(t)`.
- `clearEntry()` / the `replay.enabled` watcher / `closeReplayTrade` → `resetChain()`.
- `confirmReplayTrade` reads `chain.expiry.value`, `chain.strike.value`, `chain.ticker.value`, `chain.entryOptPrice.value`, `chain.nContracts.value`, `chain.capital.value`.
- Add `onScopeDispose(chain.dispose)` alongside the existing `onScopeDispose(clearTimer)`.
- Keep `clearEntry()`'s `if (activeTradeId.value !== null) return;` guard **outside** the `resetChain()` call. It is not currently reachable — `App.vue`'s Escape handler is already gated on `activeTradeId`, and `closeReplayTrade`/`clearTrades` null it first — but dropping it silently arms a future unguarded caller to wipe an open position's contract.
- `ReplayTab.vue:43`'s `explorer.entry.value = null` in `setTimeframe` becomes `explorer.clearEntry()`; writing the ref directly is harmless today only because `loadUnderlying()` follows with a reset.

Re-export by spreading, so nothing can be forgotten:

```ts
return {
    ...chain,            // 17 members incl. loadingChain, loadingBars, chainError, barsTruncated
    underlyingBars, mc,
    visibleUnderlyingBars, visibleOptBars, visibleMc,
    currentReplayBar, selectedTrade,
    trades, activeTradeId, selectedTradeId, hoverPrice,
    loading, errorMsg, dataVersion,
    playing, cursorTs, atReplayEnd,
    loadUnderlying, selectEntry, beginReplayTrade, setType,
    confirmReplayTrade, closeReplayTrade, clearTrades, selectTrade, setHoverPrice,
    restart, clearEntry,
};
```

Spreading rather than listing members individually is deliberate: an explicit list silently omitted `loadingChain`, `loadingBars`, `chainError` and `barsTruncated`, each of which a later task binds as a prop. `setType` and `clearEntry` are listed **after** the spread so `useExplorer`'s wrappers win over the chain's raw actions.

`visibleOptBars` continues to derive from `chain.optBars`. `loadUnderlying` calls `resetChain()` where it called `resetEntryDownstream()`.

- [ ] **Step 2b: Patch the preferences back to tab state**

The chain owns `ctype`/`expiryMode` as live state; persistence stays in the component, exactly as `ReplayTab.vue:56` does today. In `ReplayTab.vue`:

```ts
function onSetType(t: ContractType) { void explorer.setType(t); patch({ ctype: t }); }
function onSetExpiryMode(m: ExpiryMode) { explorer.setExpiryMode(m); patch({ expiryMode: m }); }
```

Without the second line `expiryMode` is stored, defaulted and inert — written to `tabs.state` by nothing, so it never survives a restart.

- [ ] **Step 2c: Keep `useCompare.test.ts` typechecking**

Step 1 adds required `ctype` and `showOption` to `WatchlistTabState`, and `useCompare.test.ts` builds a typed `BASE` literal that omits both → TS2739. Add `ctype: 'call'` and `showOption: false` to that literal now, in this task, rather than leaving the typecheck broken until Task 13. This is an additive fix to a fixture, not a behavioural edit, so the regression gate is untouched.

- [ ] **Step 3: Run the regression gate**

Run:
```bash
cd frontend && npx vitest run && ./node_modules/.bin/vue-tsc -b --force
find src -name '*.js' -delete && rm -f vite.config.js vite.config.d.ts
```
Expected: all frontend tests pass with **no edits to any existing test body**, and typecheck exits 0.

**If `useExplorer.test.ts` needs a body edit to pass, stop and report.** Behaviour changed, and the extraction is wrong. A type-only widening is the single permitted exception.

---

### Task 11: `EntryPanel` and `StatsPanel`

**Files:**
- Modify: `frontend/src/components/EntryPanel.vue`, `frontend/src/components/StatsPanel.vue`, `frontend/src/components/ReplayTab.vue`

**Interfaces:**
- Consumes: `formatExpiryLabel`, `futureExpirations`, `type ExpiryMode`.
- Produces: `EntryPanel` props `{ symbol, entry, ctype, expiryMode, expirations, expiry, strikes, strike, entryOptPrice, timeLabel, replayMode, positionOpen, currentTsSec, currentPrice, beforeHistoryStart, historyStart, expirationsTruncated, strikesTruncated, loadingChain }`; emits gain `set-expiry-mode` and `select-expiry`.

- [ ] **Step 1: Replace the header's hardcoded label**

```html
<div class="lbl">{{ symbol }}</div>
<div class="val">{{ displayPrice === null ? '—' : `$${displayPrice.toFixed(2)}` }}</div>
```

Replace the `timeframe` prop with a preformatted `timeLabel: string`. `settings.tf` on the Watchlist tab is a `CompareTf`, so `etFormat(ts, props.timeframe)` cannot typecheck there. `ReplayTab` passes `etFormat(tsSec, settings.timeframe)`; `WatchlistTab` passes `etFormatTf(tsSec, settings.tf)`.

- [ ] **Step 2: Add the history-wall notice**

Immediately inside `.panel`, before the type row:

```html
<div v-if="beforeHistoryStart" class="notice">
    Options history starts {{ historyStart }}. Pick a later candle to load a contract.
</div>
<template v-else>
    <!-- type row, expiration section, strike section -->
</template>
```

- [ ] **Step 3: Add the expiration section**

```html
<div class="lbl exp-lbl">Expiration</div>
<div class="type-row">
    <button class="t-btn" :class="{ on: expiryMode === '0dte' }"
        :disabled="!has0dte"
        :title="has0dte ? '' : `No contract expires on ${entryDate} for ${symbol}`"
        @click="emit('set-expiry-mode', '0dte')">0DTE</button>
    <button class="t-btn" :class="{ on: expiryMode === 'future' }"
        @click="emit('set-expiry-mode', 'future')">Future</button>
</div>
<div v-if="expiryMode === 'future'" class="exp-list">
    <button v-for="e in futureList" :key="e" class="exp-row"
        :class="{ active: e === expiry }" @click="emit('select-expiry', e)">
        {{ formatExpiryLabel(e, entryDate) }}
    </button>
</div>
<div v-if="expirationsTruncated" class="caveat">expiration list truncated</div>
```

with

```ts
const entryDate = computed(() =>
    props.entry ? etFormat(props.entry.tsSec, 'daily') : '');
const has0dte = computed(() => props.expirations.includes(entryDate.value));
const futureList = computed(() => futureExpirations(props.expirations, entryDate.value));
```

The 0DTE button is **disabled, never hidden**: daily expirations are a mega-cap feature, so for most watchlist names this is the normal state, and a control that vanishes reads as a bug.

- [ ] **Step 4: ATM highlight and auto-scroll in BOTH strike branches**

Add `:class="{ atm: k === atm, active: k === strike }"` to the replay Above/Below branch, which today has only `active`. Add a template ref and scroll the ATM element into view:

```ts
const atmEl = ref<HTMLElement | null>(null);
watch(() => [props.strikes, props.strike] as const, async () => {
    await nextTick();
    atmEl.value?.scrollIntoView({ block: 'center' });
});
```

Bind `:ref="k === atm ? (el) => (atmEl = el as HTMLElement) : undefined"` on the pill in both branches. Show the count next to the Strike label: `{{ strikes.length }} available`, plus a `strikesTruncated` caveat.

- [ ] **Step 4b: Disable selection while the chain is loading, and render its error**

`loadingChain` is a prop for a reason: `selectStrike` deliberately does **not**
bump `chainSeq`, so if the strike list stays clickable while a new `setEntry` is
in flight, a click lands a strike from the *previous* expiration which the
arriving reconcile then overwrites. Closing that race is a two-attribute change,
not extra state:

```html
<div class="pills" :class="{ busy: loadingChain }" v-else-if="strikes.length">
    <button ... :disabled="loadingChain" ...>
```

Apply `:disabled="loadingChain"` to the expiration rows and both strike branches,
and `.busy { opacity: 0.5; pointer-events: none; }`.

Render `chainError` in the panel — it is the only place the chain's own messages
("No listed options for RMBS on 2026-08-11") can surface on the Watchlist tab,
which has no `errorMsg` banner of its own:

```html
<div v-if="chainError" class="err-note">{{ chainError }}</div>
```

Show all three truncation caveats together rather than only two, so a short
option series is as visible as a short chain:

```ts
const caveats = computed(() => [
    props.expirationsTruncated ? 'expiration list truncated' : null,
    props.strikesTruncated ? 'strike list truncated' : null,
    props.barsTruncated ? 'option history truncated' : null,
].filter(Boolean).join(' · '));
```

- [ ] **Step 5: `StatsPanel` — replace `timeframe` with `entryDate`**

```ts
const shortTicker = computed(() => {
    if (!props.ticker) return '—';
    const p = parseTicker(props.ticker);
    if (!p) return props.ticker;
    const cp = p.type === 'call' ? 'C' : 'P';
    // Was `props.timeframe === 'minute' ? '0DTE' : p.expiry`, which INFERRED
    // 0DTE from the timeframe. Now that a Future expiry is selectable in minute
    // mode, that label was wrong; check the actual expiry instead.
    const exp = p.expiry === props.entryDate ? '0DTE' : p.expiry;
    return `$${p.strike}${cp} ${exp}`;
});
```

- [ ] **Step 6: Update `ReplayTab.vue` bindings and verify**

Pass the new props; wire `@set-expiry-mode="explorer.setExpiryMode"` and `@select-expiry="explorer.selectExpiry"`.

Run:
```bash
cd frontend && npx vitest run && ./node_modules/.bin/vue-tsc -b --force
find src -name '*.js' -delete && rm -f vite.config.js vite.config.d.ts
```
Expected: PASS, typecheck exit 0.

---

### Task 12: Five-pane layout

**Files:**
- Modify: `frontend/src/lib/chartPanes.ts`, `frontend/src/lib/chartPanes.test.ts`

**Interfaces:**
- Produces: `ComparePaneVisibility` gains `showOption: boolean`; `ComparePaneLayout` gains `option: number | null`.

- [ ] **Step 1: Add the failing test**

```ts
it('allocates the option pane last, and renumbers when earlier panes are off', () => {
    expect(comparePaneLayout({
        showSymbolPrice: true, showIndexPrice: true, showSymbolMc: true,
        showIndexMc: true, showOption: true,
    })).toEqual({ symbolPrice: 0, indexPrice: 1, symbolMc: 2, indexMc: 3, option: 4 });

    expect(comparePaneLayout({
        showSymbolPrice: true, showIndexPrice: false, showSymbolMc: false,
        showIndexMc: false, showOption: true,
    })).toEqual({ symbolPrice: 0, indexPrice: null, symbolMc: null, indexMc: null, option: 1 });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd frontend && npx vitest run src/lib/chartPanes.test.ts`
Expected: FAIL — `option` is not in the returned object.

- [ ] **Step 3: Implement**

This file uses **literal tabs**. Match them.

```ts
export interface ComparePaneVisibility {
	showSymbolPrice: boolean;
	showIndexPrice:  boolean;
	showSymbolMc:    boolean;
	showIndexMc:     boolean;
	showOption:      boolean;
}

export interface ComparePaneLayout {
	symbolPrice: number | null;
	indexPrice:  number | null;
	symbolMc:    number | null;
	indexMc:     number | null;
	option:      number | null;
}

export function comparePaneLayout(visibility: ComparePaneVisibility): ComparePaneLayout {
	let nextPane = 0;

	const symbolPrice = visibility.showSymbolPrice ? nextPane++ : null;
	const indexPrice  = visibility.showIndexPrice  ? nextPane++ : null;
	const symbolMc    = visibility.showSymbolMc    ? nextPane++ : null;
	const indexMc     = visibility.showIndexMc     ? nextPane++ : null;
	const option      = visibility.showOption      ? nextPane++ : null;

	return { symbolPrice, indexPrice, symbolMc, indexMc, option };
}
```

Update the existing four-pane cases in the test file to include `showOption: false` / `option: null`.

- [ ] **Step 4: Repair the one consumer, in this task**

`showOption` is required, and `CompareChart.vue`'s `layout()` calls `comparePaneLayout({...})` with exactly the four existing fields → TS2345. Add the fifth key there now rather than leaving the typecheck broken until Task 14:

```ts
function layout() {
    return comparePaneLayout({
        showSymbolPrice: props.showSymbolPrice,
        showIndexPrice:  props.showIndexPrice,
        showSymbolMc:    props.showSymbolMc,
        showIndexMc:     props.showIndexMc,
        showOption:      props.showOption,
    });
}
```

This requires adding the `showOption: boolean` prop to `CompareChart` in this task too — declare it, and add `showOption: false` to `WatchlistTab.vue`'s `<CompareChart>` binding. The pane itself is mounted in Task 14.

- [ ] **Step 5: Run and confirm it passes**

Run:
```bash
cd frontend && npx vitest run src/lib/chartPanes.test.ts && ./node_modules/.bin/vue-tsc -b --force
find src -name '*.js' -delete && rm -f vite.config.js vite.config.d.ts
```
Expected: PASS, typecheck exit 0.

---

### Task 13: `useCompare` gains the chain

**Files:**
- Modify: `frontend/src/composables/useCompare.ts`, `frontend/src/composables/useCompare.test.ts`

**Interfaces:**
- Consumes: `useOptionChain`, `fetchOptionSeries`, `optionsHistoryStart`, `isIntradayTf`.
- Produces: `useCompare` returns `chain` alongside its existing surface.

- [ ] **Step 1: Add the failing test**

Match this file's existing conventions exactly: the fixture is `BASE` (not `base`), and **every** instance must be constructed inside the file's `scoped()` helper — it wraps each one in an `effectScope` precisely because each instance owns four watchers that would otherwise outlive their test and leak into every later one. Import `reactive` and `nextTick` from `vue` if the file does not already.

```ts
it('drops the option chain when the symbol changes', async () => {
    // Otherwise the 5th pane keeps plotting SPY's contract on an AMD chart and
    // StatsPanel keeps pricing it, with nothing indicating the mismatch.
    const state = reactive({ ...BASE, symbol: 'SPY' });
    await scoped(async () => {
        const c = useCompare(() => state, () => ['SPY'], () => true);
        await c.chain.setEntry({
            idx: 0, tsSec: Math.floor(Date.parse('2026-08-11T18:00:00Z') / 1000), price: 640,
        });
        expect(c.chain.entry.value).not.toBeNull();
        state.symbol = 'AMD';
        await nextTick();
        expect(c.chain.entry.value).toBeNull();
        expect(c.chain.ticker.value).toBeNull();
    });
});

it('drops the option chain when the timeframe changes', async () => {
    // entry.idx indexes the OLD symbolBars, the grid re-anchors, prefer() flips
    // near<->far, and the reachable date range moves (1m spans 14 days, 1d 1826).
    const state = reactive({ ...BASE, tf: '1d' as const });
    await scoped(async () => {
        const c = useCompare(() => state, () => ['SPY'], () => true);
        await c.chain.setEntry({
            idx: 0, tsSec: Math.floor(Date.parse('2026-08-11T18:00:00Z') / 1000), price: 640,
        });
        state.tf = '1m';
        await nextTick();
        expect(c.chain.entry.value).toBeNull();
    });
});
```

**Extend the existing mock factory.** This file uses
`vi.mock('./useApi', () => ({ fetchSeries: vi.fn(), fetchIndex: vi.fn() }))`. Once
`useCompare` constructs a chain, `useOptionChain` imports `fetchExpirations` and
`fetchStrikes`, and `useCompare` imports `fetchOptionSeries`, all from that same
mocked module. A factory mock missing an export does **not** fail at import — it
throws `[vitest] No "fetchExpirations" export is defined on the "./useApi" mock`
on first *access*, so the failure surfaces as a confusing mid-test error. Add all
three names to the factory and give them resolved values in `beforeEach`.

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd frontend && npx vitest run src/composables/useCompare.test.ts`
Expected: FAIL — `c.chain` is undefined.

- [ ] **Step 3: Implement**

```ts
const chain = useOptionChain({
    symbol: () => settings().symbol,
    prefer: () => (isIntradayTf(settings().tf) ? 'near' : 'far'),
    historyStart: optionsHistoryStart,
    // No autoStrike: the watchlist tab has no replay flow to auto-fill for.
    fetchBars: (ticker, _entry, signal) =>
        fetchOptionSeries(ticker, settings().date, settings().tf, signal),
});
```

Add `chain.reset()` to the existing `symbol` watcher and the existing `date|tf` watcher — reuse them rather than adding new ones, so the reset cannot race the reload. Add `chain.dispose()` to the existing `onScopeDispose`. Return `chain` from the factory.

- [ ] **Step 4: Run and confirm it passes**

Run: `cd frontend && npx vitest run src/composables/useCompare.test.ts`
Expected: PASS.

---

### Task 14: `CompareChart` — click, price lines, option pane

**Files:**
- Modify: `frontend/src/components/CompareChart.vue`

**Interfaces:**
- Consumes: `ComparePaneLayout.option`.
- Produces: new props `optBars`, `entry`, `strike`, `showOption`; new emit `select-entry: [barIdx: number]`.

- [ ] **Step 1: Add the time→index mapper**

Copy `ChartStack.vue`'s pattern — **not** `param.logical`:

```ts
/** The logical axis is the UNION of symbol, index and option timestamps — and the
 *  index runs on a quorum grid that can hold points the symbol lacks — so
 *  param.logical is NOT an index into symbolBars. Map by exact timestamp. */
function timeToBarIdx(time: unknown): number {
    const tsSec = Number(time);
    return props.symbolBars.findIndex((b) => Math.floor(b.t / 1000) === tsSec);
}
```

- [ ] **Step 2: Subscribe to clicks inside `makeChart`**

```ts
chart.subscribeClick((param) => {
    if (!param.time || !param.point) return;
    const idx = timeToBarIdx(param.time);
    if (idx >= 0) emit('select-entry', idx);   // no-ops on an index-only timestamp
});
```

- [ ] **Step 3: Mount the option series and price lines inside `mountSeries()`**

Everything created here must be created **inside `mountSeries`**, not in a watcher: `rebuild()` runs `chart.remove(); clearRefs(); makeChart(); applyAll()` on every pane toggle and every `tf` change, so anything created elsewhere silently disappears at the next toggle. The existing MC level lines survive for exactly this reason.

```ts
if (l.option !== null) {
    optSeries = chart.addSeries(AreaSeries, {
        lineColor: '#f59e0b', topColor: 'rgba(245,158,11,0.28)',
        bottomColor: 'rgba(245,158,11,0.02)', lineWidth: 2,
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    }, l.option);
}
if (symbolSeries && props.entry) {
    entryLn = symbolSeries.createPriceLine({
        price: props.entry.price, color: '#6366f1',
        lineStyle: LineStyle.Dashed, lineWidth: 1,
        axisLabelVisible: true, title: 'entry',
    });
}
if (symbolSeries && props.strike !== null) {
    strikeLn = symbolSeries.createPriceLine({
        price: props.strike, color: '#f59e0b',
        lineStyle: LineStyle.Dotted, lineWidth: 1,
        axisLabelVisible: true, title: 'strike',
    });
}
```

Add `optSeries`, `entryLn`, `strikeLn` to `clearRefs()`. Extend `applyAll()` with `optSeries?.setData(area(props.optBars))`. Add `props.showOption` to the pane-toggle watcher's dependency array, and `watch(() => [props.entry, props.strike], () => { if (chart) rebuild(); })` so the lines re-render on selection.

- [ ] **Step 4: Bind the new props from `WatchlistTab.vue` in this task**

`optBars`, `entry` and `strike` are required props; leaving `WatchlistTab.vue`'s
`<CompareChart>` without them is TS2739 until Task 15. Add the three bindings and
the `@select-entry` handler now:

```html
:opt-bars="compare.chain.optBars.value"
:entry="compare.chain.entry.value"
:strike="compare.chain.strike.value"
:show-option="settings.showOption"
@select-entry="onSelectEntry"
```

```ts
function onSelectEntry(idx: number) {
    const bar = compare.symbolBars.value[idx];
    if (!bar) return;
    // `bar.o` matches useExplorer.selectEntry -- the open of the entry bar is
    // what you would realistically pay.
    void compare.chain.setEntry({ idx, tsSec: Math.floor(bar.t / 1000), price: bar.o });
}
```

- [ ] **Step 5: Verify**

Run:
```bash
cd frontend && npx vitest run && ./node_modules/.bin/vue-tsc -b --force
find src -name '*.js' -delete && rm -f vite.config.js vite.config.d.ts
```
Expected: PASS, typecheck exit 0.

---

### Task 15: `WatchlistTab` sidebar, `TopBar` bound, docs, full verification

**Files:**
- Modify: `frontend/src/components/WatchlistTab.vue`, `frontend/src/components/CompareTopBar.vue`, `frontend/src/components/TopBar.vue`, `CLAUDE.md`

- [ ] **Step 1: Sidebar in `WatchlistTab.vue`**

Between `.chart-col` and `WatchlistPanel`, add an `<aside class="sidebar">` holding `EntryPanel` and `StatsPanel`. The `@select-entry` handler already landed in Task 14.

Gate `EntryPanel` on `compare.chain.entry.value || compare.chain.chainError.value` — **not** on the entry alone. A symbol with no listed options clears the entry-derived state but sets `chainError`, and gating on the entry alone would unmount the panel and leave that message with nowhere to render. Gate `StatsPanel` on `compare.chain.entryOptPrice.value !== null`.

Pass `:replay-mode="false"` and `:position-open="false"`.

```css
.sidebar { width: 340px; flex-shrink: 0; display: flex; flex-direction: column; gap: 10px; }
```

The existing `@media (max-width: 1023px)` block already sets `flex-direction: column` on `.main`; add `.sidebar { width: 100%; }` there, matching `ReplayTab.vue`.

- [ ] **Step 2: Add the `Option` pane toggle to `CompareTopBar.vue`**

```html
<button class="tog" :class="{ on: settings.showOption }"
    @click="$emit('update:show-option', !settings.showOption)">Option</button>
```

with the matching emit declaration and a `patch({ showOption: v })` handler in `WatchlistTab.vue`.

- [ ] **Step 3: Bound `TopBar`'s date input**

```html
:min="minDate"
```
with `const minDate = minAvailableDate();` imported from `../lib/time`. This is the symmetry fix that pairs with the history gate — the input had `:max` but no lower bound, and `navigate(-1)` is unbounded.

- [ ] **Step 4: Update `CLAUDE.md`**

In the Backend section, add a sentence after the routes list:

> Option selection is shared: `composables/useOptionChain.ts` owns entry → expiration → strike → contract bars for **both** tabs, with the bar fetcher injected (`/option` for replay, `/option-series` for the watchlist tab). Its sequence guards are per-instance, inside the factory, for the reason `useExplorer` documents. Option aggregates are walled at **two years** upstream while the reference chain reaches five, so the entry-date gate runs *before* any request — listing expirations first and 403ing on bars is the failure mode it exists to prevent.

- [ ] **Step 5: Full verification**

Run:
```bash
cd /home/julien/Projects/Fin/spy-options-replay
(cd backend && npx vitest run)
(cd frontend && npx vitest run && ./node_modules/.bin/vue-tsc -b --force)
find frontend/src -name '*.js' -delete && rm -f frontend/vite.config.js frontend/vite.config.d.ts
(cd src-tauri && cargo test)
```
Expected: backend PASS, frontend PASS, typecheck exit 0, rust 16 passing, zero `.js` twins remaining.

- [ ] **Step 6: Browser verification**

Run `./local.sh --browser`, open the Watchlist tab, and confirm by hand:

1. Click a recent candle on `1d` → panel opens, header shows the **selected symbol** (not SPY), expirations load.
2. Click **Future** → dates render as `August 30, 2026 - in 20 days`, measured from the clicked candle's date.
3. Pick an expiration → strike list fills, ATM highlighted and scrolled into view.
4. Pick a strike → the option pane plots and StatsPanel fills.
5. Re-click a **nearby** candle → expiration and strike are retained.
6. Re-click a candle **past** the chosen expiration → expiration resets, mode stays `Future`.
7. Click a candle **older than two years** → wall notice appears, and the Network tab shows **no** `/expirations` request.
8. Click a recent candle again → notice clears, chain loads.
9. Switch symbol from the watchlist column → panel clears entirely; no stale contract on the new chart.
10. Pick a symbol without dailies (RMBS) → 0DTE is disabled with a tooltip, mode falls to Future.

Report anything that deviates rather than fixing it silently.

## Self-review

**Spec coverage.** §4.1's three routes → Tasks 2, 3, 4; retirement → Task 5. §4.2 → Task 9, consumed in 10 and 13. §4.3 → Task 6. §4.4 → Task 11. §4.5 → Tasks 12, 13, 14, 15. §5's table → Task 6 (pure rules) and Task 9 (application). §6's suites → each task's own tests. §7's `EntryPoint.spy` rename → Task 7; TopBar `:min` → Task 15.

**Placeholders.** None. Every code step carries the actual code; the two prose-only steps (Task 10 Step 2, Task 15 Step 1) enumerate exact symbols and call sites rather than describing intent.

**Type consistency.** `EntryPoint.price` is introduced in Task 7 and used under that name in 9, 10, 13, 14. `fetchStrikes` changes shape in Task 8 and is consumed with the new shape in 9. `ComparePaneVisibility.showOption` is added in 12 and consumed in 14 and 15. `chain.dispose()` is defined in 9 and called in 10 and 13.

**Known ordering constraint.** Exactly one task leaves the tree in a
non-typechecking state: **Task 8** removes `fetchExpiry` and changes
`fetchStrikes`'s shape while `useExplorer.ts` still uses the old ones, and
**Task 10** repairs it. Its Step 2 says so and expects the failure.

Every other task now repairs its own consumers within the same task, so each one
ends with `vue-tsc -b` at exit 0:
- Task 10 Step 2c adds `ctype`/`showOption` to `useCompare.test.ts`'s `BASE`.
- Task 12 Step 4 adds `showOption` to `CompareChart`'s `layout()` call and props.
- Task 14 Step 4 adds the `optBars`/`entry`/`strike` bindings in `WatchlistTab`.

Required order: **1–5 (backend, independent) · 6 · 7 · 8 → 10 · 11 · 12 → 14 · 13 · 15.**
Tasks 1–5 share no files with 6–15 and may run in parallel with them. Do not run
9–15 against a tree where 8 has landed but 10 has not.

**Revisions after review gate 2.** Seven blocking findings, all accepted:
Task 3's `from` literal was off by one day (`2021-08-12` → `2021-08-11`);
`loadBars` was invalidated only by another `loadBars`, so a superseded chain's
response could price the previous contract against the new entry — and land data
underneath the pre-wall notice that promises no request at all; the persisted
`ctype` seed was dropped and `expiryMode` was stored but never read or written
back; `chainError` was never bridged to `errorMsg`, making every option error
invisible on the replay tab; `hoverPrice` was no longer cleared, carrying a stale
"Value at hover" P&L onto the next contract; three cross-task typecheck
breakages had only one documented; and the re-export list silently omitted four
chain members that later tasks bind as props.

Nine non-blocking findings accepted, including the `SYMBOL_RE` migration the plan
claimed but never performed, the missing `c.req.raw.signal` forwarding, and
`setEntry`'s catch wiping the expiration list on a transient strike failure.
Four undecided items resolved: `loadingChain` disables selection (closing the
`selectStrike` race); `ctype`/`expiryMode` are patched from the component, as
today; `EntryPanel` is gated on `entry || chainError` so an empty chain can
report itself; and `barsTruncated` renders alongside the other two caveats.
