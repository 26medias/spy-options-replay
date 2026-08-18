import { describe, it, expect } from 'vitest';
import {
    positionValue, groupValue, formatValue, signedDollars, positionDelta, formatQty, parseQty,
} from './portfolio';

/** How the panel composes the two: one holding's day move, ready to render. */
const dollarChange = (deltaPerShare: number | null, qty: number | null) =>
    signedDollars(positionDelta(deltaPerShare, qty));

describe('positionValue', () => {
    it('multiplies qty by price', () => {
        expect(positionValue(120, 183.42)).toBeCloseTo(22010.4, 4);
    });

    it('is null when either half is unknown', () => {
        // A missing quote must not render as $0 — that reads as "worthless",
        // not as "not loaded yet".
        expect(positionValue(120, null)).toBeNull();
        expect(positionValue(120, undefined)).toBeNull();
        expect(positionValue(null, 183.42)).toBeNull();
    });
});

describe('groupValue', () => {
    const values: Record<string, number | null> = { NVDA: 22010, AMD: 4705, SPY: null };

    it('sums only what is known', () => {
        expect(groupValue(['NVDA', 'AMD', 'SPY'], (s) => values[s] ?? null)).toBe(26715);
    });

    it('is null when NOTHING is known, not zero', () => {
        // Distinguishes "quotes still loading" from "you hold none of these".
        expect(groupValue(['SPY'], (s) => values[s] ?? null)).toBeNull();
        expect(groupValue([], () => null)).toBeNull();
    });
});

describe('formatValue', () => {
    it('drops cents and separates thousands', () => {
        expect(formatValue(22010.4)).toBe('$22,010');
        expect(formatValue(0.4)).toBe('$0');
    });

    it('compacts past a million so the column cannot overflow', () => {
        expect(formatValue(1_234_567)).toBe('$1.23M');
    });

    it('renders an unknown value as a dash', () => {
        expect(formatValue(null)).toBe('—');
        expect(formatValue(Number.NaN)).toBe('—');
    });
});

describe('dollarChange', () => {
    it('scales the per-share move by the shares held, signed', () => {
        expect(dollarChange(-0.7, 150)).toEqual({ display: '-$105', sign: -1 });
        expect(dollarChange(1.24, 100)).toEqual({ display: '+$124', sign: 1 });
    });

    it('separates thousands and compacts past a million', () => {
        expect(dollarChange(2.5, 1000).display).toBe('+$2,500');
        expect(dollarChange(12.5, 100_000).display).toBe('+$1.25M');
    });

    it('is blank, not a dash, when there is nothing to say', () => {
        // This cell is empty for every unheld symbol. A dash there would read as
        // "we could not compute it" on a row that simply has no position.
        expect(dollarChange(-0.69, null).display).toBe('');
        expect(dollarChange(null, 150).display).toBe('');
        expect(dollarChange(-0.69, 0).display).toBe('');
    });

    it('paints a sub-dollar move neutral, matching the percentage beside it', () => {
        // The percentage derives its sign from the rounded figure too, so a
        // red "-$0" next to a neutral "0.0%" is the disagreement being avoided.
        expect(dollarChange(-0.0001, 150)).toEqual({ display: '$0', sign: 0 });
    });

    it('totals a group through the same formatter as a row', () => {
        // The group header and its rows must round and sign identically —
        // a header summing to -$1 over rows that each show "$0" is the tell.
        const held: Record<string, number | null> = { NVDA: 124.5, AMD: -30.2, SPY: null };
        const total = groupValue(['NVDA', 'AMD', 'SPY'], (s) => held[s] ?? null);
        expect(signedDollars(total)).toEqual({ display: '+$94', sign: 1 });
    });

    it('says nothing for a group where no holding can be priced', () => {
        expect(signedDollars(groupValue(['SPY'], () => null))).toEqual({ display: '', sign: 0 });
    });
});

describe('formatQty', () => {
    it('trims trailing zeros off fractional shares', () => {
        expect(formatQty(120)).toBe('120');
        expect(formatQty(2.5)).toBe('2.5');
        expect(formatQty(2.5000001)).toBe('2.5');
    });

    it('renders no holding as an empty string, so the editor opens blank', () => {
        expect(formatQty(null)).toBe('');
    });
});

describe('parseQty', () => {
    it('reads a blank box as "clear the holding"', () => {
        expect(parseQty('')).toBe(0);
        expect(parseQty('   ')).toBe(0);
    });

    it('accepts separators and decimals', () => {
        expect(parseQty('1,200')).toBe(1200);
        expect(parseQty(' 2.5 ')).toBe(2.5);
    });

    it('returns undefined for input the store would reject', () => {
        // undefined, not 0: the caller keeps the editor open on it, and a
        // coerced zero would silently delete a real holding on a typo.
        expect(parseQty('abc')).toBeUndefined();
        expect(parseQty('-5')).toBeUndefined();
    });
});
