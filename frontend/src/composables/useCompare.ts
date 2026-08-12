import { ref, computed, watch, onScopeDispose } from 'vue';
import {
    fetchSeries, fetchIndex, fetchOptionSeries,
    type Bar, type McPoint, type MemberInfo, type SkippedEntry,
} from './useApi';
import { useOptionChain } from './useOptionChain';
import { optionsHistoryStart } from '../lib/optionExpiry';
import { isIntradayTf } from '../lib/timeframes';
import type { WatchlistTabState } from './useSettings';

const MEMBER_DEBOUNCE_MS = 500;

/**
 * One instance per watchlist tab.
 *
 * The sequence counters live INSIDE this factory, not at module scope. At module
 * scope a fetch in tab B would invalidate tab A's in-flight response, and since
 * the `finally` that clears `loading` sits behind the same check, tab A would
 * strand on a permanent spinner with no error — the exact trap useExplorer
 * documents.
 */
export function useCompare(
    settings: () => WatchlistTabState,
    members: () => string[],
    isActive: () => boolean,
) {
    let seriesSeq = 0;
    let indexSeq = 0;
    let seriesAbort: AbortController | null = null;
    let indexAbort: AbortController | null = null;
    let memberTimer: ReturnType<typeof setTimeout> | null = null;
    /** Set when a reload was skipped because the tab was hidden. */
    let dirtyIndex = false;
    let dirtySeries = false;

    const symbolBars = ref<Bar[]>([]);
    const symbolMc = ref<McPoint[]>([]);
    const indexBars = ref<Bar[]>([]);
    const indexMc = ref<McPoint[]>([]);
    const memberInfo = ref<MemberInfo[]>([]);
    const skipped = ref<SkippedEntry[]>([]);
    // Tracked per fetch kind, not as one sticky flag: switching from a truncated
    // symbol to a clean one must drop the caveat rather than latch it forever.
    const truncatedSymbol = ref(false);
    const truncatedIndex = ref(false);
    const truncated = computed(() => truncatedSymbol.value || truncatedIndex.value);
    const loadingSymbol = ref(false);
    const loadingIndex = ref(false);
    const errorSymbol = ref<string | null>(null);
    const errorIndex = ref<string | null>(null);
    /** Bumped on a fresh symbol load; CompareChart refits exactly once per bump. */
    const dataVersion = ref(0);

    // The same option-selection state the replay tab uses, so the two tabs cannot
    // drift apart. Its sequence guards are per-instance, inside its own factory,
    // for the reason documented above.
    const chain = useOptionChain({
        symbol: () => settings().symbol,
        prefer: () => (isIntradayTf(settings().tf) ? 'near' : 'far'),
        historyStart: optionsHistoryStart,
        // Hardcoding 'call'/'future' would reopen a tab saved as PUT showing CALL.
        initial: () => ({ ctype: settings().ctype, expiryMode: settings().expiryMode }),
        // No autoStrike: the watchlist tab has no replay flow to auto-fill for.
        fetchBars: (ticker, _entry, signal) =>
            fetchOptionSeries(ticker, settings().date, settings().tf, signal),
    });

    const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

    async function loadSymbol() {
        const s = settings();
        const seq = ++seriesSeq;
        // A seq guard discards the response but does not stop the work; without the
        // abort, clicking through six timeframes leaves six requests in flight.
        seriesAbort?.abort();
        seriesAbort = new AbortController();
        loadingSymbol.value = true;
        errorSymbol.value = null;
        try {
            const res = await fetchSeries(s.symbol, s.date, s.tf, seriesAbort.signal);
            if (seq !== seriesSeq) return;
            symbolBars.value = res.bars;
            symbolMc.value = res.mc;
            truncatedSymbol.value = res.truncated;
            dataVersion.value++;
        } catch (e) {
            if (seq !== seriesSeq || isAbort(e)) return;
            errorSymbol.value = e instanceof Error ? e.message : String(e);
            symbolBars.value = [];
            symbolMc.value = [];
            truncatedSymbol.value = false;
        } finally {
            if (seq === seriesSeq) loadingSymbol.value = false;
        }
    }

    async function loadIndex() {
        const s = settings();
        const syms = [...new Set(members())];
        const seq = ++indexSeq;
        indexAbort?.abort();
        if (syms.length === 0) {
            indexBars.value = [];
            indexMc.value = [];
            memberInfo.value = [];
            skipped.value = [];
            errorIndex.value = null;
            loadingIndex.value = false;
            return;
        }
        indexAbort = new AbortController();
        loadingIndex.value = true;
        errorIndex.value = null;
        try {
            const res = await fetchIndex(syms, s.date, s.tf, indexAbort.signal);
            if (seq !== indexSeq) return;
            indexBars.value = res.bars;
            indexMc.value = res.mc;
            memberInfo.value = res.members;
            skipped.value = res.skipped;
            truncatedIndex.value = res.truncated;
        } catch (e) {
            if (seq !== indexSeq || isAbort(e)) return;
            // Independent of the symbol pane on purpose: one failing does not blank the other.
            errorIndex.value = e instanceof Error ? e.message : String(e);
            indexBars.value = [];
            indexMc.value = [];
            truncatedIndex.value = false;
        } finally {
            if (seq === indexSeq) loadingIndex.value = false;
        }
    }

    async function loadAll() {
        await Promise.all([loadSymbol(), loadIndex()]);
    }

    // The chain is reset on the SAME watchers that reload the panes, ahead of the
    // isActive gate: hooking it to new ones would let the reset race the reload,
    // and deferring it past the gate would leave a hidden tab holding a contract
    // for the previous symbol until it is next shown.
    watch(() => settings().symbol, () => {
        chain.reset();
        if (!isActive()) { dirtySeries = true; return; }
        void loadSymbol();
    });

    // `date` and `tf` invalidate the pin as thoroughly as `symbol` does: entry.idx
    // indexes the old symbolBars, the index grid re-anchors, prefer() flips
    // near<->far, and the reachable date range moves with the timeframe.
    watch(() => [settings().date, settings().tf].join('|'), () => {
        chain.reset();
        if (!isActive()) { dirtySeries = dirtyIndex = true; return; }
        void loadAll();
    });

    /**
     * WatchlistPanel offers inline add/remove/delete on every visible group, so
     * without the isActive gate one keystroke in a shared group would fire a full
     * index refetch per open watchlist tab. Debounced so a burst of edits collapses.
     */
    watch(() => [...new Set(members())].join(','), () => {
        if (!isActive()) { dirtyIndex = true; return; }
        if (memberTimer) clearTimeout(memberTimer);
        memberTimer = setTimeout(() => { memberTimer = null; void loadIndex(); }, MEMBER_DEBOUNCE_MS);
    });

    watch(isActive, (active) => {
        if (!active) return;
        if (dirtySeries) { dirtySeries = false; void loadSymbol(); }
        if (dirtyIndex) { dirtyIndex = false; void loadIndex(); }
    });

    // A pending debounce would otherwise fire into a torn-down tab, and an
    // in-flight fetch would run to completion for a tab nobody can see.
    onScopeDispose(() => {
        if (memberTimer) clearTimeout(memberTimer);
        seriesAbort?.abort();
        indexAbort?.abort();
        chain.dispose();
    });

    return {
        symbolBars, symbolMc, indexBars, indexMc,
        members: memberInfo, skipped, truncated,
        loadingSymbol, loadingIndex, errorSymbol, errorIndex, dataVersion,
        loadSymbol, loadIndex, loadAll, chain,
    };
}
