import { describe, it, expect } from 'vitest';
import { planSeriesUpdate, DEFAULT_MAX_TAIL, type Plan } from './chartDiff';

const b = (t: number, v = t) => ({ time: t, value: v });
/** Exactly the key set `b()` emits, minus `time`. Components pass their own
 *  mapper's FULL key set — a subset makes changes to the omitted key invisible. */
const FIELDS = ['value'] as const;

describe('planSeriesUpdate', () => {
    it('setDatas on first paint', () => {
        expect(planSeriesUpdate([], [b(1)], FIELDS)).toMatchObject({ kind: 'setData', reason: 'first' });
    });

    it('replaces the last bar in place', () => {
        expect(planSeriesUpdate([b(1), b(2)], [b(1), b(2, 99)], FIELDS))
            .toEqual({ kind: 'update', tail: [b(2, 99)] });
    });

    it('appends new bars ascending', () => {
        expect(planSeriesUpdate([b(1), b(2)], [b(1), b(2), b(3), b(4)], FIELDS))
            .toEqual({ kind: 'update', tail: [b(2), b(3), b(4)] });
    });

    // The live case. `next.slice(prev.length)` yields [b(3)] and the chart keeps
    // the stale b(2) forever.
    it('includes a MUTATED last bar alongside appends', () => {
        expect(planSeriesUpdate([b(1), b(2)], [b(1), b(2, 99), b(3)], FIELDS))
            .toEqual({ kind: 'update', tail: [b(2, 99), b(3)] });
    });

    it('rewrites the last bar even when nothing changed', () => {
        // Not a no-op, and deliberately so: it costs one update() on the
        // library's fast path and fires no range event.
        expect(planSeriesUpdate([b(1), b(2)], [b(1), b(2)], FIELDS))
            .toEqual({ kind: 'update', tail: [b(2)] });
    });

    it('falls back to setData when the window front-trims', () => {
        expect(planSeriesUpdate([b(1), b(2), b(3)], [b(2), b(3), b(4)], FIELDS))
            .toMatchObject({ kind: 'setData', reason: 'front-trim' });
    });

    it('falls back to setData when the series shrinks', () => {
        expect(planSeriesUpdate([b(1), b(2), b(3)], [b(1), b(2)], FIELDS))
            .toMatchObject({ kind: 'setData', reason: 'shrink' });
    });

    it('falls back to setData when an interior bar was revised', () => {
        expect(planSeriesUpdate([b(1), b(2), b(3)], [b(1, 50), b(2), b(3)], FIELDS))
            .toMatchObject({ kind: 'setData', reason: 'interior' });
    });

    // Equal length, front unchanged, interior loop stops one short — so without
    // the withdrawal check the planner says `update` and the chart keeps t3
    // forever. Reachable on the watchlist tab: the index's quorum grid can drop
    // its newest point below quorum while a newer timestamp arrives.
    it('setDatas when the last known bar was WITHDRAWN', () => {
        expect(planSeriesUpdate([b(1), b(2), b(3)], [b(1), b(2), b(4)], FIELDS))
            .toMatchObject({ kind: 'setData', reason: 'interior' });
    });

    it('setDatas when the last known bar was withdrawn and the series grew', () => {
        expect(planSeriesUpdate([b(1), b(2), b(3)], [b(1), b(2), b(4), b(5)], FIELDS))
            .toMatchObject({ kind: 'setData', reason: 'interior' });
    });

    // The one that would have shipped a no-op feature. Two sides built by
    // DIFFERENT mappers, so key order diverges exactly as series.data() does
    // against authored rows. Red under JSON.stringify, green field-wise.
    it('compares by field, not by key order', () => {
        const authored = [{ time: 1, value: 10 }, { time: 2, value: 20 }];
        const reordered = [{ value: 10, time: 1 }, { value: 20, time: 2 }] as typeof authored;
        expect(planSeriesUpdate(reordered, authored, FIELDS))
            .toEqual({ kind: 'update', tail: [{ time: 2, value: 20 }] });
    });

    it('skips a non-ascending payload rather than applying it', () => {
        expect(planSeriesUpdate([b(1)], [b(1), b(3), b(2)], FIELDS))
            .toEqual({ kind: 'skip', reason: 'invalid' });
    });

    it('skips a payload with duplicate timestamps', () => {
        expect(planSeriesUpdate([b(1)], [b(1), b(2), b(2)], FIELDS))
            .toEqual({ kind: 'skip', reason: 'invalid' });
    });

    // A NaN throws an assertion in the DEVELOPMENT build of lightweight-charts
    // (which is what vitest resolves) and is silently coerced to null in the
    // production build that ships. MC payloads are already NaN-free on the wire
    // — this is defence in depth, so do not delete it believing the backend
    // strip is permanent, nor relax the strip believing this absorbs it.
    it('skips a payload containing a non-finite value', () => {
        expect(planSeriesUpdate([b(1)], [b(1), { time: 2, value: NaN }], FIELDS))
            .toEqual({ kind: 'skip', reason: 'invalid' });
    });

    it('skips an empty payload against a non-empty series', () => {
        expect(planSeriesUpdate([b(1), b(2)], [], FIELDS)).toEqual({ kind: 'skip', reason: 'invalid' });
    });

    // `tail` includes prev.at(-1), so maxTail=8 permits SEVEN appends.
    it('permits exactly maxTail-1 appends', () => {
        const prev = [b(1)];
        const seven = [b(1), ...Array.from({ length: 7 }, (_, i) => b(i + 2))];
        const eight = [...seven, b(9)];
        expect(planSeriesUpdate(prev, seven, FIELDS)).toMatchObject({ kind: 'update' });
        expect(planSeriesUpdate(prev, eight, FIELDS)).toMatchObject({ kind: 'setData', reason: 'gap' });
        expect(DEFAULT_MAX_TAIL).toBe(8);
    });
});

describe('planSeriesUpdate — applying the plan reproduces next', () => {
    type Row = { time: number; value: number };

    function apply(prev: Row[], plan: Plan<Row>): Row[] {
        if (plan.kind === 'setData') return [...plan.data];
        if (plan.kind === 'skip') return [...prev];
        const out = [...prev];
        for (const row of plan.tail) {
            const i = out.findIndex((x) => x.time === row.time);
            if (i === -1) out.push(row); else out[i] = row;
        }
        return out;
    }

    // The previous version of this test generated `update` on 2000 of 2000 steps
    // — zero setData, zero skip — so it could not go red if any fallback guard
    // were deleted. It was the tail rule tested twice under the name of an
    // equivalence proof. This one generates every branch and asserts the
    // distribution actually covered each, so it fails if the generator drifts
    // back to only-appends.
    it('holds across randomised sequences that exercise every branch', () => {
        const seen = new Set<string>();
        let seed = 12345;
        const rnd = () => {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            return seed / 0x7fffffff;
        };

        for (let run = 0; run < 400; run += 1) {
            let prev: Row[] = Array.from({ length: 3 + Math.floor(rnd() * 4) }, (_, i) => b(i + 1));
            for (let step = 0; step < 8; step += 1) {
                let next = prev.map((x) => ({ ...x }));
                const roll = rnd();
                if (roll < 0.35) {
                    // mutate last and/or append — may do BOTH in one step
                    if (rnd() < 0.6 && next.length) next[next.length - 1].value = Math.floor(rnd() * 1000);
                    const appends = Math.floor(rnd() * 3);
                    for (let a = 0; a < appends; a += 1) next.push(b(next[next.length - 1].time + 1, Math.floor(rnd() * 1000)));
                } else if (roll < 0.5) {
                    next = next.slice(1).concat(b(next[next.length - 1].time + 1));   // front-trim
                } else if (roll < 0.62) {
                    next = next.slice(0, -1);                                         // shrink
                } else if (roll < 0.74) {
                    next[0] = { ...next[0], value: next[0].value + 1 };               // interior
                } else if (roll < 0.84) {
                    next[next.length - 1] = b(next[next.length - 1].time + 5);        // withdrawal
                } else if (roll < 0.92) {
                    next = [...next, b(next[next.length - 1].time)];                  // duplicate
                } else {
                    next = [];                                                        // empty
                }

                const plan = planSeriesUpdate(prev, next, FIELDS);
                seen.add(plan.kind === 'setData' ? `setData/${plan.reason}` : plan.kind);

                const applied = apply(prev, plan);
                if (plan.kind === 'skip') expect(applied).toEqual(prev);
                else expect(applied).toEqual(next);

                prev = applied.length ? applied : [b(1)];
            }
        }

        // If the generator ever stops producing a branch, this fails rather than
        // silently narrowing back into a tail-rule-only test.
        for (const branch of ['update', 'skip', 'setData/front-trim', 'setData/shrink', 'setData/interior']) {
            expect(seen).toContain(branch);
        }
    });
});

describe('planSeriesUpdate — real row shapes', () => {
    it('diffs candle rows by their own field set', () => {
        const c = (t: number, close: number) => ({ time: t, open: 1, high: 2, low: 0, close });
        const F = ['open', 'high', 'low', 'close'];
        expect(planSeriesUpdate([c(1, 5), c(2, 6)], [c(1, 5), c(2, 7)], F))
            .toEqual({ kind: 'update', tail: [c(2, 7)] });
        expect(planSeriesUpdate([c(1, 5), c(2, 6)], [c(1, 9), c(2, 6)], F))
            .toMatchObject({ kind: 'setData', reason: 'interior' });
    });

    it('detects a colour-only change when colour is in the field set', () => {
        // Omitting `color` here would make this change invisible forever, which
        // is why `fields` must be the mapper's full emitted key set.
        const h = (t: number, color: string) => ({ time: t, value: 10, color });
        const F = ['value', 'color'];
        expect(planSeriesUpdate([h(1, 'red'), h(2, 'red')], [h(1, 'red'), h(2, 'green')], F))
            .toEqual({ kind: 'update', tail: [h(2, 'green')] });
        expect(planSeriesUpdate([h(1, 'red'), h(2, 'red')], [h(1, 'green'), h(2, 'red')], F))
            .toMatchObject({ kind: 'setData', reason: 'interior' });
    });

    it('treats conditionally-absent keys as equal', () => {
        // Area rows carry topColor only after entry; undefined === undefined.
        const rows = [{ time: 1, value: 1 }, { time: 2, value: 2 }];
        expect(planSeriesUpdate(rows, [{ time: 1, value: 1 }, { time: 2, value: 2 }], ['value', 'topColor']))
            .toMatchObject({ kind: 'update' });
    });
});
