# Order Flow Balance Pane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a toggleable "OFB" pane to the ChartStack showing SPY NBBO bid/ask size as mirrored histogram bars (bid up green, ask down red), minute-mode only.

**Architecture:** New backend `/orderflow` route fetches Polygon `/v3/quotes/SPY` ticks for the trading day (9:30–16:00 ET), aggregates to one end-of-minute snapshot per minute bucket, and returns `{ t, bid, ask }[]`. Frontend mirrors the existing MarketCycle pattern: fire-and-forget fetch in `loadSpy`, replay-clipped via `clipBarsToCursor`, toggled via a new `OFB` button in TopBar, rendered as two `HistogramSeries` (bid positive, ask negative) in a new ChartStack pane.

**Tech Stack:** Hono (backend), Vue 3 + Vite + `lightweight-charts` v5 (frontend), Vitest (tests), TypeScript strict mode both sides.

---

## File Map

| File | Action | Responsibility |
|------|--------|----------------|
| `backend/src/routes/orderflow.ts` | Create | Fetch + aggregate NBBO ticks |
| `backend/tests/orderflow.test.ts` | Create | Route unit tests |
| `backend/src/index.ts` | Modify | Register `/orderflow` route |
| `frontend/src/composables/useApi.ts` | Modify | `OrderflowBar` type + `fetchOrderflow` |
| `frontend/src/composables/useSettings.ts` | Modify | `showOrderflow` persisted setting |
| `frontend/src/composables/useExplorer.ts` | Modify | `orderflow` ref + `visibleOrderflow` computed |
| `frontend/src/lib/chartPanes.ts` | Modify | `showOrderflow` visibility flag + `orderflow` pane slot |
| `frontend/src/lib/chartPanes.test.ts` | Modify | Update all tests for new field |
| `frontend/src/components/TopBar.vue` | Modify | `OFB` toggle button |
| `frontend/src/App.vue` | Modify | Wire `update:show-orderflow` + pass props |
| `frontend/src/components/ChartStack.vue` | Modify | Two mirrored HistogramSeries |

---

## Task 1: Backend route (TDD)

**Files:**
- Create: `backend/src/routes/orderflow.ts`
- Create: `backend/tests/orderflow.test.ts`

- [ ] **Step 1.1: Write the failing tests**

Create `backend/tests/orderflow.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index.js';

describe('/orderflow', () => {
    beforeEach(() => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.restoreAllMocks();
    });

    it('returns 400 when date is missing', async () => {
        const r = await app.request('/orderflow?timeframe=minute');
        expect(r.status).toBe(400);
    });

    it('returns [] for daily timeframe without calling fetch', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch');
        const r = await app.request('/orderflow?date=2026-04-15&timeframe=daily');
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual([]);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('aggregates ticks into 1-minute buckets, last tick per bucket wins', async () => {
        // 2026-04-15 is EDT (UTC-4). 9:30 ET = 13:30 UTC.
        // Bucket boundaries (ms):
        //   1744896600000 = 2026-04-15T13:30:00Z (9:30 ET)
        //   1744896660000 = 2026-04-15T13:31:00Z (9:31 ET)
        //   1744896720000 = 2026-04-15T13:32:00Z (9:32 ET)
        const mockQuotes = {
            results: [
                // Two ticks in the 9:30 bucket — the second (bid=200, ask=120) wins
                { t: 1744896605000000000, bid_size: 100, ask_size: 150 }, // 9:30:05 ET
                { t: 1744896645000000000, bid_size: 200, ask_size: 120 }, // 9:30:45 ET
                { t: 1744896690000000000, bid_size:  50, ask_size:  80 }, // 9:31:30 ET
                { t: 1744896720000000000, bid_size: 300, ask_size: 250 }, // 9:32:00 ET
            ],
        };

        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
            new Response(JSON.stringify(mockQuotes), { status: 200 }),
        );

        const r = await app.request('/orderflow?date=2026-04-15&timeframe=minute');
        expect(r.status).toBe(200);

        const body = (await r.json()) as { t: number; bid: number; ask: number }[];
        expect(body).toHaveLength(3);
        expect(body[0]).toEqual({ t: 1744896600000, bid: 200, ask: 120 });
        expect(body[1]).toEqual({ t: 1744896660000, bid:  50, ask:  80 });
        expect(body[2]).toEqual({ t: 1744896720000, bid: 300, ask: 250 });
    });

    it('returns [] when upstream returns no results', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
            new Response(JSON.stringify({ results: [] }), { status: 200 }),
        );
        const r = await app.request('/orderflow?date=2026-04-15&timeframe=minute');
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual([]);
    });
});
```

- [ ] **Step 1.2: Run tests — verify they fail**

```bash
cd backend && npx vitest run tests/orderflow.test.ts
```

Expected: test file errors because the route doesn't exist yet (import fails or route returns 404).

- [ ] **Step 1.3: Implement the route**

Create `backend/src/routes/orderflow.ts`:

```ts
import { Hono } from 'hono';
import { massive } from '../massive.js';

export const orderflow = new Hono();

const ET_HOUR = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    hour12: false,
});

/**
 * Returns the UTC millisecond timestamp for HH:MM ET on a YYYY-MM-DD date.
 * Handles DST via Intl: formats the naive UTC instant in ET to infer the offset.
 */
function etMs(date: string, hour: number, minute: number): number {
    const [y, m, d] = date.split('-').map(Number);
    const naiveMs = Date.UTC(y, m - 1, d, hour, minute, 0);
    const etHour = Number(ET_HOUR.format(new Date(naiveMs))) % 24;
    const offsetHours = (hour - etHour + 24) % 24;
    return naiveMs + offsetHours * 3_600_000;
}

type QuoteTick = { t: number; bid_size: number; ask_size: number };
export type OrderflowBar = { t: number; bid: number; ask: number };

orderflow.get('/', async (c) => {
    const date = c.req.query('date');
    const tf = c.req.query('timeframe') ?? 'daily';
    if (!date) return c.json({ message: 'date required' }, 400);

    if (tf !== 'minute') return c.json([]);

    const gteMs = etMs(date, 9, 30);
    const lteMs = etMs(date, 16, 0);

    const data = await massive<QuoteTick>('/v3/quotes/SPY', {
        'timestamp.gte': gteMs * 1_000_000,
        'timestamp.lte': lteMs * 1_000_000,
        sort: 'asc',
        limit: 50000,
    });

    const ticks = data.results ?? [];

    // Group ticks by 1-minute bucket; later ticks overwrite earlier ones
    // so the last quote in each minute is what's stored.
    const buckets = new Map<number, QuoteTick>();
    for (const tick of ticks) {
        const bucketMs = Math.floor(tick.t / 1_000_000 / 60_000) * 60_000;
        buckets.set(bucketMs, tick);
    }

    const bars: OrderflowBar[] = Array.from(buckets.entries())
        .sort(([a], [b]) => a - b)
        .map(([t, tick]) => ({ t, bid: tick.bid_size, ask: tick.ask_size }));

    return c.json(bars);
});
```

- [ ] **Step 1.4: Run tests — verify they pass**

```bash
cd backend && npx vitest run tests/orderflow.test.ts
```

Expected: 4 tests pass.

- [ ] **Step 1.5: Commit**

```bash
git add backend/src/routes/orderflow.ts backend/tests/orderflow.test.ts
git commit -m "feat(backend): add /orderflow route aggregating SPY NBBO ticks by minute"
```

---

## Task 2: Register the route

**Files:**
- Modify: `backend/src/index.ts`

- [ ] **Step 2.1: Register `/orderflow` in index.ts**

Add after the last `import` of a route and after the last `app.route(...)` call:

```ts
// Add to imports (after existing route imports):
import { orderflow } from './routes/orderflow.js';

// Add after app.route('/marketcycle', marketcycle):
app.route('/orderflow', orderflow);
```

The full imports block becomes:
```ts
import { spy } from './routes/spy.js';
import { expiry } from './routes/expiry.js';
import { strikes } from './routes/strikes.js';
import { option } from './routes/option.js';
import { marketcycle } from './routes/marketcycle.js';
import { orderflow } from './routes/orderflow.js';
```

And the routes block:
```ts
app.route('/spy', spy);
app.route('/expiry', expiry);
app.route('/strikes', strikes);
app.route('/option', option);
app.route('/marketcycle', marketcycle);
app.route('/orderflow', orderflow);
```

- [ ] **Step 2.2: Run full backend test suite**

```bash
cd backend && npm test
```

Expected: all existing tests still pass, orderflow tests pass.

- [ ] **Step 2.3: Commit**

```bash
git add backend/src/index.ts
git commit -m "feat(backend): register /orderflow route"
```

---

## Task 3: Frontend type and fetch function

**Files:**
- Modify: `frontend/src/composables/useApi.ts`

- [ ] **Step 3.1: Add `OrderflowBar` type and `fetchOrderflow`**

Append to `frontend/src/composables/useApi.ts`:

```ts
export type OrderflowBar = { t: number; bid: number; ask: number };

export function fetchOrderflow(
    date: string,
    timeframe: 'minute' | 'daily',
): Promise<OrderflowBar[]> {
    return get<OrderflowBar[]>(`/orderflow?date=${date}&timeframe=${timeframe}`);
}
```

- [ ] **Step 3.2: Type-check**

```bash
cd frontend && npm run build 2>&1 | head -30
```

Expected: no new type errors.

- [ ] **Step 3.3: Commit**

```bash
git add frontend/src/composables/useApi.ts
git commit -m "feat(frontend): add OrderflowBar type and fetchOrderflow"
```

---

## Task 4: Settings + Explorer state

**Files:**
- Modify: `frontend/src/composables/useSettings.ts`
- Modify: `frontend/src/composables/useExplorer.ts`

- [ ] **Step 4.1: Add `showOrderflow` to `useSettings.ts`**

In `useSettings.ts`, add `showOrderflow: boolean` to the `Settings` interface and `DEFAULTS`:

```ts
export interface Settings {
    date:          string;
    timeframe:     Timeframe;
    ctype:         ContractType;
    showSpy:       boolean;
    showVolume:    boolean;
    showMc:        boolean;
    showOrderflow: boolean;   // ← new
    replay:        ReplaySettings;
}

const DEFAULTS: Settings = {
    date:          todayISO(),
    timeframe:     'minute',
    ctype:         'call',
    showSpy:       true,
    showVolume:    true,
    showMc:        true,
    showOrderflow: false,     // ← new
    replay:        { enabled: false, speedSec: 2.0 },
};
```

- [ ] **Step 4.2: Add `orderflow` ref and `visibleOrderflow` computed to `useExplorer.ts`**

At the top of `useExplorer.ts`, add `fetchOrderflow, type OrderflowBar` to the import from `./useApi`:

```ts
import {
    fetchSpy,
    fetchExpiry,
    fetchStrikes,
    fetchOption,
    fetchMarketcycle,
    fetchOrderflow,
    type Bar,
    type McResponse,
    type OrderflowBar,
} from './useApi';
```

In the body of `useExplorer`, after the `mc` ref declaration (around line 52), add:

```ts
const orderflow = ref<OrderflowBar[]>([]);
```

After the `visibleMc` computed (around line 98), add:

```ts
const visibleOrderflow = computed<OrderflowBar[]>(() =>
    clipBarsToCursor(orderflow.value, effectiveCursor.value),
);
```

(`clipBarsToCursor` is already imported from `../lib/replay`.)

- [ ] **Step 4.3: Clear and fire-and-forget fetch in `loadSpy`**

In `loadSpy`, find the line `mc.value = null;` and add the orderflow reset immediately after it:

```ts
mc.value = null;
orderflow.value = [];    // ← add this line
```

Then, after the existing MC fire-and-forget block inside the `try`, add:

```ts
void fetchOrderflow(s.date, s.timeframe)
    .then((data) => { if (seq === spySeq) orderflow.value = data; })
    .catch((e) => {
        console.warn('[useExplorer] orderflow fetch failed:', e);
        if (seq === spySeq) orderflow.value = [];
    });
```

- [ ] **Step 4.4: Expose in return object**

In the `return { ... }` at the bottom of `useExplorer`, add `orderflow, visibleOrderflow`:

```ts
return {
    spyBars, entry, mc,
    visibleSpyBars, visibleOptBars, visibleMc,
    orderflow, visibleOrderflow,          // ← new
    currentReplayBar, selectedTrade,
    // ... rest unchanged
};
```

- [ ] **Step 4.5: Type-check**

```bash
cd frontend && npm run build 2>&1 | head -30
```

Expected: no new type errors.

- [ ] **Step 4.6: Commit**

```bash
git add frontend/src/composables/useSettings.ts frontend/src/composables/useExplorer.ts
git commit -m "feat(frontend): add showOrderflow setting and orderflow state in useExplorer"
```

---

## Task 5: Chart pane layout

**Files:**
- Modify: `frontend/src/lib/chartPanes.ts`
- Modify: `frontend/src/lib/chartPanes.test.ts`

- [ ] **Step 5.1: Update `chartPanes.ts`**

Replace the entire file content with:

```ts
export interface ChartPaneVisibility {
	showSpy:       boolean;
	showVolume:    boolean;
	showMc:        boolean;
	showOption:    boolean;
	showOrderflow: boolean;
}

export interface ChartPaneLayout {
	spy:       number | null;
	volume:    number | null;
	mcFast:    number | null;
	mcMid:     number | null;
	mcSlow:    number | null;
	option:    number | null;
	orderflow: number | null;
}

export function chartPaneLayout(visibility: ChartPaneVisibility): ChartPaneLayout {
	let nextPane = 0;

	const spy       = visibility.showSpy       ? nextPane++ : null;
	const volume    = visibility.showVolume    ? nextPane++ : null;
	const mcFast    = visibility.showMc        ? nextPane++ : null;
	const mcMid     = visibility.showMc        ? nextPane++ : null;
	const mcSlow    = visibility.showMc        ? nextPane++ : null;
	const option    = visibility.showOption    ? nextPane++ : null;
	const orderflow = visibility.showOrderflow ? nextPane++ : null;

	return { spy, volume, mcFast, mcMid, mcSlow, option, orderflow };
}
```

- [ ] **Step 5.2: Update `chartPanes.test.ts`**

Every existing call to `chartPaneLayout({ ... })` must add `showOrderflow: false`. Also add one new test for when `showOrderflow: true`.

Replace the entire test file with:

```ts
import { describe, expect, it } from 'vitest';
import { chartPaneLayout } from './chartPanes';

describe('chartPaneLayout', () => {
	it('keeps option below SPY, volume, and MarketCycle panes when all plots are visible', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: true, showMc: true, showOption: true, showOrderflow: false,
		})).toEqual({
			spy: 0, volume: 1, mcFast: 2, mcMid: 3, mcSlow: 4, option: 5, orderflow: null,
		});
	});

	it('compacts panes when SPY is hidden so re-enabling cannot share an MC scale', () => {
		expect(chartPaneLayout({
			showSpy: false, showVolume: true, showMc: true, showOption: true, showOrderflow: false,
		})).toEqual({
			spy: null, volume: 0, mcFast: 1, mcMid: 2, mcSlow: 3, option: 4, orderflow: null,
		});
	});

	it('moves option below SPY when MarketCycle panes are hidden', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: false, showMc: false, showOption: true, showOrderflow: false,
		})).toEqual({
			spy: 0, volume: null, mcFast: null, mcMid: null, mcSlow: null, option: 1, orderflow: null,
		});
	});

	it('places volume directly after SPY and before MC panes', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: true, showMc: true, showOption: false, showOrderflow: false,
		})).toEqual({
			spy: 0, volume: 1, mcFast: 2, mcMid: 3, mcSlow: 4, option: null, orderflow: null,
		});
	});

	it('volume is null when showVolume is false', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: false, showMc: false, showOption: false, showOrderflow: false,
		})).toEqual({
			spy: 0, volume: null, mcFast: null, mcMid: null, mcSlow: null, option: null, orderflow: null,
		});
	});

	it('volume gets pane 0 when spy is hidden and volume is the only visible pane', () => {
		expect(chartPaneLayout({
			showSpy: false, showVolume: true, showMc: false, showOption: false, showOrderflow: false,
		})).toEqual({
			spy: null, volume: 0, mcFast: null, mcMid: null, mcSlow: null, option: null, orderflow: null,
		});
	});

	it('orderflow is slotted after option when both are visible', () => {
		expect(chartPaneLayout({
			showSpy: true, showVolume: false, showMc: false, showOption: true, showOrderflow: true,
		})).toEqual({
			spy: 0, volume: null, mcFast: null, mcMid: null, mcSlow: null, option: 1, orderflow: 2,
		});
	});

	it('orderflow gets pane 0 when it is the only visible pane', () => {
		expect(chartPaneLayout({
			showSpy: false, showVolume: false, showMc: false, showOption: false, showOrderflow: true,
		})).toEqual({
			spy: null, volume: null, mcFast: null, mcMid: null, mcSlow: null, option: null, orderflow: 0,
		});
	});
});
```

- [ ] **Step 5.3: Patch `currentPaneLayout()` in `ChartStack.vue` to avoid a type error**

`chartPaneLayout` now requires `showOrderflow`. `currentPaneLayout()` in `ChartStack.vue` calls it and must pass the field. Add `showOrderflow: false` as a temporary placeholder — Task 8 replaces it with the real prop.

Find `currentPaneLayout()` in `ChartStack.vue` (around line 110) and update it:

```ts
function currentPaneLayout() {
    return chartPaneLayout({
        showSpy:       props.showSpy,
        showVolume:    props.showVolume,
        showMc:        props.showMc,
        showOption:    props.optBars.length > 0,
        showOrderflow: false,   // temporary — replaced with props.showOrderflow in Task 8
    });
}
```

- [ ] **Step 5.4: Run frontend tests**

```bash
cd frontend && npx vitest run src/lib/chartPanes.test.ts
```

Expected: 8 tests pass.

- [ ] **Step 5.5: Commit**

```bash
git add frontend/src/lib/chartPanes.ts frontend/src/lib/chartPanes.test.ts frontend/src/components/ChartStack.vue
git commit -m "feat(frontend): add orderflow pane slot to chartPaneLayout"
```

---

## Task 6: TopBar OFB button

**Files:**
- Modify: `frontend/src/components/TopBar.vue`

- [ ] **Step 6.1: Add emit and button**

In `TopBar.vue`, add `'update:show-orderflow': [v: boolean];` to the `defineEmits` block, after the `show-mc` entry:

```ts
const emit = defineEmits<{
    'clear-error': [];
    'update:date':            [v: string];
    'update:timeframe':       [v: Timeframe];
    'update:show-spy':        [v: boolean];
    'update:show-volume':     [v: boolean];
    'update:show-mc':         [v: boolean];
    'update:show-orderflow':  [v: boolean];   // ← new
    'update:replay-enabled':  [v: boolean];
    'update:replay-speed':    [v: number];
    'replay-toggle-play':     [];
    'replay-restart':         [];
}>();
```

In the template, inside the second `<div class="toggles">` (the one containing SPY/VOL/MC), add the OFB button after MC:

```html
<button
    class="tog"
    :class="{ on: settings.showOrderflow }"
    :disabled="settings.timeframe !== 'minute'"
    :title="settings.timeframe === 'minute'
        ? 'Show/hide order flow balance pane'
        : 'Order flow is minute-only'"
    @click="emit('update:show-orderflow', !settings.showOrderflow)"
>OFB</button>
```

- [ ] **Step 6.2: Type-check**

```bash
cd frontend && npm run build 2>&1 | head -30
```

Expected: TypeScript reports that `App.vue` is not yet handling `update:show-orderflow` — that's fine; fix it in Task 7.

- [ ] **Step 6.3: Commit**

```bash
git add frontend/src/components/TopBar.vue
git commit -m "feat(TopBar): add OFB toggle button"
```

---

## Task 7: App.vue wiring

**Files:**
- Modify: `frontend/src/App.vue`

- [ ] **Step 7.1: Add handler function**

After `setShowMc`, add:

```ts
function setShowOrderflow(v: boolean) {
    settings.value = { ...settings.value, showOrderflow: v };
}
```

- [ ] **Step 7.2: Wire event in template**

In the `<TopBar>` element, add after `@update:show-mc="setShowMc"`:

```html
@update:show-orderflow="setShowOrderflow"
```

- [ ] **Step 7.3: Pass props to ChartStack**

In the `<ChartStack>` element, add after `:show-mc="settings.showMc"`:

```html
:show-orderflow="settings.showOrderflow"
:orderflow="explorer.visibleOrderflow.value"
```

- [ ] **Step 7.4: Type-check**

```bash
cd frontend && npm run build 2>&1 | head -30
```

Expected: errors about `show-orderflow` and `orderflow` props not existing on ChartStack yet — fix in Task 8.

- [ ] **Step 7.5: Commit**

```bash
git add frontend/src/App.vue
git commit -m "feat(App): wire showOrderflow toggle end-to-end"
```

---

## Task 8: ChartStack pane

**Files:**
- Modify: `frontend/src/components/ChartStack.vue`

- [ ] **Step 8.1: Import `OrderflowBar` type**

In the `<script setup lang="ts">` block, update the import from `../composables/useApi`:

```ts
import type { Bar, McResponse, OrderflowBar } from '../composables/useApi';
```

- [ ] **Step 8.2: Add props**

In `defineProps<{ ... }>()`, add after `dataVersion`:

```ts
showOrderflow: boolean;
orderflow:     OrderflowBar[];
```

- [ ] **Step 8.3: Declare series refs**

After `let volSeries: ISeriesApi<'Histogram'> | null = null;`, add:

```ts
let ofbBidSeries: ISeriesApi<'Histogram'> | null = null;
let ofbAskSeries: ISeriesApi<'Histogram'> | null = null;
```

- [ ] **Step 8.4: Add to `clearChartRefs()`**

At the end of `clearChartRefs()`, add:

```ts
ofbBidSeries = null;
ofbAskSeries = null;
```

- [ ] **Step 8.5: Add `mountOrderflowSeries()`**

After `mountVolumeSeries()`, add:

```ts
function mountOrderflowSeries() {
    if (!chart || ofbBidSeries) return;
    const layout = currentPaneLayout();
    if (layout.orderflow === null) return;
    const seriesOpts = {
        priceFormat:      { type: 'volume' as const },
        lastValueVisible: false,
        priceLineVisible: false,
        priceScaleId:     'right',
    };
    ofbBidSeries = chart.addSeries(HistogramSeries, seriesOpts, layout.orderflow);
    ofbAskSeries = chart.addSeries(HistogramSeries, seriesOpts, layout.orderflow);
    ofbBidSeries.createPriceLine({
        price:            0,
        color:            'rgba(148,163,184,0.3)',
        lineStyle:        LineStyle.Solid,
        lineWidth:        1,
        axisLabelVisible: false,
        title:            '',
    });
}
```

- [ ] **Step 8.6: Add `applyOrderflowData()`**

After `applyVolumeData()`, add:

```ts
function applyOrderflowData() {
    if (!ofbBidSeries || !ofbAskSeries) return;
    if (!props.orderflow.length) {
        ofbBidSeries.setData([]);
        ofbAskSeries.setData([]);
        return;
    }
    const peak = props.orderflow.reduce((m, b) => Math.max(m, b.bid, b.ask), 0) || 1;
    const autoscale = () => ({ priceRange: { minValue: -peak, maxValue: peak } });
    ofbBidSeries.applyOptions({ autoscaleInfoProvider: autoscale });
    ofbAskSeries.applyOptions({ autoscaleInfoProvider: autoscale });
    ofbBidSeries.setData(
        props.orderflow.map((b) => ({
            time:  Math.floor(b.t / 1000) as UTCTimestamp,
            value: b.bid,
            color: 'rgba(34,197,94,0.65)',
        })),
    );
    ofbAskSeries.setData(
        props.orderflow.map((b) => ({
            time:  Math.floor(b.t / 1000) as UTCTimestamp,
            value: -b.ask,
            color: 'rgba(239,68,68,0.65)',
        })),
    );
}
```

- [ ] **Step 8.7: Replace the `showOrderflow: false` placeholder in `currentPaneLayout()`**

Find the `currentPaneLayout()` function added in Task 5.3 and change `showOrderflow: false` to `props.showOrderflow`:

```ts
function currentPaneLayout() {
    return chartPaneLayout({
        showSpy:       props.showSpy,
        showVolume:    props.showVolume,
        showMc:        props.showMc,
        showOption:    props.optBars.length > 0,
        showOrderflow: props.showOrderflow,   // ← replaces the Task 5.3 placeholder
    });
}
```

- [ ] **Step 8.8: Mount in `makeChart()`**

After `if (props.showVolume) mountVolumeSeries();`, add:

```ts
if (props.showOrderflow) mountOrderflowSeries();
```

- [ ] **Step 8.9: Apply in `populateChart()`**

After `applyVolumeData();`, add:

```ts
applyOrderflowData();
```

- [ ] **Step 8.10: Add watches**

After the `watch(() => props.showVolume, ...)` block, add:

```ts
watch(() => props.showOrderflow, () => {
    if (!chart) return;
    rebuildChart();
});

watch(() => props.orderflow, applyOrderflowData, { deep: false });
```

- [ ] **Step 8.11: Type-check and build**

```bash
cd frontend && npm run build 2>&1 | head -40
```

Expected: build succeeds with no errors.

- [ ] **Step 8.12: Commit**

```bash
git add frontend/src/components/ChartStack.vue
git commit -m "feat(ChartStack): add OFB mirrored bid/ask histogram pane"
```

---

## Task 9: Smoke test in browser

- [ ] **Step 9.1: Start both servers**

In terminal 1:
```bash
cd backend && npm run dev
```

In terminal 2:
```bash
cd frontend && npm run dev
```

- [ ] **Step 9.2: Verify OFB toggle appears and is disabled in daily mode**

Open `http://localhost:5173`. Switch to **Daily** timeframe. Confirm the `OFB` button appears greyed out (disabled).

- [ ] **Step 9.3: Verify pane appears in minute mode**

Switch to **Minute** timeframe. Click `OFB` to enable. Confirm a new pane appears below the option pane with green bars above the zero line and red bars below. Bars should be present for the 9:30–16:00 window.

- [ ] **Step 9.4: Verify replay clipping**

Enable **Replay** mode. Play forward through the day. Confirm OFB bars appear and disappear as the cursor advances (no future bars shown ahead of the cursor).

- [ ] **Step 9.5: Verify daily mode shows no pane**

Switch to **Daily** timeframe. Confirm the OFB pane is not present even if the toggle is on (since the backend returns `[]`).
