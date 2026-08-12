import { Hono } from 'hono';
import { massive, isTruncated, type Bar } from '../massive.js';
import { marketCycle } from '../lib/marketcycle.js';
import { windowFor, aggPath, isCompareTf, AGG_LIMIT } from '../lib/timeframes.js';
import { filterSession } from '../lib/session.js';
/** Same rule /index applies. `symbol` is interpolated into the upstream path,
 *  which carries MASSIVE_API_KEY — an unvalidated value is a path-injection
 *  surface onto other upstream endpoints. */
import { SYMBOL_RE } from '../lib/optionRefs.js';

export const series = new Hono();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type McPoint = { t: number; v: number };

series.get('/', async (c) => {
    const symbol = (c.req.query('symbol') ?? '').trim().toUpperCase();
    const date = c.req.query('date') ?? '';
    const tf = c.req.query('tf') ?? '';

    if (!SYMBOL_RE.test(symbol)) return c.json({ message: 'symbol required' }, 400);
    if (!DATE_RE.test(date)) return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    if (!isCompareTf(tf)) return c.json({ message: 'unknown timeframe' }, 400);

    const { from, to } = windowFor(tf, date);
    const res = await massive<Bar>(
        aggPath(symbol, tf, from, to),
        { limit: AGG_LIMIT, sort: 'desc', adjusted: 'true' },
        c.req.raw.signal,
    );

    // Upstream sorts desc so that overflow costs the OLDEST bars rather than the
    // newest; lightweight-charts needs ascending, so reverse before anything else.
    const bars = filterSession((res.results ?? []).slice().reverse(), tf);

    const values = marketCycle(bars.map((b) => b.o));
    const mc: McPoint[] = [];
    for (let i = 0; i < bars.length; i++) {
        if (!Number.isNaN(values[i])) mc.push({ t: bars[i].t, v: values[i] });
    }

    return c.json({ bars, mc, truncated: isTruncated(res, AGG_LIMIT) });
});
