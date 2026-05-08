import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
    rollingMin,
    rollingMax,
    sma,
} from '../src/lib/marketcycle.js';

const here = dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(
    readFileSync(join(here, 'fixtures/mc-golden.json'), 'utf-8'),
) as Record<string, (number | null)[]>;

const opens = golden.opens.map((x) => x as number);

/** Compare two arrays elementwise, treating null/NaN as equal. */
function approxEq(actual: number[], expected: (number | null)[], tol = 1e-9): void {
    expect(actual).toHaveLength(expected.length);
    for (let i = 0; i < actual.length; i++) {
        const a = actual[i];
        const e = expected[i];
        if (e === null) {
            expect(Number.isNaN(a)).toBe(true);
        } else {
            expect(Number.isNaN(a)).toBe(false);
            expect(Math.abs(a - e)).toBeLessThan(tol);
        }
    }
}

describe('rollingMin / rollingMax', () => {
    it('rollingMin matches pandas rolling(5).min()', () => {
        approxEq(rollingMin(opens, 5), golden.rolling_min_5);
    });

    it('rollingMax matches pandas rolling(5).max()', () => {
        approxEq(rollingMax(opens, 5), golden.rolling_max_5);
    });

    it('returns NaN for indices < period - 1', () => {
        const out = rollingMin([1, 2, 3, 4, 5], 3);
        expect(Number.isNaN(out[0])).toBe(true);
        expect(Number.isNaN(out[1])).toBe(true);
        expect(out[2]).toBe(1);
        expect(out[3]).toBe(2);
        expect(out[4]).toBe(3);
    });
});

describe('sma', () => {
    it('matches pandas rolling(3).mean()', () => {
        approxEq(sma(opens, 3), golden.sma_3);
    });

    it('returns NaN for indices < period - 1', () => {
        const out = sma([1, 2, 3, 4, 5], 3);
        expect(Number.isNaN(out[0])).toBe(true);
        expect(Number.isNaN(out[1])).toBe(true);
        expect(out[2]).toBeCloseTo(2, 12);
        expect(out[3]).toBeCloseTo(3, 12);
        expect(out[4]).toBeCloseTo(4, 12);
    });
});

import { ewm } from '../src/lib/marketcycle.js';

describe('ewm', () => {
    it('matches pandas ewm(span=5).mean()', () => {
        approxEq(ewm(opens, 5), golden.ewm_span5, 1e-9);
    });

    it('handles a single leading NaN like pandas (ignore_na=False)', () => {
        // delta-style input: index 0 NaN, then values
        const xs = [NaN, 2, 4, 6, 8];
        const out = ewm(xs, 3); // span=3 -> alpha=0.5
        expect(Number.isNaN(out[0])).toBe(true);
        // After NaN, pandas with adjust=True, ignore_na=False:
        // The internal weight is scaled by (1-alpha) at the NaN slot but no
        // value contributes; the first valid output equals x[1] (=2).
        expect(out[1]).toBeCloseTo(2, 12);
        // y[2] = (0.5 * 2 + 1 * 4) / (0.5 + 1) = 5/1.5 ≈ 3.3333
        expect(out[2]).toBeCloseTo(3.3333333333, 9);
    });
});

import { rsi } from '../src/lib/marketcycle.js';

describe('rsi', () => {
    it('matches pandas-derived RSI(14)', () => {
        approxEq(rsi(opens, 14), golden.rsi_14, 1e-9);
    });
});

import { stochastic, dco, stockRSI } from '../src/lib/marketcycle.js';

describe('stochastic', () => {
    it('100 * (x - rollingMin) / (rollingMax - rollingMin)', () => {
        const xs = [1, 2, 3, 4, 5, 6, 7, 8];
        const out = stochastic(xs, 4);
        expect(Number.isNaN(out[0])).toBe(true);
        expect(Number.isNaN(out[2])).toBe(true);
        expect(out[3]).toBeCloseTo(100, 12);
        expect(out[7]).toBeCloseTo(100, 12);
    });
});

describe('dco', () => {
    it('returns [DCO, DCOs] aligned to input length', () => {
        const [dcoVal, dcos] = dco(opens, 14, 3);
        expect(dcoVal).toHaveLength(opens.length);
        expect(dcos).toHaveLength(opens.length);
        for (let i = 14; i < opens.length; i++) {
            expect(dcoVal[i]).toBeGreaterThanOrEqual(-1e-9);
            expect(dcoVal[i]).toBeLessThanOrEqual(100 + 1e-9);
        }
    });
});

describe('stockRSI', () => {
    it('returns [k, d] of input length', () => {
        const [k, d] = stockRSI(opens, 5, 5, 20, 3);
        expect(k).toHaveLength(opens.length);
        expect(d).toHaveLength(opens.length);
        const finiteCount = k.filter((v) => !Number.isNaN(v)).length;
        expect(finiteCount).toBeGreaterThan(20);
    });
});

import { marketCycle } from '../src/lib/marketcycle.js';

describe('marketCycle', () => {
    it('matches the Python MarketCycle.mc() output on the fixture', () => {
        approxEq(marketCycle(opens), golden.marketcycle, 1e-9);
    });

    it('returns NaN for the warmup head', () => {
        const out = marketCycle(opens);
        expect(Number.isNaN(out[0])).toBe(true);
        expect(Number.isNaN(out[10])).toBe(true);
    });
});
