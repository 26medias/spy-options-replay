<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import QuickViewTopBar from './QuickViewTopBar.vue';
import QuickViewChart from './QuickViewChart.vue';
import WatchlistPanel from './WatchlistPanel.vue';
import { useQuickView } from '../composables/useQuickView';
import { useWatchlists } from '../composables/useWatchlists';
import { useTabs, type Tab } from '../composables/useTabs';
import type { QuickViewTabState } from '../composables/useSettings';
import { paneOrder } from '../lib/paneOrder';
import { maxAvailableDate } from '../lib/time';

const props = defineProps<{ tab: Tab; isActive: boolean }>();

const tabs = useTabs();
const watchlists = useWatchlists();
const settings = computed(() => props.tab.state as QuickViewTabState);

/**
 * One pane per symbol: groups in selection order, symbols in group order,
 * duplicates collapsed to their first occurrence.
 *
 * Deliberately ignores `wl.ui.collapsed` — collapsing a group in the panel folds
 * a list away for reading; it must not silently delete that group's panes.
 */
const memberSymbols = computed(() =>
    paneOrder(watchlists.listsFor(settings.value.watchlistSelectedIds)));

/** Measured by the chart. The density readout has no other source — deriving it
 *  from window.innerHeight is wrong the moment the header wraps. */
const paneHeight = ref<number | null>(null);

// Lazy first load: the composable itself defers when `getActive()` is false at
// construction and catches up on activation, so a restored tab fetches on first
// activation rather than at boot.
const qv = useQuickView(
    () => settings.value,
    () => memberSymbols.value,
    () => props.isActive,
    undefined,
    props.tab.id,
    // The live re-pin needs to WRITE the date, and the composable only ever
    // receives state through a getter. Injecting the writer keeps the decision
    // inside the composable rather than splitting suspension across two layers.
    (date) => patch({ date }),
);

function patch(partial: Partial<QuickViewTabState>) {
    tabs.patchState(props.tab.id, partial);
}

/**
 * Drop a marker the new window cannot show.
 *
 * Neither of the other two pieces can own this: the chart holds no state, and the
 * composable has no marker. The chart clamps an off-screen line away by itself,
 * so without this the line would vanish while the chip still read `14:32 ET ×`
 * over nothing. Waits for the fetch to settle — mid-load every pane is empty, and
 * clearing then would drop a marker that is about to be in range again.
 */
watch(() => [settings.value.date, settings.value.tf, qv.loading.value].join('|'), () => {
    if (qv.loading.value) return;
    const ts = settings.value.markerTs;
    if (ts === null || ts === undefined) return;
    let from: number | null = null;
    let to:   number | null = null;
    for (const p of qv.panes.value) {
        if (p.status !== 'ok' || p.bars.length === 0) continue;
        // Bars are MILLISECONDS from /series; the marker is seconds.
        const a = Math.floor(p.bars[0].t / 1000);
        const b = Math.floor(p.bars[p.bars.length - 1].t / 1000);
        if (from === null || a < from) from = a;
        if (to === null || b > to) to = b;
    }
    // Every pane failed or empty: keep the marker rather than throwing it away on
    // an outage the user is about to retry.
    if (from === null || to === null) return;
    if (ts < from || ts > to) patch({ markerTs: null });
});

/** App.vue's guard, copied: WatchlistPanel's qty editor binds `@keydown.esc`
 *  WITHOUT stopping propagation, so a bubble-phase listener would otherwise
 *  cancel the edit and clear the marker in one press. */
function isEditableTarget(el: Element | null): boolean {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return (el as HTMLElement).isContentEditable;
}

function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    if (isEditableTarget(document.activeElement)) return;
    const ts = settings.value.markerTs;
    if (ts === null || ts === undefined) return;
    e.preventDefault();
    patch({ markerTs: null });
}

// Bound on ACTIVATION and unbound on deactivation, the pattern WatchlistPanel
// uses for registerConsumer. Under v-show every quick view tab stays mounted, so
// a permanent window listener would clear the marker in every open one at once.
let keysBound = false;
watch(() => props.isActive, (active) => {
    if (active && !keysBound) {
        window.addEventListener('keydown', onKeyDown);
        keysBound = true;
    } else if (!active && keysBound) {
        window.removeEventListener('keydown', onKeyDown);
        keysBound = false;
    }
}, { immediate: true });
onBeforeUnmount(() => {
    if (keysBound) window.removeEventListener('keydown', onKeyDown);
    keysBound = false;
});
</script>

<template>
    <div class="quickview-tab">
        <QuickViewTopBar
            :date="settings.date"
            :tf="settings.tf"
            :mode="settings.mode"
            :symbol-count="memberSymbols.length"
            :pane-height="paneHeight"
            :failed-count="qv.failedCount.value"
            :oldest-fetch-at="qv.oldestFetchAt.value"
            :marker-ts="settings.markerTs ?? null"
            :is-active="isActive"
            :watchlist-open="settings.watchlistOpen"
            :live="settings.live"
            :live-ms="settings.liveMs"
            :market-open="watchlists.marketOpen.value"
            :live-error="qv.liveError.value"
            :last-live-at="qv.lastLiveAt.value"
            @update:date="(v) => v && patch({ date: v })"
            @update:tf="(v) => patch({ tf: v })"
            @update:mode="(v) => patch({ mode: v })"
            @update:watchlist-open="(v) => patch({ watchlistOpen: v })"
            @update:live="(v) => patch({ live: v, ...(v ? { date: maxAvailableDate() } : {}) })"
            @update:live-ms="(v) => patch({ liveMs: v })"
            @clear-marker="patch({ markerTs: null })"
            @reload="(which) => void qv.reload(which)"
        />

        <main class="main">
            <div class="chart-col">
                <QuickViewChart
                    v-if="memberSymbols.length"
                    :panes="qv.panes.value"
                    :mode="settings.mode"
                    :tf="settings.tf"
                    :range="settings.chartRange"
                    :marker-ts="settings.markerTs ?? null"
                    :is-active="isActive"
                    @update:range="(r) => patch({ chartRange: r })"
                    @update:marker-ts="(t) => patch({ markerTs: t })"
                    @pane-height="(h) => (paneHeight = h)"
                />
                <!-- Says why the CHART is empty. The panel keeps its own empty
                     text, which says how to use the dropdown — the two are not
                     duplicates, and suppressing the panel's would need a second
                     prop on a component this tab only borrows. -->
                <div v-else class="note">select a watchlist group in the panel to the right</div>
            </div>

            <!-- `selectable: false` — this tab has no single current symbol, so a
                 row click has nothing to do. `current-symbol` is required and '' is
                 the honest value: it matches no row, so nothing is highlighted. -->
            <WatchlistPanel
                v-if="settings.watchlistOpen"
                :wl="watchlists"
                :current-symbol="''"
                :is-active="isActive"
                :selectable="false"
                :selected-ids="settings.watchlistSelectedIds"
                @update:selected-ids="(ids) => patch({ watchlistSelectedIds: ids })"
            />
        </main>
    </div>
</template>

<style scoped>
/* App.vue's .app is a column flexbox at height:100%, and .main relies on flex:1 —
   without these the chart pane collapses to zero height. */
.quickview-tab { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.main { flex: 1; display: flex; min-height: 0; padding: 12px; gap: 10px; }
.chart-col { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.note {
    background: var(--surface); border: 1px dashed var(--border); border-radius: var(--r);
    color: var(--text-dimmer); font-size: 12px; padding: 8px 12px; text-align: center;
}

/* No `@media (max-width: 1023px)` rule here, unlike WatchlistTab: that rule turns
   .main into a scrolling column and pins the chart at 45vh, which would break the
   no-scroll rule this tab is built on the moment the window narrows. The panes
   simply get shorter instead. */
</style>
