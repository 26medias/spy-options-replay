<script setup lang="ts">
import { computed, watch } from 'vue';
import CompareTopBar from './CompareTopBar.vue';
import CompareChart from './CompareChart.vue';
import WatchlistPanel from './WatchlistPanel.vue';
import { useCompare } from '../composables/useCompare';
import { useWatchlists } from '../composables/useWatchlists';
import { useTabs, type Tab } from '../composables/useTabs';
import type { WatchlistTabState } from '../composables/useSettings';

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
);

function patch(partial: Partial<WatchlistTabState>) {
    tabs.patchState(props.tab.id, partial);
}

// Lazy first load: a restored tab fetches on first activation, not at boot.
let loadedOnce = false;
watch(() => props.isActive, (active) => {
    if (active && !loadedOnce) {
        loadedOnce = true;
        void compare.loadAll();
    }
}, { immediate: true });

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
            :loading="compare.loadingSymbol.value || compare.loadingIndex.value"
            :error-symbol="compare.errorSymbol.value"
            :error-index="compare.errorIndex.value"
            :watchlist-open="settings.watchlistOpen"
            @update:symbol="(v) => v && patch({ symbol: v })"
            @update:date="(v) => v && patch({ date: v })"
            @update:tf="(v) => patch({ tf: v })"
            @update:show-symbol-price="(v) => patch({ showSymbolPrice: v })"
            @update:show-index-price="(v) => patch({ showIndexPrice: v })"
            @update:show-symbol-mc="(v) => patch({ showSymbolMc: v })"
            @update:show-index-mc="(v) => patch({ showIndexMc: v })"
            @update:watchlist-open="(v) => patch({ watchlistOpen: v })"
        />

        <main class="main">
            <div class="chart-col">
                <CompareChart
                    :symbol-bars="compare.symbolBars.value"
                    :symbol-mc="compare.symbolMc.value"
                    :index-bars="compare.indexBars.value"
                    :index-mc="compare.indexMc.value"
                    :tf="settings.tf"
                    :show-symbol-price="settings.showSymbolPrice"
                    :show-index-price="settings.showIndexPrice"
                    :show-symbol-mc="settings.showSymbolMc"
                    :show-index-mc="settings.showIndexMc"
                    :data-version="compare.dataVersion.value"
                    :is-active="isActive"
                />
                <div v-if="indexEmpty" class="note">
                    {{ memberSymbols.length
                        ? 'not enough overlapping data to build an index'
                        : 'select a watchlist group to build an index' }}
                </div>
            </div>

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
.note {
    background: var(--surface); border: 1px dashed var(--border); border-radius: var(--r);
    color: var(--text-dimmer); font-size: 12px; padding: 8px 12px; text-align: center;
}

@media (max-width: 1023px) {
    .main { flex-direction: column; overflow-y: auto; padding: 8px; gap: 8px; }
}
</style>
