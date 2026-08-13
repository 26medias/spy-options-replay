import { describe, it, expect } from 'vitest';
import { buildIndex, buildPortfolio } from '../src/lib/basket.js';
import type { Bar } from '../src/massive.js';

/** Flat bar at price p; o=h=l=c keeps hand-computation obvious. */
const b = (t: number, p: number): Bar => ({ t, o: p, h: p, l: p, c: p, v: 10 });

describe('buildIndex — base case', () => {
    it('anchors at 100 and chain-links the equal-weight average return', () => {
        // A: 100 → 110 (+10%).  B: 50 → 55 (+10%).  Equal weight → +10%.
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 110)]],
            ['B', [b(1, 50),  b(2, 55)]],
        ]));
        expect(bars).toHaveLength(2);
        expect(bars[0].c).toBe(100);
        expect(bars[1].c).toBeCloseTo(110, 10);
    });

    it('averages divergent moves rather than following either', () => {
        // A: +20%, B: -10% → mean +5%.
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 120)]],
            ['B', [b(1, 100), b(2, 90)]],
        ]));
        expect(bars[1].c).toBeCloseTo(105, 10);
    });

    it('honours explicit weights', () => {
        // A weight 3 (+20%), B weight 1 (-20%) → (3*0.2 + 1*-0.2)/4 = +10%.
        const { bars } = buildIndex(
            new Map([['A', [b(1, 100), b(2, 120)]], ['B', [b(1, 100), b(2, 80)]]]),
            new Map([['A', 3], ['B', 1]]),
        );
        expect(bars[1].c).toBeCloseTo(110, 10);
    });
});

describe('buildIndex — gaps', () => {
    it('excludes a halted member from BOTH adjacent bars so its catch-up never spikes', () => {
        // B is missing at t=2. Its t=2→t=3 move must not land anywhere.
        const { bars, contributed } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 100), b(3, 100), b(4, 100)]],
            ['B', [b(1, 100),            b(3, 200), b(4, 200)]],
            ['C', [b(1, 100), b(2, 100), b(3, 100), b(4, 100)]],
        ]));
        // A and C are flat throughout; B contributes to neither t=2 nor t=3.
        expect(bars.map((x) => x.c)).toEqual([100, 100, 100, 100]);
        expect(contributed.get('B')).toBe(1);   // only t=4
    });

    it('lets a late listing join without a step change', () => {
        // Three members so the grid survives quorum; B first prints at t=3.
        const { bars, contributed } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 110), b(3, 121)]],
            ['C', [b(1, 100), b(2, 110), b(3, 121)]],
            ['B', [                       b(3, 500)]],
        ]));
        // B has no t=2 bar, so it cannot contribute at t=3; the index tracks A and C.
        expect(bars[1].c).toBeCloseTo(110, 10);
        expect(bars[2].c).toBeCloseTo(121, 10);
        expect(contributed.get('B')).toBe(0);
    });
});

describe('buildIndex — chain-link vs rebase', () => {
    it('chain-links rather than rebasing — they differ once a move reverses', () => {
        // A: 100 → 200 → 100.  B: flat 100.
        //   chain-link:         +50%, then −25%  → 100, 150, 112.5
        //   rebase-and-average:                  → 100, 150, 100    ← a wrong impl
        //
        // EVERY single-step test is blind to this: with one contributing step the
        // two methods are algebraically identical. This is the only thing guarding
        // the user's locked decision, and the reason basket.ts is its own module.
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 200), b(3, 100)]],
            ['B', [b(1, 100), b(2, 100), b(3, 100)]],
        ]));
        expect(bars[1].c).toBeCloseTo(150, 10);
        expect(bars[2].c).toBeCloseTo(112.5, 10);
    });
});

describe('buildIndex — quorum grid', () => {
    it('drops timestamps below quorum instead of letting one member drive them', () => {
        // 4 members. QUORUM = max(2, ceil(4/2)) = 2. t=2 has only A → dropped.
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), b(2, 999), b(3, 100)]],
            ['B', [b(1, 100),            b(3, 100)]],
            ['C', [b(1, 100),            b(3, 100)]],
            ['D', [b(1, 100),            b(3, 100)]],
        ]));
        expect(bars.map((x) => x.t)).toEqual([1, 3]);
        expect(bars[1].c).toBeCloseTo(100, 10);   // A's 999 outlier never enters
    });

    it('trims leading below-quorum points so a lone early bar cannot rescale the chain', () => {
        // ODD prints alone at t=1 and jumps +40%. Anchoring there would rescale
        // the entire index permanently.
        const { bars } = buildIndex(new Map([
            ['ODD', [b(1, 100), b(2, 140), b(3, 140)]],
            ['X',   [           b(2, 100), b(3, 100)]],
            ['Y',   [           b(2, 100), b(3, 100)]],
        ]));
        expect(bars[0].t).toBe(2);          // grid starts at quorum, not at t=1
        expect(bars[0].c).toBe(100);
        expect(bars[1].c).toBeCloseTo(100, 10);
    });

    it('is dead-flat-proof: two members with disjoint prints yield no grid, not a fake line', () => {
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), b(3, 133)]],
            ['B', [b(2, 100), b(4, 40)]],
        ]));
        expect(bars).toHaveLength(0);   // no timestamp reaches quorum
    });
});

describe('buildIndex — malformed data', () => {
    it('excludes a member with a non-finite field at t, from that bar only', () => {
        const bad: Bar = { t: 2, o: 100, h: NaN, l: 100, c: 100, v: 1 };
        const { bars, contributed } = buildIndex(new Map([
            ['A', [b(1, 100), bad,       b(3, 100)]],
            ['B', [b(1, 100), b(2, 110), b(3, 110)]],
            ['C', [b(1, 100), b(2, 110), b(3, 110)]],
        ]));
        // No NaN may reach the output: rollingMin/rollingMax/sma return NaN for any
        // window containing one, so a single poisoned bar silently removes ~15 MC
        // points — dropped, not gapped, so it never looks like missing data.
        for (const x of bars) {
            for (const v of [x.o, x.h, x.l, x.c]) expect(Number.isFinite(v)).toBe(true);
        }
        // Excluded at t=2 only. The bad bar's CLOSE is valid, so it remains a legal
        // denominator at t=3 — "from that bar only" is the intended behaviour.
        expect(contributed.get('A')).toBe(1);
    });

    it('skips a member whose previous close is zero', () => {
        const zero: Bar = { t: 1, o: 0, h: 0, l: 0, c: 0, v: 1 };
        const { bars } = buildIndex(new Map([
            ['A', [zero,      b(2, 100)]],
            ['B', [b(1, 100), b(2, 110)]],
            ['C', [b(1, 100), b(2, 110)]],
        ]));
        expect(bars[1].c).toBeCloseTo(110, 10);   // A contributes nothing; B and C are +10%
        expect(Number.isFinite(bars[1].c)).toBe(true);
    });
});

describe('buildIndex — candle shape', () => {
    it('repairs a malformed member bar whose high is below its close', () => {
        // With WELL-FORMED members the clamp can never fire: every member shares
        // the denominator c[tPrev] and the same weight, so rH >= rC whenever
        // h_s >= c_s, and the index candle is valid by construction. An inverted
        // member bar from upstream is the only case this guards — so that is what
        // the test feeds it, rather than asserting a condition already true.
        const { bars } = buildIndex(new Map([
            ['A', [b(1, 100), { t: 2, o: 100, h: 90, l: 80, c: 120, v: 1 }]],
            ['B', [b(1, 100), { t: 2, o: 100, h: 90, l: 80, c: 120, v: 1 }]],
        ]));
        const x = bars[1];
        expect(x.c).toBeCloseTo(120, 10);
        expect(x.h).toBe(Math.max(x.o, x.c));       // raw high was 90 — clamped up to 120
        expect(x.l).toBeLessThanOrEqual(Math.min(x.o, x.c));
    });

    it('carries forward flat and records the timestamp when nobody contributes', () => {
        // t=2 reaches quorum (A and B both print) but both have a zero prev close,
        // so no member can produce a return.
        const z = (t: number): Bar => ({ t, o: 0, h: 0, l: 0, c: 0, v: 1 });
        const { bars, carried } = buildIndex(new Map([
            ['A', [z(1), b(2, 100)]],
            ['B', [z(1), b(2, 100)]],
        ]));
        expect(bars[1].c).toBe(bars[0].c);
        expect(carried.has(bars[1].t)).toBe(true);
    });
});

describe('buildIndex — degenerate inputs', () => {
    it('indexes a single-member group instead of rendering it empty forever', () => {
        // quorum must never exceed the member count. A group holding one symbol —
        // or a selection where only one member returns data — is a real case.
        const { bars } = buildIndex(new Map([['A', [b(1, 100), b(2, 130)]]]));
        expect(bars).toHaveLength(2);
        expect(bars[1].c).toBeCloseTo(130, 10);
    });

    it('returns nothing for an empty map', () => {
        expect(buildIndex(new Map()).bars).toEqual([]);
    });
    it('returns the single anchor bar for a one-point grid', () => {
        const { bars } = buildIndex(new Map([['A', [b(1, 100)]], ['B', [b(1, 50)]]]));
        expect(bars).toHaveLength(1);
        expect(bars[0].c).toBe(100);
    });
});

describe('buildPortfolio', () => {
    const q = (o: Record<string, number>) => new Map(Object.entries(o));

    it('values holdings in dollars, not as an index from 100', () => {
        // 2 × $100 + 10 × $50 = $700, then 2 × $110 + 10 × $50 = $720.
        const { bars } = buildPortfolio(new Map([
            ['A', [b(1, 100), b(2, 110)]],
            ['B', [b(1, 50), b(2, 50)]],
        ]), q({ A: 2, B: 10 }));
        expect(bars.map((x) => x.c)).toEqual([700, 720]);
    });

    it('carries a stale holding forward instead of dropping it', () => {
        // B does not print at t=2. It is still owned and still worth its last
        // close — excluding it (what the index's quorum does) would show the
        // portfolio shrinking by $500 because a thin name went quiet.
        const { bars, contributed } = buildPortfolio(new Map([
            ['A', [b(1, 100), b(2, 110), b(3, 120)]],
            ['B', [b(1, 50), b(3, 60)]],
        ]), q({ A: 2, B: 10 }));
        expect(bars.map((x) => x.c)).toEqual([700, 720, 840]);
        expect(contributed.get('B')).toBe(2);   // carried bars are not contributions
    });

    it('starts where EVERY holding can be priced, and says who set the bound', () => {
        // B lists at t=3. Valuing t=1..2 as A alone would draw a line that leaps
        // upward the moment B appears, which reads as a gain that never happened.
        const { bars, startedAt, limitedBy } = buildPortfolio(new Map([
            ['A', [b(1, 100), b(2, 100), b(3, 100)]],
            ['B', [b(3, 50)]],
        ]), q({ A: 2, B: 10 }));
        expect(startedAt).toBe(3);
        expect(limitedBy).toBe('B');
        expect(bars.map((x) => x.t)).toEqual([3]);
        expect(bars[0].c).toBe(700);
    });

    it('ignores symbols with no quantity, and reports ones it cannot price', () => {
        const { bars, unpriceable } = buildPortfolio(new Map([
            ['A', [b(1, 100)]],
            ['B', [b(1, 50)]],                                   // held, but no qty
            ['C', [{ t: 1, o: NaN, h: NaN, l: NaN, c: NaN, v: 0 }]],
        ]), q({ A: 2, C: 5 }));
        expect(bars[0].c).toBe(200);        // A only — B is not a holding
        expect(unpriceable).toEqual(['C']);
    });

    it('never emits an inverted candle', () => {
        // Members do not peak together, so the sum of highs can fall below the
        // sum of closes; unclamped that draws a candle with high < close.
        const { bars } = buildPortfolio(new Map([
            ['A', [b(1, 100), { t: 2, o: 100, h: 101, l: 90, c: 100, v: 1 }]],
            ['B', [b(1, 100), { t: 2, o: 100, h: 130, l: 99, c: 130, v: 1 }]],
        ]), q({ A: 1, B: 1 }));
        for (const x of bars) {
            expect(x.h).toBeGreaterThanOrEqual(Math.max(x.o, x.c));
            expect(x.l).toBeLessThanOrEqual(Math.min(x.o, x.c));
        }
    });

    it('returns nothing rather than a partial total when no holding has a qty', () => {
        const { bars, startedAt } = buildPortfolio(new Map([['A', [b(1, 100)]]]), q({}));
        expect(bars).toEqual([]);
        expect(startedAt).toBeNull();
    });

    it('scales linearly with quantity', () => {
        const series = new Map([['A', [b(1, 100), b(2, 110)]]]);
        const one = buildPortfolio(series, q({ A: 1 })).bars.map((x) => x.c);
        const ten = buildPortfolio(series, q({ A: 10 })).bars.map((x) => x.c);
        expect(ten).toEqual(one.map((v) => v * 10));
    });

    it('supports fractional shares', () => {
        const { bars } = buildPortfolio(new Map([['A', [b(1, 100)]]]), q({ A: 2.5 }));
        expect(bars[0].c).toBe(250);
    });
});
