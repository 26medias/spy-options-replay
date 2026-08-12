import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    optionsHistoryStart, daysBetween, formatExpiryLabel,
    futureExpirations, defaultExpiry, reconcileExpiry, reconcileStrike,
} from './optionExpiry';

afterEach(() => vi.useRealTimers());

describe('optionsHistoryStart', () => {
    it('is exactly two calendar years before today', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-11T15:00:00Z'));
        expect(optionsHistoryStart()).toBe('2024-08-11');
    });
    it('handles a leap day without drifting', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2028-02-29T15:00:00Z'));
        expect(optionsHistoryStart()).toBe('2026-03-01');   // 2026-02-29 does not exist
    });
});

describe('daysBetween', () => {
    it('counts calendar days', () => {
        expect(daysBetween('2026-08-10', '2026-08-30')).toBe(20);
        expect(daysBetween('2026-08-10', '2026-08-11')).toBe(1);
        expect(daysBetween('2026-08-10', '2026-08-10')).toBe(0);
    });
    it('is unaffected by the DST boundary', () => {
        // 2026-11-01 is the US fall-back; a naive local-time diff yields 30.958…
        expect(daysBetween('2026-10-25', '2026-11-24')).toBe(30);
    });
});

describe('formatExpiryLabel', () => {
    it('renders the date and the distance from the entry date', () => {
        expect(formatExpiryLabel('2026-08-30', '2026-08-10')).toBe('August 30, 2026 - in 20 days');
    });
    it('uses the singular at one day', () => {
        expect(formatExpiryLabel('2026-08-11', '2026-08-10')).toBe('August 11, 2026 - in 1 day');
    });
});

describe('futureExpirations', () => {
    it('excludes the entry date itself, which is 0DTE by definition', () => {
        expect(futureExpirations(['2026-08-10', '2026-08-14', '2026-08-21'], '2026-08-10'))
            .toEqual(['2026-08-14', '2026-08-21']);
    });
});

describe('defaultExpiry', () => {
    const all = ['2026-08-10', '2026-08-14', '2026-08-21', '2026-09-18', '2026-12-18'];

    it("near: picks 0DTE when the symbol has one", () => {
        expect(defaultExpiry(all, '2026-08-10', 'near')).toEqual({ mode: '0dte', expiry: '2026-08-10' });
    });
    it("near: picks the nearest future expiry when it does not -- the ordinary case", () => {
        // Daily expirations are a mega-cap feature; most watchlist names land here.
        expect(defaultExpiry(all, '2026-08-11', 'near')).toEqual({ mode: 'future', expiry: '2026-08-14' });
    });
    it('far: picks the first expiry at least 30 days out', () => {
        expect(defaultExpiry(all, '2026-08-10', 'far')).toEqual({ mode: 'future', expiry: '2026-09-18' });
    });
    it('far: falls back to the LAST real expiry when nothing is 30 days out', () => {
        // Today's /expiry returns a synthetic date+30 here, and buildTicker then
        // emits a ticker for a contract that does not exist. Deliberate bug fix.
        expect(defaultExpiry(['2026-08-14', '2026-08-21'], '2026-08-10', 'far'))
            .toEqual({ mode: 'future', expiry: '2026-08-21' });
    });
    it('returns null for an empty chain', () => {
        expect(defaultExpiry([], '2026-08-10', 'near')).toBeNull();
    });
});

describe('reconcileExpiry', () => {
    const all = ['2026-08-12', '2026-08-14', '2026-08-21', '2026-09-18'];

    it('keeps a future expiry that is still listed and still ahead', () => {
        expect(reconcileExpiry({ mode: 'future', expiry: '2026-09-18' }, all, '2026-08-12', 'near'))
            .toEqual({ mode: 'future', expiry: '2026-09-18' });
    });
    it('re-resolves 0DTE to the new entry date', () => {
        expect(reconcileExpiry({ mode: '0dte', expiry: '2026-08-10' }, all, '2026-08-12', 'near'))
            .toEqual({ mode: '0dte', expiry: '2026-08-12' });
    });
    it('falls back to future when the new entry date has no 0DTE -- the hot path', () => {
        expect(reconcileExpiry({ mode: '0dte', expiry: '2026-08-12' }, all, '2026-08-13', 'near'))
            .toEqual({ mode: 'future', expiry: '2026-08-14' });
    });
    it('STAYS in future mode when the kept expiry equals the new entry date', () => {
        // The trap: routing this through defaultExpiry would return mode '0dte'
        // for any symbol with dailies, silently reclassifying the contract and
        // rewriting the persisted expiryMode preference on a chart click.
        expect(reconcileExpiry({ mode: 'future', expiry: '2026-08-14' }, all, '2026-08-14', 'near'))
            .toEqual({ mode: 'future', expiry: '2026-08-21' });
    });
    it('drops to 0DTE only when no future expiry remains', () => {
        expect(reconcileExpiry({ mode: 'future', expiry: '2026-09-18' }, ['2026-08-14'], '2026-08-14', 'near'))
            .toEqual({ mode: '0dte', expiry: '2026-08-14' });
    });
    it('uses defaultExpiry for a cold chain', () => {
        expect(reconcileExpiry({ mode: 'future', expiry: null }, all, '2026-08-12', 'far'))
            .toEqual({ mode: 'future', expiry: '2026-09-18' });
    });
    it('returns null for an empty chain', () => {
        expect(reconcileExpiry({ mode: 'future', expiry: '2026-09-18' }, [], '2026-08-12', 'near')).toBeNull();
    });
});

describe('reconcileStrike', () => {
    it('keeps an exact match', () => expect(reconcileStrike(95, [90, 95, 100])).toBe(95));
    it('clears rather than substituting a neighbour', () =>
        expect(reconcileStrike(93, [90, 95, 100])).toBeNull());
    it('clears when nothing was selected', () =>
        expect(reconcileStrike(null, [90, 95])).toBeNull());
});
