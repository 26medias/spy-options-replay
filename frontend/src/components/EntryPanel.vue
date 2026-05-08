<script setup lang="ts">
import { computed } from 'vue';
import type { EntryPoint } from '../composables/useExplorer';
import type { ContractType } from '../composables/useSettings';
import { etFormat } from '../lib/time';

const props = defineProps<{
    entry: EntryPoint;
    ctype: ContractType;
    strikes: number[];
    strike: number | null;
    timeframe: 'minute' | 'daily';
}>();

const emit = defineEmits<{
    'set-type':       [t: ContractType];
    'select-strike':  [k: number];
}>();

const timeLabel = computed(() => etFormat(props.entry.tsSec, props.timeframe));
const atm = computed(() => {
    if (!props.strikes.length) return null;
    return props.strikes.reduce((a, b) =>
        Math.abs(b - props.entry.spy) < Math.abs(a - props.entry.spy) ? b : a,
    );
});
</script>

<template>
    <div class="panel">
        <div class="title">Entry Point</div>

        <div class="grid">
            <div>
                <div class="lbl">Time</div>
                <div class="val">{{ timeLabel }}</div>
            </div>
            <div>
                <div class="lbl">SPY</div>
                <div class="val">${{ entry.spy.toFixed(2) }}</div>
            </div>
        </div>

        <div class="type-row">
            <button class="t-btn" :class="{ on: ctype === 'call' }" @click="emit('set-type', 'call')">CALL</button>
            <button class="t-btn" :class="{ on: ctype === 'put' }"  @click="emit('set-type', 'put')">PUT</button>
        </div>

        <div class="lbl strike-lbl">Strike</div>
        <div class="pills" v-if="strikes.length">
            <button
                v-for="k in strikes"
                :key="k"
                class="pill"
                :class="{ atm: k === atm, active: k === strike }"
                @click="emit('select-strike', k)"
            >${{ k }}</button>
        </div>
        <div v-else class="empty">loading strikes…</div>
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

.empty { color: var(--text-dimmer); font-size: 11px; }
</style>
