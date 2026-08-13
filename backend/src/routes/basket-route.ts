import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { massive, isTruncated, type Bar } from '../massive.js';
import { marketCycle } from '../lib/marketcycle.js';
import { buildIndex, buildPortfolio } from '../lib/basket.js';
import { windowFor, aggPath, isCompareTf, AGG_LIMIT, type CompareTf } from '../lib/timeframes.js';
import { filterSession } from '../lib/session.js';
import { SYMBOL_RE } from '../lib/optionRefs.js';

export const basket = new Hono();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** The user's 14 groups hold 181 unique symbols; the largest single group is 33. */
const MEMBER_CAP = 100;
const CONCURRENCY = 6;

export type MemberInfo = { symbol: string; bars: number; contributed: number };
export type SkippedEntry = {
    symbol: string;
    reason: 'cap' | 'no-data' | 'error' | 'invalid' | 'no-qty' | 'unpriceable';
    status?: number;
    message?: string;
};

/**
 * `qty` is `SYMBOL:N,SYMBOL:N`, not a bare list positionally matched to
 * `symbols`. Positional matching breaks the moment the route drops an invalid
 * ticker or applies the member cap: every quantity after the gap would shift by
 * one and be silently attributed to the wrong holding.
 */
function parseQty(raw: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const part of raw.split(',')) {
        if (!part) continue;
        const at = part.lastIndexOf(':');
        if (at < 0) continue;
        const symbol = part.slice(0, at).trim().toUpperCase();
        const n = Number(part.slice(at + 1));
        // Non-positive is not an error, it is "not a holding" — the same state
        // the frontend stores by deleting the row.
        if (!SYMBOL_RE.test(symbol) || !Number.isFinite(n) || n <= 0) continue;
        out.set(symbol, n);
    }
    return out;
}

type Fetched =
    | { symbol: string; ok: true; bars: Bar[]; truncated: boolean }
    | { symbol: string; ok: false; status?: number; message?: string };

/**
 * Worker pool. Deliberately not `Promise.all` over fixed chunks: that gates five
 * fast members behind one slow one, and at 100 members the stalls compound.
 */
async function pool<T, R>(
    items: T[],
    size: number,
    fn: (item: T) => Promise<R>,
    signal?: AbortSignal,
): Promise<R[]> {
    const out = new Array<R>(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
        for (;;) {
            if (signal?.aborted) return;
            const i = next++;
            if (i >= items.length) return;
            out[i] = await fn(items[i]);
        }
    });
    await Promise.all(workers);
    return out.filter((r) => r !== undefined);
}

basket.get('/', async (c) => {
    const raw = c.req.query('symbols') ?? '';
    const date = c.req.query('date') ?? '';
    const tf = c.req.query('tf') ?? '';

    if (!DATE_RE.test(date)) return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    if (!isCompareTf(tf)) return c.json({ message: 'unknown timeframe' }, 400);

    // Dedupe FIRST, then cap, so the same visual selection always yields the same
    // index regardless of the order the user ticked the groups.
    const requested = [...new Set(
        raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
    )];
    const all = requested.filter((s) => SYMBOL_RE.test(s));
    // Rejected symbols are REPORTED, not quietly removed: a smaller membership with
    // no explanation is the same silent misstatement of the basis the cap rule exists
    // to prevent. (Note SYMBOL_RE also rejects any ticker containing a digit.)
    const skipped: SkippedEntry[] = requested
        .filter((s) => !SYMBOL_RE.test(s))
        .map((symbol) => ({ symbol, reason: 'invalid' as const }));
    if (all.length === 0) return c.json({ message: 'symbols required' }, 400);

    const mode = c.req.query('mode') === 'portfolio' ? 'portfolio' : 'index';
    const qty = parseQty(c.req.query('qty') ?? '');

    // Filtered BEFORE the cap, so the cap bounds the holdings actually valued
    // rather than being spent on symbols that contribute nothing to the total.
    let eligible = all;
    if (mode === 'portfolio') {
        eligible = all.filter((s) => qty.has(s));
        for (const symbol of all) if (!qty.has(symbol)) skipped.push({ symbol, reason: 'no-qty' });
    }

    const members = eligible.slice(0, MEMBER_CAP);
    for (const symbol of eligible.slice(MEMBER_CAP)) skipped.push({ symbol, reason: 'cap' });

    // Nothing held in the selection is a legitimate empty result, not an error:
    // the tab renders "no holdings in these groups" from it.
    if (members.length === 0) {
        return c.json({
            mode, bars: [], mc: [], members: [], skipped, truncated: false,
            startedAt: null, limitedBy: null,
        });
    }

    const { from, to } = windowFor(tf as CompareTf, date);
    const signal = c.req.raw.signal;

    const results = await pool<string, Fetched>(members, CONCURRENCY, async (symbol) => {
        // The try/catch sits INSIDE the pooled task on purpose. Wrapping the pool
        // instead would let one rejection fail the whole request.
        try {
            const res = await massive<Bar>(
                aggPath(symbol, tf as CompareTf, from, to),
                { limit: AGG_LIMIT, sort: 'desc', adjusted: 'true' },
                signal,
                // Two attempts, not the default four: this runs once per member (up
                // to 100 at concurrency 6), and the route already isolates a failing
                // member as `skipped` rather than failing the index.
                2,
            );
            const bars = filterSession((res.results ?? []).slice().reverse(), tf as CompareTf);
            return { symbol, ok: true, bars, truncated: isTruncated(res, AGG_LIMIT) };
        } catch (e) {
            const status = e instanceof HTTPException ? e.status : undefined;
            const message = e instanceof Error ? e.message : String(e);
            return { symbol, ok: false, status, message };
        }
    }, signal);

    const failures = results.filter((r): r is Extract<Fetched, { ok: false }> => !r.ok);
    // A bad MASSIVE_API_KEY or a rate limit hits every member identically. Swallowing
    // that per-member would return 200 with an empty index and no hint of the cause,
    // while /series — which does not swallow — surfaces the real status. The two
    // panes would then contradict each other about the same failure.
    if (results.length > 0 && failures.length === results.length) {
        const first = failures[0];
        // "the SAME status" — without this, one delisted ticker returning 404 at
        // index 0 alongside 99 × 401 would escalate as a 404, or not at all.
        const uniform = failures.every((f) => f.status === first.status);
        if (uniform && first.status && first.status !== 404) {
            throw new HTTPException(first.status as 400 | 401 | 403 | 429 | 500, {
                message: first.message ?? 'upstream request failed',
            });
        }
    }

    const series = new Map<string, Bar[]>();
    let truncated = false;
    for (const r of results) {
        if (!r.ok) {
            skipped.push({ symbol: r.symbol, reason: 'error', status: r.status, message: r.message });
            continue;
        }
        if (r.bars.length === 0) {
            skipped.push({ symbol: r.symbol, reason: 'no-data' });
            continue;
        }
        series.set(r.symbol, r.bars);
        truncated = truncated || r.truncated;
    }

    let bars: Bar[];
    let contributed: Map<string, number>;
    let carried: Set<number>;
    let startedAt: number | null = null;
    let limitedBy: string | null = null;

    if (mode === 'portfolio') {
        const r = buildPortfolio(series, qty);
        bars = r.bars;
        contributed = r.contributed;
        // Every portfolio grid point has at least one member printing, by
        // construction — the grid IS the union of member timestamps. So there is
        // no carry-forward bar in the index's sense (a step nobody moved on), and
        // MarketCycle applies to the whole series.
        carried = new Set<number>();
        startedAt = r.startedAt;
        limitedBy = r.limitedBy;
        for (const symbol of r.unpriceable) skipped.push({ symbol, reason: 'unpriceable' });
    } else {
        ({ bars, contributed, carried } = buildIndex(series));
    }

    // Carry-forward bars must NOT emit a MarketCycle value: marketCycle() on a flat
    // run returns exactly 50.0, which reads as a confident neutral cycle where
    // there is actually no data.
    const values = marketCycle(bars.map((b) => b.o));
    const mc: { t: number; v: number }[] = [];
    for (let i = 0; i < bars.length; i++) {
        if (Number.isNaN(values[i])) continue;
        if (carried.has(bars[i].t)) continue;
        mc.push({ t: bars[i].t, v: values[i] });
    }

    const memberInfo: MemberInfo[] = [...series.entries()].map(([symbol, b]) => ({
        symbol,
        bars: b.length,
        contributed: contributed.get(symbol) ?? 0,
    }));

    return c.json({ mode, bars, mc, members: memberInfo, skipped, truncated, startedAt, limitedBy });
});
