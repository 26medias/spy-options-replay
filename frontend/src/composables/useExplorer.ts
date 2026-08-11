import { computed, ref, watch, onScopeDispose } from 'vue';
import {
    fetchUnderlying,
    fetchExpiry,
    fetchStrikes,
    fetchOption,
    fetchMarketcycle,
    type Bar,
    type McResponse,
} from './useApi';
import { buildTicker } from '../lib/ticker';
import { clipBarsToCursor, clipMcToCursor, tickReducer } from '../lib/replay';
import { etFormat, etTimestamp, oneYearAgo, maxAvailableDate } from '../lib/time';
import type { Settings } from './useSettings';

export interface EntryPoint {
    /** Bar index in underlyingBars */ idx: number;
    /** Unix seconds */         tsSec: number;
    /** Underlying price used for strike discovery at entry */ spy: number;
}

export interface TradeRecord {
    id: string;
    status: 'open' | 'closed';
    date: string;
    type: 'call' | 'put';
    strike: number;
    ticker: string;
    expiry: string;
    entryTsSec: number;
    entrySpy: number;
    entryOptPrice: number;
    nContracts: number;
    capital: number;
    exitTsSec: number | null;
    exitSpy: number | null;
    exitOptPrice: number | null;
    pnl: number | null;
    pnlPct: number | null;
}

export function useExplorer(settings: () => Settings, isActive: () => boolean) {
    // Per-instance, NOT module-level: with N live tabs a shared counter means a
    // fetch in tab B invalidates tab A's in-flight response — and because the
    // `finally` that clears `loading` is guarded by the same check, tab A is
    // left with a permanent spinner, no error and no recovery path.
    let strikesSeq = 0;
    let optionSeq = 0;
    let underlyingSeq = 0;
    // NOT a stale-request guard: a monotonic id suffix for trade records. It is
    // per-instance only because trade ids need per-tab uniqueness.
    let tradeSeq = 0;

    // Underlying chart state
    const underlyingBars = ref<Bar[]>([]);
    const entry = ref<EntryPoint | null>(null);
    const mc = ref<McResponse | null>(null);

    // Option contract state
    const ctype = ref<'call' | 'put'>(settings().ctype);
    const expiry = ref<string | null>(null);
    const strikes = ref<number[]>([]);
    const strike = ref<number | null>(null);
    const ticker = ref<string | null>(null);
    const optBars = ref<Bar[]>([]);
    const entryOptPrice = ref<number | null>(null);

    // Hover-driven state for live P&L
    const hoverPrice = ref<number | null>(null);

    // Replay trading session state. Trade history is intentionally not reset
    // by date changes so the table remains a session log.
    const trades = ref<TradeRecord[]>([]);
    const activeTradeId = ref<string | null>(null);
    const selectedTradeId = ref<string | null>(null);

    // UI state
    const loading = ref(false);
    const errorMsg = ref<string | null>(null);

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
        clipBarsToCursor(optBars.value, effectiveCursor.value),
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
                entry.value = null;
                resetEntryDownstream();
            } else {
                cursorTs.value = null;
                playing.value  = false;
                activeTradeId.value = null;
                entry.value = null;
                resetEntryDownstream();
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

    // Derived
    const nContracts = computed(() => {
        if (entryOptPrice.value === null) return 0;
        const cost = entryOptPrice.value * 100;
        // Always round up to at least 1 — if 1 contract exceeds the $1k
        // budget the panel surfaces the deficit on the Leftover row, but
        // we still get usable max-gain / max-loss / P&L stats.
        return cost > 0 ? Math.max(1, Math.floor(1000 / cost)) : 0;
    });
    const capital = computed(() => {
        if (entryOptPrice.value === null) return 0;
        return nContracts.value * entryOptPrice.value * 100;
    });

    function resetEntryDownstream() {
        expiry.value = null;
        strikes.value = [];
        strike.value = null;
        ticker.value = null;
        optBars.value = [];
        entryOptPrice.value = null;
        hoverPrice.value = null;
    }

    function defaultReplayStrike(type: 'call' | 'put', near: number, ks: number[]) {
        if (type === 'call') {
            const above = ks.filter((k) => k > near).sort((a, b) => a - b);
            return above[0] ?? [...ks].sort((a, b) => b - a)[0] ?? null;
        }
        const below = ks.filter((k) => k < near).sort((a, b) => b - a);
        return below[0] ?? [...ks].sort((a, b) => a - b)[0] ?? null;
    }

    async function loadUnderlying() {
        const seq = ++underlyingSeq;
        errorMsg.value = null;
        loading.value = true;
        entry.value = null;
        activeTradeId.value = null;
        mc.value = null;
        resetEntryDownstream();
        try {
            const s = settings();
            // Daily shows a fixed 1-year window ending at the latest available date,
            // independent of the (read-only) date input; minute uses the selected day.
            const chartDate = s.timeframe === 'daily' ? oneYearAgo(maxAvailableDate()) : s.date;
            const bars = await fetchUnderlying(s.symbol, chartDate, s.timeframe);
            if (seq !== underlyingSeq) return;          // stale; abandon
            underlyingBars.value = bars;
            dataVersion.value++;
            if (!bars.length) errorMsg.value = `No data for ${s.symbol} on this date.`;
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
            errorMsg.value = e instanceof Error ? e.message : 'Unknown error';
        } finally {
            if (seq === underlyingSeq) loading.value = false;
        }
    }

    function selectEntry(barIdx: number) {
        if (settings().replay.enabled) return;
        const bar = underlyingBars.value[barIdx];
        if (!bar) return;
        entry.value = {
            idx: barIdx,
            tsSec: Math.floor(bar.t / 1000),
            spy: bar.o, // Open of the entry bar — what you'd realistically pay
        };
        resetEntryDownstream();
        // ctype carries over from settings; trigger strike load
        void loadStrikes();
    }

    function beginReplayTrade(t: 'call' | 'put') {
        if (!settings().replay.enabled || activeTradeId.value !== null) return;
        const bar = currentReplayBar.value;
        if (!bar) return;
        const idx = underlyingBars.value.findIndex((b) => b.t === bar.t);
        if (idx < 0) return;

        playing.value = false;
        ctype.value = t;
        activeTradeId.value = null;
        entry.value = {
            idx,
            tsSec: Math.floor(bar.t / 1000),
            spy: bar.c,
        };
        resetEntryDownstream();
        void loadStrikes();
    }

    function setType(t: 'call' | 'put') {
        if (ctype.value === t) return;
        ctype.value = t;
        // Wipe stale contract data — strike must be re-picked for the new type
        strike.value = null;
        ticker.value = null;
        optBars.value = [];
        entryOptPrice.value = null;
        hoverPrice.value = null;
        if (entry.value) void loadStrikes();
    }

    async function loadStrikes() {
        if (!entry.value) return;
        const seq = ++strikesSeq;
        errorMsg.value = null;
        try {
            const s = settings();
            // Anchor the option analysis on the clicked candle's date. In minute mode
            // this equals the selected day; in daily it's the specific day you clicked.
            const anchorDate = etFormat(entry.value.tsSec, 'daily');
            const exp = await fetchExpiry(s.symbol, anchorDate, s.timeframe);
            if (seq !== strikesSeq) return;          // stale; abandon
            expiry.value = exp;
            const ks = await fetchStrikes(s.symbol, anchorDate, exp, entry.value.spy, ctype.value);
            if (seq !== strikesSeq) return;          // stale; abandon
            strikes.value = ks;
            if (s.replay.enabled && entry.value && ks.length) {
                const k = defaultReplayStrike(ctype.value, entry.value.spy, ks);
                if (k !== null) void selectStrike(k);
            }
        } catch (e) {
            if (seq !== strikesSeq) return;          // don't surface stale errors either
            errorMsg.value = e instanceof Error ? e.message : 'Unknown error';
            strikes.value = [];
        }
    }

    async function selectStrike(k: number) {
        if (!entry.value || !expiry.value) return;
        strike.value = k;
        ticker.value = buildTicker(settings().symbol, k, ctype.value, expiry.value);
        await loadOption();
    }

    async function loadOption() {
        if (!ticker.value || !entry.value) return;
        const seq = ++optionSeq;
        errorMsg.value = null;
        try {
            const s = settings();
            const anchorDate = etFormat(entry.value.tsSec, 'daily');
            const data = await fetchOption(ticker.value, anchorDate, s.timeframe);
            if (seq !== optionSeq) return;           // stale; abandon
            optBars.value = data.bars;
            if (!optBars.value.length) {
                errorMsg.value = 'No option data for this contract.';
                return;
            }
            // entry price = open of first bar at or after entry timestamp
            const entryMs = entry.value.tsSec * 1000;
            const entryBar = optBars.value.find((b) => b.t >= entryMs) ?? optBars.value[0];
            entryOptPrice.value = entryBar.o;
            hoverPrice.value = null;
        } catch (e) {
            if (seq !== optionSeq) return;           // don't surface stale errors either
            errorMsg.value = e instanceof Error ? e.message : 'Unknown error';
        }
    }

    function confirmReplayTrade() {
        if (!settings().replay.enabled) return;
        if (
            !entry.value ||
            !ticker.value ||
            !expiry.value ||
            strike.value === null ||
            entryOptPrice.value === null ||
            nContracts.value === 0
        ) return;

        const id = `${Date.now()}-${tradeSeq++}`;
        trades.value = [
            {
                id,
                status: 'open',
                date: settings().date,
                type: ctype.value,
                strike: strike.value,
                ticker: ticker.value,
                expiry: expiry.value,
                entryTsSec: entry.value.tsSec,
                entrySpy: entry.value.spy,
                entryOptPrice: entryOptPrice.value,
                nContracts: nContracts.value,
                capital: capital.value,
                exitTsSec: null,
                exitSpy: null,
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
        if (!activeTradeId.value || entryOptPrice.value === null) return;
        const visible = visibleOptBars.value.length ? visibleOptBars.value : optBars.value;
        const exitBar = visible[visible.length - 1];
        if (!exitBar) return;

        const exitOptPrice = exitBar.c;
        const exitSpy = currentReplayBar.value?.c ?? null;
        trades.value = trades.value.map((trade) => {
            if (trade.id !== activeTradeId.value) return trade;
            const pnl = (exitOptPrice - trade.entryOptPrice) * 100 * trade.nContracts;
            return {
                ...trade,
                status: 'closed',
                exitTsSec: Math.floor(exitBar.t / 1000),
                exitSpy,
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
        if (activeTradeId.value !== null) return;
        entry.value = null;
        resetEntryDownstream();
    }

    return {
        underlyingBars, entry, mc,
        visibleUnderlyingBars, visibleOptBars, visibleMc,
        currentReplayBar, selectedTrade,
        ctype, expiry, strikes, strike, ticker, optBars, entryOptPrice,
        trades, activeTradeId, selectedTradeId,
        hoverPrice,
        nContracts, capital,
        loading, errorMsg,
        dataVersion,
        playing, cursorTs, atReplayEnd,
        loadUnderlying, selectEntry, beginReplayTrade, setType, selectStrike,
        confirmReplayTrade, closeReplayTrade, clearTrades, selectTrade, setHoverPrice,
        restart, clearEntry,
    };
}
