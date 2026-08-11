<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import TopBar from './components/TopBar.vue';
import ChartStack from './components/ChartStack.vue';
import EntryPanel from './components/EntryPanel.vue';
import StatsPanel from './components/StatsPanel.vue';
import TradesTable from './components/TradesTable.vue';
import WatchlistPanel from './components/WatchlistPanel.vue';
import NewsModal from './components/NewsModal.vue';
import { useSettings, type Timeframe, type ContractType } from './composables/useSettings';
import { useExplorer } from './composables/useExplorer';
import { useWatchlists } from './composables/useWatchlists';
import { maxAvailableDate } from './lib/time';

const settings = useSettings();
const explorer = useExplorer(() => settings.value, () => true);
const watchlists = useWatchlists();
const newsOpen = ref(false);

function isEditableTarget(el: Element | null): boolean {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if ((el as HTMLElement).isContentEditable) return true;
    return false;
}

function onKeyDown(e: KeyboardEvent) {
    if (isEditableTarget(document.activeElement)) return;
    if (e.key === ' ') {
        if (!settings.value.replay.enabled) return;
        e.preventDefault();
        explorer.playing.value = !explorer.playing.value;
        return;
    }
    if (e.key === 'Escape') {
        if (explorer.activeTradeId.value !== null) return;
        if (!explorer.entry.value) return;
        e.preventDefault();
        explorer.clearEntry();
    }
}

onMounted(() => {
    window.addEventListener('keydown', onKeyDown);
    // Clamp a stale persisted date (e.g., today before Polygon publishes)
    // so the first auto-load lands on a date that has data.
    const max = maxAvailableDate();
    if (settings.value.date > max) {
        settings.value = { ...settings.value, date: max };
    }
    void explorer.loadUnderlying();
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown));

function setDate(v: string) {
    if (!v) return;
    settings.value = { ...settings.value, date: v };
    void explorer.loadUnderlying();
}
function setSymbol(v: string) {
    if (!v) return;
    settings.value = { ...settings.value, symbol: v };
    void explorer.loadUnderlying();
}
function setTimeframe(v: Timeframe) {
    explorer.underlyingBars.value = [];
    explorer.entry.value = null;
    explorer.mc.value = null;
    settings.value = {
        ...settings.value,
        timeframe: v,
        // Replay is minute-only: switching to daily must clear it.
        replay: v === 'daily'
            ? { ...settings.value.replay, enabled: false }
            : settings.value.replay,
    };
    void explorer.loadUnderlying();
}
function setShowPrice(v: boolean) {
    settings.value = { ...settings.value, showPrice: v };
}
function setShowVolume(v: boolean) {
    settings.value = { ...settings.value, showVolume: v };
}
function setShowMc(v: boolean) {
    settings.value = { ...settings.value, showMc: v };
}
function setReplayEnabled(v: boolean) {
    settings.value = {
        ...settings.value,
        replay: { ...settings.value.replay, enabled: v },
    };
}
function setReplaySpeed(v: number) {
    settings.value = {
        ...settings.value,
        replay: { ...settings.value.replay, speedSec: v },
    };
}
function toggleReplayPlay() {
    explorer.playing.value = !explorer.playing.value;
}
function onSetType(t: ContractType) {
    explorer.setType(t);
    settings.value = { ...settings.value, ctype: t };
}
function onBeginReplayTrade(t: ContractType) {
    explorer.beginReplayTrade(t);
    settings.value = { ...settings.value, ctype: t };
}
</script>

<template>
    <div class="app">
        <TopBar
            :settings="settings"
            :loading="explorer.loading.value"
            :error-msg="explorer.errorMsg.value"
            :playing="explorer.playing.value"
            :at-replay-end="explorer.atReplayEnd.value"
            :can-play="explorer.underlyingBars.value.length > 0"
            :watchlist-open="watchlists.ui.value.columnOpen"
            @update:watchlist-open="watchlists.setColumnOpen"
            @open-news="newsOpen = true"
            @clear-error="explorer.errorMsg.value = null"
            @update:date="setDate"
            @update:symbol="setSymbol"
            @update:timeframe="setTimeframe"
            @update:show-price="setShowPrice"
            @update:show-volume="setShowVolume"
            @update:show-mc="setShowMc"
            @update:replay-enabled="setReplayEnabled"
            @update:replay-speed="setReplaySpeed"
            @replay-toggle-play="toggleReplayPlay"
            @replay-restart="explorer.restart"
        />

        <main class="main">
            <ChartStack
                :underlying-bars="explorer.visibleUnderlyingBars.value"
                :entry="explorer.entry.value"
                :selected-trade="explorer.selectedTrade.value"
                :strike="explorer.strike.value"
                :opt-bars="explorer.visibleOptBars.value"
                :entry-opt-price="explorer.entryOptPrice.value"
                :mc="explorer.visibleMc.value"
                :timeframe="settings.timeframe"
                :show-price="settings.showPrice"
                :show-volume="settings.showVolume"
                :show-mc="settings.showMc"
                :can-select-entry="!settings.replay.enabled"
                :data-version="explorer.dataVersion.value"
                @select-entry="explorer.selectEntry"
                @hover-price="explorer.setHoverPrice"
            />
            <aside class="sidebar">
                <EntryPanel
                    v-if="settings.replay.enabled || explorer.entry.value"
                    :entry="explorer.entry.value"
                    :ctype="explorer.ctype.value"
                    :strikes="explorer.strikes.value"
                    :strike="explorer.strike.value"
                    :entry-opt-price="explorer.entryOptPrice.value"
                    :timeframe="settings.timeframe"
                    :replay-mode="settings.replay.enabled"
                    :position-open="explorer.activeTradeId.value !== null"
                    :current-ts-sec="explorer.currentReplayBar.value ? Math.floor(explorer.currentReplayBar.value.t / 1000) : null"
                    :current-spy-price="explorer.currentReplayBar.value?.c ?? null"
                    @begin-trade="onBeginReplayTrade"
                    @set-type="onSetType"
                    @select-strike="explorer.selectStrike"
                    @confirm-trade="explorer.confirmReplayTrade"
                />
                <StatsPanel
                    v-if="
                        explorer.entryOptPrice.value !== null &&
                        explorer.entry.value &&
                        (!settings.replay.enabled || explorer.activeTradeId.value !== null)
                    "
                    :ticker="explorer.ticker.value"
                    :expiry="explorer.expiry.value"
                    :entry-opt-price="explorer.entryOptPrice.value"
                    :entry-ts-sec="explorer.entry.value.tsSec"
                    :opt-bars="explorer.optBars.value"
                    :visible-opt-bars="explorer.visibleOptBars.value"
                    :hover-price="explorer.hoverPrice.value"
                    :n-contracts="explorer.nContracts.value"
                    :capital="explorer.capital.value"
                    :timeframe="settings.timeframe"
                    :closable="settings.replay.enabled && explorer.activeTradeId.value !== null"
                    @close="explorer.closeReplayTrade"
                />
                <TradesTable
                    v-if="settings.replay.enabled || explorer.trades.value.length"
                    :trades="explorer.trades.value"
                    :selected-id="explorer.selectedTradeId.value"
                    @clear="explorer.clearTrades"
                    @select="explorer.selectTrade"
                />
                <div v-if="!settings.replay.enabled && !explorer.entry.value" class="placeholder">
                    click a candle to set entry
                </div>
            </aside>
            <WatchlistPanel
                v-if="watchlists.ui.value.columnOpen"
                :wl="watchlists"
                :current-symbol="settings.symbol"
                @select-symbol="setSymbol"
            />
        </main>

        <NewsModal
            :open="newsOpen"
            :symbol="settings.symbol"
            @close="newsOpen = false"
        />
    </div>
</template>

<style scoped>
.app { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
.main { flex: 1; display: flex; min-height: 0; padding: 12px; gap: 10px; }
.sidebar { width: 340px; flex-shrink: 0; display: flex; flex-direction: column; gap: 10px; }
.placeholder {
    flex: 1; background: var(--surface);
    border: 1px dashed var(--border); border-radius: var(--r);
    display: grid; place-items: center; color: var(--text-dimmer); padding: 28px 14px; text-align: center;
}

@media (max-width: 1023px) {
    .main {
        flex-direction: column;
        overflow-y: auto;
        padding: 8px;
        gap: 8px;
    }
    .sidebar {
        width: 100%;
        flex-shrink: 0;
        overflow: visible;
    }
    .placeholder {
        min-height: 80px;
        flex: none;
    }
}
</style>
