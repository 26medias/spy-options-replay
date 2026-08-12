import type { Bar } from '../massive.js';

export interface IndexResult {
    bars: Bar[];
    /** Bars each member actually moved. Low coverage is reported, not hidden. */
    contributed: Map<string, number>;
    /** Timestamps of carry-forward bars — their MarketCycle must be NaN, not 50. */
    carried: Set<number>;
}

const finite = (n: number) => Number.isFinite(n);

/**
 * Equal-weight (or explicitly weighted) index, chain-linked from base 100.
 *
 * Two rules carry the correctness:
 *
 * 1. QUORUM GRID. Only timestamps where at least half the members printed become
 *    grid points, and leading below-quorum points are trimmed before anchoring.
 *    On a raw union grid a member printing on a fraction p of points contributes
 *    to only ~p² of bars, so thin names silently vanish: a member that DOUBLES
 *    can move the index by nothing, two thin members with disjoint prints yield a
 *    dead-flat 100 line, and one member's lone early bar becomes grid[0] and
 *    multiplicatively rescales the whole chain.
 *
 * 2. BOTH ENDPOINTS. A member contributes only if it has a bar at t AND at the
 *    previous grid point. That is what makes halts and late listings harmless — a
 *    member out for one bar is excluded from two, so its catch-up move never
 *    lands as a one-bar spike.
 *
 * `weights` is the extension point for the future weighting feature. It defaults
 * to 1 per member and is renormalised over whoever actually contributes.
 */
export function buildIndex(
    series: Map<string, Bar[]>,
    weights?: Map<string, number>,
): IndexResult {
    const symbols = [...series.keys()];
    const contributed = new Map<string, number>(symbols.map((s) => [s, 0]));
    const carried = new Set<number>();
    if (symbols.length === 0) return { bars: [], contributed, carried };

    const byTs = new Map<string, Map<number, Bar>>();
    const counts = new Map<number, number>();
    for (const [sym, bars] of series) {
        const m = new Map<number, Bar>();
        for (const bar of bars) {
            m.set(bar.t, bar);
            counts.set(bar.t, (counts.get(bar.t) ?? 0) + 1);
        }
        byTs.set(sym, m);
    }

    // Never exceed the member count. A one-symbol group would otherwise have no
    // timestamp reaching quorum and render "not enough overlapping data" forever,
    // when the right answer is simply that member's own chain-linked return.
    const quorum = Math.min(symbols.length, Math.max(2, Math.ceil(symbols.length / 2)));
    const grid = [...counts.entries()]
        .filter(([, n]) => n >= quorum)
        .map(([t]) => t)
        .sort((a, b) => a - b);

    if (grid.length === 0) return { bars: [], contributed, carried };

    const w = (s: string) => weights?.get(s) ?? 1;
    const volAt = (t: number) => {
        let v = 0;
        for (const sym of symbols) v += byTs.get(sym)!.get(t)?.v ?? 0;
        return v;
    };

    const out: Bar[] = [{ t: grid[0], o: 100, h: 100, l: 100, c: 100, v: volAt(grid[0]) }];

    for (let i = 1; i < grid.length; i++) {
        const t = grid[i];
        const tPrev = grid[i - 1];
        const prevC = out[i - 1].c;

        let W = 0;
        let rO = 0, rH = 0, rL = 0, rC = 0;
        for (const sym of symbols) {
            const cur = byTs.get(sym)!.get(t);
            const prev = byTs.get(sym)!.get(tPrev);
            if (!cur || !prev) continue;
            // Two-sided guard. Checking only the previous close lets a null high at
            // t produce NaN for the whole index bar — and NaN then removes ~15 MC
            // points around it, silently, because NaN entries are dropped not gapped.
            if (!finite(prev.c) || prev.c === 0) continue;
            if (!finite(cur.o) || !finite(cur.h) || !finite(cur.l) || !finite(cur.c)) continue;

            const ws = w(sym);
            W  += ws;
            rO += ws * (cur.o / prev.c - 1);
            rH += ws * (cur.h / prev.c - 1);
            rL += ws * (cur.l / prev.c - 1);
            rC += ws * (cur.c / prev.c - 1);
            contributed.set(sym, (contributed.get(sym) ?? 0) + 1);
        }

        if (W === 0) {
            carried.add(t);
            out.push({ t, o: prevC, h: prevC, l: prevC, c: prevC, v: volAt(t) });
            continue;
        }

        const o = prevC * (1 + rO / W);
        const h = prevC * (1 + rH / W);
        const l = prevC * (1 + rL / W);
        const c = prevC * (1 + rC / W);
        // The average of member highs is not the high of the average, so the raw
        // arithmetic can yield high < close, which renders as an inverted candle.
        out.push({
            t,
            o, c,
            h: Math.max(h, o, c),
            l: Math.min(l, o, c),
            v: volAt(t),
        });
    }

    return { bars: out, contributed, carried };
}
