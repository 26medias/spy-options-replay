import { Hono } from 'hono';
import { massive, isTruncated } from '../massive.js';
import { SYMBOL_RE } from '../lib/optionRefs.js';
import { cachedRef } from '../lib/refCache.js';

export const strikes = new Hono();

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const LIMIT = 1000;

strikes.get('/', async (c) => {
    const symbol = (c.req.query('symbol') ?? 'SPY').toUpperCase();
    const date = c.req.query('date') ?? '';
    const expiry = c.req.query('expiry') ?? '';
    const type = c.req.query('type') ?? 'call';

    if (!SYMBOL_RE.test(symbol)) return c.json({ message: 'invalid symbol' }, 400);
    if (!ISO_RE.test(date)) return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    if (!ISO_RE.test(expiry)) return c.json({ message: 'expiry must be YYYY-MM-DD' }, 400);
    if (type !== 'call' && type !== 'put') return c.json({ message: 'type must be call or put' }, 400);

    const out = await cachedRef(`str|${symbol}|${date}|${expiry}|${type}`, async () => {
        const res = await massive<{ strike_price: number }>(
            '/v3/reference/options/contracts',
            {
                underlying_ticker: symbol,
                expiration_date: expiry,
                contract_type: type,
                // Load-bearing (spec V12): the same expiration returns 129 strikes at
                // as_of=2025-01-15 and 0 at as_of=2026-08-10, because an expired
                // contract is not "current". Dropping this empties every historical
                // strike list with no error.
                as_of: date,
                limit: LIMIT,
                sort: 'strike_price',
                order: 'asc',
            },
            // The frontend aborts on every re-click; without the signal each abandoned
            // click leaves an upstream request running for the full REQUEST_TIMEOUT_MS.
            c.req.raw.signal,
        );

        const seen = new Set<number>();
        for (const r of res.results ?? []) seen.add(r.strike_price);
        return {
            strikes: [...seen].sort((a, b) => a - b),
            truncated: isTruncated(res, LIMIT) || (res.results?.length ?? 0) >= LIMIT,
        };
    });
    return c.json(out);
});
