<script setup lang="ts">
import { computed } from 'vue';
import type { EntryPoint } from '../composables/useExplorer';
import type { ContractType } from '../composables/useSettings';
import { etFormat } from '../lib/time';

const props = defineProps<{
    entry: EntryPoint | null;
    ctype: ContractType;
    strikes: number[];
    strike: number | null;
    entryOptPrice: number | null;
    timeframe: 'minute' | 'daily';
    replayMode: boolean;
    positionOpen: boolean;
    currentTsSec: number | null;
    currentSpyPrice: number | null;
}>();

const emit = defineEmits<{
    'begin-trade':    [t: ContractType];
    'set-type':       [t: ContractType];
    'select-strike':  [k: number];
    'confirm-trade':  [];
}>();

const displayTsSec = computed(() => props.entry?.tsSec ?? props.currentTsSec);
const displaySpyPrice = computed(() => props.entry?.spy ?? props.currentSpyPrice);
const timeLabel = computed(() =>
    displayTsSec.value === null ? '—' : etFormat(displayTsSec.value, props.timeframe),
);
const atm = computed(() => {
    if (!props.strikes.length || !props.entry) return null;
    const spy = props.entry.spy;
    return props.strikes.reduce((a, b) =>
        Math.abs(b - spy) < Math.abs(a - spy) ? b : a,
    );
});
const aboveStrikes = computed(() => {
    if (!props.entry) return [];
    const spy = props.entry.spy;
    return props.strikes.filter((k) => k > spy).sort((a, b) => b - a);
});
const belowStrikes = computed(() => {
    if (!props.entry) return [];
    const spy = props.entry.spy;
    return props.strikes.filter((k) => k <= spy).sort((a, b) => b - a);
});

function chooseType(t: ContractType) {
    if (props.replayMode) emit('begin-trade', t);
    else emit('set-type', t);
}
</script>

<template>
    <div class="panel">
        <div class="title">{{ replayMode ? 'Trade Ticket' : 'Entry Point' }}</div>

        <div class="grid">
            <div>
                <div class="lbl">Time</div>
                <div class="val">{{ timeLabel }}</div>
            </div>
            <div>
                <div class="lbl">SPY</div>
                <div class="val">{{ displaySpyPrice === null ? '—' : `$${displaySpyPrice.toFixed(2)}` }}</div>
            </div>
        </div>

        <div class="type-row">
            <button
                class="t-btn call"
                :class="{ on: ctype === 'call' }"
                :disabled="replayMode && (currentSpyPrice === null || positionOpen)"
                @click="chooseType('call')"
            >CALL</button>
            <button
                class="t-btn put"
                :class="{ on: ctype === 'put' }"
                :disabled="replayMode && (currentSpyPrice === null || positionOpen)"
                @click="chooseType('put')"
            >PUT</button>
        </div>

        <template v-if="entry && !positionOpen">
            <div class="lbl strike-lbl">Strike</div>
            <div v-if="replayMode && strikes.length" class="strike-grid">
                <div class="strike-col">
                    <div class="col-head">Above</div>
                    <button
                        v-for="k in aboveStrikes"
                        :key="k"
                        class="pill"
                        :class="{ active: k === strike }"
                        @click="emit('select-strike', k)"
                    >${{ k }}</button>
                </div>
                <div class="strike-col">
                    <div class="col-head">Below</div>
                    <button
                        v-for="k in belowStrikes"
                        :key="k"
                        class="pill"
                        :class="{ active: k === strike }"
                        @click="emit('select-strike', k)"
                    >${{ k }}</button>
                </div>
            </div>
            <div class="pills" v-else-if="strikes.length">
                <button
                    v-for="k in strikes"
                    :key="k"
                    class="pill"
                    :class="{ atm: k === atm, active: k === strike }"
                    @click="emit('select-strike', k)"
                >${{ k }}</button>
            </div>
            <div v-else class="empty">loading strikes…</div>

            <button
                v-if="replayMode"
                class="confirm"
                :disabled="strike === null || entryOptPrice === null"
                @click="emit('confirm-trade')"
            >{{ entryOptPrice === null ? 'Loading contract…' : 'Confirm $1,000 Buy' }}</button>
        </template>

        <div v-else-if="replayMode && positionOpen" class="empty">close the open position before opening another</div>
        <div v-else-if="replayMode" class="empty">play to a visible bar, then choose CALL or PUT</div>
    </div>
</template>

<style scoped>
.panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r);
    padding: 14px;
}

.title {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--accent);
    margin-bottom: 12px;
}

.grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-bottom: 12px;
}

.lbl {
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    color: var(--text-dimmer);
    margin-bottom: 3px;
}
.val {
    font-size: 15px;
    font-weight: 600;
    font-family: var(--mono);
}

.type-row {
    display: flex;
    gap: 4px;
    margin-bottom: 12px;
}
.t-btn {
    flex: 1;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--r);
    color: var(--text-dim);
    font-size: 11px;
    font-weight: 600;
    padding: 6px;
    cursor: pointer;
    transition: all 0.15s;
}
.t-btn.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.t-btn:disabled { opacity: 0.35; cursor: default; }
.t-btn.call.on { background: var(--green); border-color: var(--green); color: #07110b; }
.t-btn.put.on { background: var(--red); border-color: var(--red); color: #fff; }

.strike-lbl { margin-bottom: 6px; }

.pills {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}
.pill {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    color: var(--text-dim);
    font-family: var(--mono);
    font-size: 11px;
    padding: 4px 8px;
    cursor: pointer;
    transition: all 0.15s;
}
.pill:hover { border-color: var(--accent); color: var(--text); }
.pill.atm { border-color: var(--amber); color: var(--amber); }
.pill.active { background: var(--accent); border-color: var(--accent); color: #fff; }

.strike-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    max-height: 260px;
    overflow: auto;
}
.strike-col {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}
.col-head {
    position: sticky;
    top: 0;
    background: var(--surface);
    color: var(--text-dimmer);
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    padding-bottom: 2px;
}

.confirm {
    width: 100%;
    margin-top: 12px;
    background: var(--accent);
    border: 1px solid var(--accent);
    border-radius: var(--r);
    color: #fff;
    font-size: 12px;
    font-weight: 700;
    padding: 8px 10px;
    cursor: pointer;
    transition: all 0.15s;
}
.confirm:hover:not(:disabled) { opacity: 0.85; }
.confirm:disabled {
    opacity: 0.4;
    cursor: default;
}

.empty { color: var(--text-dimmer); font-size: 11px; }

@media (max-width: 1023px) {
    .pill { padding: 8px 12px; font-size: 12px; }
    .t-btn { padding: 10px; font-size: 13px; }
    .confirm { padding: 12px; font-size: 13px; }
    .val { font-size: 16px; }
    .strike-grid { max-height: 320px; }
}
</style>
