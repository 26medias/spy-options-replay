# Replay mode & chart-visibility toggles — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add three frontend-only features to the SPY options replay tool — toggles to show/hide the SPY pane and the MarketCycle pane group, plus a minute-only Replay mode that ticks candles one at a time starting at 9:30 ET so users can fake-trade without look-ahead bias.

**Architecture:** Cursor lives in `useExplorer` (single source of truth). Pure helpers in `frontend/src/lib/replay.ts` cover advancement and clipping; they're unit-tested with Vitest. `ChartStack` consumes `visibleSpyBars` / `visibleOptBars` / `visibleMc` computed refs and toggles its series via fine-grained `addSeries` / `removeSeries`. `useSettings` grows three persisted fields (`showSpy`, `showMc`, `replay`); `playing` and `cursorTs` are session-only.

**Tech Stack:** Vue 3 + `<script setup>`, Vite, TypeScript (strict), `lightweight-charts` v5, `@vueuse/core`'s `useStorage`, **Vitest** (added in Task 1).

---

## File map

- **Create:**
    - `frontend/src/lib/replay.ts` — pure cursor + clipping helpers.
    - `frontend/src/lib/replay.test.ts` — Vitest tests for the helpers.
- **Modify:**
    - `frontend/package.json` — add Vitest dev dep + `test` script.
    - `frontend/vite.config.ts` — declare Vitest config block.
    - `frontend/src/composables/useSettings.ts` — extend `Settings` type & defaults.
    - `frontend/src/composables/useExplorer.ts` — replay state, visible* computeds, engine, restart, watchers.
    - `frontend/src/components/ChartStack.vue` — switch to visible* props, add `showSpy` / `showMc` props with watchers.
    - `frontend/src/components/StatsPanel.vue` — clip max gain/loss source to visible option bars.
    - `frontend/src/components/TopBar.vue` — view toggles, Replay toggle, replay controls.
    - `frontend/src/App.vue` — pass new props/handlers, bind `Space` keyboard shortcut, auto-disable replay on timeframe change.

---

### Task 1: Set up Vitest

**Files:**
- Modify: `frontend/package.json`
- Modify: `frontend/vite.config.ts`

- [ ] **Step 1: Install Vitest**

Run from `frontend/`:
```bash
npm install --save-dev vitest@^2.1.0
```

- [ ] **Step 2: Add test scripts to `package.json`**

Edit `frontend/package.json`:

```json
{
  "name": "findata-frontend",
  "version": "1.0.0",
  "type": "module",
  "private": true,
  "scripts": {
    "dev": "vite",
    "build": "vue-tsc -b && vite build",
    "preview": "vite preview",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "vue": "^3.5.0",
    "lightweight-charts": "^5.0.0",
    "@vueuse/core": "^11.0.0"
  },
  "devDependencies": {
    "@vitejs/plugin-vue": "^5.1.0",
    "typescript": "^5.5.0",
    "vite": "^5.4.0",
    "vitest": "^2.1.0",
    "vue-tsc": "^2.1.0"
  }
}
```

- [ ] **Step 3: Add Vitest config to `vite.config.ts`**

Replace `frontend/vite.config.ts` with:

```ts
/// <reference types="vitest" />
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
    plugins: [vue()],
    server: {
        port: 5173,
    },
    test: {
        // Pure-TS tests only — no JSDOM environment needed.
        environment: 'node',
        include: ['src/**/*.test.ts'],
    },
});
```

- [ ] **Step 4: Verify Vitest runs (no tests yet)**

Run from `frontend/`:
```bash
npm test
```
Expected: exit 0 with "No test files found, exiting with code 0" or similar — Vitest is wired up.

- [ ] **Step 5: Commit**

```bash
git add frontend/package.json frontend/package-lock.json frontend/vite.config.ts
git commit -m "test: add Vitest scaffolding for frontend"
```

---

### Task 2: Pure helper — `nextBarAfter`

**Files:**
- Create: `frontend/src/lib/replay.ts`
- Create: `frontend/src/lib/replay.test.ts`

- [ ] **Step 1: Write the failing test**

Create `frontend/src/lib/replay.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { nextBarAfter } from './replay';

describe('nextBarAfter', () => {
    const bars = [
        { t: 100 }, { t: 200 }, { t: 300 }, { t: 400 },
    ];

    it('returns the first bar when cursor is null', () => {
        expect(nextBarAfter(null, bars)).toBe(100);
    });

    it('returns the first bar strictly after the cursor', () => {
        expect(nextBarAfter(150, bars)).toBe(200);
        expect(nextBarAfter(200, bars)).toBe(300);
        expect(nextBarAfter(399, bars)).toBe(400);
    });

    it('returns null when no bar is strictly after the cursor', () => {
        expect(nextBarAfter(400, bars)).toBeNull();
        expect(nextBarAfter(500, bars)).toBeNull();
    });

    it('returns null on an empty bar list', () => {
        expect(nextBarAfter(null, [])).toBeNull();
        expect(nextBarAfter(100, [])).toBeNull();
    });
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run from `frontend/`:
```bash
npm test -- replay
```
Expected: FAIL — module `./replay` not found.

- [ ] **Step 3: Implement `nextBarAfter`**

Create `frontend/src/lib/replay.ts`:

```ts
/**
 * Replay-mode helpers. Pure functions only — no Vue imports — so they
 * can be exhaustively unit-tested in `replay.test.ts`.
 */

/**
 * Returns the timestamp of the first bar strictly after `ts`, or `null`
 * if there is none. When `ts` is null, returns the first bar's timestamp
 * (or null if `bars` is empty).
 *
 * Bars are assumed to be sorted ascending by `t` (the existing API
 * contract — both SPY and option arrays come back sorted).
 */
export function nextBarAfter(
    ts: number | null,
    bars: { t: number }[],
): number | null {
    if (ts === null) {
        return bars.length ? bars[0].t : null;
    }
    for (const b of bars) {
        if (b.t > ts) return b.t;
    }
    return null;
}
```

- [ ] **Step 4: Run the test and confirm it passes**

Run from `frontend/`:
```bash
npm test -- replay
```
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/replay.ts frontend/src/lib/replay.test.ts
git commit -m "feat(replay): add nextBarAfter pure helper"
```

---

### Task 3: Pure helper — `tickReducer` (engine state machine)

**Files:**
- Modify: `frontend/src/lib/replay.ts`
- Modify: `frontend/src/lib/replay.test.ts`

- [ ] **Step 1: Add the failing test**

Append to `frontend/src/lib/replay.test.ts`:

```ts
import { tickReducer, type ReplayState } from './replay';

describe('tickReducer', () => {
    const bars = [{ t: 100 }, { t: 200 }, { t: 300 }];

    it('advances cursor to the next bar', () => {
        const state: ReplayState = { cursorTs: 100, playing: true };
        expect(tickReducer(state, bars)).toEqual({ cursorTs: 200, playing: true });
    });

    it('starts at the first bar when cursor is null', () => {
        const state: ReplayState = { cursorTs: null, playing: true };
        expect(tickReducer(state, bars)).toEqual({ cursorTs: 100, playing: true });
    });

    it('stops playing and pins cursor when no next bar exists', () => {
        const state: ReplayState = { cursorTs: 300, playing: true };
        expect(tickReducer(state, bars)).toEqual({ cursorTs: 300, playing: false });
    });

    it('walks the full list step by step', () => {
        let s: ReplayState = { cursorTs: null, playing: true };
        const seen: (number | null)[] = [];
        // Advance until playing flips off.
        for (let i = 0; i < 10 && s.playing; i++) {
            s = tickReducer(s, bars);
            seen.push(s.cursorTs);
        }
        expect(seen).toEqual([100, 200, 300, 300]);
        expect(s.playing).toBe(false);
    });
});
```

- [ ] **Step 2: Run and confirm failure**

Run from `frontend/`:
```bash
npm test -- replay
```
Expected: FAIL — `tickReducer` / `ReplayState` not exported.

- [ ] **Step 3: Implement `tickReducer`**

Append to `frontend/src/lib/replay.ts`:

```ts
export interface ReplayState {
    cursorTs: number | null;
    playing:  boolean;
}

/**
 * Pure state transition for one replay tick. The engine in `useExplorer`
 * wraps a `setTimeout` around this function — keeping the transition pure
 * means the cursor logic is fully covered without timer plumbing.
 *
 * - On a normal advance, returns the next bar's timestamp; `playing`
 *   carries through unchanged.
 * - When there is no next bar (end of session), pins the cursor to its
 *   current value and flips `playing` to false ("auto-pause, stay revealed").
 */
export function tickReducer(
    state: ReplayState,
    bars:  { t: number }[],
): ReplayState {
    const next = nextBarAfter(state.cursorTs, bars);
    if (next === null) {
        return { cursorTs: state.cursorTs, playing: false };
    }
    return { cursorTs: next, playing: state.playing };
}
```

- [ ] **Step 4: Run and confirm pass**

Run from `frontend/`:
```bash
npm test -- replay
```
Expected: PASS, 8 tests total.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/replay.ts frontend/src/lib/replay.test.ts
git commit -m "feat(replay): add tickReducer state-machine helper"
```

---

### Task 4: Pure helpers — clipping bars and MC

**Files:**
- Modify: `frontend/src/lib/replay.ts`
- Modify: `frontend/src/lib/replay.test.ts`

- [ ] **Step 1: Add the failing tests**

Append to `frontend/src/lib/replay.test.ts`:

```ts
import { clipBarsToCursor, clipMcToCursor } from './replay';

describe('clipBarsToCursor', () => {
    const bars = [{ t: 100 }, { t: 200 }, { t: 300 }];

    it('returns input untouched when cursor is null', () => {
        expect(clipBarsToCursor(bars, null)).toBe(bars);
    });

    it('returns bars with t <= cursor', () => {
        expect(clipBarsToCursor(bars, 250)).toEqual([{ t: 100 }, { t: 200 }]);
        expect(clipBarsToCursor(bars, 300)).toEqual(bars);
    });

    it('returns empty when cursor is before all bars', () => {
        expect(clipBarsToCursor(bars, 50)).toEqual([]);
    });

    it('returns empty when input is empty', () => {
        expect(clipBarsToCursor([], 100)).toEqual([]);
    });
});

describe('clipMcToCursor', () => {
    const mc = {
        fast: [{ t: 100, v: 10 }, { t: 200, v: 20 }, { t: 300, v: 30 }],
        mid:  [{ t: 50,  v: 5  }, { t: 250, v: 25 }],
        slow: [{ t: 0,   v: 0  }],
    };

    it('returns input untouched when cursor is null', () => {
        expect(clipMcToCursor(mc, null)).toBe(mc);
    });

    it('returns null when input is null', () => {
        expect(clipMcToCursor(null, 200)).toBeNull();
    });

    it('clips each tier independently', () => {
        const out = clipMcToCursor(mc, 200);
        expect(out).toEqual({
            fast: [{ t: 100, v: 10 }, { t: 200, v: 20 }],
            mid:  [{ t: 50,  v: 5  }],
            slow: [{ t: 0,   v: 0  }],
        });
    });
});
```

- [ ] **Step 2: Run and confirm failure**

Run from `frontend/`:
```bash
npm test -- replay
```
Expected: FAIL — `clipBarsToCursor` / `clipMcToCursor` not exported.

- [ ] **Step 3: Implement the clipping helpers**

Append to `frontend/src/lib/replay.ts`:

```ts
/**
 * Clip a sorted-by-`t` array to entries whose `t` is <= `cursor`.
 * When `cursor` is null, returns the input reference (cheap pass-through
 * lets Vue's reactivity treat it as identity).
 */
export function clipBarsToCursor<T extends { t: number }>(
    items:  T[],
    cursor: number | null,
): T[] {
    if (cursor === null) return items;
    return items.filter((b) => b.t <= cursor);
}

/**
 * Clip an `McResponse`-shaped value (or null) by cursor, applying
 * `clipBarsToCursor` to each tier. Mirrors `clipBarsToCursor`'s null
 * pass-through.
 */
export interface McLikeResponse {
    fast: { t: number; v: number }[];
    mid:  { t: number; v: number }[];
    slow: { t: number; v: number }[];
}
export function clipMcToCursor(
    mc:     McLikeResponse | null,
    cursor: number | null,
): McLikeResponse | null {
    if (mc === null) return null;
    if (cursor === null) return mc;
    return {
        fast: clipBarsToCursor(mc.fast, cursor),
        mid:  clipBarsToCursor(mc.mid,  cursor),
        slow: clipBarsToCursor(mc.slow, cursor),
    };
}
```

- [ ] **Step 4: Run and confirm pass**

Run from `frontend/`:
```bash
npm test -- replay
```
Expected: PASS, 14 tests total.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/replay.ts frontend/src/lib/replay.test.ts
git commit -m "feat(replay): add clipBarsToCursor and clipMcToCursor helpers"
```

---

### Task 5: Extend `useSettings` shape

**Files:**
- Modify: `frontend/src/composables/useSettings.ts`

- [ ] **Step 1: Update the `Settings` type and defaults**

Replace the contents of `frontend/src/composables/useSettings.ts` with:

```ts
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
    date:      string;
    timeframe: Timeframe;
    ctype:     ContractType;
    /** Show the SPY candlestick pane. */
    showSpy:   boolean;
    /** Show the three MarketCycle line panes (fast/mid/slow). */
    showMc:    boolean;
    /** Replay-mode preferences. `playing` and the cursor are NOT persisted. */
    replay:    ReplaySettings;
}

const DEFAULTS: Settings = {
    date:      todayISO(),
    timeframe: 'minute',
    ctype:     'call',
    showSpy:   true,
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

- [ ] **Step 2: Type-check passes**

Run from `frontend/`:
```bash
npx vue-tsc -b
```
Expected: no errors. (Compile only — `useSettings` consumers will pick up the new fields lazily.)

- [ ] **Step 3: Commit**

```bash
git add frontend/src/composables/useSettings.ts
git commit -m "feat(settings): extend Settings with showSpy/showMc/replay fields"
```

---

### Task 6: Replay state + visible* computeds in `useExplorer`

**Files:**
- Modify: `frontend/src/composables/useExplorer.ts`

- [ ] **Step 1: Add cursor + playing refs and the three visible* computeds**

Edit `frontend/src/composables/useExplorer.ts`. Make three changes:

1. Update the imports at the top:

```ts
import { computed, ref } from 'vue';
import {
    fetchSpy,
    fetchExpiry,
    fetchStrikes,
    fetchOption,
    fetchMarketcycle,
    type Bar,
    type McResponse,
} from './useApi';
import { buildTicker } from '../lib/ticker';
import { clipBarsToCursor, clipMcToCursor } from '../lib/replay';
import type { Settings } from './useSettings';
```

2. Inside `useExplorer(settings)`, just below the `// UI state` block (after `errorMsg`), add:

```ts
    // Replay state (session-only — NOT persisted)
    const playing  = ref(false);
    const cursorTs = ref<number | null>(null); // unix ms

    /** Effective cursor: null when replay is off (so visible* are identity). */
    const effectiveCursor = computed<number | null>(() =>
        settings().replay.enabled ? cursorTs.value : null,
    );

    const visibleSpyBars = computed<Bar[]>(() =>
        clipBarsToCursor(spyBars.value, effectiveCursor.value),
    );
    const visibleOptBars = computed<Bar[]>(() =>
        clipBarsToCursor(optBars.value, effectiveCursor.value),
    );
    const visibleMc = computed<McResponse | null>(() =>
        clipMcToCursor(mc.value, effectiveCursor.value) as McResponse | null,
    );
```

3. Update the returned object at the bottom of the function to include the new refs/computeds:

```ts
    return {
        spyBars, entry, mc,
        visibleSpyBars, visibleOptBars, visibleMc,
        ctype, expiry, strikes, strike, ticker, optBars, entryOptPrice,
        hoverPrice,
        nContracts, capital,
        loading, errorMsg,
        playing, cursorTs,
        loadSpy, selectEntry, setType, selectStrike, setHoverPrice,
    };
```

- [ ] **Step 2: Type-check passes**

Run from `frontend/`:
```bash
npx vue-tsc -b
```
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/composables/useExplorer.ts
git commit -m "feat(replay): add cursor state and visible* computeds to useExplorer"
```

---

### Task 7: Replay engine, restart, and watchers in `useExplorer`

**Files:**
- Modify: `frontend/src/composables/useExplorer.ts`

- [ ] **Step 1: Add engine + watchers**

Edit `frontend/src/composables/useExplorer.ts` again. Three changes:

1. Update the imports — add `watch` and `onScopeDispose` from Vue, and the helpers + time util:

```ts
import { computed, ref, watch, onScopeDispose } from 'vue';
import {
    fetchSpy,
    fetchExpiry,
    fetchStrikes,
    fetchOption,
    fetchMarketcycle,
    type Bar,
    type McResponse,
} from './useApi';
import { buildTicker } from '../lib/ticker';
import { clipBarsToCursor, clipMcToCursor, tickReducer } from '../lib/replay';
import { etFormat, etTimestamp } from '../lib/time';
import type { Settings } from './useSettings';
```

2. After the `effectiveCursor` / `visible*` block from Task 6, add:

```ts
    /**
     * The cursor value just before 9:30 ET on the trading day inferred
     * from the first SPY bar. Null if `bars` is empty.
     */
    function preMarketSentinel(bars: Bar[]): number | null {
        if (!bars.length) return null;
        const day = etFormat(Math.floor(bars[0].t / 1000), 'daily');
        // etTimestamp returns Unix seconds; -1 ms gives a strictly-before sentinel.
        return etTimestamp(day, 9, 30) * 1000 - 1;
    }

    /** Has the cursor reached the last available bar? */
    const atReplayEnd = computed<boolean>(() => {
        if (!settings().replay.enabled || cursorTs.value === null) return false;
        if (!spyBars.value.length) return false;
        return cursorTs.value >= spyBars.value[spyBars.value.length - 1].t;
    });

    let timer: ReturnType<typeof setTimeout> | null = null;

    function clearTimer() {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    }

    function tick() {
        if (!playing.value || !settings().replay.enabled) {
            clearTimer();
            return;
        }
        const next = tickReducer(
            { cursorTs: cursorTs.value, playing: playing.value },
            spyBars.value,
        );
        cursorTs.value = next.cursorTs;
        playing.value  = next.playing;
        if (next.playing) scheduleTick();
        else clearTimer();
    }

    function scheduleTick() {
        clearTimer();
        timer = setTimeout(tick, settings().replay.speedSec * 1000);
    }

    /** Rewind cursor to the pre-9:30 sentinel and pause. */
    function restart() {
        cursorTs.value = preMarketSentinel(spyBars.value);
        playing.value  = false;
        clearTimer();
    }

    // Watcher: replay.enabled flips
    watch(
        () => settings().replay.enabled,
        (en) => {
            if (en) {
                cursorTs.value = preMarketSentinel(spyBars.value);
                playing.value  = false;
            } else {
                cursorTs.value = null;
                playing.value  = false;
                clearTimer();
            }
        },
        { immediate: true },
    );

    // Watcher: spyBars changes (new day loaded). If replay is on, re-clamp
    // the cursor so we always start the new day at pre-9:30.
    watch(spyBars, () => {
        if (settings().replay.enabled) {
            cursorTs.value = preMarketSentinel(spyBars.value);
            playing.value  = false;
            clearTimer();
        }
    });

    // Watcher: playing flips → start/stop the timer.
    watch(playing, (p) => {
        if (p) scheduleTick();
        else clearTimer();
    });

    // Cleanup on scope disposal (component unmount).
    onScopeDispose(clearTimer);
```

3. Add `atReplayEnd` and `restart` to the returned object:

```ts
    return {
        spyBars, entry, mc,
        visibleSpyBars, visibleOptBars, visibleMc,
        ctype, expiry, strikes, strike, ticker, optBars, entryOptPrice,
        hoverPrice,
        nContracts, capital,
        loading, errorMsg,
        playing, cursorTs, atReplayEnd,
        loadSpy, selectEntry, setType, selectStrike, setHoverPrice,
        restart,
    };
```

- [ ] **Step 2: Type-check passes**

Run from `frontend/`:
```bash
npx vue-tsc -b
```
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/composables/useExplorer.ts
git commit -m "feat(replay): add timer-driven engine, restart, and watchers"
```

---

### Task 8: ChartStack — switch to `visible*` props

**Files:**
- Modify: `frontend/src/App.vue`
- Modify: `frontend/src/components/ChartStack.vue`

- [ ] **Step 1: Update ChartStack's prop types and watchers**

Edit `frontend/src/components/ChartStack.vue`. The component already takes `spyBars`, `optBars`, `mc` props; rename them in the component to read from the visible* variants. The implementation only needs the prop names changed — ChartStack does NOT do any clipping itself; that's all handled upstream in `useExplorer`. So:

Find and replace within the component (the rest of the file is unchanged):

Replace the `defineProps` block:

```ts
const props = defineProps<{
    spyBars: Bar[];
    entry: EntryPoint | null;
    strike: number | null;
    optBars: Bar[];
    entryOptPrice: number | null;
    mc: McResponse | null;
    timeframe: 'minute' | 'daily';
}>();
```

with:

```ts
const props = defineProps<{
    spyBars: Bar[];        // already-clipped (visibleSpyBars from useExplorer)
    entry: EntryPoint | null;
    strike: number | null;
    optBars: Bar[];        // already-clipped (visibleOptBars from useExplorer)
    entryOptPrice: number | null;
    mc: McResponse | null; // already-clipped (visibleMc from useExplorer)
    timeframe: 'minute' | 'daily';
}>();
```

(Same shape — just a comment update so future maintainers know what these refs represent.)

- [ ] **Step 2: Update App.vue to pass the visible* refs**

Edit `frontend/src/App.vue`. Replace the `<ChartStack ... />` block in the template:

```vue
<ChartStack
    :spy-bars="explorer.spyBars.value"
    :entry="explorer.entry.value"
    :strike="explorer.strike.value"
    :opt-bars="explorer.optBars.value"
    :entry-opt-price="explorer.entryOptPrice.value"
    :mc="explorer.mc.value"
    :timeframe="settings.timeframe"
    @select-entry="explorer.selectEntry"
    @hover-price="explorer.setHoverPrice"
/>
```

with:

```vue
<ChartStack
    :spy-bars="explorer.visibleSpyBars.value"
    :entry="explorer.entry.value"
    :strike="explorer.strike.value"
    :opt-bars="explorer.visibleOptBars.value"
    :entry-opt-price="explorer.entryOptPrice.value"
    :mc="explorer.visibleMc.value"
    :timeframe="settings.timeframe"
    @select-entry="explorer.selectEntry"
    @hover-price="explorer.setHoverPrice"
/>
```

- [ ] **Step 3: Type-check & smoke-test in dev**

Run from `frontend/`:
```bash
npx vue-tsc -b
```
Expected: no errors.

Manual sanity check (dev server): start `npm run dev`, load any date, confirm the SPY chart, MC panes, and option chart all still render exactly as before. Replay is still off by default, so visible* refs are identity passes.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/App.vue frontend/src/components/ChartStack.vue
git commit -m "refactor(chart): consume clipped visible* refs from useExplorer"
```

---

### Task 9: ChartStack — `showSpy` / `showMc` visibility props

**Files:**
- Modify: `frontend/src/components/ChartStack.vue`
- Modify: `frontend/src/App.vue`

- [ ] **Step 1: Add the two props and per-group mount/unmount logic**

Edit `frontend/src/components/ChartStack.vue`. Three changes inside the `<script setup>` block:

1. Add the props to `defineProps`:

```ts
const props = defineProps<{
    spyBars: Bar[];
    entry: EntryPoint | null;
    strike: number | null;
    optBars: Bar[];
    entryOptPrice: number | null;
    mc: McResponse | null;
    timeframe: 'minute' | 'daily';
    showSpy: boolean;
    showMc:  boolean;
}>();
```

2. Replace the existing `makeChart()` function so that SPY and MC series are mounted only when their respective `show*` flags are true. Refactor by extracting two small helpers:

```ts
function mountSpySeries() {
    if (!chart || spySeries) return;
    spySeries = chart.addSeries(CandlestickSeries, {
        upColor: '#22c55e',
        downColor: '#ef4444',
        borderVisible: false,
        wickUpColor: '#22c55e',
        wickDownColor: '#ef4444',
    });
}

function unmountSpySeries() {
    if (!chart) return;
    if (spyMarkers) {
        spyMarkers.setMarkers([]);
        spyMarkers = null;
    }
    if (entrySpyLn && spySeries) {
        spySeries.removePriceLine(entrySpyLn);
        entrySpyLn = null;
    }
    if (strikeLn && spySeries) {
        spySeries.removePriceLine(strikeLn);
        strikeLn = null;
    }
    if (spySeries) {
        chart.removeSeries(spySeries);
        spySeries = null;
    }
}

function mountMcSeries() {
    if (!chart || mcFastSeries) return;
    const mcSeriesOptions = {
        lineWidth: 2 as const,
        priceFormat: { type: 'price' as const, precision: 1, minMove: 0.1 },
        autoscaleInfoProvider: () => ({
            priceRange: { minValue: 0, maxValue: 100 },
        }),
        lastValueVisible: false,
        priceLineVisible: false,
    };
    mcFastSeries = chart.addSeries(LineSeries, mcSeriesOptions, 1);
    mcMidSeries  = chart.addSeries(LineSeries, mcSeriesOptions, 2);
    mcSlowSeries = chart.addSeries(LineSeries, mcSeriesOptions, 3);

    for (const s of [mcFastSeries, mcMidSeries, mcSlowSeries]) {
        if (!s) continue;
        for (const level of [20, 50, 80]) {
            s.createPriceLine({
                price: level,
                color: 'rgba(148,163,184,0.25)',
                lineStyle: LineStyle.Dotted,
                lineWidth: 1,
                axisLabelVisible: false,
                title: '',
            });
        }
    }
}

function unmountMcSeries() {
    if (!chart) return;
    for (const sname of ['mcFastSeries', 'mcMidSeries', 'mcSlowSeries'] as const) {}
    if (mcFastSeries) { chart.removeSeries(mcFastSeries); mcFastSeries = null; }
    if (mcMidSeries)  { chart.removeSeries(mcMidSeries);  mcMidSeries  = null; }
    if (mcSlowSeries) { chart.removeSeries(mcSlowSeries); mcSlowSeries = null; }
}
```

(The empty `for ... as const` line above is a leftover — delete it; the three explicit `if` blocks beneath it do the actual work.)

3. Update `makeChart()` to call the mount helpers conditionally and keep the click/crosshair subscriptions chart-wide. Replace the existing `makeChart` body with:

```ts
function makeChart() {
    if (!container.value) return;
    chart = createChart(container.value, {
        layout: {
            background: { color: 'transparent' },
            textColor: '#e2e8f0',
            attributionLogo: false,
            panes: { separatorColor: '#252837', separatorHoverColor: 'rgba(99,102,241,0.5)' },
        },
        grid: {
            vertLines: { color: '#1e2333' },
            horzLines: { color: '#1e2333' },
        },
        rightPriceScale: { borderColor: '#252837' },
        timeScale: {
            borderColor: '#252837',
            timeVisible: true,
            secondsVisible: false,
            tickMarkFormatter: (t: number) => etFormat(t, props.timeframe),
        },
        localization: {
            timeFormatter: (t: number) => etFormat(t, props.timeframe),
        },
        crosshair: { mode: 0 },
        autoSize: true,
    });

    if (props.showSpy) mountSpySeries();
    if (props.showMc)  mountMcSeries();

    chart.subscribeClick((param) => {
        if (!param.time || !param.point) return;
        const idx = timeToBarIdx(param.time);
        if (idx >= 0) emit('select-entry', idx);
    });

    chart.subscribeCrosshairMove((param) => {
        if (!optSeries) {
            emit('hover-price', null);
            return;
        }
        const data = param.seriesData.get(optSeries) as AreaData | undefined;
        emit('hover-price', data?.value ?? null);
    });

    chart.timeScale().subscribeVisibleTimeRangeChange(updateOverlayLines);
}
```

4. Add watchers for `showSpy` / `showMc`. Add these inside `<script setup>` near the other watchers:

```ts
watch(() => props.showSpy, (show) => {
    if (!chart) return;
    if (show) {
        mountSpySeries();
        applySpyData();
        applyMarkers();
        applySpyPriceLines();
    } else {
        unmountSpySeries();
    }
    updateOverlayLines();
});

watch(() => props.showMc, (show) => {
    if (!chart) return;
    if (show) {
        mountMcSeries();
        applyMc();
    } else {
        unmountMcSeries();
    }
});
```

5. Guard the existing apply functions so they no-op when the relevant series are not mounted. The current code already guards on `if (!spySeries) return;` style — verify each of `applySpyData`, `applyMarkers`, `applySpyPriceLines`, `applyMc` keeps that pattern. (No change should be required if the guards are already there.)

6. Conditionally render the overlay vertical lines only when SPY is shown. Replace the template block in `ChartStack.vue`:

```vue
<template>
    <div class="wrapper">
        <div ref="container" class="chart"></div>
        <template v-if="showSpy">
            <div
                v-if="openLineX !== null"
                class="vline open"
                :style="{ left: `${openLineX}px` }"
            ><span class="vline-label">9:30 OPEN</span></div>
            <div
                v-if="closeLineX !== null"
                class="vline close"
                :style="{ left: `${closeLineX}px` }"
            ><span class="vline-label">16:00 CLOSE</span></div>
            <div
                v-if="entryLineX !== null"
                class="vline entry"
                :style="{ left: `${entryLineX}px` }"
            ><span class="vline-label">ENTRY</span></div>
        </template>
    </div>
</template>
```

- [ ] **Step 2: Wire `showSpy` / `showMc` from App.vue**

Edit `frontend/src/App.vue`. Update the `<ChartStack>` invocation to pass the new props:

```vue
<ChartStack
    :spy-bars="explorer.visibleSpyBars.value"
    :entry="explorer.entry.value"
    :strike="explorer.strike.value"
    :opt-bars="explorer.visibleOptBars.value"
    :entry-opt-price="explorer.entryOptPrice.value"
    :mc="explorer.visibleMc.value"
    :timeframe="settings.timeframe"
    :show-spy="settings.showSpy"
    :show-mc="settings.showMc"
    @select-entry="explorer.selectEntry"
    @hover-price="explorer.setHoverPrice"
/>
```

- [ ] **Step 3: Type-check & manual smoke**

Run from `frontend/`:
```bash
npx vue-tsc -b
```
Expected: no errors.

Manual sanity check: dev server still works; chart looks unchanged with both flags true (the runtime defaults).

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/ChartStack.vue frontend/src/App.vue
git commit -m "feat(chart): add showSpy/showMc visibility props with mount/unmount"
```

---

### Task 10: StatsPanel — clip max gain/loss to revealed bars

**Files:**
- Modify: `frontend/src/components/StatsPanel.vue`
- Modify: `frontend/src/App.vue`

- [ ] **Step 1: Switch the source for max-gain / max-loss to `visibleOptBars`**

Edit `frontend/src/components/StatsPanel.vue`. Two changes:

1. Replace the `defineProps` block:

```ts
const props = defineProps<{
    ticker: string | null;
    expiry: string | null;
    entryOptPrice: number | null;
    entryTsSec: number;
    optBars: { t: number; c: number }[];
    hoverPrice: number | null;
    nContracts: number;
    capital: number;
    timeframe: 'minute' | 'daily';
}>();
```

with:

```ts
const props = defineProps<{
    ticker: string | null;
    expiry: string | null;
    entryOptPrice: number | null;
    entryTsSec: number;
    /** Full series — used for entry-price lookup and live P&L. */
    optBars: { t: number; c: number }[];
    /** Replay-clipped series — used for max gain/loss and hover. */
    visibleOptBars: { t: number; c: number }[];
    hoverPrice: number | null;
    nContracts: number;
    capital: number;
    timeframe: 'minute' | 'daily';
}>();
```

2. Replace the `stats` computed block (the one that computes `maxGain*` / `maxLoss*`) so the `postEntry` filter pulls from `visibleOptBars` and `lastClose` is the latest revealed bar:

```ts
const stats = computed(() => {
    if (props.entryOptPrice === null || !props.optBars.length) return null;

    // Live P&L should follow what's currently visible — during replay this
    // is the latest revealed bar, not the actual session close.
    const visible = props.visibleOptBars.length ? props.visibleOptBars : props.optBars;
    const lastClose = visible[visible.length - 1].c;
    const price = props.hoverPrice ?? lastClose;

    const cost = props.entryOptPrice * 100;
    const expired = props.expiry !== null && props.expiry <= todayISO();

    const label =
        props.hoverPrice !== null ? 'Value at hover' :
        expired                   ? 'Value at expiry' :
                                    'Current value';

    if (props.nContracts === 0) {
        return {
            tooSmall: true,
            cost,
            label,
        };
    }

    const curVal = props.nContracts * price * 100;
    const gainDollar = curVal - props.capital;
    const gainPct = (gainDollar / props.capital) * 100;

    // Max gain / max loss: only count revealed bars at-or-after entry, so
    // replay mode does not leak future highs.
    const entryMs = props.entryTsSec * 1000;
    const postEntry = visible.filter((b) => b.t >= entryMs);
    let maxGainDollar = 0;
    let maxGainPct = 0;
    let maxLossDollar = 0;
    let maxLossPct = 0;
    if (postEntry.length) {
        let hi = -Infinity;
        let lo = Infinity;
        for (const b of postEntry) {
            if (b.c > hi) hi = b.c;
            if (b.c < lo) lo = b.c;
        }
        maxGainDollar = (hi - props.entryOptPrice) * 100 * props.nContracts;
        maxGainPct    = ((hi - props.entryOptPrice) / props.entryOptPrice) * 100;
        maxLossDollar = (lo - props.entryOptPrice) * 100 * props.nContracts;
        maxLossPct    = ((lo - props.entryOptPrice) / props.entryOptPrice) * 100;
    }

    return {
        tooSmall: false,
        cost,
        curVal,
        gainDollar,
        gainPct,
        maxGainDollar,
        maxGainPct,
        maxLossDollar,
        maxLossPct,
        label,
    };
});
```

- [ ] **Step 2: Pass `visibleOptBars` from App.vue**

Edit `frontend/src/App.vue`. Replace the `<StatsPanel ... />` invocation:

```vue
<StatsPanel
    v-if="explorer.entryOptPrice.value !== null && explorer.entry.value"
    :ticker="explorer.ticker.value"
    :expiry="explorer.expiry.value"
    :entry-opt-price="explorer.entryOptPrice.value"
    :entry-ts-sec="explorer.entry.value.tsSec"
    :opt-bars="explorer.optBars.value"
    :visible-opt-bars="explorer.visibleOptBars.value"
    :hover-price="explorer.hoverPrice.value"
    :n-contracts="explorer.nContracts.value"
    :capital="explorer.capital.value"
    :timeframe="settings.timeframe"
/>
```

- [ ] **Step 3: Type-check**

Run from `frontend/`:
```bash
npx vue-tsc -b
```
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/StatsPanel.vue frontend/src/App.vue
git commit -m "feat(stats): clip max gain/loss to revealed bars during replay"
```

---

### Task 11: TopBar — view toggles and Replay button

**Files:**
- Modify: `frontend/src/components/TopBar.vue`
- Modify: `frontend/src/App.vue`

- [ ] **Step 1: Add the new props/emits + view toggle buttons + Replay toggle to TopBar**

Edit `frontend/src/components/TopBar.vue`. Three changes:

1. Update `defineProps` and `defineEmits`:

```ts
const props = defineProps<{
    settings: Settings;
    loading: boolean;
    errorMsg: string | null;
}>();

const emit = defineEmits<{
    load: [];
    'clear-error': [];
    'update:date':       [v: string];
    'update:timeframe':  [v: Timeframe];
    'update:show-spy':   [v: boolean];
    'update:show-mc':    [v: boolean];
    'update:replay-enabled': [v: boolean];
}>();
```

2. Add the new buttons to the template, just before the Load button:

```vue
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

<button
    class="tog replay-btn"
    :class="{ on: settings.replay.enabled }"
    :disabled="settings.timeframe !== 'minute'"
    :title="settings.timeframe === 'minute'
        ? 'Toggle replay mode'
        : 'Replay is minute-only'"
    @click="emit('update:replay-enabled', !settings.replay.enabled)"
>Replay</button>
```

3. Add a small style hook for the replay button. In the `<style scoped>` block, add:

```css
.replay-btn:disabled { opacity: 0.35; cursor: not-allowed; }
```

- [ ] **Step 2: Wire TopBar from App.vue**

Edit `frontend/src/App.vue`. Three changes:

1. Add three new handler functions near `setTimeframe`:

```ts
function setShowSpy(v: boolean) {
    settings.value = { ...settings.value, showSpy: v };
}
function setShowMc(v: boolean) {
    settings.value = { ...settings.value, showMc: v };
}
function setReplayEnabled(v: boolean) {
    settings.value = {
        ...settings.value,
        replay: { ...settings.value.replay, enabled: v },
    };
}
```

2. Add the three new event listeners to the `<TopBar>` element:

```vue
<TopBar
    :settings="settings"
    :loading="explorer.loading.value"
    :error-msg="explorer.errorMsg.value"
    @load="explorer.loadSpy"
    @clear-error="explorer.errorMsg.value = null"
    @update:date="setDate"
    @update:timeframe="setTimeframe"
    @update:show-spy="setShowSpy"
    @update:show-mc="setShowMc"
    @update:replay-enabled="setReplayEnabled"
/>
```

- [ ] **Step 3: Type-check & manual smoke**

Run from `frontend/`:
```bash
npx vue-tsc -b
```
Expected: no errors.

Manual sanity check: dev server, click "SPY" → SPY pane disappears. Click again → it reappears. Same for "MC". Click "Replay" in minute mode → no controls yet (next task adds them) but `settings.replay.enabled` should flip; switching to Daily disables the Replay button.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/TopBar.vue frontend/src/App.vue
git commit -m "feat(topbar): add SPY/MC view toggles and Replay enable button"
```

---

### Task 12: TopBar — replay controls (play/pause, slider, restart)

**Files:**
- Modify: `frontend/src/components/TopBar.vue`
- Modify: `frontend/src/App.vue`

- [ ] **Step 1: Add the controls to TopBar**

Edit `frontend/src/components/TopBar.vue`. Two changes:

1. Update `defineProps` to receive replay session state (`playing`, `atReplayEnd`) and `defineEmits` to broadcast new replay actions:

```ts
const props = defineProps<{
    settings: Settings;
    loading: boolean;
    errorMsg: string | null;
    playing: boolean;
    atReplayEnd: boolean;
}>();

const emit = defineEmits<{
    load: [];
    'clear-error': [];
    'update:date':           [v: string];
    'update:timeframe':      [v: Timeframe];
    'update:show-spy':       [v: boolean];
    'update:show-mc':        [v: boolean];
    'update:replay-enabled': [v: boolean];
    'update:replay-speed':   [v: number];
    'replay-toggle-play':    [];
    'replay-restart':        [];
}>();
```

2. Add the controls block immediately after the "Replay" toggle button in the template, rendered only when `settings.replay.enabled`:

```vue
<div v-if="settings.replay.enabled" class="replay-ctrls">
    <button
        class="navbtn play"
        :title="playing ? 'Pause (Space)' : 'Play (Space)'"
        @click="emit('replay-toggle-play')"
    >{{ playing ? '⏸' : '▶' }}</button>

    <input
        class="speed"
        type="range"
        min="0.2"
        max="5"
        step="0.1"
        :value="settings.replay.speedSec"
        @input="emit(
            'update:replay-speed',
            Number(($event.target as HTMLInputElement).value),
        )"
    />
    <span class="speed-lbl">{{ settings.replay.speedSec.toFixed(1) }}s/bar</span>

    <button
        class="navbtn"
        :disabled="!atReplayEnd"
        title="Restart from 9:30"
        @click="emit('replay-restart')"
    >↺</button>
</div>
```

3. Append styles at the bottom of `<style scoped>`:

```css
.replay-ctrls {
    display: flex;
    align-items: center;
    gap: 6px;
}
.replay-ctrls .speed {
    width: 110px;
    accent-color: var(--accent);
}
.replay-ctrls .speed-lbl {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text-dim);
    min-width: 56px;
    text-align: right;
}
.navbtn.play {
    min-width: 30px;
    text-align: center;
}
```

- [ ] **Step 2: Wire from App.vue**

Edit `frontend/src/App.vue`. Two changes:

1. Add handlers near the existing replay/show handlers:

```ts
function setReplaySpeed(v: number) {
    settings.value = {
        ...settings.value,
        replay: { ...settings.value.replay, speedSec: v },
    };
}
function toggleReplayPlay() {
    explorer.playing.value = !explorer.playing.value;
}
```

2. Pass new props/listeners to `<TopBar>`:

```vue
<TopBar
    :settings="settings"
    :loading="explorer.loading.value"
    :error-msg="explorer.errorMsg.value"
    :playing="explorer.playing.value"
    :at-replay-end="explorer.atReplayEnd.value"
    @load="explorer.loadSpy"
    @clear-error="explorer.errorMsg.value = null"
    @update:date="setDate"
    @update:timeframe="setTimeframe"
    @update:show-spy="setShowSpy"
    @update:show-mc="setShowMc"
    @update:replay-enabled="setReplayEnabled"
    @update:replay-speed="setReplaySpeed"
    @replay-toggle-play="toggleReplayPlay"
    @replay-restart="explorer.restart"
/>
```

- [ ] **Step 3: Type-check & manual smoke**

Run from `frontend/`:
```bash
npx vue-tsc -b
```
Expected: no errors.

Manual sanity check: in minute mode, enable Replay → controls appear. Press ▶ → cursor advances, ChartStack reveals candles one at a time at 2s/bar. Drag slider down to 0.2s → ticking visibly speeds up. Reach end → ▶ flips to ⏸ then back to ▶ (paused), restart button enables. Press ↺ → cursor rewinds to pre-9:30, paused.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/TopBar.vue frontend/src/App.vue
git commit -m "feat(topbar): add play/pause, speed slider, and restart for replay"
```

---

### Task 13: App — keyboard binding and timeframe-change cleanup

**Files:**
- Modify: `frontend/src/App.vue`

- [ ] **Step 1: Add the Space keyboard binding**

Edit `frontend/src/App.vue`. Two changes inside `<script setup>`:

1. Add imports and the keyboard handler. At the top of `<script setup>`:

```ts
import { onMounted, onBeforeUnmount } from 'vue';
import TopBar from './components/TopBar.vue';
import ChartStack from './components/ChartStack.vue';
import EntryPanel from './components/EntryPanel.vue';
import StatsPanel from './components/StatsPanel.vue';
import { useSettings, type Timeframe, type ContractType } from './composables/useSettings';
import { useExplorer } from './composables/useExplorer';

const settings = useSettings();
const explorer = useExplorer(() => settings.value);

function isEditableTarget(el: Element | null): boolean {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if ((el as HTMLElement).isContentEditable) return true;
    return false;
}

function onKeyDown(e: KeyboardEvent) {
    if (e.key !== ' ') return;
    if (!settings.value.replay.enabled) return;
    if (isEditableTarget(document.activeElement)) return;
    e.preventDefault();
    explorer.playing.value = !explorer.playing.value;
}

onMounted(() => window.addEventListener('keydown', onKeyDown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown));
```

2. Update `setTimeframe` to also disable replay (since replay is minute-only — flipping to daily must not leave a stale replay state lingering):

```ts
function setTimeframe(v: Timeframe) {
    explorer.spyBars.value = [];
    explorer.entry.value = null;
    explorer.mc.value = null;
    settings.value = {
        ...settings.value,
        timeframe: v,
        // Replay is minute-only: switching to daily must clear it.
        replay: v === 'daily'
            ? { ...settings.value.replay, enabled: false }
            : settings.value.replay,
    };
}
```

- [ ] **Step 2: Type-check & manual smoke**

Run from `frontend/`:
```bash
npx vue-tsc -b
```
Expected: no errors.

Manual sanity check (dev server):
- Replay on, focus is on the chart area: pressing Space toggles play/pause.
- Replay on, focus is in the date picker: pressing Space inserts a space (or nothing) — does NOT toggle playback.
- Replay on (minute), then click Daily: replay turns off automatically; replay button becomes disabled.
- Browser scroll-on-Space remains suppressed only when replay is on (this is the `preventDefault` guarded by the `replay.enabled` check above — outside replay, Space behaves natively).

- [ ] **Step 3: Run the full test suite & build**

Run from `frontend/`:
```bash
npm test && npm run build
```
Expected: all tests pass; build completes without TypeScript errors.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/App.vue
git commit -m "feat(app): bind Space to play/pause, disable replay on daily timeframe"
```

---

## Definition of done

- `npm test` (in `frontend/`) passes — 14+ tests across `replay.test.ts`.
- `npm run build` succeeds with no TypeScript errors.
- Manual smoke (in `npm run dev`):
    - **View toggles:** "SPY" and "MC" buttons hide/show the corresponding panes; option pane is unaffected.
    - **Replay default state:** new sessions show all bars (replay off). Replay button is disabled in Daily.
    - **Enabling replay** in Minute: chart hides everything from 9:30 onward; pre-market bars stay visible.
    - **Play/Pause** with the toolbar button or Spacebar: candles tick in at the slider's speed; option chart and MC panes also advance bar-by-bar.
    - **Entry during replay:** click any revealed candle → entry sets, option contract loads, all stats update with no look-ahead in max-gain/max-loss.
    - **End of session:** playback auto-pauses; restart button enables; pressing ↺ rewinds to pre-9:30, paused.
    - **Persistence:** reload the page — `showSpy`, `showMc`, `replay.enabled`, and `replay.speedSec` survive; `playing` resets to false; cursor reset to pre-9:30 (or null if replay is off).
    - **Switching to Daily** with replay on: replay auto-disables; chart shows full daily series; Replay button greys out.

---

## Self-review

**Spec coverage** — every spec section has a task:
- Show/hide SPY → Tasks 9, 11.
- Show/hide MC → Tasks 9, 11.
- Replay-mode toggle, controls, keyboard → Tasks 7, 11, 12, 13.
- Persisted settings shape → Task 5.
- Cursor + visible computeds + clipping → Tasks 2, 3, 4, 6.
- Engine + restart + watchers → Task 7.
- StatsPanel max-gain/max-loss clipping → Task 10.
- Auto-disable replay on Daily → Task 13.
- Tests for `nextBarAfter`, `tickReducer`, `clipBarsToCursor`, `clipMcToCursor` → Tasks 2, 3, 4.

**Placeholder scan** — no TBD/TODO; every code-changing step shows the exact diff or final block. One bookkeeping note in Task 9 step 1.2 explicitly tells the implementer to delete the leftover `for ... as const` line.

**Type & name consistency** — checked across tasks:
- `cursorTs` (number | ms | null), `playing` (boolean) consistent in `useSettings.ts` exclusion (session-only), `useExplorer.ts`, and TopBar prop list.
- `nextBarAfter`, `tickReducer`, `ReplayState`, `clipBarsToCursor`, `clipMcToCursor` exported from `lib/replay.ts` and re-imported by exact name in `useExplorer.ts`.
- `visibleSpyBars` / `visibleOptBars` / `visibleMc` returned from `useExplorer` and consumed by both `App.vue` (passes them to `ChartStack` and `StatsPanel`) and tests.
- `atReplayEnd` exported from `useExplorer`, propagated through `App.vue` to `TopBar` props.
- Event names: `update:show-spy`, `update:show-mc`, `update:replay-enabled`, `update:replay-speed`, `replay-toggle-play`, `replay-restart` — all consistent between TopBar emits and App.vue listeners.
