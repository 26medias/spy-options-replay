<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import CompareTopBar from './CompareTopBar.vue';
import CompareChart from './CompareChart.vue';
import EntryPanel from './EntryPanel.vue';
import StatsPanel from './StatsPanel.vue';
import WatchlistPanel from './WatchlistPanel.vue';
import { useCompare } from '../composables/useCompare';
import { useWatchlists } from '../composables/useWatchlists';
import { maxAvailableDate } from '../lib/time';
import { useTabs, type Tab } from '../composables/useTabs';
import type { ContractType, WatchlistTabState } from '../composables/useSettings';
import { optionsHistoryStart, type ExpiryMode } from '../lib/optionExpiry';
import { etFormat, etFormatTf } from '../lib/time';

const props = defineProps<{ tab: Tab; isActive: boolean }>();

const tabs = useTabs();
const watchlists = useWatchlists();
const settings = computed(() => props.tab.state as WatchlistTabState);

/** The index basis: every symbol in this tab's selected groups, deduped. */
const memberSymbols = computed(() => [...new Set(
    watchlists.listsFor(settings.value.watchlistSelectedIds).flatMap((w) => w.symbols),
)]);

const compare = useCompare(
    () => settings.value,
    () => memberSymbols.value,
    () => props.isActive,
    props.tab.id,
    // The live re-pin has to WRITE the date; useCompare only receives state
    // through a getter.
    (date) => patch({ date }),
);

// The wall the chain gates on, for the panel's notice. Read once per mount: it
// only moves at midnight, and the chain re-reads it on every gate check anyway.
const historyStart = optionsHistoryStart();

// EntryPanel takes a preformatted label because this tab's timeframe is a
// CompareTf, which `etFormat` does not accept.
const entryTimeLabel = computed(() => {
    const e = compare.chain.entry.value;
    return e ? etFormatTf(e.tsSec, settings.value.tf) : '—';
});
const entryDate = computed(() => {
    const e = compare.chain.entry.value;
    return e ? etFormat(e.tsSec, 'daily') : '';
});

/** Crosshair value over the option pane, for StatsPanel's "Value at hover" row.
 *  Session-only, exactly as the replay tab treats it. */
const hoverPrice = ref<number | null>(null);
// A new contract must not inherit the previous one's hovered price: StatsPanel
// reads `hoverPrice ?? lastClose`, so a stale value silently relabels every number
// as "Value at hover" with the cursor nowhere near the chart.
watch(() => compare.chain.ticker.value, () => { hoverPrice.value = null; });

function patch(partial: Partial<WatchlistTabState>) {
    tabs.patchState(props.tab.id, partial);
}

// Both are persisted preferences the chain seeds itself from, so each one is
// pushed to the chain AND written back to tab state; patching alone would leave
// the live chain stale, and calling alone would lose the choice on restart.
function onSetType(t: ContractType) { void compare.chain.setType(t); patch({ ctype: t }); }
async function onSetExpiryMode(m: ExpiryMode) {
    await compare.chain.setExpiryMode(m);
    // The resolved mode, not the requested one — a refused 0DTE press must not persist.
    patch({ expiryMode: compare.chain.expiryMode.value });
}

function onSelectEntry(idx: number) {
    const bar = compare.symbolBars.value[idx];
    if (!bar) return;
    // `bar.o` matches useExplorer.selectEntry -- the open of the entry bar is
    // what you would realistically pay.
    void compare.chain.setEntry({ idx, tsSec: Math.floor(bar.t / 1000), price: bar.o });
}

// Lazy first load: a restored tab fetches on first activation, not at boot.
let loadedOnce = false;
watch(() => props.isActive, (active) => {
    if (active && !loadedOnce) {
        loadedOnce = true;
        void compare.loadAll();
    }
}, { immediate: true });

/** Latest close of the portfolio series — the headline total for the top bar. */
const portfolioValue = computed(() => {
    if (settings.value.aggregate !== 'portfolio') return null;
    const bars = compare.indexBars.value;
    return bars.length ? bars[bars.length - 1].c : null;
});

// loadingSymbol is included so the very first load does not flash
// "select a watchlist group" before the index request has even been issued.
const indexEmpty = computed(() =>
    !compare.loadingIndex.value && !compare.loadingSymbol.value
    && !compare.errorIndex.value && compare.indexBars.value.length === 0);
</script>

<template>
    <div class="watchlist-tab">
        <CompareTopBar
            :settings="settings"
            :members="compare.members.value"
            :skipped="compare.skipped.value"
            :index-bar-count="compare.indexBars.value.length"
            :truncated="compare.truncated.value"
            :held-count="compare.heldInView.value.size"
            :view-count="memberSymbols.length"
            :limited-by="compare.limitedBy.value"
            :portfolio-value="portfolioValue"
            :loading="compare.loadingSymbol.value || compare.loadingIndex.value"
            :error-symbol="compare.errorSymbol.value"
            :error-index="compare.errorIndex.value"
            :watchlist-open="settings.watchlistOpen"
            :market-open="watchlists.marketOpen.value"
            :live-error="compare.liveError.value"
            @update:symbol="(v) => v && patch({ symbol: v })"
            @update:date="(v) => v && patch({ date: v })"
            @update:tf="(v) => patch({ tf: v })"
            @update:show-symbol-price="(v) => patch({ showSymbolPrice: v })"
            @update:show-index-price="(v) => patch({ showIndexPrice: v })"
            @update:show-symbol-mc="(v) => patch({ showSymbolMc: v })"
            @update:show-index-mc="(v) => patch({ showIndexMc: v })"
            @update:show-option="(v) => patch({ showOption: v })"
            @update:aggregate="(v) => patch({ aggregate: v })"
            @update:watchlist-open="(v) => patch({ watchlistOpen: v })"
            @update:live="(v) => patch({ live: v, ...(v ? { date: maxAvailableDate() } : {}) })"
            @update:live-ms="(v) => patch({ liveMs: v })"
        />

        <main class="main">
            <div class="chart-col">
                <CompareChart
                    :symbol="settings.symbol"
                    :symbol-bars="compare.symbolBars.value"
                    :symbol-mc="compare.symbolMc.value"
                    :index-bars="compare.indexBars.value"
                    :index-mc="compare.indexMc.value"
                    :opt-bars="compare.chain.optBars.value"
                    :opt-ticker="compare.chain.ticker.value"
                    :entry="compare.chain.entry.value"
                    :entry-opt-price="compare.chain.entryOptPrice.value"
                    :strike="compare.chain.strike.value"
                    :tf="settings.tf"
                    :show-symbol-price="settings.showSymbolPrice"
                    :show-index-price="settings.showIndexPrice"
                    :show-symbol-mc="settings.showSymbolMc"
                    :show-index-mc="settings.showIndexMc"
                    :show-option="settings.showOption"
                    :aggregate="settings.aggregate"
                    :data-version="compare.dataVersion.value"
                    :is-active="isActive"
                    @select-entry="onSelectEntry"
                    @hover-price="(v) => (hoverPrice = v)"
                    :saved-range="settings.chartRange ?? null"
                    @update:range="(r) => patch({ chartRange: r })"
                />
                <div v-if="indexEmpty" class="note">
                    {{ memberSymbols.length
                        ? 'not enough overlapping data to build an index'
                        : 'select a watchlist group to build an index' }}
                </div>
            </div>

            <aside class="sidebar">
                <!-- Gated on `entry || chainError`, never the entry alone: a symbol
                     with no listed options clears every entry-derived ref but sets
                     chainError, and gating on the entry would unmount the panel and
                     leave that message with nowhere to render. -->
                <EntryPanel
                    v-if="compare.chain.entry.value || compare.chain.chainError.value"
                    :symbol="settings.symbol"
                    :entry="compare.chain.entry.value"
                    :ctype="compare.chain.ctype.value"
                    :expiry-mode="compare.chain.expiryMode.value"
                    :expirations="compare.chain.expirations.value"
                    :expiry="compare.chain.expiry.value"
                    :strikes="compare.chain.strikes.value"
                    :strike="compare.chain.strike.value"
                    :entry-opt-price="compare.chain.entryOptPrice.value"
                    :time-label="entryTimeLabel"
                    :replay-mode="false"
                    :position-open="false"
                    :current-price="null"
                    :before-history-start="compare.chain.beforeHistoryStart.value"
                    :history-start="historyStart"
                    :expirations-truncated="compare.chain.expirationsTruncated.value"
                    :strikes-truncated="compare.chain.strikesTruncated.value"
                    :bars-truncated="compare.chain.barsTruncated.value"
                    :loading-chain="compare.chain.loadingChain.value"
                    :chain-error="compare.chain.chainError.value"
                    @set-type="onSetType"
                    @set-expiry-mode="onSetExpiryMode"
                    @retry="compare.chain.retry"
                    @select-expiry="compare.chain.selectExpiry"
                    @select-strike="compare.chain.selectStrike"
                />
                <!-- `entry` is re-tested for narrowing only: entryOptPrice is never
                     non-null without one. There is no replay cursor here, so the
                     full series is also the visible series. -->
                <StatsPanel
                    v-if="compare.chain.entryOptPrice.value !== null && compare.chain.entry.value"
                    :ticker="compare.chain.ticker.value"
                    :expiry="compare.chain.expiry.value"
                    :entry-opt-price="compare.chain.entryOptPrice.value"
                    :entry-ts-sec="compare.chain.entry.value.tsSec"
                    :opt-bars="compare.chain.optBars.value"
                    :visible-opt-bars="compare.chain.optBars.value"
                    :hover-price="hoverPrice"
                    :n-contracts="compare.chain.nContracts.value"
                    :capital="compare.chain.capital.value"
                    :entry-date="entryDate"
                    :closable="false"
                />
                <!-- The aside holds a fixed 340px whether or not a contract is
                     pinned, so without this the tab shows a wide empty column and
                     no hint of what fills it. Mirrors the replay tab. -->
                <div v-if="!compare.chain.entry.value && !compare.chain.chainError.value" class="placeholder">
                    click a candle to set entry
                </div>
            </aside>

            <WatchlistPanel
                v-if="settings.watchlistOpen"
                :wl="watchlists"
                :current-symbol="settings.symbol"
                :is-active="isActive"
                :selected-ids="settings.watchlistSelectedIds"
                @select-symbol="(s) => patch({ symbol: s })"
                @update:selected-ids="(ids) => patch({ watchlistSelectedIds: ids })"
            />
        </main>
    </div>
</template>

<style scoped>
/* App.vue's .app is a column flexbox at height:100%, and .main relies on flex:1 —
   without these the chart pane collapses to zero height. */
.watchlist-tab { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.main { flex: 1; display: flex; min-height: 0; padding: 12px; gap: 10px; }
.chart-col { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
/* overflow-y: the option panel is tall (expiration list + up to 321 strikes) and
   .app is height:100% overflow:hidden, so without its own scroller the panel
   simply extends past the bottom of the window with no way to reach it. */
.sidebar {
    width: 340px; flex-shrink: 0; display: flex; flex-direction: column; gap: 10px;
    min-height: 0; overflow-y: auto;
}
.placeholder {
    flex: 1; background: var(--surface);
    border: 1px dashed var(--border); border-radius: var(--r);
    display: grid; place-items: center; color: var(--text-dimmer);
    padding: 28px 14px; text-align: center; font-size: 12px;
}
.note {
    background: var(--surface); border: 1px dashed var(--border); border-radius: var(--r);
    color: var(--text-dimmer); font-size: 12px; padding: 8px 12px; text-align: center;
}

@media (max-width: 1023px) {
    .main { flex-direction: column; overflow-y: auto; padding: 8px; gap: 8px; }
    .sidebar { width: 100%; }
}
</style>
