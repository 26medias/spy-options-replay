import { Hono } from 'hono';
import { massive, isTruncated, type Bar } from '../massive.js';
import { AGG_LIMIT, TF_SPEC, aggPath, isCompareTf, windowFor } from '../lib/timeframes.js';
import { filterSession } from '../lib/session.js';
import { OCC_RE, expiryFromTicker } from '../lib/optionRefs.js';

export const optionSeries = new Hono();

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

optionSeries.get('/', async (c) => {
    const ticker = c.req.query('ticker') ?? '';
    const date = c.req.query('date') ?? '';
    const tf = c.req.query('tf') ?? '';

    if (!OCC_RE.test(ticker)) return c.json({ message: 'invalid option ticker' }, 400);
    if (!ISO_RE.test(date)) return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    if (!isCompareTf(tf)) return c.json({ message: 'invalid tf' }, 400);

    const expiry = expiryFromTicker(ticker)!;   // OCC_RE already matched
    const { from, to } = windowFor(tf, date);

    // Clipping `to` is safe: multi-day buckets start at `from` and step forward,
    // so a smaller `to` changes which buckets return, not where they start.
    const effectiveTo = to < expiry ? to : expiry;

    // A contract that expired before the window opens has nothing to return, and
    // asking upstream for an inverted range is a wasted round trip.
    if (from > effectiveTo) return c.json({ bars: [], expiry, truncated: false });

    const res = await massive<Bar>(
        aggPath(ticker, tf, from, effectiveTo),
        { limit: AGG_LIMIT, sort: 'desc', adjusted: 'true' },
        // The frontend aborts on every re-click; without the signal each
        // abandoned click leaves an upstream request running for the full
        // REQUEST_TIMEOUT_MS.
        c.req.raw.signal,
    );

    // `desc` makes scan overflow cost the OLDEST bars; setData demands ascending.
    const asc = (res.results ?? []).slice().reverse();
    const bars = TF_SPEC[tf].intraday ? filterSession(asc, tf) : asc;

    return c.json({ bars, expiry, truncated: isTruncated(res, AGG_LIMIT) });
});
