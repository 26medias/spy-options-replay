# SPY Volume Pane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a SPY volume histogram as a separate, independently-toggleable pane positioned immediately below the SPY candlestick pane.

**Architecture:** Volume data (`Bar.v`) is already fetched; no backend changes needed. The existing pane-layout system in `chartPanes.ts` is extended with a `volume` slot. A `HistogramSeries` is added to `ChartStack.vue` using the same mount/apply/watch pattern as the existing SPY and MC series. A "VOL" toggle button is added to `TopBar.vue` and wired through `App.vue` to a new `showVolume` setting persisted in `localStorage`.

**Tech Stack:** Vue 3, TypeScript strict, lightweight-charts v5, @vueuse/core, Vitest

---

## File Map

| File | Change |
|------|--------|
| `frontend/src/lib/chartPanes.ts` | Add `showVolume` to interfaces; insert `volume` slot in layout |
| `frontend/src/lib/chartPanes.test.ts` | Update existing tests (new required field); add volume-specific cases |
| `frontend/src/composables/useSettings.ts` | Add `showVolume: boolean` to `Settings` and `DEFAULTS` |
| `frontend/src/components/ChartStack.vue` | Add `showVolume` prop, `volSeries`, mount/apply/clear/watch |
| `frontend/src/components/TopBar.vue` | Add `update:show-volume` emit and "VOL" toggle button |
| `frontend/src/App.vue` | Add `setShowVolume`, wire to TopBar and ChartStack |

---

## Task 1: Extend chartPanes.ts and update tests (TDD)

**Files:**
- Modify: `frontend/src/lib/chartPanes.ts`
- Modify: `frontend/src/lib/chartPanes.test.ts`

- [ ] **Step 1.1: Update the existing tests to include `showVolume` and add new volume cases**

Replace the full contents of `frontend/src/lib/chartPanes.test.ts` with:

```typescript
import { describe, expect, it } from 'vitest';
import { chartPaneLayout } from './chartPanes';

describe('chartPaneLayout', () => {
    it('keeps option below SPY, volume, and MarketCycle panes when all plots are visible', () => {
        expect(chartPaneLayout({ showSpy: true, showVolume: true, showMc: true, showOption: true })).toEqual({
            spy: 0,
            volume: 1,
            mcFast: 2,
            mcMid: 3,
            mcSlow: 4,
            option: 5,
        });
    });

    it('compacts panes when SPY is hidden so re-enabling cannot share an MC scale', () => {
        expect(chartPaneLayout({ showSpy: false, showVolume: true, showMc: true, showOption: true })).toEqual({
            spy: null,
            volume: 0,
            mcFast: 1,
            mcMid: 2,
            mcSlow: 3,
            option: 4,
        });
    });

    it('moves option below SPY when MarketCycle panes are hidden', () => {
        expect(chartPaneLayout({ showSpy: true, showVolume: false, showMc: false, showOption: true })).toEqual({
            spy: 0,
            volume: null,
            mcFast: null,
            mcMid: null,
            mcSlow: null,
            option: 1,
        });
    });

    it('places volume directly after SPY and before MC panes', () => {
        expect(chartPaneLayout({ showSpy: true, showVolume: true, showMc: true, showOption: false })).toEqual({
            spy: 0,
            volume: 1,
            mcFast: 2,
            mcMid: 3,
            mcSlow: 4,
            option: null,
        });
    });

    it('volume is null when showVolume is false', () => {
        expect(chartPaneLayout({ showSpy: true, showVolume: false, showMc: false, showOption: false })).toEqual({
            spy: 0,
            volume: null,
            mcFast: null,
            mcMid: null,
            mcSlow: null,
            option: null,
        });
    });

    it('volume gets pane 0 when spy is hidden and volume is the only visible pane', () => {
        expect(chartPaneLayout({ showSpy: false, showVolume: true, showMc: false, showOption: false })).toEqual({
            spy: null,
            volume: 0,
            mcFast: null,
            mcMid: null,
            mcSlow: null,
            option: null,
        });
    });
});
```

- [ ] **Step 1.2: Run tests — expect them to fail (TypeScript errors + wrong shape)**

```bash
cd frontend && npx vitest run src/lib/chartPanes.test.ts
```

Expected: failures — `showVolume` is not yet in the interfaces and `volume` key is missing from the return value.

- [ ] **Step 1.3: Update chartPanes.ts to add `showVolume` and `volume`**

Replace the full contents of `frontend/src/lib/chartPanes.ts` with:

```typescript
export interface ChartPaneVisibility {
    showSpy:    boolean;
    showVolume: boolean;
    showMc:     boolean;
    showOption: boolean;
}

export interface ChartPaneLayout {
    spy:    number | null;
    volume: number | null;
    mcFast: number | null;
    mcMid:  number | null;
    mcSlow: number | null;
    option: number | null;
}

export function chartPaneLayout(visibility: ChartPaneVisibility): ChartPaneLayout {
    let nextPane = 0;

    const spy    = visibility.showSpy    ? nextPane++ : null;
    const volume = visibility.showVolume ? nextPane++ : null;
    const mcFast = visibility.showMc     ? nextPane++ : null;
    const mcMid  = visibility.showMc     ? nextPane++ : null;
    const mcSlow = visibility.showMc     ? nextPane++ : null;
    const option = visibility.showOption ? nextPane++ : null;

    return { spy, volume, mcFast, mcMid, mcSlow, option };
}
```

- [ ] **Step 1.4: Run tests — expect them all to pass**

```bash
cd frontend && npx vitest run src/lib/chartPanes.test.ts
```

Expected: 6 tests pass.

- [ ] **Step 1.5: Commit**

```bash
git add frontend/src/lib/chartPanes.ts frontend/src/lib/chartPanes.test.ts
git commit -m "feat(chartPanes): add volume pane slot to layout system"
```

---

## Task 2: Add `showVolume` to settings

**Files:**
- Modify: `frontend/src/composables/useSettings.ts`

- [ ] **Step 2.1: Add `showVolume` field**

In `frontend/src/composables/useSettings.ts`, update the `Settings` interface and `DEFAULTS`:

```typescript
export interface Settings {
    date:        string;
    timeframe:   Timeframe;
    ctype:       ContractType;
    /** Show the SPY candlestick pane. */
    showSpy:     boolean;
    /** Show the SPY volume histogram pane. */
    showVolume:  boolean;
    /** Show the three MarketCycle line panes (fast/mid/slow). */
    showMc:      boolean;
    /** Replay-mode preferences. `playing` and the cursor are NOT persisted. */
    replay:      ReplaySettings;
}

const DEFAULTS: Settings = {
    date:       todayISO(),
    timeframe:  'minute',
    ctype:      'call',
    showSpy:    true,
    showVolume: true,
    showMc:     true,
    replay:     { enabled: false, speedSec: 2.0 },
};
```

- [ ] **Step 2.2: Run the frontend type-check to confirm no new errors**

```bash
cd frontend && npx vue-tsc --noEmit 2>&1 | head -40
```

Expected: errors only from ChartStack.vue (missing prop) and App.vue (missing handler) — that's expected and will be fixed in Tasks 3–5. Zero errors in `useSettings.ts` itself.

- [ ] **Step 2.3: Commit**

```bash
git add frontend/src/composables/useSettings.ts
git commit -m "feat(settings): add showVolume toggle persisted to localStorage"
```

---

## Task 3: Add volume series to ChartStack.vue

**Files:**
- Modify: `frontend/src/components/ChartStack.vue`

- [ ] **Step 3.1: Add the `HistogramSeries` and `HistogramData` imports**

In the `<script setup>` import block at the top of `frontend/src/components/ChartStack.vue`, add `HistogramSeries` and `HistogramData` to the existing `lightweight-charts` import:

```typescript
import {
    createChart,
    CandlestickSeries,
    AreaSeries,
    LineSeries,
    HistogramSeries,
    createSeriesMarkers,
    LineStyle,
    type IChartApi,
    type ISeriesApi,
    type CandlestickData,
    type AreaData,
    type LineData,
    type HistogramData,
    type IPriceLine,
    type ISeriesMarkersPluginApi,
    type SeriesMarker,
    type UTCTimestamp,
    type Time,
    type LogicalRange,
} from 'lightweight-charts';
```

- [ ] **Step 3.2: Add the `showVolume` prop**

In the `defineProps` block, add `showVolume: boolean` after `showMc`:

```typescript
const props = defineProps<{
    spyBars:        Bar[];
    entry:          EntryPoint | null;
    selectedTrade:  TradeRecord | null;
    strike:         number | null;
    optBars:        Bar[];
    entryOptPrice:  number | null;
    mc:             McResponse | null;
    timeframe:      'minute' | 'daily';
    showSpy:        boolean;
    showVolume:     boolean;
    showMc:         boolean;
    canSelectEntry: boolean;
    /** Bumped by useExplorer on a fresh fetch — triggers a one-time refit. */
    dataVersion:    number;
}>();
```

- [ ] **Step 3.3: Add the module-level `volSeries` variable**

After the `mcSlowSeries` declaration, add:

```typescript
let volSeries: ISeriesApi<'Histogram'> | null = null;
```

- [ ] **Step 3.4: Update `currentPaneLayout()` to pass `showVolume`**

Replace the `currentPaneLayout` function:

```typescript
function currentPaneLayout() {
    return chartPaneLayout({
        showSpy:    props.showSpy,
        showVolume: props.showVolume,
        showMc:     props.showMc,
        showOption: props.optBars.length > 0,
    });
}
```

- [ ] **Step 3.5: Add `mountVolumeSeries()`**

After `mountMcSeries()`, add:

```typescript
function mountVolumeSeries() {
    if (!chart || volSeries) return;
    const layout = currentPaneLayout();
    if (layout.volume === null) return;
    volSeries = chart.addSeries(HistogramSeries, {
        priceFormat:      { type: 'volume' },
        priceScaleId:     'vol',
        lastValueVisible: false,
        priceLineVisible: false,
    }, layout.volume);
}
```

- [ ] **Step 3.6: Add `applyVolumeData()`**

After `mountVolumeSeries()`, add:

```typescript
function applyVolumeData() {
    if (!volSeries) return;
    const data: HistogramData[] = props.spyBars.map((b) => ({
        time:  Math.floor(b.t / 1000) as UTCTimestamp,
        value: b.v,
        color: b.c >= b.o ? 'rgba(34,197,94,0.5)' : 'rgba(239,68,68,0.5)',
    }));
    volSeries.setData(data);
}
```

- [ ] **Step 3.7: Update `clearChartRefs()` to null out `volSeries`**

Add `volSeries = null;` to the `clearChartRefs` function body, after `mcSlowSeries = null;`:

```typescript
function clearChartRefs() {
    chart        = null;
    spySeries    = null;
    optSeries    = null;
    spyMarkers   = null;
    entryPriceLn = null;
    entrySpyLn   = null;
    strikeLn     = null;
    tradeEntryLn = null;
    tradeExitLn  = null;
    mcFastSeries = null;
    mcMidSeries  = null;
    mcSlowSeries = null;
    volSeries    = null;
}
```

- [ ] **Step 3.8: Update `makeChart()` to mount volume when enabled**

In `makeChart()`, after the `if (props.showMc) mountMcSeries();` line, add:

```typescript
if (props.showVolume) mountVolumeSeries();
```

- [ ] **Step 3.9: Update `populateChart()` to apply volume data**

In `populateChart()`, after `applyMc();`, add:

```typescript
applyVolumeData();
```

- [ ] **Step 3.10: Add the `showVolume` watcher**

After the `watch(() => props.showMc, ...)` watcher block, add:

```typescript
watch(() => props.showVolume, () => {
    if (!chart) return;
    rebuildChart();
});
```

- [ ] **Step 3.11: Update the `spyBars` watcher to call `applyVolumeData`**

The existing `spyBars` watcher already triggers `applyMc()`. Add `applyVolumeData()` to the same watcher:

```typescript
watch(() => props.spyBars, () => {
    applySpyData();
    applyMarkers();
    applySpyPriceLines();
    applyTradePriceLines();
    applyMc();
    applyVolumeData();
    updateOverlayLines();
}, { deep: false });
```

- [ ] **Step 3.12: Run the frontend type-check**

```bash
cd frontend && npx vue-tsc --noEmit 2>&1 | head -40
```

Expected: errors only in `TopBar.vue` (missing emit) and `App.vue` (missing prop/handler) — none in `ChartStack.vue`.

- [ ] **Step 3.13: Commit**

```bash
git add frontend/src/components/ChartStack.vue
git commit -m "feat(ChartStack): add SPY volume histogram pane"
```

---

## Task 4: Add VOL toggle to TopBar.vue

**Files:**
- Modify: `frontend/src/components/TopBar.vue`

- [ ] **Step 4.1: Add `update:show-volume` to the emits definition**

In the `defineEmits` block of `frontend/src/components/TopBar.vue`, add the new emit after `update:show-mc`:

```typescript
const emit = defineEmits<{
    'clear-error':           [];
    'update:date':           [v: string];
    'update:timeframe':      [v: Timeframe];
    'update:show-spy':       [v: boolean];
    'update:show-volume':    [v: boolean];
    'update:show-mc':        [v: boolean];
    'update:replay-enabled': [v: boolean];
    'update:replay-speed':   [v: number];
    'replay-toggle-play':    [];
    'replay-restart':        [];
}>();
```

- [ ] **Step 4.2: Add the VOL toggle button**

In the template, find the existing SPY/MC toggles group:

```html
<div class="toggles">
    <button
        class="tog"
        :class="{ on: settings.showSpy }"
        title="Show/hide SPY pane"
        @click="emit('update:show-spy', !settings.showSpy)"
    >SPY</button>
    <button
        class="tog"
        :class="{ on: settings.showMc }"
        title="Show/hide MarketCycle panes"
        @click="emit('update:show-mc', !settings.showMc)"
    >MC</button>
</div>
```

Replace it with (VOL inserted between SPY and MC):

```html
<div class="toggles">
    <button
        class="tog"
        :class="{ on: settings.showSpy }"
        title="Show/hide SPY pane"
        @click="emit('update:show-spy', !settings.showSpy)"
    >SPY</button>
    <button
        class="tog"
        :class="{ on: settings.showVolume }"
        title="Show/hide volume pane"
        @click="emit('update:show-volume', !settings.showVolume)"
    >VOL</button>
    <button
        class="tog"
        :class="{ on: settings.showMc }"
        title="Show/hide MarketCycle panes"
        @click="emit('update:show-mc', !settings.showMc)"
    >MC</button>
</div>
```

- [ ] **Step 4.3: Run the frontend type-check**

```bash
cd frontend && npx vue-tsc --noEmit 2>&1 | head -40
```

Expected: errors only in `App.vue` (missing handler + prop) — none in `TopBar.vue`.

- [ ] **Step 4.4: Commit**

```bash
git add frontend/src/components/TopBar.vue
git commit -m "feat(TopBar): add VOL toggle button"
```

---

## Task 5: Wire App.vue and verify

**Files:**
- Modify: `frontend/src/App.vue`

- [ ] **Step 5.1: Add `setShowVolume` handler**

In the `<script setup>` of `frontend/src/App.vue`, add after `setShowSpy`:

```typescript
function setShowVolume(v: boolean) {
    settings.value = { ...settings.value, showVolume: v };
}
```

- [ ] **Step 5.2: Add the event listener and prop to the template**

In the `<TopBar>` element, add after `@update:show-spy="setShowSpy"`:

```html
@update:show-volume="setShowVolume"
```

In the `<ChartStack>` element, add after `:show-spy="settings.showSpy"`:

```html
:show-volume="settings.showVolume"
```

- [ ] **Step 5.3: Run full type-check — expect zero errors**

```bash
cd frontend && npx vue-tsc --noEmit 2>&1 | head -40
```

Expected: no output (zero errors).

- [ ] **Step 5.4: Run all frontend tests — expect all to pass**

```bash
cd frontend && npx vitest run
```

Expected: all tests pass including the 6 chartPanes tests.

- [ ] **Step 5.5: Start the dev server and verify in the browser**

```bash
# In one terminal:
cd backend && npm run dev
# In another terminal:
cd frontend && npm run dev
```

Open `http://localhost:5173`. Verify:
- A volume histogram pane appears below SPY with green/red bars
- The "VOL" button in the top bar toggles the pane on/off
- Toggling "SPY" hides/shows only the SPY candles (volume pane stays if VOL is on)
- Toggling "VOL" hides/shows only the volume pane (SPY pane stays if SPY is on)
- Toggling both off and back on restores both panes
- The MC and option panes are unaffected
- Page refresh preserves the VOL toggle state (persisted to localStorage)

- [ ] **Step 5.6: Commit**

```bash
git add frontend/src/App.vue
git commit -m "feat(App): wire showVolume toggle end-to-end"
```
