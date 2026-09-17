import { ref, computed, watch, onScopeDispose } from 'vue';
import {
    fetchSeries, fetchIndex, fetchOptionSeries,
    type Bar, type McPoint, type MemberInfo, type SkippedEntry,
} from './useApi';
import { useOptionChain } from './useOptionChain';
import { usePositions } from './usePositions';
import { optionsHistoryStart } from '../lib/optionExpiry';
import { isIntradayTf } from '../lib/timeframes';
import { maxAvailableDate } from '../lib/time';
import { useLiveClock } from './useLiveClock';
import { useWatchlists } from './useWatchlists';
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
    /** Identifies this tab to the shared live clock. */
    tabId: string = 'watchlist',
    /**
     * Writes a new date back to tab state. Injected because this composable only
     * RECEIVES state through a getter, and the live re-pin has to write one.
     */
    repin: (date: string) => void = () => {},
) {
    // A singleton, so every watchlist tab values against the same holdings.
    const positions = usePositions();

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
    /** Portfolio mode: the holding whose listing date truncates the series. */
    const limitedBy = ref<string | null>(null);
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

    async function loadSymbol(silent = false) {
        const s = settings();
        const seq = ++seriesSeq;
        // A seq guard discards the response but does not stop the work; without the
        // abort, clicking through six timeframes leaves six requests in flight.
        seriesAbort?.abort();
        seriesAbort = new AbortController();
        // A SILENT load is the live tick: it must not light `loading` (the header
        // renders "Loading…" from it) and must not clear or set the error banner,
        // which is dismissible and would reappear on every cadence during an
        // upstream 502 burst. The tick surfaces failure on the Live toggle.
        if (!silent) {
            loadingSymbol.value = true;
            errorSymbol.value = null;
        }
        try {
            const res = await fetchSeries(s.symbol, s.date, s.tf, seriesAbort.signal);
            if (seq !== seriesSeq) return;
            symbolBars.value = res.bars;
            symbolMc.value = res.mc;
            truncatedSymbol.value = res.truncated;
            // A SILENT load never RAISES the banner, but a successful one must
            // clear it: leaving a stale "Failed to fetch" over a chart that has
            // since refreshed is its own lie.
            errorSymbol.value = null;
            // dataVersion is "a fresh symbol load" — CompareChart refits the
            // viewport off it. A live tick must not bump it, or a user scrolled
            // back past a sliding window is snapped to the right edge every
            // cadence.
            if (!silent) dataVersion.value++;
        } catch (e) {
            if (seq !== seriesSeq || isAbort(e)) return;
            // A silent failure keeps the last-good bars: blanking a chart that is
            // still correct is worse than showing data one cadence old.
            if (silent) throw e;
            errorSymbol.value = e instanceof Error ? e.message : String(e);
            symbolBars.value = [];
            symbolMc.value = [];
            truncatedSymbol.value = false;
        } finally {
            if (seq === seriesSeq && !silent) loadingSymbol.value = false;
        }
    }

    /** Every selected symbol the user actually holds, with its quantity. */
    const heldInView = computed(() => {
        const out = new Map<string, number>();
        for (const sym of new Set(members())) {
            const q = positions.qty(sym);
            if (q !== null && q > 0) out.set(sym, q);
        }
        return out;
    });

    async function loadIndex(silent = false) {
        const s = settings();
        const portfolio = s.aggregate === 'portfolio';
        // Held symbols are filtered HERE, not by the route, so an unheld name in a
        // 33-symbol group costs no upstream request. The count the top bar reports
        // comes from the same source, so the basis line cannot disagree with it.
        const syms = portfolio ? [...heldInView.value.keys()] : [...new Set(members())];
        const seq = ++indexSeq;
        indexAbort?.abort();
        if (syms.length === 0) {
            indexBars.value = [];
            indexMc.value = [];
            memberInfo.value = [];
            skipped.value = [];
            limitedBy.value = null;
            errorIndex.value = null;
            loadingIndex.value = false;
            return;
        }
        indexAbort = new AbortController();
        if (!silent) {
            loadingIndex.value = true;
            errorIndex.value = null;
        }
        try {
            const res = await fetchIndex(syms, s.date, s.tf, indexAbort.signal, {
                mode: s.aggregate,
                qty: heldInView.value,
            });
            if (seq !== indexSeq) return;
            indexBars.value = res.bars;
            indexMc.value = res.mc;
            memberInfo.value = res.members;
            skipped.value = res.skipped;
            truncatedIndex.value = res.truncated;
            limitedBy.value = res.limitedBy;
            errorIndex.value = null;
        } catch (e) {
            if (seq !== indexSeq || isAbort(e)) return;
            if (silent) throw e;   // keep the last-good index; the tick reports it
            // Independent of the symbol pane on purpose: one failing does not blank the other.
            errorIndex.value = e instanceof Error ? e.message : String(e);
            indexBars.value = [];
            indexMc.value = [];
            truncatedIndex.value = false;
            limitedBy.value = null;
        } finally {
            if (seq === indexSeq) loadingIndex.value = false;
        }
    }

    async function loadAll(silent = false) {
        // allSettled, not all: a silent tick where one side fails must still let
        // the other apply, and the caller inspects the results itself.
        const r = await Promise.allSettled([loadSymbol(silent), loadIndex(silent)]);
        const failed = r.find((x) => x.status === 'rejected');
        if (silent && failed) throw (failed as PromiseRejectedResult).reason;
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
     * Everything that changes what the aggregate pane is computed FROM: the
     * membership, the basis, and — in portfolio mode only — the quantities.
     *
     * One watcher rather than three, because two firing on the same change would
     * issue two requests and let the loser's response win the race. Quantities
     * are excluded from the key in index mode so editing a share count does not
     * refetch a basket that does not depend on it.
     *
     * WatchlistPanel offers inline add/remove/delete and inline qty editing on
     * every visible group, so without the isActive gate one keystroke in a shared
     * group would fire a full refetch per open watchlist tab. Debounced so a
     * burst of edits collapses into one.
     */
    const indexKey = () => {
        const syms = [...new Set(members())].sort();
        if (settings().aggregate !== 'portfolio') return `index|${syms.join(',')}`;
        return `portfolio|${syms.map((x) => `${x}:${positions.qty(x) ?? ''}`).join(',')}`;
    };
    let lastAggregate = settings().aggregate;
    watch(indexKey, () => {
        if (!isActive()) { dirtyIndex = true; return; }
        const aggregate = settings().aggregate;
        const basisChanged = aggregate !== lastAggregate;
        lastAggregate = aggregate;
        if (memberTimer) clearTimeout(memberTimer);
        // Flipping the basis is one deliberate click, not a keystroke burst —
        // debouncing it would leave the chart showing the other basis for half a
        // second after the button visibly changed state.
        if (basisChanged) { void loadIndex(); return; }
        memberTimer = setTimeout(() => { memberTimer = null; void loadIndex(); }, MEMBER_DEBOUNCE_MS);
    });

    watch(isActive, (active) => {
        if (!active) return;
        // Re-pin BEFORE replaying the dirty flags. Catch-up calls loadSymbol /
        // loadIndex directly and so bypasses the live tick entirely — without
        // this, a live tab left in the background overnight comes back and
        // refetches yesterday's session while its toggle still reads Live.
        if (settings().live) {
            const max = maxAvailableDate();
            if (settings().date !== max) {
                repin(max);            // fires the date watcher, which reloads both
                dirtySeries = dirtyIndex = false;
                return;
            }
        }
        if (dirtySeries) { dirtySeries = false; void loadSymbol(); }
        if (dirtyIndex) { dirtyIndex = false; void loadIndex(); }
    });

    // ---- live refresh --------------------------------------------------------
    const lastLiveAt = ref<number | null>(null);
    const liveError = ref<string | null>(null);
    let liveOff: (() => void) | null = null;
    let liveConsumerOff: (() => void) | null = null;

    async function liveTick() {
        // `loadingIndex` is FALSE while the member debounce is pending, so a tick
        // landing in that 500ms window would call loadIndex() and the debounce
        // would then fire it again — aborting the tick's own in-flight /index.
        if (memberTimer !== null || loadingSymbol.value || loadingIndex.value) return;

        const max = maxAvailableDate();
        if (settings().date !== max) { repin(max); return; }   // the date watcher reloads

        try {
            await loadAll(true);         // silent: no spinner, no dismissible banner
            liveError.value = null;
            lastLiveAt.value = Date.now();   // SUCCESS only
        } catch (e) {
            liveError.value = e instanceof Error ? e.message : 'refresh failed';
        }
    }

    watch(() => settings().live && isActive(), (on) => {
        if (on) {
            liveOff = useLiveClock().registerLiveTab(tabId, liveTick, () => settings().liveMs);
            liveConsumerOff = useWatchlists().registerLiveConsumer();
            void liveTick();
        } else {
            liveOff?.(); liveOff = null;
            liveConsumerOff?.(); liveConsumerOff = null;
            liveError.value = null;
        }
    }, { immediate: true });

    // A pending debounce would otherwise fire into a torn-down tab, and an
    // in-flight fetch would run to completion for a tab nobody can see.
    onScopeDispose(() => {
        if (memberTimer) clearTimeout(memberTimer);
        seriesAbort?.abort();
        indexAbort?.abort();
        chain.dispose();
        liveOff?.();
        liveConsumerOff?.();
    });

    return {
        symbolBars, symbolMc, indexBars, indexMc,
        members: memberInfo, skipped, truncated, limitedBy, heldInView,
        loadingSymbol, loadingIndex, errorSymbol, errorIndex, dataVersion,
        loadSymbol, loadIndex, loadAll, chain,
        lastLiveAt, liveError,
    };
}
