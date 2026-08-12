<script setup lang="ts">
import { computed } from 'vue';
import { parseTicker } from '../lib/ticker';
import { todayISO } from '../lib/time';

const props = defineProps<{
    ticker: string | null;
    expiry: string | null;
    entryOptPrice: number | null;
    entryTsSec: number;
    /** Full series — used for entry-price lookup and live P&L. */
    optBars: { t: number; c: number }[];
    /** Replay-clipped series — used for max gain/loss and hover. */
    visibleOptBars: { t: number; c: number }[];
    hoverPrice: number | null;
    nContracts: number;
    capital: number;
    /** ET date of the entry bar, YYYY-MM-DD. Identifies a 0DTE contract. */
    entryDate: string;
    closable: boolean;
}>();

const emit = defineEmits<{
    close: [];
}>();

const fmtMoney = (n: number): string =>
    '$' + Math.abs(n).toLocaleString('en-US', {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
const sign = (n: number): string => (n >= 0 ? '+' : '−');
const fmtPct = (n: number): string => sign(n) + Math.abs(n).toFixed(1) + '%';

const shortTicker = computed(() => {
    if (!props.ticker) return '—';
    const p = parseTicker(props.ticker);
    if (!p) return props.ticker;
    const cp = p.type === 'call' ? 'C' : 'P';
    // Was `props.timeframe === 'minute' ? '0DTE' : p.expiry`, which INFERRED 0DTE
    // from the timeframe. Now that a Future expiry is selectable in minute mode
    // that label was wrong; check the actual expiry instead.
    const exp = p.expiry === props.entryDate ? '0DTE' : p.expiry;
    return `$${p.strike}${cp} ${exp}`;
});

const stats = computed(() => {
    if (props.entryOptPrice === null || !props.optBars.length) return null;

    // Live P&L should follow what's currently visible — during replay this
    // is the latest revealed bar, not the actual session close.
    const visible = props.visibleOptBars.length ? props.visibleOptBars : props.optBars;
    const lastClose = visible[visible.length - 1].c;
    const price = props.hoverPrice ?? lastClose;

    const cost = props.entryOptPrice * 100;
    const expired = props.expiry !== null && props.expiry <= todayISO();

    const label =
        props.hoverPrice !== null ? 'Value at hover' :
        expired                   ? 'Value at expiry' :
                                    'Current value';

    if (props.nContracts === 0) {
        return {
            tooSmall: true,
            cost,
            label,
        };
    }

    const curVal = props.nContracts * price * 100;
    const gainDollar = curVal - props.capital;
    const gainPct = (gainDollar / props.capital) * 100;

    // Max gain / max loss: only count revealed bars at-or-after entry, so
    // replay mode does not leak future highs.
    const entryMs = props.entryTsSec * 1000;
    const postEntry = visible.filter((b) => b.t >= entryMs);
    let maxGainDollar = 0;
    let maxGainPct = 0;
    let maxLossDollar = 0;
    let maxLossPct = 0;
    if (postEntry.length) {
        let hi = -Infinity;
        let lo = Infinity;
        for (const b of postEntry) {
            if (b.c > hi) hi = b.c;
            if (b.c < lo) lo = b.c;
        }
        maxGainDollar = (hi - props.entryOptPrice) * 100 * props.nContracts;
        maxGainPct    = ((hi - props.entryOptPrice) / props.entryOptPrice) * 100;
        maxLossDollar = (lo - props.entryOptPrice) * 100 * props.nContracts;
        maxLossPct    = ((lo - props.entryOptPrice) / props.entryOptPrice) * 100;
    }

    return {
        tooSmall: false,
        cost,
        curVal,
        gainDollar,
        gainPct,
        maxGainDollar,
        maxGainPct,
        maxLossDollar,
        maxLossPct,
        label,
    };
});
</script>

<template>
    <div v-if="stats" class="panel">
        <div class="head">
            <div class="title">Position · $1,000</div>
            <button
                v-if="closable"
                class="close-btn"
                @click="emit('close')"
            >CLOSE</button>
        </div>

        <div class="row"><span class="k">Contract</span><span class="v">{{ shortTicker }}</span></div>
        <div class="row"><span class="k">Entry price</span><span class="v">${{ entryOptPrice!.toFixed(2) }}/sh</span></div>
        <div class="row"><span class="k">Cost/contract</span><span class="v">{{ fmtMoney(stats.cost) }}</span></div>

        <template v-if="stats.tooSmall">
            <div class="row"><span class="k">Contracts</span><span class="v">0 — budget too small</span></div>
        </template>
        <template v-else>
            <div class="row"><span class="k">Contracts</span><span class="v">{{ nContracts }} × 100 sh</span></div>
            <div class="row"><span class="k">Capital in</span><span class="v">{{ fmtMoney(capital) }}</span></div>
            <div class="row">
                <span class="k">{{ 1000 - capital >= 0 ? 'Leftover' : 'Over budget' }}</span>
                <span class="v">{{ sign(1000 - capital) + fmtMoney(1000 - capital) }}</span>
            </div>

            <hr />

            <div class="row">
                <span class="k">Max gain</span>
                <span class="v" :style="{ color: 'var(--green)' }">
                    {{ sign(stats.maxGainDollar!) + fmtMoney(stats.maxGainDollar!) }} ({{ fmtPct(stats.maxGainPct!) }})
                </span>
            </div>
            <div class="row">
                <span class="k">Max loss</span>
                <span class="v" :style="{ color: 'var(--red)' }">
                    {{ sign(stats.maxLossDollar!) + fmtMoney(stats.maxLossDollar!) }} ({{ fmtPct(stats.maxLossPct!) }})
                </span>
            </div>

            <div class="row"><span class="k">{{ stats.label }}</span><span class="v">{{ fmtMoney(stats.curVal!) }}</span></div>
            <div class="row">
                <span class="k">P&amp;L</span>
                <span class="v" :style="{ color: stats.gainDollar! >= 0 ? 'var(--green)' : 'var(--red)' }">
                    {{ sign(stats.gainDollar!) + fmtMoney(stats.gainDollar!) }}
                </span>
            </div>
            <div class="big" :class="stats.gainPct! >= 0 ? 'pos' : 'neg'">
                {{ fmtPct(stats.gainPct!) }}
            </div>
        </template>

        <div class="hint">↑ hover the option chart for live P&amp;L</div>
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
.head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}
.head .title { margin-bottom: 12px; }
.close-btn {
    align-self: flex-start;
    background: rgba(239, 68, 68, 0.12);
    border: 1px solid rgba(239, 68, 68, 0.45);
    border-radius: 4px;
    color: var(--red);
    font-size: 10px;
    font-weight: 800;
    padding: 4px 8px;
    cursor: pointer;
}
.close-btn:hover { background: rgba(239, 68, 68, 0.2); }

.row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: 6px;
}
.k { color: var(--text-dimmer); font-size: 11px; }
.v { font-family: var(--mono); font-size: 11px; color: var(--text); }

hr { border: none; border-top: 1px solid var(--border); margin: 8px 0; }

.big {
    font-size: 22px;
    font-weight: 700;
    font-family: var(--mono);
    text-align: center;
    margin-top: 4px;
}
.big.pos { color: var(--green); }
.big.neg { color: var(--red); }

.hint {
    margin-top: 10px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 6px 10px;
    font-size: 10px;
    color: var(--text-dimmer);
    text-align: center;
}

@media (max-width: 1023px) {
    .k { font-size: 12px; }
    .v { font-size: 12px; }
    .row { margin-bottom: 8px; }
    .big { font-size: 26px; }
    .close-btn { padding: 6px 12px; font-size: 11px; }
}
</style>
