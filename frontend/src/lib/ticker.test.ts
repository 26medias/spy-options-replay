import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildTicker, parseTicker, formatContract } from './ticker';

afterEach(() => vi.useRealTimers());

describe('parseTicker', () => {
    it('returns the underlying symbol alongside strike, type and expiry', () => {
        expect(parseTicker(buildTicker('SPY', 600, 'call', '2026-12-19')))
            .toMatchObject({ symbol: 'SPY', type: 'call', strike: 600, expiry: '2026-12-19' });
    });
});

describe('formatContract', () => {
    it('renders a same-year contract without the year', () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-07T12:00:00Z'));
        expect(formatContract(buildTicker('SPY', 600, 'call', '2026-12-19'))).toBe('SPY 600C 19 Dec');
    });
    it('appends the year when the expiry is not in the current year', () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-07T12:00:00Z'));
        expect(formatContract(buildTicker('SPY', 550, 'put', '2027-01-15'))).toBe('SPY 550P 15 Jan 2027');
    });
    it('keeps a fractional strike readable', () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-07T12:00:00Z'));
        expect(formatContract(buildTicker('SPY', 600.5, 'call', '2026-12-19'))).toBe('SPY 600.5C 19 Dec');
    });
    it('returns the raw string unchanged when it is not a valid OCC ticker', () => {
        expect(formatContract('NOT-A-TICKER')).toBe('NOT-A-TICKER');
    });
});
