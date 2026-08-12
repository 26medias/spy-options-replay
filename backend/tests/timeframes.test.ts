import { describe, it, expect } from 'vitest';
import { windowFor, aggPath, isCompareTf, TF_SPEC, AGG_LIMIT } from '../src/lib/timeframes.js';

describe('isCompareTf', () => {
    it('accepts the six and rejects everything else', () => {
        for (const tf of ['1m', '15m', '1h', '1d', '7d', '30d']) expect(isCompareTf(tf)).toBe(true);
        for (const bad of ['minute', 'daily', '5m', '', 'D1']) expect(isCompareTf(bad)).toBe(false);
    });
});

describe('windowFor', () => {
    it('always ends on the requested date', () => {
        for (const tf of ['1m', '15m', '1h', '1d', '7d', '30d'] as const) {
            expect(windowFor(tf, '2026-08-10').to).toBe('2026-08-10');
        }
    });
    it('uses a 14-day intraday window for 1m and 60 for 15m/1h', () => {
        expect(windowFor('1m',  '2026-08-10').from).toBe('2026-07-27');
        expect(windowFor('15m', '2026-08-10').from).toBe('2026-06-11');
        expect(windowFor('1h',  '2026-08-10').from).toBe('2026-06-11');
    });

    it('keeps intraday windows inside the 50k base-minute scan budget', () => {
        // ~905 base minutes per trading day, ~0.7 trading days per calendar day.
        // Truncation must be exceptional, or the "history truncated" caveat is
        // permanently lit and stops meaning anything.
        for (const tf of ['15m', '1h'] as const) {
            const days = TF_SPEC[tf].lookbackDays * 0.7;
            expect(days * 905).toBeLessThan(AGG_LIMIT);
        }
    });
    it('uses five years for the day-based timeframes', () => {
        // 1826 days back covers 5 years including one leap day.
        expect(windowFor('1d',  '2026-08-10').from).toBe('2021-08-10');
        expect(windowFor('7d',  '2026-08-10').from).toBe('2021-08-10');
        expect(windowFor('30d', '2026-08-10').from).toBe('2021-08-10');
    });
    it('crosses a month and a year boundary correctly', () => {
        expect(windowFor('1m', '2026-01-05').from).toBe('2025-12-22');
    });
});

describe('aggPath', () => {
    it('maps each timeframe to its multiplier and timespan', () => {
        const w = { from: '2026-01-01', to: '2026-02-01' };
        expect(aggPath('SPY', '1m',  w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/1/minute/2026-01-01/2026-02-01');
        expect(aggPath('SPY', '15m', w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/15/minute/2026-01-01/2026-02-01');
        expect(aggPath('SPY', '1h',  w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/1/hour/2026-01-01/2026-02-01');
        expect(aggPath('SPY', '1d',  w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/1/day/2026-01-01/2026-02-01');
        expect(aggPath('SPY', '7d',  w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/7/day/2026-01-01/2026-02-01');
        expect(aggPath('SPY', '30d', w.from, w.to)).toBe('/v2/aggs/ticker/SPY/range/30/day/2026-01-01/2026-02-01');
    });
});

describe('TF_SPEC', () => {
    it('marks exactly the sub-daily timeframes intraday', () => {
        expect(TF_SPEC['1m'].intraday).toBe(true);
        expect(TF_SPEC['15m'].intraday).toBe(true);
        expect(TF_SPEC['1h'].intraday).toBe(true);
        expect(TF_SPEC['1d'].intraday).toBe(false);
        expect(TF_SPEC['7d'].intraday).toBe(false);
        expect(TF_SPEC['30d'].intraday).toBe(false);
    });
    it('pins the scan budget', () => { expect(AGG_LIMIT).toBe(50000); });
});
