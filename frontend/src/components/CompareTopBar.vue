<script setup lang="ts">
import { computed } from 'vue';
import { COMPARE_TFS, TF_LABEL, type CompareTf } from '../lib/timeframes';
import { minAvailableDate, maxAvailableDate } from '../lib/time';
import type { WatchlistTabState } from '../composables/useSettings';
import type { Aggregate, MemberInfo, SkippedEntry } from '../composables/useApi';
import { formatValue } from '../lib/portfolio';

const props = defineProps<{
    settings: WatchlistTabState;
    members:  MemberInfo[];
    skipped:  SkippedEntry[];
    /** Grid length, so coverage is measured against the index, not the best member. */
    indexBarCount: number;
    truncated: boolean;
    /** Portfolio mode: how many of the selected symbols carry a quantity. */
    heldCount: number;
    /** Every symbol in the selected groups, held or not. */
    viewCount: number;
    /** Portfolio mode: the holding whose listing date bounds the series. */
    limitedBy: string | null;
    /** Latest portfolio close, for the headline total. */
    portfolioValue: number | null;
    loading:  boolean;
    errorSymbol: string | null;
    errorIndex:  string | null;
    watchlistOpen: boolean;
}>();

const emit = defineEmits<{
    'update:symbol': [v: string];
    'update:date':   [v: string];
    'update:tf':     [v: CompareTf];
    'update:showSymbolPrice': [v: boolean];
    'update:showIndexPrice':  [v: boolean];
    'update:showSymbolMc':    [v: boolean];
    'update:showIndexMc':     [v: boolean];
    'update:showOption':      [v: boolean];
    'update:aggregate':       [v: Aggregate];
    'update:watchlistOpen':   [v: boolean];
}>();

const minDate = minAvailableDate();
const maxDate = maxAvailableDate();

/** `:min`/`:max` only constrain the picker — a typed or pasted value still
 *  arrives raw, which is how an empty chart with no explanation gets in. */
function onDate(el: HTMLInputElement) {
    if (!el.value) { el.value = props.settings.date; return; }
    const v = el.value;
    const clamped = v < minDate ? minDate : v > maxDate ? maxDate : v;
    // Write the field back ourselves. When the clamp lands on the date already in
    // state, the emitted value is unchanged, so Vue never patches `:value` and the
    // out-of-range text the user typed stays on screen over correct state.
    if (clamped !== v) el.value = clamped;
    emit('update:date', clamped);
}

const selfIncluded = computed(() =>
    props.members.some((m) => m.symbol === props.settings.symbol));

const isPortfolio = computed(() => props.settings.aggregate === 'portfolio');
/** The aggregate pane's own label, so the toggle names what it hides. */
const aggLabel = computed(() => (isPortfolio.value ? 'Value' : 'Index'));

/** Members covering under half the index are named, not averaged away — "9 of 11"
 *  over a chart three names actually drive is a false statement. The denominator
 *  is the index's own step count: measuring against the best member would flag
 *  nobody when every member is thin. */
const portfolioBasis = computed(() => {
    if (!props.viewCount) return 'no groups selected';
    if (!props.heldCount) return 'no holdings in these groups — set a qty in the watchlist';
    const parts = [`portfolio: ${props.heldCount} of ${props.viewCount} held`];
    if (props.portfolioValue !== null) parts.push(formatValue(props.portfolioValue));
    // Named because one late listing legitimately truncates the WHOLE history,
    // and a chart that silently starts in 2024 is indistinguishable from a bug.
    if (props.limitedBy) parts.push(`history starts at ${props.limitedBy}'s listing`);
    const unpriceable = props.skipped.filter((x) => x.reason === 'unpriceable' || x.reason === 'no-data');
    if (unpriceable.length) parts.push(`${unpriceable.length} unpriceable`);
    if (props.truncated) parts.push('history truncated');
    return parts.join(' · ');
});

const indexBasis = computed(() => {
    if (!props.members.length) return 'no index — pick a watchlist group';
    const steps = Math.max(props.indexBarCount - 1, 0);
    const thin = props.members.filter((m) => steps > 0 && m.contributed < steps * 0.5);
    const requested = props.members.length + props.skipped.length;
    const parts = [`index: ${props.members.length} of ${requested}`];
    if (props.skipped.length) parts.push(`${props.skipped.length} skipped`);
    if (thin.length) parts.push(`${thin.length} under 50% coverage`);
    if (selfIncluded.value) parts.push(`${props.settings.symbol} is a member`);
    if (props.truncated) parts.push('history truncated');
    return parts.join(' · ');
});

const basis = computed(() => (isPortfolio.value ? portfolioBasis.value : indexBasis.value));

/** Hover detail: the spec requires skipped names be stated, not just counted. */
const skippedDetail = computed(() => props.skipped
    // In portfolio mode every unheld symbol is reported as `no-qty`. That is the
    // normal state of most of a watchlist, not a fault; listing 28 of them would
    // bury the two entries that do matter.
    .filter((s) => !(isPortfolio.value && s.reason === 'no-qty'))
    .map((s) => `${s.symbol} (${s.reason})`).join(', '));
</script>

<template>
    <header class="topbar">
        <span class="logo">Watchlist</span>

        <span class="lbl">Symbol</span>
        <input
            class="symbol"
            :value="settings.symbol"
            @change="$emit('update:symbol', ($event.target as HTMLInputElement).value.trim().toUpperCase())"
        />

        <span class="lbl">Date</span>
        <input
            class="date"
            type="date"
            :min="minDate"
            :max="maxDate"
            :value="settings.date"
            @change="onDate($event.target as HTMLInputElement)"
        />

        <div class="toggles">
            <button
                v-for="tf in COMPARE_TFS"
                :key="tf"
                class="tog"
                :class="{ on: settings.tf === tf }"
                @click="$emit('update:tf', tf)"
            >{{ TF_LABEL[tf] }}</button>
        </div>

        <div class="toggles seg" role="group" aria-label="Aggregate basis">
            <button class="tog" :class="{ on: !isPortfolio }"
                title="Equal-weight chain-linked index of every selected symbol"
                @click="$emit('update:aggregate', 'index')">Index</button>
            <button class="tog" :class="{ on: isPortfolio }"
                title="Dollar value of the selected symbols you hold"
                @click="$emit('update:aggregate', 'portfolio')">Portfolio</button>
        </div>

        <div class="toggles">
            <button class="tog" :class="{ on: settings.showSymbolPrice }"
                @click="$emit('update:showSymbolPrice', !settings.showSymbolPrice)">{{ settings.symbol }}</button>
            <button class="tog" :class="{ on: settings.showIndexPrice }"
                @click="$emit('update:showIndexPrice', !settings.showIndexPrice)">{{ aggLabel }}</button>
            <button class="tog" :class="{ on: settings.showSymbolMc }"
                @click="$emit('update:showSymbolMc', !settings.showSymbolMc)">MC sym</button>
            <button class="tog" :class="{ on: settings.showIndexMc }"
                @click="$emit('update:showIndexMc', !settings.showIndexMc)">MC {{ isPortfolio ? 'val' : 'idx' }}</button>
            <button class="tog" :class="{ on: settings.showOption }"
                @click="$emit('update:showOption', !settings.showOption)">Option</button>
        </div>

        <button class="tog" :class="{ on: watchlistOpen }"
            @click="$emit('update:watchlistOpen', !watchlistOpen)">Watch</button>

        <span class="basis" :title="skippedDetail">{{ basis }}</span>
        <span v-if="loading" class="basis">loading…</span>
        <span v-if="errorSymbol" class="err">{{ errorSymbol }}</span>
        <span v-if="errorIndex" class="err">{{ isPortfolio ? 'portfolio' : 'index' }}: {{ errorIndex }}</span>
    </header>
</template>

<style scoped>
.topbar {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 8px 12px; border-bottom: 1px solid var(--border); background: var(--surface);
}
.logo { font-weight: 600; font-size: 13px; color: var(--text); }
.lbl { font-size: 11px; color: var(--text-dimmer); text-transform: uppercase; letter-spacing: 0.5px; }
.symbol, .date {
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text); font-size: 12px; padding: 4px 8px; outline: none;
}
.symbol { width: 84px; font-family: var(--mono); text-transform: uppercase; }
.symbol:focus, .date:focus { border-color: var(--accent); }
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
.basis { margin-left: auto; font-size: 11px; color: var(--text-dimmer); font-family: var(--mono); }
.err { font-size: 11px; color: var(--red, #ef4444); font-family: var(--mono); }
</style>
