import { describe, it, expect } from 'vitest';
import { positionValue, groupValue, formatValue, formatQty, parseQty } from './portfolio';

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
