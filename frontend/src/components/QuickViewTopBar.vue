<script setup lang="ts">
import { computed } from 'vue';
import { COMPARE_TFS, TF_LABEL, isIntradayTf, type CompareTf } from '../lib/timeframes';
import DateField from './DateField.vue';
import RefreshedAgo from './RefreshedAgo.vue';
import { etFormatTf } from '../lib/time';
import { useToday } from '../composables/useToday';
import { LIVE_INTERVALS_MS, LIVE_INTERVAL_LABEL } from '../lib/liveIntervals';

/**
 * Quick View's own header.
 *
 * `CompareTopBar` cannot be reused: it is typed to `WatchlistTabState`, declares
 * ten watchlist-specific emits, and hard-renders a symbol input, an
 * Index/Portfolio control and five pane toggles — none of which exist here.
 */
const props = defineProps<{
    date: string;
    tf:   CompareTf;
    mode: 'price' | 'mc';
    /** How many panes are drawn — one per symbol. */
    symbolCount: number;
    /** Measured plot height of a single pane, from the chart. Null until it paints. */
    paneHeight: number | null;
    failedCount: number;
    /** OLDEST pane stamp, so the readout cannot claim freshness a pane lacks. */
    oldestFetchAt: number | null;
    markerTs: number | null;
    isActive: boolean;
    watchlistOpen: boolean;
    live: boolean;
    liveMs: number;
    /** Whether the market is open right now; drives the armed-vs-ticking state. */
    marketOpen: boolean;
    /** Reason the last live tick failed, or null. */
    liveError: string | null;
    /** Epoch ms of the last SUCCESSFUL live tick. */
    lastLiveAt: number | null;
}>();

// Declared for the type contract only; the template emits with `$emit`.
defineEmits<{
    'update:date': [v: string];
    'update:tf':   [v: CompareTf];
    'update:mode': [v: 'price' | 'mc'];
    'update:watchlistOpen': [v: boolean];
    'clear-marker': [];
    reload: [which: 'failed' | 'all'];
    'update:live':   [v: boolean];
    'update:liveMs': [v: number];
}>();

/**
 * Refs that follow the wall clock, not a `computed` over a plain call — that
 * reads no ref, so it caches the day the tab mounted. A tab left open across
 * the ET midnight rollover would otherwise refuse today, and a live tab pinned
 * past it fails the field's own clamp.
 */
const { maxDate, minDate } = useToday();

/**
 * Three visually distinct states, because two of them plus explanatory text is
 * how people end up staring at a stale chart wondering if it is broken:
 *   on + ticking  -> solid accent
 *   on + armed    -> outlined (market shut; nothing new exists to fetch)
 *   on + failing  -> warn
 */
const liveClass = computed(() => ({
    on:     props.live,
    armed:  props.live && !props.marketOpen && !props.liveError,
    warn:   props.live && props.liveError !== null,
}));
const liveTitle = computed(() => {
    if (!props.live) return 'Refresh this tab on a timer and follow the current session';
    if (props.liveError) return `Last refresh failed: ${props.liveError}`;
    if (!props.marketOpen) return 'Live — waiting for the open; nothing new to fetch while the market is shut';
    return 'Live — refreshing on a timer';
});

/**
 * A PIXEL rule, not a pane count: a count tuned for a 1000px window flags nothing
 * on the 768p laptop where twenty panes are ~27px each. MC tolerates less height
 * than candles — one line against three fixed levels stays readable where a wick
 * and a body no longer separate.
 */
const MIN_READABLE_PX = { price: 90, mc: 60 };
const tooSmall = computed(() =>
    props.paneHeight !== null && props.paneHeight < MIN_READABLE_PX[props.mode]);

const density = computed(() => {
    const n = `${props.symbolCount} symbol${props.symbolCount === 1 ? '' : 's'}`;
    return props.paneHeight === null ? n : `${n} · ~${Math.round(props.paneHeight)}px per pane`;
});

/** Intraday marks are a clock time in ET; a daily one is already a date. */
const markerLabel = computed(() => (props.markerTs === null
    ? ''
    : `${etFormatTf(props.markerTs, props.tf)}${isIntradayTf(props.tf) ? ' ET' : ''}`));
</script>

<template>
    <header class="topbar">
        <span class="logo">Quick View</span>

        <span class="lbl">Date</span>
        <!-- NOT `<input type="date">` — see DateField.vue. WebKitGTK's native
             picker takes a pointer grab the page cannot break out of. -->
        <DateField
            :model-value="date"
            :min="minDate"
            :max="maxDate"
            :disabled="live"
            :title="live ? 'Live follows the current session — turn Live off to pick a date' : ''"
            @update:model-value="$emit('update:date', $event)"
        />

        <button class="tog live" :class="liveClass" :title="liveTitle"
            @click="$emit('update:live', !live)">Live</button>
        <select
            v-if="live"
            class="cadence"
            :value="liveMs"
            title="How often this tab refreshes. Per tab: a 15-symbol grid and a single chart do not deserve the same cadence."
            @change="$emit('update:liveMs', Number(($event.target as HTMLSelectElement).value))"
        >
            <option v-for="ms in LIVE_INTERVALS_MS" :key="ms" :value="ms">{{ LIVE_INTERVAL_LABEL[ms] }}</option>
        </select>

        <div class="toggles">
            <button
                v-for="t in COMPARE_TFS"
                :key="t"
                class="tog"
                :class="{ on: tf === t }"
                @click="$emit('update:tf', t)"
            >{{ TF_LABEL[t] }}</button>
        </div>

        <!-- Segmented: price and MC are one choice over the same panes, and the
             switch refetches nothing — /series carries both. -->
        <div class="toggles seg" role="group" aria-label="Pane contents">
            <button class="tog" :class="{ on: mode === 'price' }"
                title="Price candles in every pane"
                @click="$emit('update:mode', 'price')">Price</button>
            <button class="tog" :class="{ on: mode === 'mc' }"
                title="MarketCycle in every pane"
                @click="$emit('update:mode', 'mc')">MC</button>
        </div>

        <button class="tog" :class="{ on: watchlistOpen }"
            @click="$emit('update:watchlistOpen', !watchlistOpen)">Watch</button>

        <!-- Right-aligned status. First to drop when the header wraps, which is
             the correct order: everything to the left of it is a control. -->
        <div class="status">
            <span class="dens" :class="{ warn: tooSmall }">
                {{ density }}<template v-if="tooSmall"> — panes are too small to read; select fewer symbols</template>
            </span>

            <span class="reload">
                <button
                    class="tog"
                    :title="failedCount > 0 ? 'Refetch the panes that failed' : 'Refetch every pane'"
                    @click="$emit('reload', failedCount > 0 ? 'failed' : 'all')"
                >{{ failedCount > 0 ? `Reload ${failedCount} failed` : 'Reload all' }}</button>
                <!-- Visible, never behind a modifier key: an undiscoverable
                     modifier is the same defect as an undiscoverable Escape. -->
                <button
                    v-if="failedCount > 0"
                    class="tog small"
                    title="Refetch every pane, not only the failed ones"
                    @click="$emit('reload', 'all')"
                >all</button>
            </span>

            <!-- ONE stamp, not two. A live tick refetches these panes, so the
                 pane stamp already moves; a second readout beside it would be a
                 duplicate the user has to disambiguate. It counts from the last
                 SUCCESS, so a failing tick visibly goes stale. -->
            <RefreshedAgo :at="live ? (lastLiveAt ?? oldestFetchAt) : oldestFetchAt" :active="isActive" />

            <span v-if="markerTs !== null" class="marker">
                {{ markerLabel }}
                <button class="marker-x" title="Clear the marker (Esc)" @click="$emit('clear-marker')">×</button>
            </span>
        </div>
    </header>
</template>

<style scoped>
.live.armed { background: transparent; border-color: var(--accent); color: var(--accent); }
.live.warn  { background: transparent; border-color: var(--red, #ef4444); color: var(--red, #ef4444); }
.cadence {
    background: var(--bg); color: var(--text); border: 1px solid var(--border);
    border-radius: var(--r); font-size: 12px; padding: 3px 4px;
}
.topbar {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 8px 12px; border-bottom: 1px solid var(--border); background: var(--surface);
}
.logo { font-weight: 600; font-size: 13px; color: var(--text); }
.lbl { font-size: 11px; color: var(--text-dimmer); text-transform: uppercase; letter-spacing: 0.5px; }
.toggles { display: flex; gap: 4px; }
/* Segmented: the two options are one choice, so they read as one control. */
.seg { gap: 0; }
.seg .tog:first-child { border-radius: var(--r) 0 0 var(--r); }
.seg .tog:last-child { border-radius: 0 var(--r) var(--r) 0; border-left-width: 0; }
.seg .tog.on + .tog { border-left-color: var(--accent); }
.tog {
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text-dim); font-size: 12px; padding: 4px 10px; cursor: pointer;
}
.tog.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.tog.small { padding: 4px 7px; font-size: 11px; }
.status { margin-left: auto; display: flex; align-items: center; gap: 10px; }
.reload { display: flex; gap: 4px; }
.dens { font-size: 11px; color: var(--text-dimmer); font-family: var(--mono); }
.dens.warn { color: var(--amber, #f59e0b); }
.marker {
    display: inline-flex; align-items: center; gap: 4px;
    font-family: var(--mono); font-size: 11px; color: var(--text-dim);
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    padding: 3px 4px 3px 8px;
}
.marker-x {
    background: none; border: none; color: var(--text-dimmer);
    font-size: 12px; line-height: 1; padding: 0 3px; cursor: pointer;
}
.marker-x:hover { color: var(--text); }
</style>
