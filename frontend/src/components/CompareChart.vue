<script setup lang="ts">
import { onMounted, onBeforeUnmount, nextTick, ref, watch } from 'vue';
import {
    createChart, CandlestickSeries, AreaSeries, LineSeries, LineStyle,
    type IChartApi, type ISeriesApi, type CandlestickData, type AreaData, type LineData,
    type UTCTimestamp, type LogicalRange,
} from 'lightweight-charts';
import type { Aggregate, Bar, McPoint } from '../composables/useApi';
import type { EntryPoint } from '../composables/useOptionChain';
import type { CompareTf } from '../lib/timeframes';
import type { ChartRange } from '../composables/useSettings';
import { comparePaneLayout, paneTops } from '../lib/chartPanes';
import { CANDLE_COLORS } from '../lib/chartColors';
import { formatContract } from '../lib/ticker';
import { gradientColor } from '../lib/mcColor';
import { etFormatTf } from '../lib/time';

const props = defineProps<{
    /** Name for the price/MC pane badges. */
    symbol:     string;
    symbolBars: Bar[];
    symbolMc:   McPoint[];
    indexBars:  Bar[];
    indexMc:    McPoint[];
    optBars:    Bar[];
    /** OCC ticker of the pinned contract, for the option pane's badge. */
    optTicker:  string | null;
    entry:      EntryPoint | null;
    entryOptPrice: number | null;
    strike:     number | null;
    tf:         CompareTf;
    showSymbolPrice: boolean;
    showIndexPrice:  boolean;
    showSymbolMc:    boolean;
    showIndexMc:     boolean;
    showOption:      boolean;
    /** Which basis the aggregate pane plots — the badge must name the right one. */
    aggregate:       Aggregate;
    dataVersion: number;
    /** Restored viewport; null means fit to content on first data. */
    savedRange:  ChartRange | null;
    isActive:    boolean;
}>();

const emit = defineEmits<{
    'select-entry': [barIdx: number];
    'hover-price':  [v: number | null];
    'update:range': [r: ChartRange];
}>();

const container = ref<HTMLDivElement | null>(null);
/** Pixel x of the entry marker, or null when it is off-screen / unset. */
const entryLineX = ref<number | null>(null);

interface Badge { key: string; text: string; top: number }
const badges = ref<Badge[]>([]);

/** `SeparatorConstants.SeparatorHeight` — the 1px row between two panes. */
const SEPARATOR_HEIGHT = 1;

let chart: IChartApi | null = null;
let symbolSeries: ISeriesApi<'Candlestick'> | null = null;
let indexSeries:  ISeriesApi<'Candlestick'> | null = null;
let symbolMcSeries: ISeriesApi<'Line'> | null = null;
let indexMcSeries:  ISeriesApi<'Line'> | null = null;
let optSeries: ISeriesApi<'Area'> | null = null;

/** The logical axis is the UNION of symbol, index and option timestamps — and the
 *  index runs on a quorum grid that can hold points the symbol lacks — so
 *  param.logical is NOT an index into symbolBars. Map by exact timestamp. */
function timeToBarIdx(time: unknown): number {
    const tsSec = Number(time);
    return props.symbolBars.findIndex((b) => Math.floor(b.t / 1000) === tsSec);
}

function layout() {
    return comparePaneLayout({
        showSymbolPrice: props.showSymbolPrice,
        showIndexPrice:  props.showIndexPrice,
        showSymbolMc:    props.showSymbolMc,
        showIndexMc:     props.showIndexMc,
        // Same rule ChartStack uses (`showOption: props.optBars.length > 0`): the
        // pane appears when there is a contract to draw. The toggle only grants
        // permission — on its own it would mount an empty fifth pane on a tab
        // with no entry pinned, which no other pane ever does.
        showOption:      props.showOption && props.optBars.length > 0,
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
            ...CANDLE_COLORS, borderVisible: false,
        }, l.symbolPrice);
    }
    if (l.indexPrice !== null) {
        indexSeries = chart.addSeries(CandlestickSeries, {
            ...CANDLE_COLORS, borderVisible: false,
        }, l.indexPrice);
    }
    if (l.symbolMc !== null) symbolMcSeries = chart.addSeries(LineSeries, MC_OPTIONS, l.symbolMc);
    if (l.indexMc !== null)  indexMcSeries  = chart.addSeries(LineSeries, MC_OPTIONS, l.indexMc);

    // addSeries() binds a series to its pane at creation and createPriceLine()
    // binds to the series, so BOTH must be built here: rebuild() tears the chart
    // down on every pane toggle and every tf change, and anything created in a
    // watcher would silently vanish at the next toggle.
    if (l.option !== null) {
        optSeries = chart.addSeries(AreaSeries, {
            lineColor: '#f59e0b', topColor: 'rgba(245,158,11,0.28)',
            bottomColor: 'rgba(245,158,11,0.02)', lineWidth: 2,
            priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        }, l.option);
        if (props.entryOptPrice !== null) {
            optSeries.createPriceLine({
                price: props.entryOptPrice, color: '#fbbf24',
                lineStyle: LineStyle.Dashed, lineWidth: 1,
                axisLabelVisible: true, title: 'entry',
            });
        }
    }
    // No handles kept: rebuild() removes the chart wholesale, so a stored
    // IPriceLine could only ever be write-only (and noUnusedLocals says so).
    // Same shape as the MC level lines below.
    if (symbolSeries && props.entry) {
        symbolSeries.createPriceLine({
            price: props.entry.price, color: '#6366f1',
            lineStyle: LineStyle.Dashed, lineWidth: 1,
            axisLabelVisible: true, title: 'entry',
        });
    }
    if (symbolSeries && props.strike !== null) {
        symbolSeries.createPriceLine({
            price: props.strike, color: '#f59e0b',
            lineStyle: LineStyle.Dotted, lineWidth: 1,
            axisLabelVisible: true, title: 'strike',
        });
    }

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

/**
 * Badges are DOM, not `createTextWatermark`: a watermark renders at zOrder
 * 'bottom', so the candles draw straight through it. Nor `pane.getHTMLElement()`,
 * which is the pane's `<tr>` row — a span appended there lands after the
 * price-axis cell.
 *
 * Offset: top(i) = Sum over k<i of (paneSize(k).height + SeparatorHeight).
 * paneSize() excludes both axes, which is the right basis.
 */
function updateBadges() {
    if (!chart) { badges.value = []; return; }
    const l = layout();
    // `Index` is chain-linked from base 100, `Portfolio` is dollars. Naming the
    // wrong one is worse than no badge at all.
    const agg = props.aggregate === 'portfolio' ? 'Portfolio' : 'Index';
    const entries: { pane: number; key: string; text: string }[] = [];
    const push = (pane: number | null, key: string, text: string) => {
        if (pane !== null) entries.push({ pane, key, text });
    };
    push(l.symbolPrice, 'symbolPrice', props.symbol);
    push(l.indexPrice,  'indexPrice',  agg);
    push(l.symbolMc,    'symbolMc',    `${props.symbol} · MC`);
    push(l.indexMc,     'indexMc',     `${agg} · MC`);
    // The pane only exists once there are bars, so a null ticker here is a race,
    // not a steady state — label it rather than render "undefined".
    push(l.option,      'option',      props.optTicker ? formatContract(props.optTicker) : 'Option');

    const paneCount = chart.panes().length;
    const tops = paneTops(chart, SEPARATOR_HEIGHT);
    if (!tops) { retryBadges(); return; }
    badgeRetries = 0;
    badges.value = entries
        .filter((e) => e.pane < paneCount)
        .map((e) => ({ key: e.key, text: e.text, top: tops[e.pane] }));
}

/** paneSize() reads 0 in the tick a pane is created, so geometry is a frame late. */
function scheduleBadges() {
    requestAnimationFrame(() => updateBadges());
}

/**
 * Bounded: a chart in a 0x0 container (a v-show'n tab) never draws, so its pane
 * widgets never appear and an unbounded retry would run every frame forever. Any
 * later trigger -- a resize, a pane toggle, activation -- calls scheduleBadges()
 * again, and a successful read resets the budget.
 */
const MAX_BADGE_RETRIES = 10;
let badgeRetries = 0;
function retryBadges() {
    if (badgeRetries >= MAX_BADGE_RETRIES) return;
    badgeRetries += 1;
    scheduleBadges();
}

function updateEntryLine() {
    if (!chart || !props.entry) { entryLineX.value = null; return; }
    const x = chart.timeScale().timeToCoordinate(props.entry.tsSec as UTCTimestamp);
    // timeToCoordinate EXTRAPOLATES past the visible range rather than returning
    // null, so an entry scrolled off-screen yields a coordinate far outside the
    // canvas (2717px on a 1140px chart). Drop it instead of painting a stray line
    // over the watchlist column.
    const width = container.value?.clientWidth ?? 0;
    entryLineX.value = x === null || x < 0 || x > width ? null : x;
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

// Everything before the entry is context, not the trade. /option-series returns
// the contract's whole life inside the chart window, so without this the run-up
// that happened BEFORE the click is drawn exactly like the part being measured.
const area = (bars: Bar[]): AreaData[] => {
    const entryMs = props.entry ? props.entry.tsSec * 1000 : null;
    return bars.map((b) => {
        const preEntry = entryMs !== null && b.t < entryMs;
        return {
            time: Math.floor(b.t / 1000) as UTCTimestamp,
            value: b.c,
            ...(preEntry ? {
                lineColor:   'rgba(148,163,184,0.45)',
                topColor:    'rgba(148,163,184,0.10)',
                bottomColor: 'rgba(148,163,184,0)',
            } : {}),
        };
    });
};

/**
 * Viewport policy, matching TradingView: the user's zoom/pan is the sticky state,
 * NOT the data. It is established once — from the saved range if there is one, by
 * fitting if there is not — and after that a reload never moves it. Refitting on
 * every `dataVersion` bump is what threw the view away on each symbol, date or
 * timeframe change.
 */
let viewEstablished = false;
let lastSeenVersion = -1;
/** Non-zero while WE are moving the scale, so the echo is not persisted as a user pan. */
let programmatic = 0;
let emitTimer: ReturnType<typeof setTimeout> | null = null;

function dataSpan(): ChartRange | null {
    const b = props.symbolBars;
    if (!b.length) return null;
    return { from: Math.floor(b[0].t / 1000), to: Math.floor(b[b.length - 1].t / 1000) };
}

const overlaps = (a: ChartRange, b: ChartRange) => a.to >= b.from && a.from <= b.to;

function currentRange(): ChartRange | null {
    const r = chart?.timeScale().getVisibleRange();
    return r ? { from: Number(r.from), to: Number(r.to) } : null;
}

function runProgrammatic(fn: () => void) {
    programmatic++;
    fn();
    // Released after the scale settles, so the resulting range event is ignored.
    requestAnimationFrame(() => { programmatic = Math.max(0, programmatic - 1); });
}

function applyRange(r: ChartRange) {
    runProgrammatic(() => chart?.timeScale()
        .setVisibleRange({ from: r.from as UTCTimestamp, to: r.to as UTCTimestamp }));
}

function fitNow() {
    runProgrammatic(() => chart?.timeScale().fitContent());
}

function ensureView() {
    if (!chart) return;
    const span = dataSpan();
    if (!span) return;                                  // nothing drawn yet

    if (!viewEstablished) {
        // Only restore a saved viewport that still intersects the data; a tab saved
        // on a five-year daily window would otherwise leave a 14-day 1m chart blank.
        if (props.savedRange && overlaps(props.savedRange, span)) applyRange(props.savedRange);
        else fitNow();
        viewEstablished = true;
        lastSeenVersion = props.dataVersion;
        return;
    }

    if (props.dataVersion !== lastSeenVersion) {
        lastSeenVersion = props.dataVersion;
        const cur = currentRange();
        // Keep the view across reloads. Refit only when the new series does not
        // reach it at all — a symbol listed after the visible window, say — where
        // holding the view would show an empty chart with no way to tell why.
        if (!cur || !overlaps(cur, span)) fitNow();
    }
}

/** Persist zoom/pan, debounced: a drag fires this on every frame. */
function onRangeMoved() {
    updateEntryLine();
    if (programmatic > 0) return;
    if (emitTimer) clearTimeout(emitTimer);
    emitTimer = setTimeout(() => {
        emitTimer = null;
        const r = currentRange();
        if (r) emit('update:range', r);
    }, 400);
}

function applyAll() {
    symbolSeries?.setData(candles(props.symbolBars));
    indexSeries?.setData(candles(props.indexBars));
    symbolMcSeries?.setData(mcLine(props.symbolMc));
    indexMcSeries?.setData(mcLine(props.indexMc));
    optSeries?.setData(area(props.optBars));
    ensureView();
    updateEntryLine();
    updateBadges();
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

    // Pan/zoom moves the entry marker; without this it sticks to a stale pixel.
    chart.timeScale().subscribeVisibleTimeRangeChange(onRangeMoved);

    // Drives StatsPanel's "Value at hover" row, as ChartStack does on the replay tab.
    chart.subscribeCrosshairMove((param) => {
        if (!optSeries) { emit('hover-price', null); return; }
        const d = param.seriesData.get(optSeries) as AreaData | undefined;
        emit('hover-price', d?.value ?? null);
    });

    chart.subscribeClick((param) => {
        if (!param.time || !param.point) return;
        const idx = timeToBarIdx(param.time);
        if (idx >= 0) emit('select-entry', idx);   // no-ops on an index-only timestamp
    });

    mountSeries();
}

function clearRefs() {
    chart = null;
    entryLineX.value = null;
    badges.value = [];
    symbolSeries = indexSeries = null;
    symbolMcSeries = indexMcSeries = null;
    optSeries = null;
}

/**
 * addSeries() binds a series to its pane at CREATION, so recomputing indices does
 * nothing to series that already exist — toggling a pane would move the wrong
 * series. Same teardown-and-repopulate ChartStack.vue uses.
 */
function rebuild(preserveRange = true) {
    if (!container.value) return;
    // TIME range, not logical. A logical range is an index into the union of every
    // series' timestamps, and mounting the option pane changes that union — so
    // restoring the same indices lands on a completely different span and the
    // chart appears to zoom on its own the moment a strike is picked. Times are
    // stable across the change; the logical range is only a fallback for the
    // empty-data case, where getVisibleRange() returns null.
    const timeRange = preserveRange ? chart?.timeScale().getVisibleRange() ?? null : null;
    const logical: LogicalRange | null = preserveRange && !timeRange
        ? chart?.timeScale().getVisibleLogicalRange() ?? null
        : null;
    chart?.remove();
    clearRefs();
    makeChart();
    applyAll();
    if (timeRange) runProgrammatic(() => chart?.timeScale().setVisibleRange(timeRange));
    else if (logical) runProgrammatic(() => chart?.timeScale().setVisibleLogicalRange(logical));
    updateEntryLine();
    // A toggle changes the pane COUNT, so every offset below the change moves.
    scheduleBadges();
}

onMounted(() => { makeChart(); applyAll(); scheduleBadges(); });
onBeforeUnmount(() => { if (emitTimer) clearTimeout(emitTimer); chart?.remove(); clearRefs(); });

watch(() => props.symbolBars, applyAll, { deep: false });
watch(() => props.indexBars,  applyAll, { deep: false });
watch(() => props.symbolMc,   applyAll, { deep: false });
watch(() => props.indexMc,    applyAll, { deep: false });
// Bars land AFTER the strike that requested them, so the entry/strike rebuild
// below cannot be the thing that draws them.
watch(() => props.optBars,    applyAll, { deep: false });

// EMPTINESS, not identity: the option pane now exists only while there are bars
// (see layout()), and addSeries binds a series to its pane at creation — so the
// first contract has to rebuild to bring the pane into being, and losing the last
// contract has to rebuild to take it away. Watching optBars for `applyAll` alone
// would set data on a series that was never created.
watch(() => [props.showSymbolPrice, props.showIndexPrice, props.showSymbolMc,
    props.showIndexMc, props.showOption, props.optBars.length > 0],
    () => { if (chart) rebuild(); });
// The price lines are bound to symbolSeries at creation, so a new selection can
// only be drawn by rebuilding.
watch(() => [props.entry, props.strike, props.entryOptPrice], () => { if (chart) rebuild(); });
watch(() => props.tf, () => rebuild());
watch(() => props.entry, updateEntryLine);
// Text only — the pane geometry is untouched, so no rebuild and no extra frame.
watch(() => [props.symbol, props.aggregate, props.optTicker], () => updateBadges());

/**
 * Force the chart to adopt its container's real size.
 *
 * `autoSize` cannot be trusted here: its own ResizeObserver does not fire when
 * the container is resized by a sibling appearing (the watchlist panel and the
 * option sidebar both do this), and under `v-show` a hidden tab measures 0x0 so
 * it records nothing at all. Explicit sizes are ignored while autoSize is on —
 * the library logs "You should turn autoSize off explicitly before specifying
 * sizes" — so it has to be cycled off with real dimensions and back on.
 *
 * Left unfixed, the chart keeps the width it had when it was last measured. Wider
 * than its container, the right-hand price scale is pushed outside and clipped by
 * the overflow, so the axis labels lose all but their first few characters.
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
    updateBadges();
}

watch(() => props.isActive, async (active) => {
    if (!active) return;
    await nextTick();
    remeasure();
});

// The container resizes whenever a sibling panel is toggled, with no isActive
// change to hang the re-measure off. Observing it directly is the only signal
// that covers those, and it subsumes window resizes too.
let sizeObs: ResizeObserver | null = null;
onMounted(() => {
    if (!container.value) return;
    sizeObs = new ResizeObserver(() => remeasure());
    sizeObs.observe(container.value);
});
onBeforeUnmount(() => { sizeObs?.disconnect(); sizeObs = null; });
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
        >{{ b.text }}</span>
        <!-- Same overlay ChartStack uses. lightweight-charts has no vertical-line
             primitive, so the entry marker is a positioned div whose `left` is
             recomputed from the time scale on every pan/zoom. -->
        <div
            v-if="entryLineX !== null"
            class="vline entry"
            :style="{ left: `${entryLineX}px` }"
        ><span class="vline-label">ENTRY</span></div>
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
   It also stalls the ResizeObserver below, which measures this element and would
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
}
.vline.entry { background: rgba(251,191,36,0.85); }
.vline-label {
    position: absolute;
    top: 4px;
    left: 4px;
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.4px;
    padding: 1px 5px;
    border-radius: 3px;
    background: rgba(13,15,23,0.85);
    white-space: nowrap;
    font-family: var(--mono);
    color: var(--amber);
}

@media (max-width: 1023px) {
    .wrapper { flex: none; height: 45vh; min-height: 280px; }
}
</style>
