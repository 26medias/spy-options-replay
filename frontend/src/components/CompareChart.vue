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
