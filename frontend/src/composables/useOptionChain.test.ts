import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useOptionChain, type EntryPoint } from './useOptionChain';
import * as api from './useApi';

const entryAt = (date: string, price = 100): EntryPoint => ({
    idx: 0, tsSec: Math.floor(Date.parse(`${date}T18:00:00Z`) / 1000), price,
});

const CHAIN = ['2026-08-12', '2026-08-14', '2026-08-21', '2026-09-18'];

function deps(over: Partial<Parameters<typeof useOptionChain>[0]> = {}) {
    return {
        symbol: () => 'SPY',
        prefer: () => 'near' as const,
        historyStart: () => '2024-08-11',
        // expiryMode omitted on purpose: undefined is what a tab carries until the
        // user presses a mode button, and it must not read as a chosen 'future'.
        initial: () => ({ ctype: 'call' as const }),
        fetchBars: vi.fn(async () => ({
            bars: [{ t: Date.parse('2026-08-12T18:00:00Z'), o: 2, h: 3, l: 1, c: 2.5, v: 9 }] as Bar[],
            expiry: '2026-08-14', truncated: false,
        })),
        ...over,
    };
}
type Bar = api.Bar;

beforeEach(() => {
    vi.spyOn(api, 'fetchExpirations').mockResolvedValue({ expirations: CHAIN, truncated: false });
    vi.spyOn(api, 'fetchStrikes').mockResolvedValue({ strikes: [90, 95, 100, 105], truncated: false });
});
afterEach(() => vi.restoreAllMocks());

describe('useOptionChain', () => {
    it('loads a cold chain and resolves a default expiry', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        expect(c.expirations.value).toEqual(CHAIN);
        expect(c.expiry.value).toBe('2026-08-12');
        expect(c.expiryMode.value).toBe('0dte');
    });

    it('keeps a compatible expiry and strike across a re-click', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        await c.setExpiryMode('future');
        await c.selectExpiry('2026-09-18');
        await c.selectStrike(95);
        expect(c.ticker.value).toBe('O:SPY260918C00095000');

        await c.setEntry(entryAt('2026-08-14'));
        expect(c.expiry.value).toBe('2026-09-18');     // still listed, still ahead
        expect(c.strike.value).toBe(95);               // still available
    });

    it('resets an expiry the new entry has moved past', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        c.setExpiryMode('future');
        await c.selectExpiry('2026-08-14');
        await c.setEntry(entryAt('2026-08-21'));
        expect(c.expiry.value).toBe('2026-09-18');     // 08-14 is in the past now
        expect(c.expiryMode.value).toBe('future');     // NOT silently flipped to 0DTE
    });

    it('clears a strike the new expiration does not list', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        await c.selectStrike(95);
        vi.mocked(api.fetchStrikes).mockResolvedValue({ strikes: [200, 205], truncated: false });
        await c.setEntry(entryAt('2026-08-14'));
        expect(c.strike.value).toBeNull();
    });

    it('issues ZERO requests for an entry before the history wall', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2023-05-05'));
        expect(c.beforeHistoryStart.value).toBe(true);
        expect(api.fetchExpirations).not.toHaveBeenCalled();
        expect(api.fetchStrikes).not.toHaveBeenCalled();
    });

    it('clears the wall notice when a later entry is picked', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2023-05-05'));
        await c.setEntry(entryAt('2026-08-12'));
        // Latching this leaves the notice covering a live chain.
        expect(c.beforeHistoryStart.value).toBe(false);
        expect(c.expiry.value).toBe('2026-08-12');
    });

    it('does NOT refetch strikes on a type flip', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        await c.selectStrike(95);
        const before = vi.mocked(api.fetchStrikes).mock.calls.length;
        await c.setType('put');
        // Call and put strike sets are identical, so the refetch is provably dead work.
        expect(vi.mocked(api.fetchStrikes).mock.calls.length).toBe(before);
        expect(c.strike.value).toBe(95);
        expect(c.ticker.value).toBe('O:SPY260812P00095000');
    });

    it('applies autoStrike when nothing survives, and only then', async () => {
        const autoStrike = vi.fn(() => 105);
        const c = useOptionChain(deps({ autoStrike }));
        await c.setEntry(entryAt('2026-08-12'));
        expect(c.strike.value).toBe(105);
        expect(autoStrike).toHaveBeenCalledOnce();

        await c.setEntry(entryAt('2026-08-14'));
        // 105 is still listed, so it is kept and autoStrike is not consulted again.
        expect(autoStrike).toHaveBeenCalledOnce();
        expect(c.strike.value).toBe(105);
    });

    it('never writes an abort into chainError', async () => {
        const c = useOptionChain(deps());
        vi.mocked(api.fetchExpirations).mockRejectedValueOnce(
            new DOMException('The operation was aborted.', 'AbortError'));
        await c.setEntry(entryAt('2026-08-12'));
        expect(c.chainError.value).toBeNull();
    });

    it('reports an empty chain instead of building a NaN ticker', async () => {
        const c = useOptionChain(deps());
        vi.mocked(api.fetchExpirations).mockResolvedValue({ expirations: [], truncated: false });
        await c.setEntry(entryAt('2026-08-12'));
        expect(c.expiry.value).toBeNull();
        expect(c.ticker.value).toBeNull();
        expect(c.chainError.value).toMatch(/no listed options/i);
    });

    it('seeds ctype and expiryMode from the tab\'s persisted preferences', async () => {
        // Hardcoding 'call' here reopens a tab saved as PUT showing CALL.
        const c = useOptionChain(deps({
            initial: () => ({ ctype: 'put' as const, expiryMode: 'future' as const }),
        }));
        expect(c.ctype.value).toBe('put');
        await c.setEntry(entryAt('2026-08-12'));
        await c.selectStrike(95);
        // 08-14, not the 08-12 0DTE: a CHOSEN 'future' seed is honoured on a cold
        // chain even when the entry date has a 0DTE contract available.
        expect(c.expiryMode.value).toBe('future');
        expect(c.ticker.value).toBe('O:SPY260814P00095000');
    });

    it('discards bars belonging to a chain that has been superseded', async () => {
        // The race: setEntry supersedes an in-flight bar fetch, then resolves to a
        // strike that does not survive -- so it calls no loadBars and never bumps
        // barsSeq. Guarding on barsSeq alone lets the OLD response land, leaving
        // ticker/strike null but entryOptPrice populated. StatsPanel mounts on
        // entryOptPrice and would price the old contract against the new entry.
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const fetchBars = vi.fn(async () => {
            await gate;
            return { bars: [{ t: 1, o: 7, h: 7, l: 7, c: 7, v: 1 }] as Bar[], expiry: '2026-08-12', truncated: false };
        });
        const c = useOptionChain(deps({ fetchBars }));
        await c.setEntry(entryAt('2026-08-12'));
        const pending = c.selectStrike(95);

        vi.mocked(api.fetchStrikes).mockResolvedValue({ strikes: [500, 505], truncated: false });
        await c.setEntry(entryAt('2026-08-14'));
        release();
        await pending;

        expect(c.strike.value).toBeNull();
        expect(c.ticker.value).toBeNull();
        expect(c.entryOptPrice.value).toBeNull();
        expect(c.optBars.value).toEqual([]);
    });

    it('lands no data underneath the pre-wall notice', async () => {
        // setEntry's gated() early return happens BEFORE chainAbort is replaced,
        // so without cancelBars() an in-flight fetch repopulates optBars on the
        // one path the spec promises issues nothing at all.
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const fetchBars = vi.fn(async () => {
            await gate;
            return { bars: [{ t: 1, o: 7, h: 7, l: 7, c: 7, v: 1 }] as Bar[], expiry: '2026-08-12', truncated: false };
        });
        const c = useOptionChain(deps({ fetchBars }));
        await c.setEntry(entryAt('2026-08-12'));
        const pending = c.selectStrike(95);

        await c.setEntry(entryAt('2023-05-05'));      // before the wall
        release();
        await pending;

        expect(c.beforeHistoryStart.value).toBe(true);
        expect(c.entryOptPrice.value).toBeNull();
        expect(c.optBars.value).toEqual([]);
    });

    it('keeps the expiration list when only the strike fetch fails', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        vi.mocked(api.fetchStrikes).mockRejectedValueOnce(new Error('upstream 500'));
        await c.selectExpiry('2026-09-18');
        expect(c.chainError.value).toMatch(/upstream 500/);
        expect(c.expirations.value).toEqual(CHAIN);   // still readable
    });

    it('pressing 0DTE actually loads the 0DTE contract', async () => {
        // It used to be `expiryMode.value = m` and nothing else: the button lit,
        // the expiration list hid, and expiry/ticker/strikes/the plotted series all
        // stayed on the previous contract while the panel read 0DTE. Zero requests.
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        await c.setExpiryMode('future');
        await c.selectExpiry('2026-09-18');
        await c.selectStrike(95);
        expect(c.ticker.value).toBe('O:SPY260918C00095000');

        const strikeCalls = vi.mocked(api.fetchStrikes).mock.calls.length;
        await c.setExpiryMode('0dte');

        expect(c.expiryMode.value).toBe('0dte');
        expect(c.expiry.value).toBe('2026-08-12');                  // the entry date
        expect(c.ticker.value).toBe('O:SPY260812C00095000');
        expect(vi.mocked(api.fetchStrikes).mock.calls.length).toBe(strikeCalls + 1);
    });

    it('refuses a 0DTE press when the entry date has no such contract', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-13'));                    // not in CHAIN
        const before = { mode: c.expiryMode.value, expiry: c.expiry.value };
        await c.setExpiryMode('0dte');
        // Refuse outright rather than half-apply: a persisted mode the chain never
        // adopted is worse than an ignored press.
        expect(c.expiryMode.value).toBe(before.mode);
        expect(c.expiry.value).toBe(before.expiry);
    });

    it('honours a CHOSEN future mode on a cold chain, but not a defaulted one', async () => {
        const chosen = useOptionChain(deps({
            initial: () => ({ ctype: 'call' as const, expiryMode: 'future' as const }),
        }));
        await chosen.setEntry(entryAt('2026-08-12'));
        expect(chosen.expiryMode.value).toBe('future');
        expect(chosen.expiry.value).toBe('2026-08-14');   // 08-12 exists but was not chosen

        // Unset must still resolve to 0DTE, or the replay tab loses its default.
        const unset = useOptionChain(deps());
        await unset.setEntry(entryAt('2026-08-12'));
        expect(unset.expiryMode.value).toBe('0dte');
        expect(unset.expiry.value).toBe('2026-08-12');
    });

    it('does not let a type flip during a chain load strand the old contract', async () => {
        // setType built a ticker from the OLD expiry/strike while setEntry was still
        // awaiting /expirations, then fetched bars for it. If the chain then resolved
        // down a branch calling no loadBars, that response passed both guards and
        // StatsPanel priced the previous contract against the new entry.
        // The bar fetch must still be in flight when the chain finishes clearing,
        // or the chain's own clearContract() tidies up after it and the bug hides.
        let barsGate: Promise<void> | null = null;
        const c = useOptionChain(deps({
            fetchBars: vi.fn(async () => {
                if (barsGate) await barsGate;
                return {
                    bars: [{ t: Date.parse('2026-08-12T18:00:00Z'), o: 2, h: 3, l: 1, c: 2.5, v: 9 }] as Bar[],
                    expiry: '2026-08-12', truncated: false,
                };
            }),
        }));
        await c.setEntry(entryAt('2026-08-12'));
        await c.selectStrike(95);
        expect(c.entryOptPrice.value).not.toBeNull();

        let releaseChain!: () => void;
        let releaseBars!: () => void;
        const chainGate = new Promise<void>((r) => { releaseChain = r; });
        barsGate = new Promise<void>((r) => { releaseBars = r; });

        vi.mocked(api.fetchExpirations).mockImplementationOnce(async () => {
            await chainGate;
            return { expirations: [], truncated: false };     // resolves with no chain
        });

        const pending = c.setEntry(entryAt('2026-08-14'));
        const flip = c.setType('put');                        // fires bars, which hang
        releaseChain();
        await pending;                                        // chain clears the contract
        releaseBars();
        await flip;                                           // stale bars land AFTER

        expect(c.ticker.value).toBeNull();
        expect(c.entryOptPrice.value).toBeNull();
        expect(c.optBars.value).toEqual([]);
    });

    it('clears a stale error once a later contract loads', async () => {
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        vi.mocked(deps().fetchBars);
        // A strike with no prints sets the message; a good strike must clear it.
        const chain = useOptionChain(deps({
            fetchBars: vi.fn()
                .mockResolvedValueOnce({ bars: [], expiry: '2026-08-12', truncated: false })
                .mockResolvedValue({
                    bars: [{ t: Date.parse('2026-08-12T18:00:00Z'), o: 1, h: 1, l: 1, c: 1, v: 1 }] as Bar[],
                    expiry: '2026-08-12', truncated: false,
                }),
        }));
        await chain.setEntry(entryAt('2026-08-12'));
        await chain.selectStrike(90);
        expect(chain.chainError.value).toMatch(/no option data/i);

        await chain.selectStrike(95);
        // Asserting BOTH blocks a half-fix that loads bars but leaves the note up.
        expect(chain.entryOptPrice.value).not.toBeNull();
        expect(chain.chainError.value).toBeNull();
        expect(c.entry.value).not.toBeNull();
    });

    it('re-picks the ATM strike when replay forces a new contract type', async () => {
        // beginReplayTrade passes forceType. Without clearing the strike, the call's
        // first-above-spot pick survives reconcileStrike (the list is unbanded now)
        // and autoStrike never runs -- so pressing PUT books an ITM put at nearly
        // double the premium and half the contracts.
        const autoStrike = vi.fn((type: 'call' | 'put', near: number, ks: number[]) =>
            type === 'call'
                ? ks.filter((k) => k > near).sort((a, b) => a - b)[0] ?? null
                : ks.filter((k) => k < near).sort((a, b) => b - a)[0] ?? null);
        const c = useOptionChain(deps({ autoStrike }));

        await c.setEntry(entryAt('2026-08-12', 100), 'call');
        expect(c.strike.value).toBe(105);

        await c.setEntry(entryAt('2026-08-12', 100), 'put');
        expect(c.strike.value).toBe(95);
        expect(c.ticker.value).toBe('O:SPY260812P00095000');
    });

    it('never latches loadingChain when a pre-wall click supersedes a load', async () => {
        // The gated early return bumps chainSeq and returns, so the in-flight
        // call's `finally` (gated on seq === chainSeq) skips its clear. With
        // nothing else to run it, loadingChain stays true and EVERY control in the
        // panel — CALL/PUT, 0DTE, Future, all strikes — is disabled for good.
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const c = useOptionChain(deps());
        vi.mocked(api.fetchExpirations).mockImplementationOnce(async () => {
            await gate;
            return { expirations: CHAIN, truncated: false };
        });

        const pending = c.setEntry(entryAt('2026-08-12'));
        await c.setEntry(entryAt('2023-05-05'));     // before the wall -> gated return
        release();
        await pending;

        expect(c.beforeHistoryStart.value).toBe(true);
        expect(c.loadingChain.value).toBe(false);
    });

    it('recovers a failed chain via retry(), keeping the pin and the type', async () => {
        // Upstream 502s on the options-reference endpoint arrive in bursts that
        // outlast the backend's retry window, so the panel offers an explicit
        // Retry rather than stranding the user on a dead chain.
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        await c.setType('put');
        expect(c.expirations.value).toEqual(CHAIN);

        vi.mocked(api.fetchExpirations).mockRejectedValueOnce(new Error('bad gateway'));
        await c.setEntry(entryAt('2026-08-14'));
        expect(c.chainError.value).toMatch(/bad gateway/);

        await c.retry();
        expect(c.chainError.value).toBeNull();
        expect(c.expirations.value).toEqual(CHAIN);
        // The pin and the contract type both survive: retry re-runs the SAME entry
        // and must not read as a new ticket, which would clear the strike.
        expect(c.entry.value?.tsSec).toBe(entryAt('2026-08-14').tsSec);
        expect(c.ctype.value).toBe('put');
    });

    it('retry() is a no-op with no pin', async () => {
        const c = useOptionChain(deps());
        await c.retry();
        expect(api.fetchExpirations).not.toHaveBeenCalled();
    });


    it('never judges a new entry against the PREVIOUS entry\'s expiration list', async () => {
        // The reported bug: /expirations 502s (12-50% on this endpoint), the catch
        // keeps the old list, and has0dte then tests the new date against a stale
        // chain -- so 0DTE goes disabled and the panel names some unrelated date as
        // "the nearest expiration". A blank panel is fine; a confidently wrong one
        // is not.
        const OLD = ['2026-07-28', '2026-07-29', '2026-08-13'];
        vi.mocked(api.fetchExpirations).mockResolvedValueOnce({ expirations: OLD, truncated: false });
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-07-28'));
        expect(c.expirations.value).toEqual(OLD);

        vi.mocked(api.fetchExpirations).mockRejectedValueOnce(new Error('bad gateway'));
        await c.setEntry(entryAt('2026-08-12'));

        expect(c.chainError.value).toMatch(/bad gateway/);
        // Must NOT still be holding July's chain, which contains 2026-08-13 and
        // would make the panel claim "nearest is 2026-08-13" for an 08-12 entry.
        expect(c.expirations.value).toEqual([]);
        expect(c.expirations.value.includes('2026-08-12')).toBe(false);
        expect(c.expiry.value).toBeNull();
    });

    it('keeps the expiration list when only /strikes fails', async () => {
        // The complementary case: the chain for THIS entry did arrive, so the list
        // is about the right date and stays readable.
        const c = useOptionChain(deps());
        await c.setEntry(entryAt('2026-08-12'));
        vi.mocked(api.fetchStrikes).mockRejectedValueOnce(new Error('upstream 500'));
        await c.setEntry(entryAt('2026-08-14'));
        expect(c.chainError.value).toMatch(/upstream 500/);
        expect(c.expirations.value).toEqual(CHAIN);
    });


    it('never prices an entry off a bar from BEFORE it', async () => {
        // /option-series returns the contract's whole life in the chart window, so a
        // "first bar" fallback could price the trade off a bar months before the
        // click -- a price the user could never have paid, feeding every stat below.
        const preEntryOnly = [
            { t: Date.parse('2026-07-01T18:00:00Z'), o: 9, h: 9, l: 9, c: 9, v: 1 },
            { t: Date.parse('2026-07-02T18:00:00Z'), o: 8, h: 8, l: 8, c: 8, v: 1 },
        ] as Bar[];
        const c = useOptionChain(deps({
            fetchBars: vi.fn(async () => ({ bars: preEntryOnly, expiry: '2026-08-14', truncated: false })),
        }));
        await c.setEntry(entryAt('2026-08-12'));
        await c.selectStrike(95);
        expect(c.entryOptPrice.value).toBeNull();
        expect(c.chainError.value).toMatch(/at or after the entry/i);
    });

    it('keeps two instances isolated', async () => {
        // The trap this guards: module-scope counters let tab B invalidate tab A's
        // in-flight response, and because the finally that clears loading sits
        // behind the same check, tab A strands on a permanent spinner.
        const a = useOptionChain(deps());
        const b = useOptionChain(deps());
        await Promise.all([a.setEntry(entryAt('2026-08-12')), b.setEntry(entryAt('2026-08-14'))]);
        expect(a.loadingChain.value).toBe(false);
        expect(b.loadingChain.value).toBe(false);
        expect(a.expiry.value).toBe('2026-08-12');
        expect(b.expiry.value).toBe('2026-08-14');
    });
});
