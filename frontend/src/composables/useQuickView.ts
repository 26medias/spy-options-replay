import { ref, shallowRef, computed, watch, onScopeDispose, type ComputedRef, type Ref } from 'vue';
import { useLiveClock } from './useLiveClock';
import { useWatchlists } from './useWatchlists';
import { maxAvailableDate } from '../lib/time';
import { fetchSeries, type Bar, type McPoint } from './useApi';
import type { QuickViewTabState } from './useSettings';

/** Matches `basket-route.ts:15` — the same upstream is on the other end. */
const CONCURRENCY = 6;
const MEMBER_DEBOUNCE_MS = 500;

export type PaneStatus = 'loading' | 'ok' | 'error';

export interface PaneData {
    symbol: string;
    status: PaneStatus;
    bars: Bar[];
    mc: McPoint[];
    truncated: boolean;
    error: string | null;
    /** Per-pane stamp. The top bar reports the OLDEST, not the newest. */
    fetchedAt: number | null;
}

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

/**
 * One instance per quick-view tab: one `/series` fetch per watchlist symbol,
 * one `PaneData` per symbol, in `getSymbols()` order.
 *
 * Built on the `useCompare` template — per-instance sequence guards inside this
 * factory (at module scope a fetch in tab B would invalidate tab A's in-flight
 * response and strand it on a spinner), an `AbortController` per pass because a
 * seq guard discards a response without stopping the work, and `isActive`
 * suspension with a dirty-flag catch-up.
 *
 * The one deliberate divergence from `useCompare`: **membership changes fetch
 * incrementally.** The index has to be rebuilt whole when one member moves; these
 * panes are independent, so refetching them all would blank twenty charts and
 * fire twenty requests at a flaky endpoint because someone typed one symbol into
 * a watchlist. Added symbols are fetched, removed symbols are dropped, and the
 * survivors keep their data and their object identity.
 */
export function useQuickView(
    getState: () => QuickViewTabState,
    getSymbols: () => string[],
    getActive: () => boolean,
    fetcher: typeof fetchSeries = fetchSeries,
    /** Identifies this tab to the shared live clock. */
    tabId: string = 'quickview',
    /**
     * Writes a new date back to tab state. Injected because this composable only
     * ever RECEIVES state through a getter — without it the live re-pin would
     * have to live in the component, splitting suspension logic across two
     * layers.
     */
    repin: (date: string) => void = () => {},
): {
    panes: ComputedRef<PaneData[]>;
    loading: Ref<boolean>;
    failedCount: ComputedRef<number>;
    oldestFetchAt: ComputedRef<number | null>;
    reload: (which: 'failed' | 'all') => Promise<void>;
    lastLiveAt: Ref<number | null>;
    liveError: Ref<string | null>;
} {
    /**
     * Shallow on purpose. Entries are never mutated in place — a changed pane is
     * a NEW object in a NEW map, and every untouched pane keeps its identity, so
     * the chart can diff per pane. Deep reactivity would proxy every bar of every
     * pane for nothing.
     */
    const entries = shallowRef(new Map<string, PaneData>());
    /**
     * Placeholders for symbols the debounced membership pass has not reached yet,
     * memoised so `panes` returns a stable identity for them too. Dropped the
     * moment a real entry lands.
     */
    const blanks = new Map<string, PaneData>();
    /** In-flight fetches, not passes: `loading` must stay true across a pool wave. */
    const inFlight = ref(0);

    let passSeq = 0;
    let abort: AbortController | null = null;
    let memberTimer: ReturnType<typeof setTimeout> | null = null;
    /** Set when a load was skipped because the tab was hidden. */
    let dirtyAll = false;
    let dirtyMembers = false;

    function blank(symbol: string): PaneData {
        let b = blanks.get(symbol);
        if (!b) {
            b = {
                symbol, status: 'loading', bars: [], mc: [],
                truncated: false, error: null, fetchedAt: null,
            };
            blanks.set(symbol, b);
        }
        return b;
    }

    function put(symbol: string, pane: PaneData) {
        blanks.delete(symbol);
        const next = new Map(entries.value);
        next.set(symbol, pane);
        entries.value = next;
    }

    const panes = computed<PaneData[]>(
        () => getSymbols().map((s) => entries.value.get(s) ?? blank(s)));

    const loading = computed(() => inFlight.value > 0);

    const failedCount = computed(() => panes.value.filter((p) => p.status === 'error').length);

    /**
     * The OLDEST stamp, not the newest. A pass is routinely one symbol — a single
     * `lastFetchAt` would read "just now" over nineteen hour-old panes, the lie
     * `useWatchlists` documents. With no auto-refresh this stamp is the only thing
     * telling the user how stale the candles under the ticking quotes are.
     */
    const oldestFetchAt = computed<number | null>(() => {
        let out: number | null = null;
        for (const p of panes.value) {
            if (p.fetchedAt === null) continue;
            if (out === null || p.fetchedAt < out) out = p.fetchedAt;
        }
        return out;
    });

    async function fetchOne(symbol: string, seq: number, signal: AbortSignal, silent = false) {
        const s = getState();
        // A silent pass never touches inFlight, and so never lights `loading`,
        // which the header renders. A live refresh must be invisible unless it
        // changes the chart.
        if (!silent) inFlight.value += 1;
        try {
            const res = await fetcher(symbol, s.date, s.tf, signal);
            if (seq !== passSeq) return;
            put(symbol, {
                symbol, status: 'ok', bars: res.bars, mc: res.mc,
                truncated: res.truncated, error: null, fetchedAt: Date.now(),
            });
        } catch (e) {
            if (seq !== passSeq || isAbort(e)) return;
            // One symbol failing is the expected case, not a tab failure: the
            // reference endpoint 502s in bursts. Every other pane keeps its data.
            // A silent tick must not blank a pane that is still correct: keep
            // the last-good bars and let the tab surface the failure on its
            // toggle instead.
            const prev = entries.value.get(symbol);
            put(symbol, silent && prev
                ? { ...prev, status: 'error', error: e instanceof Error ? e.message : String(e) }
                : {
                    symbol, status: 'error', bars: [], mc: [], truncated: false,
                    error: e instanceof Error ? e.message : String(e), fetchedAt: null,
                });
        } finally {
            if (!silent) inFlight.value -= 1;
        }
    }

    /**
     * Fetch `targets`, plus any pane still in flight from the superseded pass —
     * aborting one without re-queueing it would leave it spinning forever.
     * Six at a time, and the workers re-check the generation between items so a
     * new pass discards the queued-but-unstarted remainder of the old one.
     */
    async function runPass(targets: string[], opts: { silent?: boolean } = {}) {
        const seq = ++passSeq;
        abort?.abort();
        abort = null;

        const live = new Set(getSymbols());
        const queue = [...new Set(targets.filter((s) => live.has(s)))];
        for (const p of panes.value) {
            if (p.status === 'loading' && !queue.includes(p.symbol)) queue.push(p.symbol);
        }
        if (queue.length === 0) return;

        const ctl = new AbortController();
        abort = ctl;
        // Bars and mc keep their identity through the loading flip, so a pane the
        // chart already drew is not re-`setData`n just because it is refreshing.
        // A SILENT pass leaves every pane's status alone. Flipping them to
        // 'loading' would repaint the whole grid's status chrome on every
        // cadence, and the header's loading text with it.
        if (!opts.silent) {
            for (const sym of queue) {
                const prev = entries.value.get(sym);
                if (prev) put(sym, { ...prev, status: 'loading', error: null });
            }
        }

        const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
            while (queue.length > 0) {
                if (seq !== passSeq) return;
                await fetchOne(queue.shift()!, seq, ctl.signal, opts.silent === true);
            }
        });
        await Promise.all(workers);
    }

    // ---- live refresh --------------------------------------------------------
    /** Epoch ms of the last SUCCESSFUL tick; null until one lands. */
    const lastLiveAt = ref<number | null>(null);
    /** Reason the last tick failed, or null. Drives the button's warn state. */
    const liveError = ref<string | null>(null);
    let liveOff: (() => void) | null = null;
    let liveConsumerOff: (() => void) | null = null;

    /**
     * One live pass. Silent by design: it does NOT go through the loading ref the
     * header renders, so a background refresh cannot strobe "Loading…" every
     * cadence on a tab the user is watching. A failure keeps the last-good panes
     * and surfaces on the toggle instead of the error banner.
     */
    async function liveTick() {
        if (memberTimer !== null) return;   // a member edit is mid-debounce
        if (loading.value) return;          // a foreground load owns the panes

        // A live tab follows the session. The date is re-pinned HERE as well as on
        // hydrate, because an app left open across a rollover never re-hydrates.
        const max = maxAvailableDate();
        if (getState().date !== max) { repin(max); return; }   // the date watcher refetches

        try {
            await runPass(getSymbols(), { silent: true });
            const bad = panes.value.find((p) => p.status === 'error');
            if (bad) { liveError.value = bad.error ?? 'refresh failed'; return; }
            liveError.value = null;
            // Stamped on SUCCESS only: "2s ago" over frozen panes is exactly the
            // lie this readout exists to prevent.
            lastLiveAt.value = Date.now();
        } catch (e) {
            liveError.value = e instanceof Error ? e.message : 'refresh failed';
        }
    }

    watch(() => getState().live && getActive(), (on) => {
        if (on) {
            const clock = useLiveClock();
            liveOff = clock.registerLiveTab(tabId, liveTick, () => getState().liveMs);
            liveConsumerOff = useWatchlists().registerLiveConsumer();
            void liveTick();   // immediate feedback; the click must do something
        } else {
            liveOff?.(); liveOff = null;
            liveConsumerOff?.(); liveConsumerOff = null;
            liveError.value = null;
        }
    }, { immediate: true });

    /** Refetch every error pane (`failed`) or every symbol (`all`). */
    async function reload(which: 'failed' | 'all') {
        const targets = which === 'all'
            ? getSymbols()
            : panes.value.filter((p) => p.status === 'error').map((p) => p.symbol);
        await runPass(targets);
    }

    /**
     * `date` and `tf` ONLY. `getState()` also carries `markerTs`, patched on every
     * click, and `chartRange`, patched on every pan — watching the state object
     * would refetch all N symbols every time the user clicked a candle.
     */
    watch(() => [getState().date, getState().tf].join('|'), () => {
        if (!getActive()) { dirtyAll = true; return; }
        void runPass(getSymbols());
    });

    /**
     * Membership. Removals apply immediately (dropping a pane costs nothing);
     * only the fetch of the added symbols is debounced, because WatchlistPanel
     * edits symbols inline and a burst of keystrokes must collapse into one pass.
     */
    watch(() => getSymbols().join(','), () => {
        const live = new Set(getSymbols());
        if ([...entries.value.keys()].some((s) => !live.has(s))) {
            const next = new Map(entries.value);
            for (const s of next.keys()) if (!live.has(s)) next.delete(s);
            entries.value = next;
        }
        const added = [...live].filter((s) => !entries.value.has(s));
        if (added.length === 0) return;
        if (!getActive()) { dirtyMembers = true; return; }
        if (memberTimer) clearTimeout(memberTimer);
        memberTimer = setTimeout(() => {
            memberTimer = null;
            void runPass([...new Set(getSymbols())].filter((s) => !entries.value.has(s)));
        }, MEMBER_DEBOUNCE_MS);
    });

    watch(getActive, (active) => {
        if (!active) return;
        if (dirtyAll) {
            dirtyAll = dirtyMembers = false;
            void runPass(getSymbols());
        } else if (dirtyMembers) {
            dirtyMembers = false;
            void runPass(getSymbols().filter((s) => !entries.value.has(s)));
        }
    });

    // The initial load is NOT debounced — the membership debounce exists for
    // keystroke bursts, and paying 500ms of blank panes on every tab activation
    // would be the cost of avoiding a burst that cannot happen at mount.
    if (getActive()) void runPass(getSymbols());
    else dirtyAll = true;

    // `true` = fail silently: this composable is also constructed outside an
    // effect scope in tests.
    onScopeDispose(() => {
        if (memberTimer) clearTimeout(memberTimer);
        passSeq++;
        abort?.abort();
        // A global registry is a leak surface a closed tab can survive in.
        liveOff?.();
        liveConsumerOff?.();
    }, true);

    return { panes, loading, failedCount, oldestFetchAt, reload, lastLiveAt, liveError };
}
