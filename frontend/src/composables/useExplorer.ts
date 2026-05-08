import { computed, ref, watch, onScopeDispose } from 'vue';
import {
    fetchSpy,
    fetchExpiry,
    fetchStrikes,
    fetchOption,
    fetchMarketcycle,
    type Bar,
    type McResponse,
} from './useApi';
import { buildTicker } from '../lib/ticker';
import { clipBarsToCursor, clipMcToCursor, tickReducer } from '../lib/replay';
import { etFormat, etTimestamp } from '../lib/time';
import type { Settings } from './useSettings';

export interface EntryPoint {
    /** Bar index in spyBars */ idx: number;
    /** Unix seconds */         tsSec: number;
    /** SPY open at the bar (entry price) */ spy: number;
}

let strikesSeq = 0;
let optionSeq = 0;

export function useExplorer(settings: () => Settings) {
    // SPY chart state
    const spyBars = ref<Bar[]>([]);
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

    // UI state
    const loading = ref(false);
    const errorMsg = ref<string | null>(null);

    /**
     * Bumped each time `loadSpy` finishes a fresh fetch. ChartStack watches
     * this to refit the time axis only on real data loads — replay ticks
     * grow `spyBars` without bumping it, so the user's pan/zoom is preserved.
     */
    const dataVersion = ref(0);

    // Replay state (session-only — NOT persisted)
    const playing  = ref(false);
    const cursorTs = ref<number | null>(null); // unix ms

    /** Effective cursor: null when replay is off (so visible* are identity). */
    const effectiveCursor = computed<number | null>(() =>
        settings().replay.enabled ? cursorTs.value : null,
    );

    const visibleSpyBars = computed<Bar[]>(() =>
        clipBarsToCursor(spyBars.value, effectiveCursor.value),
    );
    const visibleOptBars = computed<Bar[]>(() =>
        clipBarsToCursor(optBars.value, effectiveCursor.value),
    );
    const visibleMc = computed<McResponse | null>(() =>
        clipMcToCursor(mc.value, effectiveCursor.value) as McResponse | null,
    );

    /**
     * The cursor value just before 9:30 ET on the trading day inferred
     * from the first SPY bar. Null if `bars` is empty.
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
        if (!spyBars.value.length) return false;
        return cursorTs.value >= spyBars.value[spyBars.value.length - 1].t;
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
            spyBars.value,
        );
        cursorTs.value = next.cursorTs;
        playing.value  = next.playing;
        if (next.playing) scheduleTick();
        else clearTimer();
    }

    function scheduleTick() {
        clearTimer();
        timer = setTimeout(tick, settings().replay.speedSec * 1000);
    }

    /** Rewind cursor to the pre-9:30 sentinel and pause. */
    function restart() {
        cursorTs.value = preMarketSentinel(spyBars.value);
        playing.value  = false;
        clearTimer();
    }

    // Watcher: replay.enabled flips
    watch(
        () => settings().replay.enabled,
        (en) => {
            if (en) {
                cursorTs.value = preMarketSentinel(spyBars.value);
                playing.value  = false;
            } else {
                cursorTs.value = null;
                playing.value  = false;
                clearTimer();
            }
        },
        { immediate: true },
    );

    // Watcher: spyBars changes (new day loaded). If replay is on, re-clamp
    // the cursor so we always start the new day at pre-9:30.
    watch(spyBars, () => {
        if (settings().replay.enabled) {
            cursorTs.value = preMarketSentinel(spyBars.value);
            playing.value  = false;
            clearTimer();
        }
    });

    // Watcher: playing flips → start/stop the timer.
    watch(playing, (p) => {
        if (p) scheduleTick();
        else clearTimer();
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

    async function loadSpy() {
        errorMsg.value = null;
        loading.value = true;
        entry.value = null;
        mc.value = null;
        resetEntryDownstream();
        try {
            const s = settings();
            spyBars.value = await fetchSpy(s.date, s.timeframe);
            dataVersion.value++;
            if (!spyBars.value.length) errorMsg.value = 'No SPY data for this date.';
            // MC is auxiliary: fire-and-handle independently. Failure
            // does not surface in errorMsg or affect spyBars rendering.
            void fetchMarketcycle(s.date, s.timeframe)
                .then((data) => { mc.value = data; })
                .catch((e) => {
                    console.warn('[useExplorer] marketcycle fetch failed:', e);
                    mc.value = null;
                });
        } catch (e) {
            errorMsg.value = e instanceof Error ? e.message : 'Unknown error';
        } finally {
            loading.value = false;
        }
    }

    function selectEntry(barIdx: number) {
        const bar = spyBars.value[barIdx];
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
            const exp = await fetchExpiry(s.date, s.timeframe);
            if (seq !== strikesSeq) return;          // stale; abandon
            expiry.value = exp;
            const ks = await fetchStrikes(s.date, exp, entry.value.spy, ctype.value);
            if (seq !== strikesSeq) return;          // stale; abandon
            strikes.value = ks;
        } catch (e) {
            if (seq !== strikesSeq) return;          // don't surface stale errors either
            errorMsg.value = e instanceof Error ? e.message : 'Unknown error';
            strikes.value = [];
        }
    }

    async function selectStrike(k: number) {
        if (!entry.value || !expiry.value) return;
        strike.value = k;
        ticker.value = buildTicker(k, ctype.value, expiry.value);
        await loadOption();
    }

    async function loadOption() {
        if (!ticker.value || !entry.value) return;
        const seq = ++optionSeq;
        errorMsg.value = null;
        try {
            const s = settings();
            const data = await fetchOption(ticker.value, s.date, s.timeframe);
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

    function setHoverPrice(p: number | null) {
        hoverPrice.value = p;
    }

    /** Drop the entry pin and all option-contract state. */
    function clearEntry() {
        entry.value = null;
        resetEntryDownstream();
    }

    return {
        spyBars, entry, mc,
        visibleSpyBars, visibleOptBars, visibleMc,
        ctype, expiry, strikes, strike, ticker, optBars, entryOptPrice,
        hoverPrice,
        nContracts, capital,
        loading, errorMsg,
        dataVersion,
        playing, cursorTs, atReplayEnd,
        loadSpy, selectEntry, setType, selectStrike, setHoverPrice,
        restart, clearEntry,
    };
}
