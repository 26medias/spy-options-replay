<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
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
import type { Bar, McResponse, OrderflowBar } from '../composables/useApi';
import type { EntryPoint, TradeRecord } from '../composables/useExplorer';
import { chartPaneLayout } from '../lib/chartPanes';
import { etFormat, etTimestamp } from '../lib/time';

// Gradient: green → blue → red, anchored at v=10 (low), v=50 (mid), v=90 (high).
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

function gradientColor(v: number): string {
    if (v <= 10) return `rgb(${C_LOW[0]},${C_LOW[1]},${C_LOW[2]})`;
    if (v >= 90) return `rgb(${C_HIGH[0]},${C_HIGH[1]},${C_HIGH[2]})`;
    if (v <= 50) return lerpColor(C_LOW, C_MID, (v - 10) / 40);
    return lerpColor(C_MID, C_HIGH, (v - 50) / 40);
}

const props = defineProps<{
    spyBars: Bar[];
    entry: EntryPoint | null;
    selectedTrade: TradeRecord | null;
    strike: number | null;
    optBars: Bar[];
    entryOptPrice: number | null;
    mc: McResponse | null;
    timeframe: 'minute' | 'daily';
    showSpy:    boolean;
    showVolume: boolean;
    showMc:     boolean;
    canSelectEntry: boolean;
    /** Bumped by useExplorer on a fresh fetch — triggers a one-time refit. */
    dataVersion: number;
    showOrderflow: boolean;
    orderflow:     OrderflowBar[];
}>();

const emit = defineEmits<{
    'select-entry': [barIdx: number];
    'hover-price':  [price: number | null];
}>();

const container = ref<HTMLDivElement | null>(null);

// Reactive overlay-line positions (px from container left). null when off-screen / N/A.
const openLineX  = ref<number | null>(null);
const closeLineX = ref<number | null>(null);
const entryLineX = ref<number | null>(null);
const tradeEntryLineX = ref<number | null>(null);
const tradeExitLineX  = ref<number | null>(null);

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
let ofbBidSeries: ISeriesApi<'Histogram'> | null = null;
let ofbAskSeries: ISeriesApi<'Histogram'> | null = null;

function timeToBarIdx(t: Time): number {
    const tsSec = typeof t === 'number' ? t : 0;
    return props.spyBars.findIndex((b) => Math.floor(b.t / 1000) === tsSec);
}

/** Trading day (YYYY-MM-DD ET) inferred from the first SPY bar. */
function tradingDay(): string | null {
    if (!props.spyBars.length) return null;
    return etFormat(Math.floor(props.spyBars[0].t / 1000), 'daily');
}

function currentPaneLayout() {
    return chartPaneLayout({
        showSpy:       props.showSpy,
        showVolume:    props.showVolume,
        showMc:        props.showMc,
        showOption:    props.optBars.length > 0,
        showOrderflow: props.showOrderflow,
    });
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

function applyVolumeData() {
    if (!volSeries) return;
    const data: HistogramData[] = props.spyBars.map((b) => ({
        time:  Math.floor(b.t / 1000) as UTCTimestamp,
        value: b.v,
        color: b.c >= b.o ? 'rgba(34,197,94,0.5)' : 'rgba(239,68,68,0.5)',
    }));
    volSeries.setData(data);
}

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

    if (props.showSpy)       mountSpySeries();
    if (props.showVolume)    mountVolumeSeries();
    if (props.showMc)        mountMcSeries();
    if (props.showOrderflow) mountOrderflowSeries();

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

    chart.timeScale().subscribeVisibleTimeRangeChange(updateOverlayLines);
}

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
    ofbBidSeries = null;
    ofbAskSeries = null;
}

function populateChart() {
    applySpyData();
    applyMarkers();
    applySpyPriceLines();
    applyTradePriceLines();
    if (props.optBars.length) applyOptData();
    applyMc();
    applyVolumeData();
    applyOrderflowData();
    updateOverlayLines();
}

function rebuildChart(preserveVisibleRange = true) {
    if (!container.value) return;
    const visibleRange: LogicalRange | null = preserveVisibleRange
        ? chart?.timeScale().getVisibleLogicalRange() ?? null
        : null;

    resizeObs?.disconnect();
    chart?.remove();
    clearChartRefs();
    makeChart();
    populateChart();

    if (visibleRange) {
        chart?.timeScale().setVisibleLogicalRange(visibleRange);
        updateOverlayLines();
    }

    if (container.value) {
        resizeObs = new ResizeObserver(() => updateOverlayLines());
        resizeObs.observe(container.value);
    }
}

// Tracks the last `dataVersion` we've fit-to. Bumped only by `loadSpy`, so
// replay ticks (which grow `spyBars` without changing dataVersion) reuse
// the user's current pan/zoom; a fresh load triggers exactly one refit.
let lastFitVersion = -1;

function applySpyData() {
    if (!spySeries) return;
    const data: CandlestickData[] = props.spyBars.map((b) => ({
        time: Math.floor(b.t / 1000) as UTCTimestamp,
        open: b.o, high: b.h, low: b.l, close: b.c,
    }));
    spySeries.setData(data);
    if (props.dataVersion !== lastFitVersion) {
        chart?.timeScale().fitContent();
        lastFitVersion = props.dataVersion;
    }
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
            price: props.entry.spy,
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
        price: props.selectedTrade.entrySpy,
        color: '#22c55e',
        lineStyle: LineStyle.Dashed,
        lineWidth: 1,
        axisLabelVisible: true,
        title: 'trade in',
    });
    if (props.selectedTrade.exitSpy !== null) {
        tradeExitLn = spySeries.createPriceLine({
            price: props.selectedTrade.exitSpy,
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
        return;
    }
    ensureOptSeries();
    if (!optSeries) return;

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
 * (`props.spyBars`) as a step function: each chart-bar timestamp inherits
 * the most-recent HTF entry with t_k <= t.
 *
 * Returns LineData with per-point `color` set to the gradient for that v.
 * Caller passes `pts` already trimmed to start with at most one carry-in
 * entry before the first chart bar (backend handles this).
 */
function projectStepwise(pts: { t: number; v: number }[]): LineData[] {
    if (!pts.length || !props.spyBars.length) return [];
    const out: LineData[] = [];
    let cur = -1;
    for (const bar of props.spyBars) {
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
    if (container.value) {
        resizeObs = new ResizeObserver(() => updateOverlayLines());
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

watch(() => props.spyBars,        () => { applySpyData(); applyMarkers(); applySpyPriceLines(); applyTradePriceLines(); applyMc(); applyVolumeData(); updateOverlayLines(); }, { deep: false });
watch(() => props.entry,          () => { applyMarkers(); applySpyPriceLines(); updateOverlayLines(); }, { deep: true });
watch(() => props.selectedTrade,  () => { applyMarkers(); applyTradePriceLines(); updateOverlayLines(); }, { deep: true });
watch(() => props.strike,         applySpyPriceLines);
watch(() => props.optBars,        applyOptData, { deep: false });
watch(() => props.entryOptPrice,  applyOptData);
watch(() => props.mc, applyMc, { deep: false });

watch(() => props.showSpy, () => {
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

watch(() => props.showOrderflow, () => {
    if (!chart) return;
    rebuildChart();
});

watch(() => props.orderflow, applyOrderflowData, { deep: false });

watch(() => props.timeframe, () => {
    rebuildChart(false);
});
</script>

<template>
    <div class="wrapper">
        <div ref="container" class="chart"></div>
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
