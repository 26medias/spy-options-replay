import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { massive, isTruncated, type Bar } from '../massive.js';
import { marketCycle } from '../lib/marketcycle.js';
import { buildIndex } from '../lib/basket.js';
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
    reason: 'cap' | 'no-data' | 'error' | 'invalid';
    status?: number;
    message?: string;
};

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

    const members = all.slice(0, MEMBER_CAP);
    for (const symbol of all.slice(MEMBER_CAP)) skipped.push({ symbol, reason: 'cap' });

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

    const { bars, contributed, carried } = buildIndex(series);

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

    return c.json({ bars, mc, members: memberInfo, skipped, truncated });
});
