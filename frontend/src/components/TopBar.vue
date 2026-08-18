<script setup lang="ts">
import { computed } from 'vue';
import type { Settings, Timeframe } from '../composables/useSettings';
import DateField from './DateField.vue';
import { minAvailableDate, maxAvailableDate, previousTradingDay, nextTradingDay } from '../lib/time';

const props = defineProps<{
    settings: Settings;
    loading: boolean;
    errorMsg: string | null;
    playing: boolean;
    atReplayEnd: boolean;
    canPlay: boolean;
    watchlistOpen: boolean;
}>();

const emit = defineEmits<{
    'clear-error': [];
    'update:symbol':         [v: string];
    'update:date':           [v: string];
    'update:timeframe':      [v: Timeframe];
    'update:show-price':       [v: boolean];
    'update:show-volume':    [v: boolean];
    'update:show-mc':        [v: boolean];
    'update:replay-enabled': [v: boolean];
    'update:replay-speed':   [v: number];
    'replay-toggle-play':    [];
    'replay-restart':        [];
    'update:watchlist-open': [v: boolean];
    'open-news':             [];
}>();

// Computed at component setup. The cutoff (10pm ET) is rare enough to justify
// asking the user to refresh if they keep the app open across it.
const maxDate = computed(() => maxAvailableDate());
// The input had a `:max` but no lower bound, so the picker offered — and
// `navigate(-1)` walked to — dates upstream serves nothing for.
const minDate = minAvailableDate();

function setTimeframe(tf: Timeframe) {
    if (props.settings.timeframe === tf) return;
    emit('update:timeframe', tf);
}

const canGoNext = computed(() => {
    return nextTradingDay(props.settings.date) <= maxDate.value;
});

// Daily mode always shows the last year, so the date input/nav are inert there.
const dailyLocked = computed(() => props.settings.timeframe === 'daily');

function navigate(direction: -1 | 1) {
    const target = direction === -1
        ? previousTradingDay(props.settings.date)
        : nextTradingDay(props.settings.date);
    if (direction === 1 && target > maxDate.value) return;
    emit('update:date', target);
}
</script>

<template>
    <header class="topbar">
        <span class="logo">{{ settings.symbol }} Options · v2</span>

        <span class="lbl">Symbol</span>
        <input
            class="symbol"
            type="text"
            :value="settings.symbol"
            @input="($event.target as HTMLInputElement).value = ($event.target as HTMLInputElement).value.toUpperCase()"
            @keydown.enter="($event.target as HTMLInputElement).blur()"
            @blur="emit('update:symbol', ($event.target as HTMLInputElement).value || 'SPY')"
        />

        <span class="lbl">Date</span>
        <div class="datenav">
            <button
                class="navbtn"
                :disabled="loading || dailyLocked"
                title="Previous trading day"
                @click="navigate(-1)"
            >◀</button>
            <!-- NOT `<input type="date">` — see DateField.vue. WebKitGTK's native
                 picker takes a pointer grab the page cannot break out of. -->
            <DateField
                :model-value="settings.date"
                :min="minDate"
                :max="maxDate"
                :disabled="dailyLocked"
                :title="dailyLocked ? 'Daily view shows the last year — date is set automatically' : ''"
                @update:model-value="emit('update:date', $event)"
            />
            <button
                class="navbtn"
                :disabled="loading || !canGoNext || dailyLocked"
                title="Next trading day"
                @click="navigate(1)"
            >▶</button>
        </div>

        <div class="toggles">
            <button
                class="tog"
                :class="{ on: settings.timeframe === 'minute' }"
                @click="setTimeframe('minute')"
            >Minute</button>
            <button
                class="tog"
                :class="{ on: settings.timeframe === 'daily' }"
                @click="setTimeframe('daily')"
            >Daily</button>
        </div>

        <div class="toggles">
            <button
                class="tog"
                :class="{ on: settings.showPrice }"
                title="Show/hide price pane"
                @click="emit('update:show-price', !settings.showPrice)"
            >{{ settings.symbol }}</button>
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

        <button
            class="tog"
            :class="{ on: watchlistOpen }"
            title="Toggle watchlist column"
            @click="emit('update:watchlist-open', !watchlistOpen)"
        >Watch</button>

        <button
            class="tog"
            title="Latest news for this symbol"
            @click="emit('open-news')"
        >News</button>

        <button
            class="tog replay-btn"
            :class="{ on: settings.replay.enabled }"
            :disabled="settings.timeframe !== 'minute'"
            :title="settings.timeframe === 'minute'
                ? 'Toggle replay mode'
                : 'Replay is minute-only'"
            @click="emit('update:replay-enabled', !settings.replay.enabled)"
        >Replay</button>

        <div v-if="settings.replay.enabled" class="replay-ctrls">
            <button
                class="navbtn play"
                :disabled="!canPlay || atReplayEnd"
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

        <div v-if="loading" class="hint">Loading…</div>
        <div v-else-if="errorMsg" class="err" @click="emit('clear-error')">
            ⚠ <span>{{ errorMsg }}</span>
        </div>
    </header>
</template>

<style scoped>
.topbar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 16px;
    height: 52px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
}

.logo {
    font-size: 14px;
    font-weight: 700;
    color: var(--accent);
    letter-spacing: -0.3px;
    margin-right: 4px;
}

.lbl {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: var(--text-dimmer);
}

.date {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--r);
    color: var(--text);
    font-family: var(--mono);
    font-size: 12px;
    padding: 5px 10px;
    outline: none;
}
.date:focus { border-color: var(--accent); }
.date:disabled { opacity: 0.45; cursor: not-allowed; }

.toggles { display: flex; gap: 2px; }
.tog {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--r);
    color: var(--text-dim);
    font-size: 12px;
    padding: 5px 12px;
    cursor: pointer;
    transition: all 0.15s;
}
.tog.on { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
.tog:hover:not(.on) { border-color: var(--accent); color: var(--text); }

.err {
    margin-left: auto;
    background: rgba(239, 68, 68, 0.1);
    border: 1px solid rgba(239, 68, 68, 0.3);
    border-radius: var(--r);
    color: var(--red);
    font-size: 11px;
    padding: 4px 12px;
    max-width: 420px;
    cursor: pointer;
}
.hint {
    margin-left: auto;
    color: var(--text-dimmer);
    font-size: 11px;
    font-style: italic;
}

.datenav {
    display: flex;
    align-items: stretch;
    gap: 4px;
}
.navbtn {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--r);
    color: var(--text-dim);
    font-family: var(--mono);
    font-size: 12px;
    padding: 0 8px;
    cursor: pointer;
    transition: all 0.15s;
}
.navbtn:hover:not(:disabled) {
    border-color: var(--accent);
    color: var(--text);
}
.navbtn:disabled { opacity: 0.35; cursor: default; }

.replay-btn:disabled { opacity: 0.35; cursor: not-allowed; }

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
/* Primary action when replay is enabled — bigger, accent-coloured so it
   reads as the main thing to click. */
.navbtn.play {
    min-width: 36px;
    height: 30px;
    padding: 0 10px;
    font-size: 16px;
    line-height: 1;
    text-align: center;
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
    font-weight: 700;
}
.navbtn.play:hover:not(:disabled) {
    opacity: 0.85;
    color: #fff;
    border-color: var(--accent);
}
.navbtn.play:disabled {
    background: var(--bg);
    color: var(--text-dim);
    border-color: var(--border);
}

.symbol {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--r);
    color: var(--text);
    font-family: var(--mono);
    font-size: 12px;
    padding: 5px 10px;
    outline: none;
    width: 60px;
    text-transform: uppercase;
}
.symbol:focus { border-color: var(--accent); }

/* Prevent logo from ever wrapping on any screen size */
.logo { white-space: nowrap; flex-shrink: 0; }

@media (max-width: 1023px) {
    .topbar {
        overflow-x: auto;
        overflow-y: hidden;
        scrollbar-width: none;
        -webkit-overflow-scrolling: touch;
        flex-wrap: nowrap;
        padding: 0 10px;
        gap: 8px;
    }
    .topbar::-webkit-scrollbar { display: none; }

    /* Prevent any child from shrinking so the bar stays scrollable */
    .lbl,
    .symbol,
    .date,
    .datenav,
    .toggles,
    .tog,
    .navbtn,
    .replay-btn,
    .replay-ctrls,
    .hint,
    .err {
        flex-shrink: 0;
    }

    /* Slightly larger touch targets */
    .tog { padding: 7px 14px; }
    .navbtn { padding: 0 10px; min-height: 34px; }
}
</style>
