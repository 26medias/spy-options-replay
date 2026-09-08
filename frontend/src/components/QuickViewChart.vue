<script setup lang="ts">
import { onMounted, onBeforeUnmount, nextTick, ref, watch } from 'vue';
import {
    createChart, CandlestickSeries, LineSeries, LineStyle,
    type IChartApi, type ISeriesApi, type SeriesType,
    type CandlestickData, type LineData, type UTCTimestamp,
} from 'lightweight-charts';
import type { Bar, McPoint } from '../composables/useApi';
import type { PaneData } from '../composables/useQuickView';
import type { ChartRange } from '../composables/useSettings';
import type { CompareTf } from '../lib/timeframes';
import { CANDLE_COLORS } from '../lib/chartColors';
import { paneTops } from '../lib/chartPanes';
import { gradientColor } from '../lib/mcColor';
import { etFormatTf } from '../lib/time';

const props = defineProps<{
    /** One pane per entry, in this order. Identity per entry is stable (useQuickView). */
    panes: PaneData[];
    mode:  'price' | 'mc';
    /** Only the axis formatters read this — the data is fetched by useQuickView. */
    tf:    CompareTf;
    range?: ChartRange;
    markerTs?: number | null;
    isActive: boolean;
}>();

const emit = defineEmits<{
    'update:range':    [ChartRange];
    'update:markerTs': [number];
    /** Measured plot height of one pane. The density readout has no other source:
     *  deriving it from window.innerHeight is wrong the moment the header wraps. */
    'pane-height':     [number];
}>();

const container = ref<HTMLDivElement | null>(null);
/** Pixel x of the click marker, or null when it is off-screen / unset. */
const markerX = ref<number | null>(null);

interface Badge { key: string; text: string; title: string; top: number }
const badges = ref<Badge[]>([]);

let chart: IChartApi | null = null;
/** One series per pane index, in `props.panes` order. */
let series: ISeriesApi<SeriesType>[] = [];
/** The `PaneData` last written to each series, for the per-pane diff in applyData(). */
let applied: (PaneData | null)[] = [];

/** `SeparatorConstants.SeparatorHeight` — the 1px row between two panes. */
const SEPARATOR_HEIGHT = 1;

const MC_OPTIONS = {
    lineWidth: 2 as const,
    priceFormat: { type: 'price' as const, precision: 1, minMove: 0.1 },
    autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
    lastValueVisible: false,
    priceLineVisible: false,
};

// The library default is 0.2/0.1, which spends ~30% of a 27px pane on padding.
// scaleMargins is a PRICE-SCALE option: passing it in a series options object
// silently does nothing, and noUnusedLocals cannot see that.
const PRICE_MARGINS = { top: 0.07, bottom: 0.05 };
// MC is pinned 0..100 by autoscaleInfoProvider and cannot overflow, so it needs
// almost no headroom.
const MC_MARGINS = { top: 0.02, bottom: 0.02 };

// /series returns `t` in MILLISECONDS; everything at or past the chart boundary
// is seconds. Convert once, here.
const candles = (bars: Bar[]): CandlestickData[] => bars.map((b) => ({
    time: Math.floor(b.t / 1000) as UTCTimestamp,
    open: b.o, high: b.h, low: b.l, close: b.c,
}));

// No join against `bars`: a line series bridges gaps natively, which is what
// CompareChart's MC pane already relies on. MC is NaN-stripped upstream, so it
// simply starts later than the candles.
const mcLine = (pts: McPoint[]): LineData[] => pts.map((p) => ({
    time: Math.floor(p.t / 1000) as UTCTimestamp,
    value: p.v,
    color: gradientColor(p.v),
}));

/* ---------------------------------------------------------------- viewport */

let viewEstablished = false;
/** Non-zero while WE are moving the scale, so the echo is not persisted as a pan. */
let programmatic = 0;
let emitTimer: ReturnType<typeof setTimeout> | null = null;

const overlaps = (a: ChartRange, b: ChartRange) => a.to >= b.from && a.from <= b.to;

function currentRange(): ChartRange | null {
    const r = chart?.timeScale().getVisibleRange();
    return r ? { from: Number(r.from), to: Number(r.to) } : null;
}

function runProgrammatic(fn: () => void) {
    programmatic++;
    fn();
    requestAnimationFrame(() => { programmatic = Math.max(0, programmatic - 1); });
}

function applyRange(r: ChartRange) {
    runProgrammatic(() => chart?.timeScale()
        .setVisibleRange({ from: r.from as UTCTimestamp, to: r.to as UTCTimestamp }));
}

function fitNow() {
    runProgrammatic(() => chart?.timeScale().fitContent());
}

/** Union span of whatever the current mode draws, in seconds. */
function dataSpan(): ChartRange | null {
    let from: number | null = null;
    let to:   number | null = null;
    for (const p of props.panes) {
        const arr: { t: number }[] = props.mode === 'mc' ? p.mc : p.bars;
        if (arr.length === 0) continue;
        const a = Math.floor(arr[0].t / 1000);
        const b = Math.floor(arr[arr.length - 1].t / 1000);
        if (from === null || a < from) from = a;
        if (to === null || b > to) to = b;
    }
    return from === null || to === null ? null : { from, to };
}

/**
 * Viewport policy, matching CompareChart: the user's zoom/pan is the sticky
 * state, NOT the data. Established once — from the saved range if it still
 * intersects, by fitting if not — and after that a reload never moves it.
 */
function ensureView(dataChanged = false) {
    if (!chart) return;
    const span = dataSpan();
    if (!span) return;                                  // nothing drawn yet

    if (!viewEstablished) {
        // Only restore a saved viewport that still reaches the data; a tab saved
        // on a 30d window would otherwise leave a 1m chart blank.
        if (props.range && overlaps(props.range, span)) applyRange(props.range);
        else fitNow();
        viewEstablished = true;
        return;
    }

    if (!dataChanged) return;
    const cur = currentRange();
    // Keep the view across reloads. Refit only when the new data does not reach
    // it at all — panes reloaded onto a different date, say — where holding the
    // view would show twenty empty panes with no way to tell why.
    if (!cur || !overlaps(cur, span)) fitNow();
}

/** Persist zoom/pan, debounced: a drag fires this on every frame. */
function onRangeMoved() {
    updateMarker();
    if (programmatic > 0) return;
    if (emitTimer) clearTimeout(emitTimer);
    emitTimer = setTimeout(() => {
        emitTimer = null;
        const r = currentRange();
        if (r) emit('update:range', r);
    }, 400);
}

/* ------------------------------------------------------------------ series */

function addSeriesFor(i: number): ISeriesApi<SeriesType> {
    const c = chart!;
    if (props.mode === 'mc') {
        // addSeries(..., paneIndex) SILENTLY CLAMPS an out-of-range index
        // (Math.min(panes.length, index)), so every pane must already exist.
        const s = c.addSeries(LineSeries, MC_OPTIONS, i);
        s.priceScale().applyOptions({ scaleMargins: MC_MARGINS });
        for (const level of [20, 50, 80]) {
            s.createPriceLine({
                price: level, color: 'rgba(148,163,184,0.25)',
                lineStyle: LineStyle.Dotted, lineWidth: 1,
                axisLabelVisible: false, title: '',
            });
        }
        return s;
    }
    const s = c.addSeries(CandlestickSeries, { ...CANDLE_COLORS, borderVisible: false }, i);
    s.priceScale().applyOptions({ scaleMargins: PRICE_MARGINS });
    return s;
}

function mountSeries() {
    if (!chart) return;
    series = [];
    applied = [];
    for (let i = 0; i < props.panes.length; i += 1) {
        series.push(addSeriesFor(i));
        applied.push(null);
    }
}

/**
 * `props.panes` gets a new array identity on every arrival, but useQuickView keeps
 * the identity of every pane it did not touch. Re-applying all N series on each
 * arrival would be N² setData calls across ~80 canvases during the initial load.
 */
function applyData(force = false) {
    if (!chart) return;
    let wrote = false;
    for (let i = 0; i < props.panes.length; i += 1) {
        const p = props.panes[i];
        const s = series[i];
        if (!s) continue;
        if (!force && applied[i] === p) continue;
        applied[i] = p;
        wrote = true;
        if (props.mode === 'mc') (s as ISeriesApi<'Line'>).setData(mcLine(p.mc));
        else (s as ISeriesApi<'Candlestick'>).setData(candles(p.bars));
    }
    ensureView(wrote);
    updateGeometry();
    updateMarker();
}

/* ------------------------------------------------------------------ badges */

function badgeText(p: PaneData): string {
    if (p.status === 'loading') return `${p.symbol} · loading`;
    if (p.status === 'error')   return `${p.symbol} · failed`;
    // `partial` is for a TRUNCATED window only. An MC warmup is normal and must
    // not be badged partial.
    if (p.truncated)            return `${p.symbol} · partial`;
    return p.symbol;
}

/**
 * Badges are DOM, not `createTextWatermark`: a watermark renders at
 * zOrder 'bottom', so candles draw straight through it. Nor
 * `pane.getHTMLElement()`, which is the pane's `<tr>` row — a span appended
 * there lands after the price-axis cell, and the row is recycled by index.
 *
 * Offset: top(i) = Σ over k<i of (paneSize(k).height + SeparatorHeight).
 * paneSize() excludes both axes, which is the right basis.
 */
function updateBadges(tops: number[]) {
    // `tops` ends with the total height, so a badge for a pane the chart has not
    // created yet -- a transient while the membership changes -- sits below the
    // last pane rather than stacked on top of it.
    badges.value = props.panes.map((p, i) => ({
        key: p.symbol, text: badgeText(p), title: p.error ?? '',
        top: tops[Math.min(i, tops.length - 1)],
    }));
}

let lastPaneHeight = -1;
function emitPaneHeight(tops: number[]) {
    if (tops.length < 2) return;             // no panes yet
    const h = tops[1] - SEPARATOR_HEIGHT;    // the first pane's own height
    if (h > 0 && h !== lastPaneHeight) {
        lastPaneHeight = h;
        emit('pane-height', h);
    }
}

/**
 * Bounded: a chart in a 0x0 container never draws, so its pane widgets never
 * appear and an unbounded retry would run every frame forever. Any later trigger
 * -- a resize, a membership change, activation -- calls updateGeometry() again,
 * and a successful read resets the budget.
 */
const MAX_GEOMETRY_RETRIES = 10;
let geometryRetries = 0;

function updateGeometry() {
    if (!chart) { badges.value = []; return; }
    // Null means the panes exist in the model but not yet as widgets; reading
    // their size would throw, and from a mounted hook that stalls Vue's flush
    // queue for the entire app. See paneTops().
    const tops = paneTops(chart, SEPARATOR_HEIGHT);
    if (!tops) {
        if (geometryRetries < MAX_GEOMETRY_RETRIES) {
            geometryRetries += 1;
            requestAnimationFrame(() => updateGeometry());
        }
        return;
    }
    geometryRetries = 0;
    updateBadges(tops);
    emitPaneHeight(tops);
}

/* ------------------------------------------------------------------ marker */

function updateMarker() {
    const ts = props.markerTs;
    if (!chart || ts === null || ts === undefined) { markerX.value = null; return; }
    const x = chart.timeScale().timeToCoordinate(ts as UTCTimestamp);
    // timeToCoordinate EXTRAPOLATES past the visible range rather than returning
    // null, so a marker scrolled off-screen yields a coordinate far outside the
    // canvas (2717px on a 1140px chart). Drop it instead of painting a stray line
    // across the layout.
    const width = container.value?.clientWidth ?? 0;
    markerX.value = x === null || x < 0 || x > width ? null : x;
}

/* ------------------------------------------------------------------- chart */

function makeChart() {
    if (!container.value) return;
    chart = createChart(container.value, {
        layout: {
            background: { color: 'transparent' },
            textColor: '#e2e8f0',
            attributionLogo: false,
            panes: {
                separatorColor: '#252837',
                separatorHoverColor: 'rgba(99,102,241,0.5)',
                // The resize handle is a 9px div at z-index 50 straddling 4px into
                // each neighbouring pane. At 42px panes that swallows ~21% of every
                // pane's clicks — subscribeClick never fires — and a stray drag
                // permanently rewrites the stretch factors with no reset path.
                enableResize: false,
            },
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

    // createChart already made pane 0 (addDefaultPane defaults true), so N symbols
    // need N-1 more. `true` is preserveEmptyPane: without it a pane holding no data
    // source is culled, so a loading or failed pane would vanish and shift every
    // pane below it — and since addSeries clamps an out-of-range pane index, the
    // eventual re-add would land on the wrong symbol.
    for (let i = 1; i < props.panes.length; i += 1) chart.addPane(true);

    for (const p of chart.panes()) {
        // NOT setHeight(): it no-ops at N<2, clamps against MIN_PANE_HEIGHT=30 and
        // goes NEGATIVE once the pane area drops below 30*(N-1) (reachable at 20
        // panes on a 1366x768 screen), redistributes deltas so a loop never
        // converges, and reads heights that are still 0 in the same tick.
        p.setStretchFactor(1);        // pane 0 ships at factor 2 — it must be set too
        p.setPreserveEmptyPane(true); // addPane(true) does NOT cover pane 0
    }

    chart.timeScale().subscribeVisibleTimeRangeChange(onRangeMoved);

    chart.subscribeClick((param) => {
        // `time` is undefined outside the data range, which is easy to hit in the
        // right-edge padding of a short pane. Seconds, matching ChartRange.
        if (param.time === undefined) return;
        emit('update:markerTs', Number(param.time));
    });

    mountSeries();
}

function clearRefs() {
    chart = null;
    series = [];
    applied = [];
    badges.value = [];
    markerX.value = null;
    // lastPaneHeight deliberately NOT reset: it dedupes the pane-height emit, and
    // a rebuild that leaves the height unchanged should not re-emit it.
}

/**
 * Membership changed: rebuild the pane set rather than patching it. `_addPane`
 * always appends, so a symbol added to the first group cannot be inserted into
 * the middle without walking it up with moveTo. A teardown is acceptable HERE —
 * membership changes are debounced 500ms and already involve a fetch. It is
 * forbidden for the mode switch, which must stay instant.
 */
function rebuild() {
    if (!container.value) return;
    const r = currentRange();
    chart?.remove();
    clearRefs();
    viewEstablished = false;
    makeChart();
    // Establish the view BEFORE the data lands: applyData -> ensureView would
    // otherwise fit first and be overridden a line later, paying a discarded
    // autoscale across every pane on each membership change.
    if (r) { applyRange(r); viewEstablished = true; }
    applyData(true);
    // remeasure() early-returns on an unchanged size, so a pane-count change with
    // no size change would otherwise skip it entirely.
    chartWidth = 0;
    chartHeight = 0;
    remeasure();
    requestAnimationFrame(() => { updateGeometry(); updateMarker(); });
}

/**
 * Mode switch: add the new series to pane i, THEN remove the old one. Never
 * remove first — _cleanupIfPaneIsEmpty fires from removeSeries, so a momentarily
 * empty pane is culled, every later pane shifts index, and the re-add lands wrong.
 * Not chart.remove() + createChart() either: 20 panes is ~80 canvases and ~64MB of
 * backing store at dpr 2, and a full rebuild pays that twice per toggle.
 */
function swapMode() {
    if (!chart) return;
    const r = currentRange();
    const old = series;
    series = [];
    applied = [];
    for (let i = 0; i < props.panes.length; i += 1) {
        const next = addSeriesFor(i);
        const prev = old[i];
        if (prev) chart.removeSeries(prev);
        series.push(next);
        applied.push(null);
    }
    applyData(true);
    // MC is NaN-stripped and starts later than the candles, by a different amount
    // per symbol, so the preserved range can land entirely outside it. Refit only
    // when NO pane has MC in range: `some(p => !hasMcInRange(p))` would refit
    // whenever one thin name lacks MC, throwing the zoom away on nearly every
    // toggle at 20 symbols.
    if (props.mode === 'mc' && (!r || !props.panes.some((p) => hasMcInRange(p, r)))) fitNow();
    requestAnimationFrame(() => { updateGeometry(); updateMarker(); });
}

function hasMcInRange(p: PaneData, r: ChartRange): boolean {
    return p.mc.some((m) => {
        const t = Math.floor(m.t / 1000);
        return t >= r.from && t <= r.to;
    });
}

/* ------------------------------------------------------------------ sizing */

/**
 * Force the chart to adopt its container's real size.
 *
 * `autoSize` cannot be trusted here: its own ResizeObserver does not fire when
 * the container is resized by a sibling appearing (the watchlist panel does this),
 * and under `v-show` a hidden tab measures 0x0 so it records nothing at all.
 * Explicit sizes are ignored while autoSize is on, so it has to be cycled off with
 * real dimensions and back on.
 */
let chartWidth = 0;
let chartHeight = 0;
function remeasure() {
    const el = container.value;
    if (!chart || !el || el.offsetWidth === 0) return;
    if (chartWidth === el.offsetWidth && chartHeight === el.offsetHeight) return;
    chartWidth = el.offsetWidth;
    chartHeight = el.offsetHeight;
    chart.applyOptions({ autoSize: false, width: chartWidth, height: chartHeight });
    chart.applyOptions({ autoSize: true });
    updateGeometry();
    updateMarker();
}

/* -------------------------------------------------------------- lifecycle */

onMounted(() => {
    makeChart();
    applyData(true);
    // The badge offsets and the pane height are only readable after the first
    // geometry pass: paneSize() is 0 in the tick the panes are created.
    requestAnimationFrame(() => { updateGeometry(); updateMarker(); });
});

let sizeObs: ResizeObserver | null = null;
onMounted(() => {
    if (!container.value) return;
    // The container resizes whenever the sidebar is toggled, with no isActive
    // change to hang the re-measure off. Observing it directly is the only signal
    // that covers those, and it subsumes window resizes too.
    sizeObs = new ResizeObserver(() => remeasure());
    sizeObs.observe(container.value);
});

onBeforeUnmount(() => {
    if (emitTimer) clearTimeout(emitTimer);
    sizeObs?.disconnect();
    sizeObs = null;
    chart?.remove();
    clearRefs();
});

// Pane membership. Registered BEFORE the data watcher so a rebuild runs first and
// the data watcher then diffs into a no-op.
watch(() => props.panes.map((p) => p.symbol).join(','), () => rebuild());
watch(() => props.panes, () => applyData(), { deep: false });
watch(() => props.mode, () => swapMode());
watch(() => props.markerTs, () => updateMarker());
// No watcher on `tf`: the axis formatters are closures that read props at paint
// time, and a tf change always brings new data (and so a repaint) with it.

watch(() => props.isActive, async (active) => {
    if (!active) return;
    await nextTick();
    remeasure();
});
</script>

<template>
    <div class="wrapper">
        <div ref="container" class="chart"></div>
        <!-- Badges are an overlay, not a watermark: a watermark renders under the
             candles. pointer-events: none so a click still reaches the pane. -->
        <span
            v-for="b in badges"
            :key="b.key"
            class="badge"
            :style="{ top: `${b.top + 2}px` }"
            :title="b.title"
        >{{ b.text }}</span>
        <!-- lightweight-charts has no vertical-line primitive, so the marker is a
             positioned div whose `left` is recomputed on every pan/zoom. It spans
             the full chart height, so it crosses every pane for free. -->
        <div v-if="markerX !== null" class="vline" :style="{ left: `${markerX}px` }"></div>
    </div>
</template>

<style scoped>
.wrapper {
    flex: 1; min-height: 0; position: relative; display: flex;
    background: var(--surface); border: 1px solid var(--border);
    border-radius: var(--r); overflow: hidden;
}
/* min-width: 0 is load-bearing. `.wrapper` is a ROW flex container, so `.chart`'s
   default `min-width: auto` resolves to its min-content width — the chart canvas
   at whatever size it was last drawn. The div then refuses to shrink when the
   window or a sibling panel narrows, overflows the wrapper, and `overflow: hidden`
   clips the right-hand side: precisely where the price scale is, so the axis
   labels lose all but their first character or two.
   It also stalls the ResizeObserver above, which measures this element and would
   never see a change. */
.chart { flex: 1; min-height: 0; min-width: 0; }

.badge {
    position: absolute;
    left: 4px;
    z-index: 3;
    pointer-events: none;
    font-family: var(--mono);
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.4px;
    line-height: 1.2;
    padding: 1px 5px;
    border-radius: 3px;
    background: rgba(13,15,23,0.78);
    color: var(--text-dim);
    white-space: nowrap;
}

.vline {
    position: absolute;
    top: 0;
    bottom: 26px; /* leave the time-axis tick row clear */
    width: 1px;
    pointer-events: none;
    z-index: 2;
    background: rgba(129,140,248,0.85);
}
</style>
