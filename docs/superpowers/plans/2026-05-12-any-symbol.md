# Any-Symbol Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace hardcoded `SPY` ticker with a user-configurable symbol (default `'SPY'`) stored in localStorage, wired through all four backend routes and the full frontend data flow.

**Architecture:** `symbol` is added to the `Settings` shape in `useSettings.ts` and persists automatically via `useStorage`. It flows through `App.vue → useExplorer → useApi` to four backend routes, each of which reads `?symbol=` (defaulting to `'SPY'` so existing tests pass unmodified). TopBar gains a text input that emits `update:symbol` on Enter/blur.

**Tech Stack:** Hono (backend routes), Vue 3 + Vite (frontend), `@vueuse/core` useStorage, vitest

---

## File Map

| File | Change |
|------|--------|
| `backend/src/routes/spy.ts` | Read `symbol` query param, substitute in Polygon path |
| `backend/src/routes/expiry.ts` | Read `symbol` query param, substitute in `underlying_ticker` |
| `backend/src/routes/strikes.ts` | Read `symbol` query param, substitute in `underlying_ticker` |
| `backend/src/routes/marketcycle.ts` | Add `symbol` to `TierSpec.path` signature, thread through `fetchTier` and route handler |
| `backend/tests/spy.test.ts` | Add symbol-routing test case |
| `backend/tests/expiry.test.ts` | Add symbol-routing test case |
| `backend/tests/strikes.test.ts` | Add symbol-routing test case |
| `backend/tests/marketcycle-route.test.ts` | Add symbol-routing test case |
| `frontend/src/composables/useSettings.ts` | Add `symbol: string` to `Settings` interface and defaults |
| `frontend/src/composables/useApi.ts` | Add `symbol` param to `fetchSpy`, `fetchExpiry`, `fetchStrikes`, `fetchMarketcycle` |
| `frontend/src/composables/useExplorer.ts` | Pass `settings().symbol` to all four fetch calls; update error string |
| `frontend/src/components/TopBar.vue` | Add symbol input, update logo and SPY toggle label, add `update:symbol` emit |
| `frontend/src/App.vue` | Add `setSymbol`, wire `@update:symbol` |

---

### Task 1: Backend — `/spy` route accepts `?symbol=`

**Files:**
- Modify: `backend/src/routes/spy.ts`
- Modify: `backend/tests/spy.test.ts`

- [ ] **Step 1: Add a failing test**

Append to `backend/tests/spy.test.ts` inside the existing `describe('/spy', ...)` block:

```typescript
it('uses the provided symbol in the Polygon path', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ results: SAMPLE_BARS }), { status: 200 }),
    );

    const r = await app.request('/spy?date=2026-03-23&timeframe=daily&symbol=QQQ');
    expect(r.status).toBe(200);

    const url = fetchSpy.mock.calls[0][0] as string;
    expect(url).toContain('QQQ');
    expect(url).not.toContain('SPY');
});
```

- [ ] **Step 2: Run the test — verify it fails**

```bash
cd backend && npx vitest run tests/spy.test.ts
```

Expected: the new test fails (URL still contains `SPY`).

- [ ] **Step 3: Implement — read `symbol` from query**

Replace `backend/src/routes/spy.ts` with:

```typescript
import { Hono } from 'hono';
import { massive, todayISO, type Bar } from '../massive.js';

export const spy = new Hono();

spy.get('/', async (c) => {
    const date = c.req.query('date');
    const timeframe = c.req.query('timeframe') ?? 'daily';
    const symbol = c.req.query('symbol') ?? 'SPY';
    if (!date) return c.json({ message: 'date required' }, 400);

    const path =
        timeframe === 'minute'
            ? `/v2/aggs/ticker/${symbol}/range/1/minute/${date}/${date}`
            : `/v2/aggs/ticker/${symbol}/range/1/day/${date}/${todayISO()}`;
    const params: Record<string, string | number> =
        timeframe === 'minute'
            ? { limit: 1000, sort: 'asc' }
            : { limit: 500, sort: 'asc', adjusted: 'true' };

    const data = await massive<Bar>(path, params);
    return c.json(data.results ?? []);
});
```

- [ ] **Step 4: Run the tests — verify all pass**

```bash
cd backend && npx vitest run tests/spy.test.ts
```

Expected: all 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/spy.ts backend/tests/spy.test.ts
git commit -m "feat(backend): /spy accepts ?symbol= param"
```

---

### Task 2: Backend — `/expiry` route accepts `?symbol=`

**Files:**
- Modify: `backend/src/routes/expiry.ts`
- Modify: `backend/tests/expiry.test.ts`

- [ ] **Step 1: Add a failing test**

Append to `backend/tests/expiry.test.ts` inside the existing `describe('/expiry', ...)` block:

```typescript
it('daily timeframe passes the symbol to Polygon', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
        new Response(
            JSON.stringify({ results: [{ expiration_date: '2026-04-24' }] }),
            { status: 200 },
        ),
    );

    const r = await app.request('/expiry?date=2026-03-23&timeframe=daily&symbol=QQQ');
    expect(r.status).toBe(200);
    expect(await r.json()).toBe('2026-04-24');

    const url = fetchSpy.mock.calls[0][0] as string;
    expect(url).toContain('QQQ');
    expect(url).not.toContain('SPY');
});
```

- [ ] **Step 2: Run the test — verify it fails**

```bash
cd backend && npx vitest run tests/expiry.test.ts
```

Expected: the new test fails.

- [ ] **Step 3: Implement — read `symbol` from query**

Replace `backend/src/routes/expiry.ts` with:

```typescript
import { Hono } from 'hono';
import { massive } from '../massive.js';

export const expiry = new Hono();

expiry.get('/', async (c) => {
    const date = c.req.query('date');
    const timeframe = c.req.query('timeframe') ?? 'minute';
    const symbol = c.req.query('symbol') ?? 'SPY';
    if (!date) return c.json({ message: 'date required' }, 400);

    if (timeframe === 'minute') {
        return c.json(date); // 0DTE
    }

    // Compute date + 30 days as fallback / lower bound
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 30);
    const minExp = d.toISOString().slice(0, 10);

    const data = await massive<{ expiration_date: string }>(
        '/v3/reference/options/contracts',
        {
            underlying_ticker: symbol,
            contract_type: 'call',
            'expiration_date.gte': minExp,
            as_of: date,
            limit: 1,
            sort: 'expiration_date',
            order: 'asc',
        },
    );
    const first = data.results?.[0]?.expiration_date;
    return c.json(first ?? minExp);
});
```

- [ ] **Step 4: Run the tests — verify all pass**

```bash
cd backend && npx vitest run tests/expiry.test.ts
```

Expected: all 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/expiry.ts backend/tests/expiry.test.ts
git commit -m "feat(backend): /expiry accepts ?symbol= param"
```

---

### Task 3: Backend — `/strikes` route accepts `?symbol=`

**Files:**
- Modify: `backend/src/routes/strikes.ts`
- Modify: `backend/tests/strikes.test.ts`

- [ ] **Step 1: Add a failing test**

Append to `backend/tests/strikes.test.ts` inside the existing `describe('/strikes', ...)` block:

```typescript
it('passes the symbol to Polygon as underlying_ticker', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
        new Response(
            JSON.stringify({ results: [{ strike_price: 480 }] }),
            { status: 200 },
        ),
    );

    const r = await app.request(
        '/strikes?date=2026-03-23&expiry=2026-04-24&near=480&type=call&symbol=QQQ',
    );
    expect(r.status).toBe(200);

    const url = fetchSpy.mock.calls[0][0] as string;
    expect(url).toContain('QQQ');
    expect(url).not.toContain('SPY');
});
```

- [ ] **Step 2: Run the test — verify it fails**

```bash
cd backend && npx vitest run tests/strikes.test.ts
```

Expected: the new test fails.

- [ ] **Step 3: Implement — read `symbol` from query**

Replace `backend/src/routes/strikes.ts` with:

```typescript
import { Hono } from 'hono';
import { massive } from '../massive.js';

export const strikes = new Hono();

strikes.get('/', async (c) => {
    const date = c.req.query('date');
    const expiryParam = c.req.query('expiry');
    const nearStr = c.req.query('near');
    const symbol = c.req.query('symbol') ?? 'SPY';
    if (!date || !expiryParam || !nearStr) {
        return c.json({ message: 'date, expiry, and near are required' }, 400);
    }
    const near = Number(nearStr);

    const data = await massive<{ strike_price: number }>(
        '/v3/reference/options/contracts',
        {
            underlying_ticker: symbol,
            expiration_date: expiryParam,
            'strike_price.gte': Math.round(near * 0.94 * 100) / 100,
            'strike_price.lte': Math.round(near * 1.06 * 100) / 100,
            as_of: date,
            limit: 250,
            sort: 'strike_price',
            order: 'asc',
        },
    );

    const seen = new Set<number>();
    const result: number[] = [];
    for (const r of data.results ?? []) {
        if (!seen.has(r.strike_price)) {
            seen.add(r.strike_price);
            result.push(r.strike_price);
        }
    }
    return c.json(result);
});
```

- [ ] **Step 4: Run the tests — verify all pass**

```bash
cd backend && npx vitest run tests/strikes.test.ts
```

Expected: all 3 tests pass.

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/strikes.ts backend/tests/strikes.test.ts
git commit -m "feat(backend): /strikes accepts ?symbol= param"
```

---

### Task 4: Backend — `/marketcycle` route accepts `?symbol=`

**Files:**
- Modify: `backend/src/routes/marketcycle.ts`
- Modify: `backend/tests/marketcycle-route.test.ts`

- [ ] **Step 1: Add a failing test**

Append to `backend/tests/marketcycle-route.test.ts` inside the existing `describe('/marketcycle', ...)` block:

```typescript
it('passes the symbol to all three Polygon paths', async () => {
    const makeResp = (n: number) => {
        const results = Array.from({ length: n }, (_, i) => ({
            t: Date.UTC(2026, 2, 20) + i * 60_000,
            o: 100, h: 100, l: 100, c: 100, v: 1000,
        }));
        return new Response(JSON.stringify({ results }), { status: 200 });
    };

    const fetchSpy = vi.spyOn(global, 'fetch')
        .mockResolvedValueOnce(makeResp(200))
        .mockResolvedValueOnce(makeResp(200))
        .mockResolvedValueOnce(makeResp(200));

    const r = await app.request('/marketcycle?date=2026-03-23&timeframe=minute&symbol=QQQ');
    expect(r.status).toBe(200);

    for (const call of fetchSpy.mock.calls) {
        const url = call[0] as string;
        expect(url).toContain('QQQ');
        expect(url).not.toContain('SPY');
    }
});
```

- [ ] **Step 2: Run the test — verify it fails**

```bash
cd backend && npx vitest run tests/marketcycle-route.test.ts
```

Expected: the new test fails.

- [ ] **Step 3: Implement — thread symbol through `TierSpec` and `fetchTier`**

In `backend/src/routes/marketcycle.ts`, make these changes:

1. Change `TierSpec.path` signature from `(s: string, e: string) => string` to `(sym: string, s: string, e: string) => string`.

2. Update all 6 path lambdas in `SPECS` to accept `sym` as first param and use it instead of `'SPY'`.

3. Add `symbol: string` as the 4th parameter to `fetchTier`, and change the `spec.path(start, end)` call to `spec.path(symbol, start, end)`.

4. In the route handler, read `symbol` from the query and pass it to all three `fetchTier` calls.

The complete updated file:

```typescript
import { Hono } from 'hono';
import { massive, todayISO, type Bar } from '../massive.js';
import { marketCycle } from '../lib/marketcycle.js';

export const marketcycle = new Hono();

type Tier = 'fast' | 'mid' | 'slow';

interface TierSpec {
    path: (sym: string, s: string, e: string) => string;
    /** Range start, given the user-requested `date`. */
    rangeStart: (date: string) => string;
    /** Range end. */
    rangeEnd: (date: string) => string;
    /** True when the tier is at the chart's native cadence and should be
     *  hard-trimmed to date_start. False keeps a single carry-in entry. */
    nativeCadence: boolean;
}

function isoMinusDays(date: string, days: number): string {
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
}

function isoMinusMonths(date: string, months: number): string {
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().slice(0, 10);
}

const SPECS: Record<'minute' | 'daily', Record<Tier, TierSpec>> = {
    minute: {
        fast: {
            path: (sym, s, e) => `/v2/aggs/ticker/${sym}/range/1/minute/${s}/${e}`,
            rangeStart: (d) => isoMinusDays(d, 2),
            rangeEnd:   (d) => d,
            nativeCadence: true,
        },
        mid: {
            path: (sym, s, e) => `/v2/aggs/ticker/${sym}/range/5/minute/${s}/${e}`,
            rangeStart: (d) => isoMinusDays(d, 5),
            rangeEnd:   (d) => d,
            nativeCadence: false,
        },
        slow: {
            path: (sym, s, e) => `/v2/aggs/ticker/${sym}/range/15/minute/${s}/${e}`,
            rangeStart: (d) => isoMinusDays(d, 11),
            rangeEnd:   (d) => d,
            nativeCadence: false,
        },
    },
    daily: {
        fast: {
            path: (sym, s, e) => `/v2/aggs/ticker/${sym}/range/1/day/${s}/${e}`,
            rangeStart: (d) => isoMinusMonths(d, 6),
            rangeEnd:   (_) => todayISO(),
            nativeCadence: true,
        },
        mid: {
            path: (sym, s, e) => `/v2/aggs/ticker/${sym}/range/1/week/${s}/${e}`,
            rangeStart: (d) => isoMinusMonths(d, 24),
            rangeEnd:   (_) => todayISO(),
            nativeCadence: false,
        },
        slow: {
            path: (sym, s, e) => `/v2/aggs/ticker/${sym}/range/1/month/${s}/${e}`,
            rangeStart: (d) => isoMinusMonths(d, 96),
            rangeEnd:   (_) => todayISO(),
            nativeCadence: false,
        },
    },
};

/** date_start = midnight UTC of `date` in ms. */
function dateStartMs(date: string): number {
    return Date.parse(date + 'T00:00:00Z');
}

/** Compute MC for a tier and trim per the spec. */
async function fetchTier(
    spec: TierSpec,
    date: string,
    dateStart: number,
    symbol: string,
): Promise<{ t: number; v: number }[]> {
    const start = spec.rangeStart(date);
    const end = spec.rangeEnd(date);
    let bars: Bar[] = [];
    try {
        const data = await massive<Bar>(spec.path(symbol, start, end), {
            limit: 50000,
            sort: 'asc',
            adjusted: 'true',
        });
        bars = data.results ?? [];
    } catch (err) {
        console.warn('[marketcycle] tier fetch failed:', err);
        return [];
    }
    if (bars.length === 0) return [];

    const opens = bars.map((b) => b.o);
    const mc = marketCycle(opens);

    const points: { t: number; v: number }[] = [];
    for (let i = 0; i < bars.length; i++) {
        const v = mc[i];
        if (Number.isNaN(v)) continue;
        points.push({ t: bars[i].t, v });
    }

    if (spec.nativeCadence) {
        return points.filter((p) => p.t >= dateStart);
    }

    // HTF tier: keep all points with t >= dateStart, plus exactly one
    // "carry-in" point — the most-recent point with t < dateStart.
    let carryInIdx = -1;
    for (let i = 0; i < points.length; i++) {
        if (points[i].t < dateStart) carryInIdx = i;
        else break;
    }
    if (carryInIdx === -1) {
        return points.filter((p) => p.t >= dateStart);
    }
    return points.slice(carryInIdx);
}

marketcycle.get('/', async (c) => {
    const date = c.req.query('date');
    const tf = c.req.query('timeframe') ?? 'daily';
    const symbol = c.req.query('symbol') ?? 'SPY';
    if (!date) return c.json({ message: 'date required' }, 400);
    if (tf !== 'minute' && tf !== 'daily') {
        return c.json({ message: 'timeframe must be minute or daily' }, 400);
    }

    const dateStart = dateStartMs(date);
    if (Number.isNaN(dateStart)) {
        return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    }

    const specs = SPECS[tf as 'minute' | 'daily'];

    const [fast, mid, slow] = await Promise.all([
        fetchTier(specs.fast, date, dateStart, symbol),
        fetchTier(specs.mid, date, dateStart, symbol),
        fetchTier(specs.slow, date, dateStart, symbol),
    ]);

    return c.json({ fast, mid, slow });
});
```

- [ ] **Step 4: Run all backend tests — verify all pass**

```bash
cd backend && npx vitest run
```

Expected: all tests pass (including the existing marketcycle golden fixture test).

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/marketcycle.ts backend/tests/marketcycle-route.test.ts
git commit -m "feat(backend): /marketcycle accepts ?symbol= param"
```

---

### Task 5: Frontend — add `symbol` to `Settings`

**Files:**
- Modify: `frontend/src/composables/useSettings.ts`

- [ ] **Step 1: Add `symbol` to the interface and defaults**

Replace `frontend/src/composables/useSettings.ts` with:

```typescript
import { useStorage } from '@vueuse/core';
import { todayISO } from '../lib/time';

export type Timeframe    = 'minute' | 'daily';
export type ContractType = 'call' | 'put';

export interface ReplaySettings {
    /** When true, cursor is live and bars past it are hidden. */
    enabled:  boolean;
    /** Seconds between ticks while playing (default 2.0). */
    speedSec: number;
}

export interface Settings {
    symbol:    string;
    date:      string;
    timeframe: Timeframe;
    ctype:     ContractType;
    /** Show the underlying candlestick pane. */
    showSpy:   boolean;
    /** Show the underlying volume histogram pane. */
    showVolume: boolean;
    /** Show the three MarketCycle line panes (fast/mid/slow). */
    showMc:    boolean;
    /** Replay-mode preferences. `playing` and the cursor are NOT persisted. */
    replay:    ReplaySettings;
}

const DEFAULTS: Settings = {
    symbol:    'SPY',
    date:      todayISO(),
    timeframe: 'minute',
    ctype:     'call',
    showSpy:   true,
    showVolume: true,
    showMc:    true,
    replay:    { enabled: false, speedSec: 2.0 },
};

export function useSettings() {
    // useStorage gives us a reactive ref auto-synced to localStorage.
    // mergeDefaults: true backfills missing fields when loading older shapes.
    return useStorage<Settings>('findata.settings', DEFAULTS, localStorage, {
        mergeDefaults: true,
    });
}
```

- [ ] **Step 2: Verify TypeScript compiles**

```bash
cd frontend && npx vue-tsc --noEmit
```

Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/composables/useSettings.ts
git commit -m "feat(frontend): add symbol to Settings"
```

---

### Task 6: Frontend — `useApi` passes `symbol` to backend

**Files:**
- Modify: `frontend/src/composables/useApi.ts`

- [ ] **Step 1: Add `symbol` param to all four fetch functions**

Replace `frontend/src/composables/useApi.ts` with:

```typescript
const BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:3000';

export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };
export type OptionResponse = { bars: Bar[]; expiry: string };

async function get<T>(path: string): Promise<T> {
    const r = await fetch(`${BASE}${path}`);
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

export function fetchSpy(symbol: string, date: string, timeframe: 'minute' | 'daily'): Promise<Bar[]> {
    return get<Bar[]>(`/spy?date=${date}&timeframe=${timeframe}&symbol=${symbol}`);
}

export function fetchExpiry(symbol: string, date: string, timeframe: 'minute' | 'daily'): Promise<string> {
    return get<string>(`/expiry?date=${date}&timeframe=${timeframe}&symbol=${symbol}`);
}

export function fetchStrikes(
    symbol: string,
    date: string,
    expiry: string,
    near: number,
    type: 'call' | 'put',
): Promise<number[]> {
    return get<number[]>(
        `/strikes?date=${date}&expiry=${expiry}&near=${near}&type=${type}&symbol=${symbol}`,
    );
}

export function fetchOption(
    ticker: string,
    fromDate: string,
    timeframe: 'minute' | 'daily',
): Promise<OptionResponse> {
    return get<OptionResponse>(
        `/option?ticker=${ticker}&from_date=${fromDate}&timeframe=${timeframe}`,
    );
}

export type McPoint = { t: number; v: number };
export type McResponse = { fast: McPoint[]; mid: McPoint[]; slow: McPoint[] };

export function fetchMarketcycle(
    symbol: string,
    date: string,
    timeframe: 'minute' | 'daily',
): Promise<McResponse> {
    return get<McResponse>(`/marketcycle?date=${date}&timeframe=${timeframe}&symbol=${symbol}`);
}
```

- [ ] **Step 2: Verify TypeScript compiles (expect errors from useExplorer — that's fine for now)**

```bash
cd frontend && npx vue-tsc --noEmit 2>&1 | head -30
```

Expected: errors about incorrect argument counts in `useExplorer.ts` — those get fixed in Task 7.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/composables/useApi.ts
git commit -m "feat(frontend): useApi fetch functions accept symbol param"
```

---

### Task 7: Frontend — `useExplorer` threads symbol from settings

**Files:**
- Modify: `frontend/src/composables/useExplorer.ts`

- [ ] **Step 1: Update the four call sites and the error string**

In `frontend/src/composables/useExplorer.ts`, make these three targeted changes:

**Change 1** — `loadSpy` (around line 247): add `s.symbol` as first arg to `fetchSpy` and `fetchMarketcycle`:

```typescript
const bars = await fetchSpy(s.symbol, s.date, s.timeframe);
```

```typescript
void fetchMarketcycle(s.symbol, s.date, s.timeframe)
```

**Change 2** — `loadSpy` error string (around line 251): update the "No SPY data" message:

```typescript
if (!bars.length) errorMsg.value = `No data for ${s.symbol} on this date.`;
```

**Change 3** — `loadStrikes` (around lines 319–322): add `s.symbol` as first arg to `fetchExpiry` and `fetchStrikes`:

```typescript
const exp = await fetchExpiry(s.symbol, s.date, s.timeframe);
```

```typescript
const ks = await fetchStrikes(s.symbol, s.date, exp, entry.value.spy, ctype.value);
```

- [ ] **Step 2: Verify TypeScript compiles cleanly**

```bash
cd frontend && npx vue-tsc --noEmit
```

Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/composables/useExplorer.ts
git commit -m "feat(frontend): useExplorer passes symbol through all fetches"
```

---

### Task 8: Frontend — `TopBar` adds symbol input and updates labels

**Files:**
- Modify: `frontend/src/components/TopBar.vue`

- [ ] **Step 1: Add `update:symbol` to emits and insert the symbol input**

In `frontend/src/components/TopBar.vue`:

**Change 1** — emits block: add `'update:symbol': [v: string];` after `'clear-error'`:

```typescript
const emit = defineEmits<{
    'clear-error': [];
    'update:symbol':          [v: string];
    'update:date':            [v: string];
    'update:timeframe':       [v: Timeframe];
    'update:show-spy':        [v: boolean];
    'update:show-volume':     [v: boolean];
    'update:show-mc':         [v: boolean];
    'update:replay-enabled':  [v: boolean];
    'update:replay-speed':    [v: number];
    'replay-toggle-play':     [];
    'replay-restart':         [];
}>();
```

**Change 2** — template: replace the static logo and add the symbol input. Replace the `<span class="logo">` line and insert the input before the `<span class="lbl">Date</span>` line:

```html
<span class="logo">{{ settings.symbol }} Options · v2</span>

<span class="lbl">Symbol</span>
<input
    class="symbol"
    type="text"
    :value="settings.symbol"
    @input="($event.target as HTMLInputElement).value = ($event.target as HTMLInputElement).value.toUpperCase()"
    @keydown.enter="($event.target as HTMLInputElement).blur()"
    @blur="emit('update:symbol', ($event.target as HTMLInputElement).value || 'SPY')"
/>

<span class="lbl">Date</span>
```

**Change 3** — SPY toggle button label: replace the static `SPY` text with the current symbol:

```html
<button
    class="tog"
    :class="{ on: settings.showSpy }"
    title="Show/hide price pane"
    @click="emit('update:show-spy', !settings.showSpy)"
>{{ settings.symbol }}</button>
```

**Change 4** — add `.symbol` style at the end of the `<style scoped>` block:

```css
.symbol {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--r);
    color: var(--text);
    font-family: var(--mono);
    font-size: 12px;
    padding: 5px 10px;
    outline: none;
    width: 60px;
    text-transform: uppercase;
}
.symbol:focus { border-color: var(--accent); }
```

- [ ] **Step 2: Verify TypeScript compiles**

```bash
cd frontend && npx vue-tsc --noEmit
```

Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/components/TopBar.vue
git commit -m "feat(frontend): TopBar symbol input, dynamic logo and pane label"
```

---

### Task 9: Frontend — `App.vue` wires `setSymbol`

**Files:**
- Modify: `frontend/src/App.vue`

- [ ] **Step 1: Add `setSymbol` handler and wire the event**

In `frontend/src/App.vue`:

**Change 1** — add `setSymbol` alongside the other setter functions (after `setDate`):

```typescript
function setSymbol(v: string) {
    if (!v) return;
    settings.value = { ...settings.value, symbol: v };
    void explorer.loadSpy();
}
```

**Change 2** — wire the event on `<TopBar>` (add after `@update:date`):

```html
@update:symbol="setSymbol"
```

- [ ] **Step 2: Verify TypeScript compiles cleanly**

```bash
cd frontend && npx vue-tsc --noEmit
```

Expected: no errors.

- [ ] **Step 3: Start the dev servers and verify in browser**

In one terminal: `cd backend && npm run dev`
In another: `cd frontend && npm run dev`

Open `http://localhost:5173`. Verify:
- A "Symbol" label and short uppercase input appear before the date controls
- The logo reads "SPY Options · v2" (default)
- Changing the input to `QQQ` and pressing Enter reloads the chart with QQQ data
- The logo updates to "QQQ Options · v2"
- The SPY pane toggle label now shows "QQQ"
- Refreshing the page retains the last symbol

- [ ] **Step 4: Run the full backend test suite one final time**

```bash
cd backend && npx vitest run
```

Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/App.vue
git commit -m "feat(frontend): App.vue wires symbol setting end-to-end"
```
