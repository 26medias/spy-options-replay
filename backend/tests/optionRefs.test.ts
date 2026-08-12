import { describe, it, expect } from 'vitest';
import { SYMBOL_RE, OCC_RE, expiryFromTicker, discoveryWindow } from '../src/lib/optionRefs.js';

describe('SYMBOL_RE', () => {
    it('accepts plain and dotted tickers', () => {
        for (const s of ['SPY', 'BRK.B', 'F', 'GOOGL']) expect(SYMBOL_RE.test(s)).toBe(true);
    });
    it('rejects lowercase, digits and overlong input', () => {
        for (const s of ['spy', 'BB99BB', 'TOOLONGSYMBOL', '']) expect(SYMBOL_RE.test(s)).toBe(false);
    });
});

describe('OCC_RE / expiryFromTicker', () => {
    it('accepts what buildTicker emits, including a dotted underlying', () => {
        expect(OCC_RE.test('O:SPY260918C00600000')).toBe(true);
        // frontend buildTicker interpolates the symbol verbatim, so a dotted
        // underlying reaches the route as-is. parseTicker's own regex omits the
        // dot; the two must not disagree about what is valid.
        expect(OCC_RE.test('O:BRK.B260918C00600000')).toBe(true);
    });
    it('rejects malformed tickers', () => {
        for (const t of ['SPY260918C00600000', 'O:SPY26091C00600000', 'O:SPY260918X00600000', 'O:SPY260918C0060000'])
            expect(OCC_RE.test(t)).toBe(false);
    });
    it('extracts the expiry as an ISO date', () => {
        expect(expiryFromTicker('O:SPY260918C00600000')).toBe('2026-09-18');
        expect(expiryFromTicker('O:BRK.B240105P00400000')).toBe('2024-01-05');
    });
    it('returns null rather than a bogus date for junk', () => {
        expect(expiryFromTicker('nonsense')).toBeNull();
    });
});

describe('discoveryWindow', () => {
    it('uses 2% when that exceeds the $2.50 floor', () => {
        expect(discoveryWindow(640)).toEqual({ lo: 627.2, hi: 652.8 });
    });
    it('uses the $2.50 floor on a cheap stock, where 2% would be $0.04', () => {
        // PLUG at $2.11: +/-2% is +/-$0.04 and would miss every listed strike.
        expect(discoveryWindow(2.11)).toEqual({ lo: 0.01, hi: 4.61 });
    });
    it('never returns a non-positive lower bound', () => {
        expect(discoveryWindow(1).lo).toBeGreaterThan(0);
    });
    it('rounds to cents so the query string stays stable', () => {
        const w = discoveryWindow(95.89);
        expect(w).toEqual({ lo: 93.39, hi: 98.39 });
    });
});
