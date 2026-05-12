<script setup lang="ts">
import { computed } from 'vue';
import type { TradeRecord } from '../composables/useExplorer';
import { etFormat } from '../lib/time';

const props = defineProps<{
    trades: TradeRecord[];
    selectedId: string | null;
}>();

const emit = defineEmits<{
    clear: [];
    select: [id: string];
}>();

const fmtMoney = (n: number): string =>
    '$' + Math.abs(n).toLocaleString('en-US', {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
const sign = (n: number): string => (n >= 0 ? '+' : '-');

const closedPnl = computed(() =>
    props.trades.reduce((sum, trade) => sum + (trade.pnl ?? 0), 0),
);

function timeLabel(tsSec: number | null) {
    return tsSec === null ? 'OPEN' : etFormat(tsSec, 'minute');
}
</script>

<template>
    <div class="panel">
        <div class="head">
            <div>
                <div class="title">Session Trades</div>
                <div class="total" :class="closedPnl >= 0 ? 'pos' : 'neg'">
                    {{ sign(closedPnl) + fmtMoney(closedPnl) }}
                </div>
            </div>
            <button
                class="clear"
                :disabled="!trades.length"
                @click="emit('clear')"
            >Clear</button>
        </div>

        <div v-if="trades.length" class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>Entry</th>
                        <th>Contract</th>
                        <th>Qty</th>
                        <th>Exit</th>
                        <th>P&amp;L</th>
                    </tr>
                </thead>
                <tbody>
                    <tr
                        v-for="trade in trades"
                        :key="trade.id"
                        :class="{ selected: trade.id === selectedId }"
                        @click="emit('select', trade.id)"
                    >
                        <td>{{ timeLabel(trade.entryTsSec) }}</td>
                        <td>${{ trade.strike }}{{ trade.type === 'call' ? 'C' : 'P' }}</td>
                        <td>{{ trade.nContracts }}</td>
                        <td>{{ timeLabel(trade.exitTsSec) }}</td>
                        <td
                            class="pnl"
                            :class="(trade.pnl ?? 0) >= 0 ? 'pos' : 'neg'"
                        >
                            {{ trade.pnl === null ? '—' : sign(trade.pnl) + fmtMoney(trade.pnl) }}
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
        <div v-else class="empty">no trades yet</div>
    </div>
</template>

<style scoped>
.panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r);
    padding: 10px;
}

.head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 6px;
}

.title {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--accent);
}

.total {
    margin-top: 2px;
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 700;
}

.clear {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    color: var(--text-dim);
    font-size: 10px;
    font-weight: 700;
    padding: 4px 8px;
    cursor: pointer;
}
.clear:hover:not(:disabled) { border-color: var(--accent); color: var(--text); }
.clear:disabled { opacity: 0.35; cursor: default; }

.table-wrap { overflow-x: hidden; }

table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
}

th,
td {
    border-top: 1px solid var(--border);
    padding: 4px 4px;
    text-align: right;
    white-space: nowrap;
    font-family: var(--mono);
    font-size: 9px;
    overflow: hidden;
    text-overflow: ellipsis;
}

th {
    color: var(--text-dimmer);
    font-family: var(--font);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.4px;
}

th:first-child,
td:first-child,
th:nth-child(2),
td:nth-child(2) {
    text-align: left;
}

th:nth-child(1), td:nth-child(1) { width: 52px; }
th:nth-child(2), td:nth-child(2) { width: 68px; }
th:nth-child(3), td:nth-child(3) { width: 34px; }
th:nth-child(4), td:nth-child(4) { width: 52px; }
th:nth-child(5), td:nth-child(5) { width: 72px; }

tbody tr {
    cursor: pointer;
    transition: background 0.12s;
}
tbody tr:hover { background: rgba(99,102,241,0.08); }
tbody tr.selected { background: rgba(99,102,241,0.16); }

.pnl,
.pos { color: var(--green); }
.neg { color: var(--red); }

.empty { color: var(--text-dimmer); font-size: 11px; }
</style>
