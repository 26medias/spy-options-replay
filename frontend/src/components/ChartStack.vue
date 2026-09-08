<script setup lang="ts">
import { onMounted, onBeforeUnmount, nextTick, ref, watch } from 'vue';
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
import type { Bar, McResponse } from '../composables/useApi';
import type { ChartRange } from '../composables/useSettings';
import type { EntryPoint, TradeRecord } from '../composables/useExplorer';
import { chartPaneLayout, paneTops } from '../lib/chartPanes';
import { formatContract } from '../lib/ticker';
import { gradientColor } from '../lib/mcColor';
import { etFormat, etTimestamp } from '../lib/time';

const props = defineProps<{
    /** Name for the price pane's badge. */
    symbol: string;
    underlyingBars: Bar[];
    entry: EntryPoint | null;
    selectedTrade: TradeRecord | null;
    strike: number | null;
    optBars: Bar[];
    /** OCC ticker of the pinned contract, for the option pane's badge. */
    optTicker: string | null;
    entryOptPrice: number | null;
    mc: McResponse | null;
    timeframe: 'minute' | 'daily';
    showPrice:    boolean;
    showVolume: boolean;
    showMc:     boolean;
    canSelectEntry: boolean;
    /** Bumped by useExplorer on a fresh fetch — triggers a one-time refit. */
    dataVersion: number;
    /** Restored viewport; null means fit to content on first data. */
    savedRange:  ChartRange | null;
    /** False while this tab is hidden behind `v-show` (display: none). */
    isActive: boolean;
}>();

const emit = defineEmits<{
    'select-entry': [barIdx: number];
    'hover-price':  [price: number | null];
    'update:range': [r: ChartRange];
}>();

const container = ref<HTMLDivElement | null>(null);

// Reactive overlay-line positions (px from container left). null when off-screen / N/A.
const openLineX  = ref<number | null>(null);
const closeLineX = ref<number | null>(null);
const entryLineX = ref<number | null>(null);
const tradeEntryLineX = ref<number | null>(null);
const tradeExitLineX  = ref<number | null>(null);

interface Badge { key: string; text: string; top: number }
const badges = ref<Badge[]>([]);

/** `SeparatorConstants.SeparatorHeight` — the 1px row between two panes. */
const SEPARATOR_HEIGHT = 1;

let chart:        IChartApi | null = null;
let spySeries:    ISeriesApi<'Candlestick'> | null = null;
let optSeries:    ISeriesApi<'Area'> | null = null;
let spyMarkers:   ISeriesMarkersPluginApi<Time> | null = null;
let entryPriceLn: IPriceLine | null = null;  // option pane: entry option price
let entrySpyLn:   IPriceLine | null = null;  // SPY pane: entry stock price (open)
let strikeLn:     IPriceLine | null = null;  // SPY pane: selected strike
let tradeEntryLn: IPriceLine | null = null;  // SPY pane: selected trade entry
let tradeExitLn:  IPriceLine | null = null;  // SPY pane: selected trade exit
let resizeObs:    ResizeObserver | null = null;

let mcFastSeries: ISeriesApi<'Line'> | null = null;
let mcMidSeries:  ISeriesApi<'Line'> | null = null;
let mcSlowSeries: ISeriesApi<'Line'> | null = null;
let volSeries:    ISeriesApi<'Histogram'> | null = null;

function timeToBarIdx(t: Time): number {
    const tsSec = typeof t === 'number' ? t : 0;
    return props.underlyingBars.findIndex((b) => Math.floor(b.t / 1000) === tsSec);
}

/** Trading day (YYYY-MM-DD ET) inferred from the first SPY bar. */
function tradingDay(): string | null {
    if (!props.underlyingBars.length) return null;
    return etFormat(Math.floor(props.underlyingBars[0].t / 1000), 'daily');
}

function currentPaneLayout() {
    return chartPaneLayout({
        showPrice:    props.showPrice,
        showVolume: props.showVolume,
        showMc:     props.showMc,
        showOption: props.optBars.length > 0,
    });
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
    const l = currentPaneLayout();
    const entries: { pane: number; key: string; text: string }[] = [];
    const push = (pane: number | null, key: string, text: string) => {
        if (pane !== null) entries.push({ pane, key, text });
    };
    push(l.spy,    'spy',    props.symbol);
    push(l.volume, 'volume', 'Volume');
    push(l.mcFast, 'mcFast', 'MC fast');
    push(l.mcMid,  'mcMid',  'MC mid');
    push(l.mcSlow, 'mcSlow', 'MC slow');
    // The pane only exists once there are bars, so a null ticker here is a race,
    // not a steady state — label it rather than render "undefined".
    push(l.option, 'option', props.optTicker ? formatContract(props.optTicker) : 'Option');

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

function updateOverlayLines() {
    if (!chart) {
        openLineX.value = closeLineX.value = entryLineX.value = null;
        tradeEntryLineX.value = tradeExitLineX.value = null;
        return;
    }
    const ts = chart.timeScale();
    const day = tradingDay();

    // Open / close — minute mode only, anchored to 9:30 / 16:00 ET on the trading day
    if (props.timeframe === 'minute' && day) {
        openLineX.value  = ts.timeToCoordinate(etTimestamp(day, 9, 30) as UTCTimestamp);
        closeLineX.value = ts.timeToCoordinate(etTimestamp(day, 16, 0) as UTCTimestamp);
    } else {
        openLineX.value = null;
        closeLineX.value = null;
    }

    // Entry — anchored to the clicked bar's timestamp
    entryLineX.value = props.entry
        ? ts.timeToCoordinate(props.entry.tsSec as UTCTimestamp)
        : null;
    tradeEntryLineX.value = props.selectedTrade
        ? ts.timeToCoordinate(props.selectedTrade.entryTsSec as UTCTimestamp)
        : null;
    tradeExitLineX.value = props.selectedTrade?.exitTsSec
        ? ts.timeToCoordinate(props.selectedTrade.exitTsSec as UTCTimestamp)
        : null;
}

function mountSpySeries() {
    if (!chart || spySeries) return;
    const paneIndex = currentPaneLayout().spy;
    if (paneIndex === null) return;
    spySeries = chart.addSeries(CandlestickSeries, {
        upColor: '#22c55e',
        downColor: '#ef4444',
        borderVisible: false,
        wickUpColor: '#22c55e',
        wickDownColor: '#ef4444',
    }, paneIndex);
}

function mountMcSeries() {
    if (!chart || mcFastSeries) return;
    const layout = currentPaneLayout();
    if (layout.mcFast === null || layout.mcMid === null || layout.mcSlow === null) return;
    const mcSeriesOptions = {
        lineWidth: 2 as const,
        priceFormat: { type: 'price' as const, precision: 1, minMove: 0.1 },
        autoscaleInfoProvider: () => ({
            priceRange: { minValue: 0, maxValue: 100 },
        }),
        lastValueVisible: false,
        priceLineVisible: false,
    };
    mcFastSeries = chart.addSeries(LineSeries, mcSeriesOptions, layout.mcFast);
    mcMidSeries  = chart.addSeries(LineSeries, mcSeriesOptions, layout.mcMid);
    mcSlowSeries = chart.addSeries(LineSeries, mcSeriesOptions, layout.mcSlow);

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

function mountVolumeSeries() {
    if (!chart || volSeries) return;
    const layout = currentPaneLayout();
    if (layout.volume === null) return;
    volSeries = chart.addSeries(HistogramSeries, {
        priceFormat:      { type: 'volume' },
        lastValueVisible: false,
        priceLineVisible: false,
    }, layout.volume);
}

function applyVolumeData() {
    if (!volSeries) return;
    const data: HistogramData[] = props.underlyingBars.map((b) => ({
        time:  Math.floor(b.t / 1000) as UTCTimestamp,
        value: b.v,
        color: b.c >= b.o ? 'rgba(34,197,94,0.5)' : 'rgba(239,68,68,0.5)',
    }));
    volSeries.setData(data);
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

    if (props.showPrice)    mountSpySeries();
    if (props.showVolume) mountVolumeSeries();
    if (props.showMc)     mountMcSeries();

    chart.subscribeClick((param) => {
        if (!props.canSelectEntry) return;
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

    chart.timeScale().subscribeVisibleTimeRangeChange(onRangeMoved);
}

function clearChartRefs() {
    chart        = null;
    badges.value = [];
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

function populateChart() {
    applySpyData();
    applyMarkers();
    applySpyPriceLines();
    applyTradePriceLines();
    if (props.optBars.length) applyOptData();
    applyMc();
    applyVolumeData();
    updateOverlayLines();
    updateBadges();
}

function rebuildChart(preserveVisibleRange = true) {
    if (!container.value) return;
    const timeRange = preserveVisibleRange ? chart?.timeScale().getVisibleRange() ?? null : null;
    const visibleRange: LogicalRange | null = preserveVisibleRange && !timeRange
        ? chart?.timeScale().getVisibleLogicalRange() ?? null
        : null;

    resizeObs?.disconnect();
    chart?.remove();
    clearChartRefs();
    makeChart();
    populateChart();

    if (timeRange) runProgrammatic(() => chart?.timeScale().setVisibleRange(timeRange));
    else if (visibleRange) {
        runProgrammatic(() => chart?.timeScale().setVisibleLogicalRange(visibleRange));
        updateOverlayLines();
    }

    if (container.value) {
        resizeObs = new ResizeObserver(() => updateOverlayLines());
        resizeObs.observe(container.value);
    }
    // A toggle changes the pane COUNT, so every offset below the change moves.
    scheduleBadges();
}

// Viewport policy, matching TradingView and CompareChart: the user's zoom/pan is
// the sticky state, not the data. Established once, then a reload never moves it.
let viewEstablished = false;
let lastSeenVersion = -1;
let programmatic = 0;
let emitTimer: ReturnType<typeof setTimeout> | null = null;

function dataSpan(): ChartRange | null {
    const b = props.underlyingBars;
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
    requestAnimationFrame(() => { programmatic = Math.max(0, programmatic - 1); });
}
function ensureView() {
    if (!chart) return;
    const span = dataSpan();
    if (!span) return;
    if (!viewEstablished) {
        // A minute chart spans one day and a daily chart a year, so a range saved
        // on one is usually unusable on the other -- the overlap check falls back
        // to fitting without needing to special-case the timeframe.
        if (props.savedRange && overlaps(props.savedRange, span)) {
            runProgrammatic(() => chart?.timeScale().setVisibleRange({
                from: props.savedRange!.from as UTCTimestamp,
                to: props.savedRange!.to as UTCTimestamp,
            }));
        } else {
            runProgrammatic(() => chart?.timeScale().fitContent());
        }
        viewEstablished = true;
        lastSeenVersion = props.dataVersion;
        return;
    }
    if (props.dataVersion !== lastSeenVersion) {
        lastSeenVersion = props.dataVersion;
        const cur = currentRange();
        if (!cur || !overlaps(cur, span)) runProgrammatic(() => chart?.timeScale().fitContent());
    }
}
function onRangeMoved() {
    updateOverlayLines();
    if (programmatic > 0) return;
    if (emitTimer) clearTimeout(emitTimer);
    emitTimer = setTimeout(() => {
        emitTimer = null;
        const r = currentRange();
        if (r) emit('update:range', r);
    }, 400);
}


function applySpyData() {
    if (!spySeries) return;
    const data: CandlestickData[] = props.underlyingBars.map((b) => ({
        time: Math.floor(b.t / 1000) as UTCTimestamp,
        open: b.o, high: b.h, low: b.l, close: b.c,
    }));
    spySeries.setData(data);
    ensureView();
}

function applyMarkers() {
    if (!spySeries) return;
    const markers: SeriesMarker<Time>[] = [];

    // Entry marker — amber circle in the bar (vertical line is drawn via HTML overlay).
    if (props.entry) {
        markers.push({
            time:     props.entry.tsSec as UTCTimestamp,
            position: 'inBar',
            color:    '#fbbf24',
            shape:    'circle',
        });
    }
    if (props.selectedTrade) {
        markers.push({
            time:     props.selectedTrade.entryTsSec as UTCTimestamp,
            position: 'belowBar',
            color:    '#22c55e',
            shape:    'arrowUp',
            text:     'IN',
        });
        if (props.selectedTrade.exitTsSec !== null) {
            markers.push({
                time:     props.selectedTrade.exitTsSec as UTCTimestamp,
                position: 'aboveBar',
                color:    '#ef4444',
                shape:    'arrowDown',
                text:     'OUT',
            });
        }
    }

    if (spyMarkers) {
        spyMarkers.setMarkers(markers);
    } else {
        spyMarkers = createSeriesMarkers(spySeries, markers);
    }
}

function applySpyPriceLines() {
    if (!spySeries) return;

    // Entry SPY (Open of entry bar) — amber dashed
    if (entrySpyLn) {
        spySeries.removePriceLine(entrySpyLn);
        entrySpyLn = null;
    }
    if (props.entry) {
        entrySpyLn = spySeries.createPriceLine({
            price: props.entry.price,
            color: '#fbbf24',
            lineStyle: LineStyle.Dashed,
            lineWidth: 1,
            axisLabelVisible: true,
            title: 'entry',
        });
    }

    // Strike — indigo dashed (matches option chart colour)
    if (strikeLn) {
        spySeries.removePriceLine(strikeLn);
        strikeLn = null;
    }
    if (props.strike !== null) {
        strikeLn = spySeries.createPriceLine({
            price: props.strike,
            color: '#818cf8',
            lineStyle: LineStyle.Dashed,
            lineWidth: 1,
            axisLabelVisible: true,
            title: 'strike',
        });
    }
}

function applyTradePriceLines() {
    if (tradeEntryLn && spySeries) {
        spySeries.removePriceLine(tradeEntryLn);
        tradeEntryLn = null;
    }
    if (tradeExitLn && spySeries) {
        spySeries.removePriceLine(tradeExitLn);
        tradeExitLn = null;
    }
    if (!spySeries || !props.selectedTrade) return;

    tradeEntryLn = spySeries.createPriceLine({
        price: props.selectedTrade.entryPrice,
        color: '#22c55e',
        lineStyle: LineStyle.Dashed,
        lineWidth: 1,
        axisLabelVisible: true,
        title: 'trade in',
    });
    if (props.selectedTrade.exitPrice !== null) {
        tradeExitLn = spySeries.createPriceLine({
            price: props.selectedTrade.exitPrice,
            color: '#ef4444',
            lineStyle: LineStyle.Dashed,
            lineWidth: 1,
            axisLabelVisible: true,
            title: 'trade out',
        });
    }
}

function ensureOptSeries() {
    if (!chart) return;
    if (!optSeries) {
        const paneIndex = currentPaneLayout().option;
        if (paneIndex === null) return;
        optSeries = chart.addSeries(
            AreaSeries,
            {
                lineColor: '#818cf8',
                topColor: 'rgba(99,102,241,0.4)',
                bottomColor: 'rgba(99,102,241,0)',
                lineWidth: 2,
            },
            paneIndex,
        );
    }
}

function applyOptData() {
    if (!props.optBars.length) {
        if (optSeries && entryPriceLn) {
            optSeries.removePriceLine(entryPriceLn);
            entryPriceLn = null;
        }
        if (optSeries) optSeries.setData([]);
        scheduleBadges();
        return;
    }
    // The option pane is added here, NOT by a rebuild, so the first contract
    // resizes every pane above it with nothing else to hang an update off.
    ensureOptSeries();
    if (!optSeries) return;
    scheduleBadges();

    const entryMs = props.entry ? props.entry.tsSec * 1000 : null;
    const data: AreaData[] = props.optBars.map((b) => {
        const isPreEntry = entryMs !== null && b.t < entryMs;
        return {
            time:  Math.floor(b.t / 1000) as UTCTimestamp,
            value: b.c,
            ...(isPreEntry ? {
                lineColor:   'rgba(148,163,184,0.45)',
                topColor:    'rgba(148,163,184,0.10)',
                bottomColor: 'rgba(148,163,184,0)',
            } : {}),
        };
    });
    optSeries.setData(data);

    // Refresh entry price line
    if (entryPriceLn) {
        optSeries.removePriceLine(entryPriceLn);
        entryPriceLn = null;
    }
    if (props.entryOptPrice !== null) {
        entryPriceLn = optSeries.createPriceLine({
            price: props.entryOptPrice,
            color: '#fbbf24',
            lineStyle: LineStyle.Dashed,
            lineWidth: 1,
            axisLabelVisible: true,
            title: 'entry',
        });
    }
}

/**
 * Project an HTF series of {t, v} points onto the displayed chart bars
 * (`props.underlyingBars`) as a step function: each chart-bar timestamp inherits
 * the most-recent HTF entry with t_k <= t.
 *
 * Returns LineData with per-point `color` set to the gradient for that v.
 * Caller passes `pts` already trimmed to start with at most one carry-in
 * entry before the first chart bar (backend handles this).
 */
function projectStepwise(pts: { t: number; v: number }[]): LineData[] {
    if (!pts.length || !props.underlyingBars.length) return [];
    const out: LineData[] = [];
    let cur = -1;
    for (const bar of props.underlyingBars) {
        // Advance cur to the latest pts index with pts[cur].t <= bar.t
        while (cur + 1 < pts.length && pts[cur + 1].t <= bar.t) cur++;
        if (cur < 0) continue; // no HTF value yet for this chart bar
        const v = pts[cur].v;
        out.push({
            time: Math.floor(bar.t / 1000) as UTCTimestamp,
            value: v,
            color: gradientColor(v),
        });
    }
    return out;
}

/** Project a chart-native-cadence series of {t, v} 1:1, attaching gradient color. */
function projectNative(pts: { t: number; v: number }[]): LineData[] {
    return pts.map((p) => ({
        time: Math.floor(p.t / 1000) as UTCTimestamp,
        value: p.v,
        color: gradientColor(p.v),
    }));
}

function applyMc() {
    if (!mcFastSeries || !mcMidSeries || !mcSlowSeries) return;
    const data = props.mc;
    if (!data) {
        mcFastSeries.setData([]);
        mcMidSeries.setData([]);
        mcSlowSeries.setData([]);
        return;
    }
    mcFastSeries.setData(projectNative(data.fast));
    mcMidSeries.setData(projectStepwise(data.mid));
    mcSlowSeries.setData(projectStepwise(data.slow));
}

onMounted(() => {
    makeChart();
    populateChart();
    scheduleBadges();
    if (container.value) {
        // Also re-measures: `autoSize`'s own observer does not fire when a
        // SIBLING resizes the container (the watchlist panel does exactly that),
        // which would leave the chart at a stale width.
        resizeObs = new ResizeObserver(() => { remeasure(); updateOverlayLines(); });
        resizeObs.observe(container.value);
    }
});

onBeforeUnmount(() => {
    resizeObs?.disconnect();
    resizeObs = null;
    chart?.remove();
    clearChartRefs();
    tradeEntryLineX.value = null;
    tradeExitLineX.value = null;
});

watch(() => props.underlyingBars,        () => { applySpyData(); applyMarkers(); applySpyPriceLines(); applyTradePriceLines(); applyMc(); applyVolumeData(); updateOverlayLines(); }, { deep: false });
watch(() => props.entry,          () => { applyMarkers(); applySpyPriceLines(); updateOverlayLines(); }, { deep: true });
watch(() => props.selectedTrade,  () => { applyMarkers(); applyTradePriceLines(); updateOverlayLines(); }, { deep: true });
watch(() => props.strike,         applySpyPriceLines);
watch(() => props.optBars,        applyOptData, { deep: false });
watch(() => props.entryOptPrice,  applyOptData);
watch(() => props.mc, applyMc, { deep: false });
// Text only — the pane geometry is untouched, so no rebuild and no extra frame.
watch(() => [props.symbol, props.optTicker], () => updateBadges());

watch(() => props.showPrice, () => {
    if (!chart) return;
    rebuildChart();
});

watch(() => props.showMc, () => {
    if (!chart) return;
    rebuildChart();
});

watch(() => props.showVolume, () => {
    if (!chart) return;
    rebuildChart();
});

watch(() => props.timeframe, () => {
    rebuildChart(false);
});

// `v-show` sets display:none on a hidden tab, so its container is 0x0 and
// `autoSize`'s ResizeObserver either never fires or records 0x0. Resize the
// window with this tab in the background and it comes back collapsed, so force
// a re-measure the moment it is shown again.
//
// It has to be done by cycling `autoSize` rather than by passing width/height:
// lightweight-charts ignores explicit sizes while autoSize is on, logging
// "You should turn autoSize off explicitly before specifying sizes"
// (lightweight-charts.development.mjs:10835). Turning it off with the real
// dimensions and back on re-attaches the observer against a laid-out element.
function remeasure() {
    const el = container.value;
    if (!chart || !el || el.offsetWidth === 0) return;
    if (lastW === el.offsetWidth && lastH === el.offsetHeight) return;
    lastW = el.offsetWidth;
    lastH = el.offsetHeight;
    chart.applyOptions({ autoSize: false, width: lastW, height: lastH });
    chart.applyOptions({ autoSize: true });
    updateOverlayLines();
    updateBadges();
}
let lastW = 0;
let lastH = 0;

watch(() => props.isActive, async (active) => {
    if (!active) return;
    await nextTick();   // let display:none lift so offsetWidth is real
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
        >{{ b.text }}</span>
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
        <div
            v-if="tradeEntryLineX !== null"
            class="vline trade-in"
            :style="{ left: `${tradeEntryLineX}px` }"
        ><span class="vline-label">TRADE IN</span></div>
        <div
            v-if="tradeExitLineX !== null"
            class="vline trade-out"
            :style="{ left: `${tradeExitLineX}px` }"
        ><span class="vline-label">TRADE OUT</span></div>
    </div>
</template>

<style scoped>
.wrapper {
    flex: 1;
    min-height: 0;
    position: relative;
    display: flex;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r);
    overflow: hidden;
}
.chart {
    flex: 1;
    min-height: 0;
    /* min-width: 0 is load-bearing. `.wrapper` is a ROW flex container, so this
       div's default `min-width: auto` resolves to its min-content width — the
       chart canvas at whatever size it was last drawn — and it then refuses to
       shrink when the window or a sibling panel narrows. It overflows the
       wrapper, whose `overflow: hidden` clips the right-hand side: exactly where
       the price scale lives, so the axis labels lose all but their first
       character or two. */
    min-width: 0;
}

@media (max-width: 1023px) {
    .wrapper {
        flex: none;
        height: 45vh;
        min-height: 280px;
    }
}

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
.vline.open  { background: rgba(34,197,94,0.6); }
.vline.close { background: rgba(239,68,68,0.6); }
.vline.entry { background: rgba(251,191,36,0.85); }
.vline.trade-in { background: rgba(34,197,94,0.9); }
.vline.trade-out { background: rgba(239,68,68,0.9); }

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
}
.vline.open  .vline-label { color: var(--green); }
.vline.close .vline-label { color: var(--red); }
.vline.entry .vline-label { color: var(--amber); }
.vline.trade-in .vline-label { color: var(--green); }
.vline.trade-out .vline-label { color: var(--red); }
</style>
