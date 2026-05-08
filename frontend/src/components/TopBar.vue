<script setup lang="ts">
import { computed } from 'vue';
import type { Settings, Timeframe } from '../composables/useSettings';
import { maxAvailableDate, previousTradingDay, nextTradingDay } from '../lib/time';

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

// Computed at component setup. The cutoff (10pm ET) is rare enough to justify
// asking the user to refresh if they keep the app open across it.
const maxDate = computed(() => maxAvailableDate());

function setTimeframe(tf: Timeframe) {
    if (props.settings.timeframe === tf) return;
    emit('update:timeframe', tf);
}

const canGoNext = computed(() => {
    return nextTradingDay(props.settings.date) <= maxDate.value;
});

function navigate(direction: -1 | 1) {
    const target = direction === -1
        ? previousTradingDay(props.settings.date)
        : nextTradingDay(props.settings.date);
    if (direction === 1 && target > maxDate.value) return;
    emit('update:date', target);
    emit('load');
}
</script>

<template>
    <header class="topbar">
        <span class="logo">SPY Options · v2</span>

        <span class="lbl">Date</span>
        <div class="datenav">
            <button
                class="navbtn"
                :disabled="loading"
                title="Previous trading day"
                @click="navigate(-1)"
            >◀</button>
            <input
                class="date"
                type="date"
                :value="settings.date"
                :max="maxDate"
                @input="emit('update:date', ($event.target as HTMLInputElement).value)"
            />
            <button
                class="navbtn"
                :disabled="loading || !canGoNext"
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

        <button class="load" :disabled="loading" @click="emit('load')">
            {{ loading ? 'Loading…' : 'Load ▶' }}
        </button>

        <div v-if="errorMsg" class="err" @click="emit('clear-error')">
            ⚠ <span>{{ errorMsg }}</span>
        </div>
        <div v-else class="hint">click Load to fetch SPY data</div>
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

.load {
    background: var(--accent);
    border: none;
    border-radius: var(--r);
    color: #fff;
    font-size: 12px;
    font-weight: 600;
    padding: 6px 16px;
    cursor: pointer;
}
.load:disabled { opacity: 0.4; cursor: default; }
.load:hover:not(:disabled) { opacity: 0.85; }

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
</style>
