import { computed, ref, watch, onScopeDispose } from 'vue';
import {
    fetchUnderlying,
    fetchOption,
    fetchMarketcycle,
    type Bar,
    type McResponse,
} from './useApi';
import { clipBarsToCursor, clipMcToCursor, tickReducer } from '../lib/replay';
import { etFormat, etTimestamp, oneYearAgo, maxAvailableDate } from '../lib/time';
import { optionsHistoryStart } from '../lib/optionExpiry';
import { useOptionChain } from './useOptionChain';
import type { Settings } from './useSettings';

// `EntryPoint` is owned by useOptionChain — leaving it here would make the two
// modules import each other. Re-exported so EntryPanel.vue and ChartStack.vue
// keep resolving it from this module unchanged.
export type { EntryPoint } from './useOptionChain';

export interface TradeRecord {
    id: string;
    status: 'open' | 'closed';
    date: string;
    type: 'call' | 'put';
    strike: number;
    ticker: string;
    expiry: string;
    entryTsSec: number;
    entryPrice: number;
    entryOptPrice: number;
    nContracts: number;
    capital: number;
    exitTsSec: number | null;
    exitPrice: number | null;
    exitOptPrice: number | null;
    pnl: number | null;
    pnlPct: number | null;
}

export function useExplorer(settings: () => Settings, isActive: () => boolean) {
    // Per-instance, NOT module-level: with N live tabs a shared counter means a
    // fetch in tab B invalidates tab A's in-flight response — and because the
    // `finally` that clears `loading` is guarded by the same check, tab A is
    // left with a permanent spinner, no error and no recovery path.
    let underlyingSeq = 0;
    // NOT a stale-request guard: a monotonic id suffix for trade records. It is
    // per-instance only because trade ids need per-tab uniqueness.
    let tradeSeq = 0;

    // Underlying chart state
    const underlyingBars = ref<Bar[]>([]);
    const mc = ref<McResponse | null>(null);

    // Hover-driven state for live P&L
    const hoverPrice = ref<number | null>(null);

    // Every option-contract ref and action lives in the chain, shared with the
    // Watchlist tab so the two cannot drift apart.
    const chain = useOptionChain({
        symbol: () => settings().symbol,
        prefer: () => (settings().timeframe === 'daily' ? 'far' : 'near'),
        // The replay tab is NOT exempt: TopBar's date input has :max but no :min
        // and navigate(-1) is unbounded, so minute mode reaches arbitrarily far
        // back while /underlying serves five years.
        historyStart: optionsHistoryStart,
        // Hardcoding 'call' would reopen a tab saved as PUT showing CALL.
        initial: () => ({ ctype: settings().ctype, expiryMode: settings().expiryMode }),
        // Only fires in replay mode: outside it, spec §5 forbids substituting a
        // strike the user did not pick.
        autoStrike: (type, near, ks) =>
            settings().replay.enabled ? defaultReplayStrike(type, near, ks) : null,
        fetchBars: async (ticker, entryPoint, signal) => {
            const res = await fetchOption(
                ticker, etFormat(entryPoint.tsSec, 'daily'), settings().timeframe, signal);
            return { bars: res.bars, expiry: res.expiry, truncated: false };
        },
    });

    // Replay trading session state. Trade history is intentionally not reset
    // by date changes so the table remains a session log.
    const trades = ref<TradeRecord[]>([]);
    const activeTradeId = ref<string | null>(null);
    const selectedTradeId = ref<string | null>(null);

    // UI state
    const loading = ref(false);
    const errorMsg = ref<string | null>(null);

    // TopBar renders the banner from errorMsg and clears it by assigning null, so
    // errorMsg must stay a writable ref — mirroring is what keeps ReplayTab.vue's
    // existing @clear-error binding working untouched. Without this bridge a
    // failing /expirations or /strikes produces no banner and no panel message,
    // and EntryPanel sits on "loading strikes…" forever.
    // `if (v)` alone would drop every CLEAR, latching the banner over a recovered
    // chain. Only un-set what this mirror itself wrote, so a clear here cannot
    // wipe loadUnderlying's own "No data for SPY on this date."
    let mirrored: string | null = null;
    watch(chain.chainError, (v) => {
        if (v) { mirrored = v; errorMsg.value = v; }
        else if (errorMsg.value === mirrored) { mirrored = null; errorMsg.value = null; }
    });

    // resetEntryDownstream() ended with `hoverPrice.value = null`, and loadOption()
    // nulled it on every successful load. Both are gone, so without this a stale
    // hovered price carries onto the NEXT contract: StatsPanel reads
    // `hoverPrice ?? lastClose`, labels it "Value at hover" with the cursor nowhere
    // near the chart, and every number in the panel is wrong until the user moves
    // the mouse over the pane.
    watch(chain.ticker, () => { hoverPrice.value = null; });

    /** chain.reset() plus the state that stayed behind in useExplorer. */
    function resetChain() {
        chain.reset();
        hoverPrice.value = null;
    }

    /**
     * Bumped each time `loadUnderlying` finishes a fresh fetch. ChartStack watches
     * this to refit the time axis only on real data loads — replay ticks
     * grow `underlyingBars` without bumping it, so the user's pan/zoom is preserved.
     */
    const dataVersion = ref(0);

    // Replay state (session-only — NOT persisted)
    const playing  = ref(false);
    const cursorTs = ref<number | null>(null); // unix ms

    /** Effective cursor: null when replay is off (so visible* are identity). */
    const effectiveCursor = computed<number | null>(() =>
        settings().replay.enabled ? cursorTs.value : null,
    );

    const visibleUnderlyingBars = computed<Bar[]>(() =>
        clipBarsToCursor(underlyingBars.value, effectiveCursor.value),
    );
    const visibleOptBars = computed<Bar[]>(() =>
        clipBarsToCursor(chain.optBars.value, effectiveCursor.value),
    );
    const visibleMc = computed<McResponse | null>(() =>
        clipMcToCursor(mc.value, effectiveCursor.value) as McResponse | null,
    );
    const currentReplayBar = computed<Bar | null>(() => {
        if (!settings().replay.enabled) return null;
        const bars = visibleUnderlyingBars.value;
        return bars.length ? bars[bars.length - 1] : null;
    });
    const selectedTrade = computed<TradeRecord | null>(() =>
        trades.value.find((trade) => trade.id === selectedTradeId.value) ?? null,
    );

    /**
     * The cursor value just before 9:30 ET on the trading day inferred
     * from the first underlying bar. Null if `bars` is empty.
     */
    function preMarketSentinel(bars: Bar[]): number | null {
        if (!bars.length) return null;
        const day = etFormat(Math.floor(bars[0].t / 1000), 'daily');
        // etTimestamp returns Unix seconds; -1 ms gives a strictly-before sentinel.
        return etTimestamp(day, 9, 30) * 1000 - 1;
    }

    /** Has the cursor reached the last available bar? */
    const atReplayEnd = computed<boolean>(() => {
        if (!settings().replay.enabled || cursorTs.value === null) return false;
        if (!underlyingBars.value.length) return false;
        return cursorTs.value >= underlyingBars.value[underlyingBars.value.length - 1].t;
    });

    let timer: ReturnType<typeof setTimeout> | null = null;

    function clearTimer() {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    }

    function tick() {
        if (!playing.value || !settings().replay.enabled) {
            clearTimer();
            return;
        }
        const next = tickReducer(
            { cursorTs: cursorTs.value, playing: playing.value },
            underlyingBars.value,
        );
        cursorTs.value = next.cursorTs;
        playing.value  = next.playing;
        if (next.playing) scheduleTick();
        else clearTimer();
    }

    function scheduleTick() {
        clearTimer();
        // A hidden tab is never unmounted under v-show, so onScopeDispose never
        // fires and the cursor would keep advancing invisibly.
        if (!isActive()) return;
        timer = setTimeout(tick, settings().replay.speedSec * 1000);
    }

    /** Rewind cursor to the pre-9:30 sentinel and pause. */
    function restart() {
        cursorTs.value = preMarketSentinel(underlyingBars.value);
        playing.value  = false;
        clearTimer();
    }

    // Watcher: replay.enabled flips
    watch(
        () => settings().replay.enabled,
        (en) => {
            if (en) {
                cursorTs.value = preMarketSentinel(underlyingBars.value);
                playing.value  = false;
                activeTradeId.value = null;
                resetChain();
            } else {
                cursorTs.value = null;
                playing.value  = false;
                activeTradeId.value = null;
                resetChain();
                clearTimer();
            }
        },
        { immediate: true },
    );

    // Watcher: underlyingBars changes (new day loaded). If replay is on, re-clamp
    // the cursor so we always start the new day at pre-9:30.
    watch(underlyingBars, () => {
        if (settings().replay.enabled) {
            cursorTs.value = preMarketSentinel(underlyingBars.value);
            playing.value  = false;
            clearTimer();
        }
    });

    // Watcher: playing flips → start/stop the timer.
    watch(playing, (p) => {
        if (p) scheduleTick();
        else clearTimer();
    });

    // Suspension is tracked separately from `playing`: watch(playing) and
    // confirmReplayTrade treat `playing` as user-visible state, so pausing by
    // setting it false would lose "was playing" across a tab switch.
    watch(isActive, (active) => {
        if (active && playing.value) scheduleTick();
        else if (!active) clearTimer();
    });

    // Cleanup on scope disposal (component unmount).
    onScopeDispose(clearTimer);
    onScopeDispose(chain.dispose);

    function defaultReplayStrike(type: 'call' | 'put', near: number, ks: number[]) {
        if (type === 'call') {
            const above = ks.filter((k) => k > near).sort((a, b) => a - b);
            return above[0] ?? [...ks].sort((a, b) => b - a)[0] ?? null;
        }
        const below = ks.filter((k) => k < near).sort((a, b) => b - a);
        return below[0] ?? [...ks].sort((a, b) => a - b)[0] ?? null;
    }

    /**
     * `silent` is for the live refresh: it must not light `loading` (the header
     * renders "Loading…" and disables the date nav from it), must not clear the
     * user's error banner, and must not reset the option chain or the active
     * trade — a background refetch that dropped the contract the user is
     * watching would be worse than not refreshing at all.
     */
    async function loadUnderlying(silent = false) {
        const seq = ++underlyingSeq;
        if (!silent) {
            errorMsg.value = null;
            loading.value = true;
            activeTradeId.value = null;
            mc.value = null;
            resetChain();
        }
        try {
            const s = settings();
            // Daily shows a fixed 1-year window ending at the latest available date,
            // independent of the (read-only) date input; minute uses the selected day.
            const chartDate = s.timeframe === 'daily' ? oneYearAgo(maxAvailableDate()) : s.date;
            const bars = await fetchUnderlying(s.symbol, chartDate, s.timeframe);
            if (seq !== underlyingSeq) return;          // stale; abandon
            underlyingBars.value = bars;
            // A successful silent refresh clears a stale banner but never raises
            // one; and it must not bump dataVersion, which ChartStack treats as
            // "a fresh load" and refits the viewport from.
            if (silent) errorMsg.value = null;
            else dataVersion.value++;
            if (!bars.length && !silent) errorMsg.value = `No data for ${s.symbol} on this date.`;
            // MC is auxiliary: fire-and-handle independently. Failure
            // does not surface in errorMsg or affect underlyingBars rendering.
            void fetchMarketcycle(s.symbol, chartDate, s.timeframe)
                .then((data) => { if (seq === underlyingSeq) mc.value = data; })
                .catch((e) => {
                    console.warn('[useExplorer] marketcycle fetch failed:', e);
                    if (seq === underlyingSeq) mc.value = null;
                });
        } catch (e) {
            if (seq !== underlyingSeq) return;          // don't surface stale errors
            // A silent failure is surfaced on the Live toggle by the caller, not
            // in the banner the user has to dismiss every cadence.
            if (!silent) {
                errorMsg.value = e instanceof Error ? e.message : 'Unknown error';
                return;   // every caller uses `void loadUnderlying()`; rethrowing
                          // here would turn each failure into an unhandled rejection.
            }
            throw e;      // silent: the live tick catches it and marks the toggle
        } finally {
            if (seq === underlyingSeq && !silent) loading.value = false;
        }
    }

    function selectEntry(barIdx: number) {
        if (settings().replay.enabled) return;
        const bar = underlyingBars.value[barIdx];
        if (!bar) return;
        // ctype carries over from the chain's own state; setEntry drives the
        // expiration → strike → bars cascade.
        void chain.setEntry({
            idx: barIdx,
            tsSec: Math.floor(bar.t / 1000),
            price: bar.o, // Open of the entry bar — what you'd realistically pay
        });
    }

    function beginReplayTrade(t: 'call' | 'put') {
        if (!settings().replay.enabled || activeTradeId.value !== null) return;
        const bar = currentReplayBar.value;
        if (!bar) return;
        const idx = underlyingBars.value.findIndex((b) => b.t === bar.t);
        if (idx < 0) return;

        playing.value = false;
        activeTradeId.value = null;
        // The type is forced through setEntry rather than via a preceding
        // setType: that would fire a chain load against the OLD entry and
        // double the upstream calls.
        void chain.setEntry({
            idx,
            tsSec: Math.floor(bar.t / 1000),
            price: bar.c,
        }, t);
    }

    function setType(t: 'call' | 'put') {
        void chain.setType(t);
    }

    function confirmReplayTrade() {
        if (!settings().replay.enabled) return;
        if (
            !chain.entry.value ||
            !chain.ticker.value ||
            !chain.expiry.value ||
            chain.strike.value === null ||
            chain.entryOptPrice.value === null ||
            chain.nContracts.value === 0
        ) return;

        const id = `${Date.now()}-${tradeSeq++}`;
        trades.value = [
            {
                id,
                status: 'open',
                date: settings().date,
                type: chain.ctype.value,
                strike: chain.strike.value,
                ticker: chain.ticker.value,
                expiry: chain.expiry.value,
                entryTsSec: chain.entry.value.tsSec,
                entryPrice: chain.entry.value.price,
                entryOptPrice: chain.entryOptPrice.value,
                nContracts: chain.nContracts.value,
                capital: chain.capital.value,
                exitTsSec: null,
                exitPrice: null,
                exitOptPrice: null,
                pnl: null,
                pnlPct: null,
            },
            ...trades.value,
        ];
        activeTradeId.value = id;
        selectedTradeId.value = id;
        if (!atReplayEnd.value) playing.value = true;
    }

    function closeReplayTrade() {
        if (!activeTradeId.value || chain.entryOptPrice.value === null) return;
        const visible = visibleOptBars.value.length ? visibleOptBars.value : chain.optBars.value;
        const exitBar = visible[visible.length - 1];
        if (!exitBar) return;

        const exitOptPrice = exitBar.c;
        const exitPrice = currentReplayBar.value?.c ?? null;
        trades.value = trades.value.map((trade) => {
            if (trade.id !== activeTradeId.value) return trade;
            const pnl = (exitOptPrice - trade.entryOptPrice) * 100 * trade.nContracts;
            return {
                ...trade,
                status: 'closed',
                exitTsSec: Math.floor(exitBar.t / 1000),
                exitPrice,
                exitOptPrice,
                pnl,
                pnlPct: (pnl / trade.capital) * 100,
            };
        });
        activeTradeId.value = null;
        clearEntry();
    }

    function clearTrades() {
        trades.value = [];
        activeTradeId.value = null;
        selectedTradeId.value = null;
        clearEntry();
    }

    function selectTrade(id: string) {
        selectedTradeId.value = id;
    }

    function setHoverPrice(p: number | null) {
        hoverPrice.value = p;
    }

    /** Drop the entry pin and all option-contract state. */
    function clearEntry() {
        // Not currently reachable with an open position — App.vue's Escape handler
        // is gated on activeTradeId, and closeReplayTrade/clearTrades null it
        // first — but dropping the guard silently arms a future unguarded caller
        // to wipe an open position's contract.
        if (activeTradeId.value !== null) return;
        resetChain();
    }

    // Spread rather than an explicit list: an enumerated list silently omitted
    // loadingChain, loadingBars, chainError and barsTruncated. `setType` and
    // `clearEntry` come AFTER the spread so this module's wrappers win over the
    // chain's raw actions.
    return {
        ...chain,
        underlyingBars, mc,
        visibleUnderlyingBars, visibleOptBars, visibleMc,
        currentReplayBar, selectedTrade,
        trades, activeTradeId, selectedTradeId, hoverPrice,
        loading, errorMsg, dataVersion,
        playing, cursorTs, atReplayEnd,
        loadUnderlying, selectEntry, beginReplayTrade, setType,
        confirmReplayTrade, closeReplayTrade, clearTrades, selectTrade, setHoverPrice,
        restart, clearEntry,
    };
}
