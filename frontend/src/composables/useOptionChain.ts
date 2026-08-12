import { computed, ref } from 'vue';
import { fetchExpirations, fetchStrikes, type Bar } from './useApi';
import { buildTicker } from '../lib/ticker';
import { etFormat } from '../lib/time';
import {
    reconcileExpiry, reconcileStrike, type ExpiryMode,
} from '../lib/optionExpiry';
import type { ContractType } from './useSettings';

/** Owned here, not in useExplorer, so the two modules do not import each other. */
export interface EntryPoint {
    /** Bar index in the owning tab's price series. */ idx: number;
    /** Unix seconds. */                               tsSec: number;
    /** Underlying price at entry, used for strike discovery. */ price: number;
}

export interface OptionChainDeps {
    symbol: () => string;
    prefer: () => 'near' | 'far';
    /** Earliest entry date whose bars are authorized. Deliberately NOT nullable. */
    historyStart: () => string;
    /**
     * Persisted preferences, read ONCE when the chain is constructed. Without
     * this the chain hardcodes `call`/`future` and a tab saved with `ctype: 'put'`
     * silently reopens on CALL — a regression against shipped behaviour that
     * `useExplorer.test.ts` does not cover.
     */
    initial: () => { ctype: ContractType; expiryMode?: ExpiryMode };
    /** Replay supplies defaultReplayStrike; the Watchlist tab supplies nothing. */
    autoStrike?: (type: ContractType, near: number, strikes: number[]) => number | null;
    fetchBars: (ticker: string, entry: EntryPoint, signal?: AbortSignal)
        => Promise<{ bars: Bar[]; expiry: string; truncated: boolean }>;
}

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * All option-selection state for ONE tab. Consumed by useExplorer (replay) and
 * useCompare (watchlist) so the two tabs cannot drift apart.
 *
 * The sequence counters live INSIDE this factory, never at module scope. At
 * module scope a fetch in tab B invalidates tab A's in-flight response, and
 * because the `finally` that clears `loading` sits behind the same check, tab A
 * strands on a permanent spinner with no error and no recovery path. Two
 * watchlist tabs and a replay tab are all live at once under `v-show`.
 */
export function useOptionChain(deps: OptionChainDeps) {
    let chainSeq = 0;
    let barsSeq = 0;
    let chainAbort: AbortController | null = null;
    let barsAbort: AbortController | null = null;

    const seed = deps.initial();
    const entry = ref<EntryPoint | null>(null);
    const ctype = ref<ContractType>(seed.ctype);
    const expiryMode = ref<ExpiryMode>(seed.expiryMode ?? 'future');
    /**
     * Whether `expiryMode` reflects a real user choice or just the display default.
     * A cold chain must only honour a chosen mode: if a defaulted 'future' counted
     * as intent, intraday would never resolve to 0DTE again. Undefined in tab state
     * means "never chosen", which is why the persisted field is optional.
     */
    let modeChosen = seed.expiryMode !== undefined;
    const expirations = ref<string[]>([]);
    const expiry = ref<string | null>(null);
    const strikes = ref<number[]>([]);
    const strike = ref<number | null>(null);
    const ticker = ref<string | null>(null);
    const optBars = ref<Bar[]>([]);
    const entryOptPrice = ref<number | null>(null);

    const expirationsTruncated = ref(false);
    const strikesTruncated = ref(false);
    const barsTruncated = ref(false);
    const beforeHistoryStart = ref(false);
    const loadingChain = ref(false);
    const loadingBars = ref(false);
    const chainError = ref<string | null>(null);

    const nContracts = computed(() => {
        if (entryOptPrice.value === null) return 0;
        const cost = entryOptPrice.value * 100;
        // Always at least one contract; the deficit surfaces on the panel's
        // "Over budget" row rather than zeroing out the stats.
        return cost > 0 ? Math.max(1, Math.floor(1000 / cost)) : 0;
    });
    const capital = computed(() =>
        entryOptPrice.value === null ? 0 : nContracts.value * entryOptPrice.value * 100);

    const entryDate = () => (entry.value ? etFormat(entry.value.tsSec, 'daily') : null);

    function clearContract() {
        strike.value = null;
        ticker.value = null;
        optBars.value = [];
        entryOptPrice.value = null;
        barsTruncated.value = false;
    }

    function clearAll() {
        expirations.value = [];
        expiry.value = null;
        strikes.value = [];
        expirationsTruncated.value = false;
        strikesTruncated.value = false;
        clearContract();
    }

    /** True when the pinned entry has fallen behind the (daily-moving) wall. */
    function gated(): boolean {
        const d = entryDate();
        if (d === null) return true;
        if (d < deps.historyStart()) {
            beforeHistoryStart.value = true;
            return true;
        }
        return false;
    }

    async function loadStrikesFor(exp: string, seq: number, signal: AbortSignal): Promise<boolean> {
        const res = await fetchStrikes(deps.symbol(), entryDate()!, exp, ctype.value, signal);
        if (seq !== chainSeq) return false;
        strikes.value = res.strikes;
        strikesTruncated.value = res.truncated;

        let next = reconcileStrike(strike.value, res.strikes);
        if (next === null && deps.autoStrike && res.strikes.length && entry.value) {
            next = deps.autoStrike(ctype.value, entry.value.price, res.strikes);
        }
        if (next === null) { clearContract(); return false; }
        strike.value = next;
        return true;
    }

    /** Invalidate any in-flight bar fetch. Called wherever the CHAIN is
     *  superseded, not only where another bar fetch starts — see loadBars.
     *
     *  `loadingBars` is cleared here because the superseded fetch's own `finally`
     *  is gated on `seq === barsSeq` and will not run: a chain that resolves to no
     *  surviving strike calls no loadBars at all, so the flag would latch true. */
    function cancelBars() {
        barsSeq++;
        barsAbort?.abort();
        barsAbort = null;
        loadingBars.value = false;
    }

    async function loadBars() {
        if (!ticker.value || !entry.value) return;
        if (gated()) return;                 // re-checked: the wall moves at midnight
        // selectStrike and setType reach here without a chain reload, so without
        // this a "No option data for this contract." from a dead strike stays on
        // screen over a contract that has since loaded fine.
        chainError.value = null;
        // Captured so a superseded CHAIN discards these bars. Guarding on barsSeq
        // alone is not enough: setEntry can supersede this fetch and then resolve
        // to a strike that does not survive, which calls no loadBars at all and
        // leaves barsSeq untouched. This response would then write optBars and
        // entryOptPrice for the PREVIOUS contract, with ticker/strike already
        // null — StatsPanel mounts on entryOptPrice and prices the old contract
        // against the new entry, and the same path repopulates data underneath
        // the pre-wall notice that promises no request was made.
        const myChain = chainSeq;
        const seq = ++barsSeq;
        barsAbort?.abort();
        barsAbort = new AbortController();
        loadingBars.value = true;
        try {
            const res = await deps.fetchBars(ticker.value, entry.value, barsAbort.signal);
            if (seq !== barsSeq || myChain !== chainSeq) return;
            optBars.value = res.bars;
            barsTruncated.value = res.truncated;
            if (!res.bars.length) {
                entryOptPrice.value = null;
                chainError.value = 'No option data for this contract.';
                return;
            }
            const entryMs = entry.value.tsSec * 1000;
            // No `?? res.bars[0]` fallback. /option-series returns the contract's
            // whole life inside the chart window, so that fallback would price the
            // trade off a bar from BEFORE the entry — potentially months earlier —
            // and every stat downstream would be computed against a price the user
            // could never have paid. If nothing trades at or after the entry, there
            // is no entry to price.
            const bar = res.bars.find((b) => b.t >= entryMs);
            if (!bar) {
                entryOptPrice.value = null;
                chainError.value = 'No option data at or after the entry time.';
                return;
            }
            entryOptPrice.value = bar.o;
        } catch (e) {
            if (seq !== barsSeq || myChain !== chainSeq || isAbort(e)) return;
            chainError.value = msg(e);
            optBars.value = [];
            entryOptPrice.value = null;
        } finally {
            if (seq === barsSeq) loadingBars.value = false;
        }
    }

    function applyTicker(): void {
        ticker.value = expiry.value !== null && strike.value !== null
            ? buildTicker(deps.symbol(), strike.value, ctype.value, expiry.value)
            : null;
    }

    async function setEntry(next: EntryPoint, forceType?: ContractType) {
        // Cleared FIRST, before any branch: latching either leaves stale UI over
        // live state.
        chainError.value = null;
        beforeHistoryStart.value = false;
        entry.value = next;
        if (forceType) {
            ctype.value = forceType;
            // A forced type means a NEW ticket (beginReplayTrade), not a re-click.
            // Without this the leftover strike survives reconcileStrike — the list
            // is unbanded now, so the old strike is essentially always present —
            // and autoStrike never runs. Pressing CALL then PUT on one bar would
            // keep the call's first-above-spot strike, giving an ITM put at nearly
            // double the premium and half the contracts.
            strike.value = null;
        }

        const seq = ++chainSeq;
        chainAbort?.abort();
        cancelBars();          // MUST precede the gated() early return

        // `loadingChain` is cleared here, not just in the finally below. This
        // return path has already bumped chainSeq, so an in-flight setEntry or
        // selectExpiry will find `seq !== chainSeq` in ITS finally and skip the
        // clear — with nothing else to run it, the flag latches true and every
        // control in the panel (CALL/PUT, 0DTE, Future, every strike) stays
        // disabled until the tab is reset.
        if (gated()) { loadingChain.value = false; clearAll(); return; }

        chainAbort = new AbortController();
        const signal = chainAbort.signal;
        loadingChain.value = true;
        // Whether THIS entry got its own chain. Until it does, `expirations` still
        // describes the PREVIOUS entry and must not be used to judge the new one.
        let chainIsForThisEntry = false;
        try {
            const date = entryDate()!;
            const res = await fetchExpirations(deps.symbol(), date, next.price, signal);
            if (seq !== chainSeq) return;
            expirations.value = res.expirations;
            chainIsForThisEntry = true;
            expirationsTruncated.value = res.truncated;

            if (!res.expirations.length) {
                expiry.value = null;
                strikes.value = [];
                clearContract();
                chainError.value = `No listed options for ${deps.symbol()} on ${date}.`;
                return;
            }

            const resolved = reconcileExpiry(
                {
                    // `null` means "no intent to honour", and that applies ONLY to a
                    // cold chain. Once an expiry is resolved, expiryMode describes
                    // that contract rather than a preference, so it must pass through
                    // — sending null here dropped the 0DTE re-resolution branch and
                    // silently walked a 0DTE selection forward to the next expiry.
                    mode: expiry.value === null && !modeChosen ? null : expiryMode.value,
                    expiry: expiry.value,
                },
                res.expirations, date, deps.prefer(),
            );
            if (!resolved) { clearAll(); return; }
            expiryMode.value = resolved.mode;
            expiry.value = resolved.expiry;

            const haveStrike = await loadStrikesFor(resolved.expiry, seq, signal);
            if (seq !== chainSeq) return;
            applyTicker();
            if (haveStrike) await loadBars();
        } catch (e) {
            if (seq !== chainSeq || isAbort(e)) return;
            chainError.value = msg(e);
            // A /strikes failure keeps the expiration list the user is reading --
            // that restraint matches today's loadStrikes catch and is worth having.
            //
            // But when /expirations ITSELF failed, the list still describes the
            // PREVIOUS entry, and `has0dte` would then test the new date against a
            // stale chain. That is not a blank panel, it is a WRONG one: the 0DTE
            // button goes disabled and the tooltip confidently names some other
            // date as "the nearest expiration". With this endpoint failing 12-50%
            // of the time, that misreport is the common case, not the rare one.
            if (!chainIsForThisEntry) {
                expirations.value = [];
                expirationsTruncated.value = false;
                expiry.value = null;
            }
            strikes.value = [];
            clearContract();
        } finally {
            if (seq === chainSeq) loadingChain.value = false;
        }
    }

    /** Type flip: rebuild the ticker and refetch bars. Strike sets are
     *  type-invariant, so refetching /strikes here is provably dead work. */
    async function setType(t: ContractType) {
        if (ctype.value === t) return;
        ctype.value = t;
        applyTicker();
        // While a chain load is in flight, `expiry`/`strike` still hold the OLD
        // contract, so applyTicker() above just built one from stale parts. Firing
        // bars for it races: if the chain then resolves down a branch that calls no
        // loadBars (empty expirations, no surviving strike, a /strikes throw), the
        // stale response passes both guards and StatsPanel prices the previous
        // contract against the new entry. Declining is safe — the in-flight chain
        // runs its own applyTicker()/loadBars() with the new ctype, and strike sets
        // are type-invariant so its /strikes call is still valid.
        //
        // Bumping chainSeq here instead would be WRONG: the in-flight setEntry
        // would bail before its `finally` (gated on seq === chainSeq) and latch
        // loadingChain true forever.
        if (loadingChain.value) return;
        if (ticker.value) await loadBars();
    }

    /**
     * 0DTE is not a display flag — it names a different contract, so it has to go
     * through the same resolution path as picking a date. Assigning the ref alone
     * left `expiry`, `ticker`, `strikes` and the plotted series on the previous
     * contract while the panel read "0DTE", and issued no request at all.
     */
    async function setExpiryMode(m: ExpiryMode) {
        if (expiryMode.value === m) return;
        modeChosen = true;
        if (m === 'future') {
            // Reveals the list; the user picks the date, which calls selectExpiry.
            expiryMode.value = m;
            return;
        }
        const d = entryDate();
        // Refuse rather than half-apply: the button is disabled in this state, so
        // reaching here means the chain moved under a click.
        if (d === null || !expirations.value.includes(d)) return;
        await selectExpiry(d);
    }

    async function selectExpiry(d: string) {
        if (!entry.value || gated()) return;
        const seq = ++chainSeq;
        chainAbort?.abort();
        cancelBars();
        chainAbort = new AbortController();
        loadingChain.value = true;
        chainError.value = null;
        try {
            expiry.value = d;
            expiryMode.value = d === entryDate() ? '0dte' : 'future';
            modeChosen = true;      // picking a date is an explicit choice of mode
            // Strike sets differ ACROSS expirations, so this refetch is required
            // even though a type flip's is not.
            const haveStrike = await loadStrikesFor(d, seq, chainAbort.signal);
            if (seq !== chainSeq) return;
            applyTicker();
            if (haveStrike) await loadBars();
        } catch (e) {
            if (seq !== chainSeq || isAbort(e)) return;
            chainError.value = msg(e);
        } finally {
            if (seq === chainSeq) loadingChain.value = false;
        }
    }

    async function selectStrike(k: number) {
        if (!entry.value || expiry.value === null || gated()) return;
        strike.value = k;
        applyTicker();
        await loadBars();
    }

    /**
     * Re-run the chain for the pin already on the chart. Upstream 502s on the
     * options-reference endpoint come in bursts that outlast the backend's retry
     * window, so the last resort is explicit and user-driven rather than an
     * automatic loop that would add load to an endpoint already failing.
     */
    async function retry() {
        if (!entry.value) return;
        // No forceType: that signals a NEW ticket and would clear the strike.
        await setEntry(entry.value);
    }

    function reset() {
        chainSeq++;
        chainAbort?.abort();
        chainAbort = null;
        cancelBars();
        entry.value = null;
        beforeHistoryStart.value = false;
        chainError.value = null;
        loadingChain.value = false;
        loadingBars.value = false;
        clearAll();
    }

    function dispose() {
        chainAbort?.abort();
        barsAbort?.abort();
    }

    return {
        entry, ctype, expiryMode, expirations, expiry, strikes, strike, ticker,
        optBars, entryOptPrice, nContracts, capital,
        expirationsTruncated, strikesTruncated, barsTruncated,
        beforeHistoryStart, loadingChain, loadingBars, chainError,
        setEntry, setType, setExpiryMode, selectExpiry, selectStrike, retry, reset, dispose,
    };
}
