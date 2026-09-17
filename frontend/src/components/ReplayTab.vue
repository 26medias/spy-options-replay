<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import TopBar from './TopBar.vue';
import ChartStack from './ChartStack.vue';
import EntryPanel from './EntryPanel.vue';
import StatsPanel from './StatsPanel.vue';
import TradesTable from './TradesTable.vue';
import WatchlistPanel from './WatchlistPanel.vue';
import NewsModal from './NewsModal.vue';
import { useExplorer } from '../composables/useExplorer';
import { useWatchlists } from '../composables/useWatchlists';
import { useLiveClock } from '../composables/useLiveClock';
import { maxAvailableDate } from '../lib/time';
import { useTabs, type Tab } from '../composables/useTabs';
import type { ReplayTabState } from '../composables/useSettings';
import type { Timeframe, ContractType } from '../composables/useSettings';
import { optionsHistoryStart, type ExpiryMode } from '../lib/optionExpiry';
import { etFormat } from '../lib/time';

const props = defineProps<{ tab: Tab; isActive: boolean }>();

const tabs = useTabs();
const watchlists = useWatchlists();
const settings = computed(() => props.tab.state as ReplayTabState);
const explorer = useExplorer(() => settings.value, () => props.isActive);

// ---- live refresh ----------------------------------------------------------
const lastLiveAt = ref<number | null>(null);
const liveError = ref<string | null>(null);
let liveOff: (() => void) | null = null;
let liveConsumerOff: (() => void) | null = null;

async function liveTick() {
    if (explorer.loading.value) return;             // a foreground load owns the chart
    if (settings.value.replay.enabled) return;      // belt and braces; the UI forbids it
    const max = maxAvailableDate();
    // A live tab follows the session. Re-pinned here as well as on hydrate,
    // because an app left open across a rollover never re-hydrates.
    if (settings.value.date !== max) { patch({ date: max }); void explorer.loadUnderlying(); return; }
    try {
        await explorer.loadUnderlying(true);        // silent: no spinner, no banner
        liveError.value = null;
        lastLiveAt.value = Date.now();              // SUCCESS only
    } catch (e) {
        liveError.value = e instanceof Error ? e.message : 'refresh failed';
    }
}

watch(() => settings.value.live && props.isActive, (on) => {
    if (on) {
        liveOff = useLiveClock().registerLiveTab(props.tab.id, liveTick, () => settings.value.liveMs);
        liveConsumerOff = useWatchlists().registerLiveConsumer();
        void liveTick();
    } else {
        liveOff?.(); liveOff = null;
        liveConsumerOff?.(); liveConsumerOff = null;
        liveError.value = null;
    }
}, { immediate: true });

onBeforeUnmount(() => { liveOff?.(); liveConsumerOff?.(); });
const newsOpen = ref(false);

// The wall the chain gates on, for the panel's notice. Read once per mount: it
// only moves at midnight, and the chain re-reads it on every gate check anyway.
const historyStart = optionsHistoryStart();

// EntryPanel takes a preformatted label because the Watchlist tab's timeframe is
// a CompareTf; the entry pin wins over the replay cursor, as the price does.
const entryTimeLabel = computed(() => {
    const tsSec = explorer.entry.value?.tsSec
        ?? (explorer.currentReplayBar.value ? Math.floor(explorer.currentReplayBar.value.t / 1000) : null);
    return tsSec === null ? '—' : etFormat(tsSec, settings.value.timeframe);
});
const entryDate = computed(() =>
    explorer.entry.value ? etFormat(explorer.entry.value.tsSec, 'daily') : '');

function patch(partial: Partial<ReplayTabState>) {
    tabs.patchState(props.tab.id, partial);
}

// Lazy first load: a restored tab fetches on first activation, not at boot.
// Six tabs loading eagerly would be six concurrent bursts (marketcycle alone is
// three upstream calls each) through one single-threaded sidecar.
let loadedOnce = false;
watch(() => props.isActive, (active) => {
    if (active && !loadedOnce) {
        loadedOnce = true;
        void explorer.loadUnderlying();
    }
}, { immediate: true });

function setDate(v: string) { if (v) { patch({ date: v }); void explorer.loadUnderlying(); } }
function setSymbol(v: string) { if (v) { patch({ symbol: v }); void explorer.loadUnderlying(); } }
function setTimeframe(v: Timeframe) {
    explorer.underlyingBars.value = [];
    explorer.clearEntry();
    explorer.mc.value = null;
    patch({
        timeframe: v,
        // Replay is minute-only: switching to daily must clear it.
        replay: v === 'daily'
            ? { ...settings.value.replay, enabled: false }
            : settings.value.replay,
    });
    void explorer.loadUnderlying();
}
function setReplayEnabled(v: boolean) { patch({ replay: { ...settings.value.replay, enabled: v } }); }
function setReplaySpeed(v: number) { patch({ replay: { ...settings.value.replay, speedSec: v } }); }
function onSetType(t: ContractType) { void explorer.setType(t); patch({ ctype: t }); }
// Persisted AFTER resolution, not before: setExpiryMode refuses a 0DTE press when
// the entry date has no such contract, and patching the request would store a mode
// the chain never adopted.
async function onSetExpiryMode(m: ExpiryMode) {
    await explorer.setExpiryMode(m);
    patch({ expiryMode: explorer.expiryMode.value });
}
function onBeginReplayTrade(t: ContractType) { explorer.beginReplayTrade(t); patch({ ctype: t }); }

// The remaining four handlers today's TopBar template binds (App.vue:130-135).
function setShowPrice(v: boolean)  { patch({ showPrice: v }); }
function setShowVolume(v: boolean) { patch({ showVolume: v }); }
function setShowMc(v: boolean)     { patch({ showMc: v }); }
function toggleReplayPlay()        { explorer.playing.value = !explorer.playing.value; }

// `settings` is exposed as a GETTER, not the computed itself: defineExpose runs
// its payload through proxyRefs, so a top-level ref is unwrapped on the parent
// side and `inst.settings.value` would be undefined. `explorer` is unaffected —
// it is a plain object whose nested refs survive, which is what makes this trap
// easy to miss.
defineExpose({ explorer, getSettings: () => settings.value });
</script>

<template>
    <div class="replay-tab">
        <TopBar
            :settings="settings"
            :loading="explorer.loading.value"
            :error-msg="explorer.errorMsg.value"
            :playing="explorer.playing.value"
            :at-replay-end="explorer.atReplayEnd.value"
            :can-play="explorer.underlyingBars.value.length > 0"
            :watchlist-open="settings.watchlistOpen"
            :market-open="watchlists.marketOpen.value"
            :live-error="liveError"
            @update:live="(v) => patch({ live: v, ...(v ? { date: maxAvailableDate() } : {}) })"
            @update:live-ms="(v) => patch({ liveMs: v })"
            @update:watchlist-open="(v) => patch({ watchlistOpen: v })"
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
                :symbol="settings.symbol"
                :underlying-bars="explorer.visibleUnderlyingBars.value"
                :entry="explorer.entry.value"
                :selected-trade="explorer.selectedTrade.value"
                :strike="explorer.strike.value"
                :opt-bars="explorer.visibleOptBars.value"
                :opt-ticker="explorer.ticker.value"
                :entry-opt-price="explorer.entryOptPrice.value"
                :mc="explorer.visibleMc.value"
                :timeframe="settings.timeframe"
                :show-price="settings.showPrice"
                :show-volume="settings.showVolume"
                :show-mc="settings.showMc"
                :can-select-entry="!settings.replay.enabled"
                :data-version="explorer.dataVersion.value"
                :is-active="isActive"
                @select-entry="explorer.selectEntry"
                @hover-price="explorer.setHoverPrice"
                    :saved-range="settings.chartRange ?? null"
                    @update:range="(r) => patch({ chartRange: r })"
                />
            <aside class="sidebar">
                <EntryPanel
                    v-if="settings.replay.enabled || explorer.entry.value"
                    :symbol="settings.symbol"
                    :entry="explorer.entry.value"
                    :ctype="explorer.ctype.value"
                    :expiry-mode="explorer.expiryMode.value"
                    :expirations="explorer.expirations.value"
                    :expiry="explorer.expiry.value"
                    :strikes="explorer.strikes.value"
                    :strike="explorer.strike.value"
                    :entry-opt-price="explorer.entryOptPrice.value"
                    :time-label="entryTimeLabel"
                    :replay-mode="settings.replay.enabled"
                    :position-open="explorer.activeTradeId.value !== null"
                    :current-price="explorer.currentReplayBar.value?.c ?? null"
                    :before-history-start="explorer.beforeHistoryStart.value"
                    :history-start="historyStart"
                    :expirations-truncated="explorer.expirationsTruncated.value"
                    :strikes-truncated="explorer.strikesTruncated.value"
                    :bars-truncated="explorer.barsTruncated.value"
                    :loading-chain="explorer.loadingChain.value"
                    :chain-error="explorer.chainError.value"
                    @begin-trade="onBeginReplayTrade"
                    @set-type="onSetType"
                    @set-expiry-mode="onSetExpiryMode"
                    @retry="explorer.retry"
                    @select-expiry="explorer.selectExpiry"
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
                    :entry-date="entryDate"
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
                v-if="settings.watchlistOpen"
                :wl="watchlists"
                :current-symbol="settings.symbol"
                :is-active="isActive"
                :selected-ids="settings.watchlistSelectedIds"
                @select-symbol="setSymbol"
                @update:selected-ids="(ids) => patch({ watchlistSelectedIds: ids })"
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
/* App.vue's .app is a column flexbox at height:100%, and .main relies on
   flex:1 — without these the chart pane collapses to zero height. */
.replay-tab { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.main { flex: 1; display: flex; min-height: 0; padding: 12px; gap: 10px; }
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
