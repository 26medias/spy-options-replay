import { Hono } from 'hono';
import { massive, isTruncated } from '../massive.js';
import { SYMBOL_RE, discoveryWindow } from '../lib/optionRefs.js';
import { cachedRef } from '../lib/refCache.js';

export const expirations = new Hono();

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const LIMIT = 1000;

type Contract = { expiration_date: string };

expirations.get('/', async (c) => {
    const symbol = (c.req.query('symbol') ?? '').toUpperCase();
    const date = c.req.query('date') ?? '';
    const near = Number(c.req.query('near'));

    if (!SYMBOL_RE.test(symbol)) return c.json({ message: 'invalid symbol' }, 400);
    if (!ISO_RE.test(date)) return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    if (!Number.isFinite(near) || near <= 0) return c.json({ message: 'near must be a positive number' }, 400);

    // Keyed on symbol+date, NOT `near`: two clicks on the same day at different
    // prices ask for the same chain, and the discovery window only decides how it
    // is found, not what comes back.
    const out = await cachedRef(`exp|${symbol}|${date}`, async () => {
        const base = {
            underlying_ticker: symbol,
            // Calls and puts share an identical expiration set (spec V8), so
            // filtering halves the rows and doubles the headroom before truncation.
            contract_type: 'call',
            'expiration_date.gte': date,
            // Load-bearing (spec V12): an expired contract is not "current" today, so
            // without as_of every historical expiration resolves to an empty chain.
            as_of: date,
            limit: LIMIT,
            sort: 'expiration_date',
            order: 'asc',
        } as const;

        // The frontend aborts on every re-click; without the signal each abandoned
        // click leaves an upstream request running for the full REQUEST_TIMEOUT_MS.
        const signal = c.req.raw.signal;

        const { lo, hi } = discoveryWindow(near);
        let res = await massive<Contract>('/v3/reference/options/contracts', {
            ...base, 'strike_price.gte': lo, 'strike_price.lte': hi,
        }, signal);
        let truncated = isTruncated(res, LIMIT) || (res.results?.length ?? 0) >= LIMIT;

        const firstCount = res.results?.length ?? 0;

        // At most ONE retry, and the two branches are mutually exclusive.
        if (truncated) {
            // Narrower window, same discovery goal: fewer strikes per expiration
            // means more distinct expirations fit under the row limit.
            const half = (hi - lo) / 4;
            const mid = (hi + lo) / 2;
            const round = (n: number) => Math.round(n * 100) / 100;
            res = await massive<Contract>('/v3/reference/options/contracts', {
                ...base,
                'strike_price.gte': Math.max(0.01, round(mid - half)),
                'strike_price.lte': round(mid + half),
            }, signal);
            truncated = isTruncated(res, LIMIT) || (res.results?.length ?? 0) >= LIMIT;
            // A narrowed retry that comes back empty would otherwise report
            // `{ expirations: [], truncated: false }` and render "no listed options"
            // for a symbol that demonstrably has them.
            if ((res.results?.length ?? 0) === 0 && firstCount > 0) truncated = true;
        } else if (firstCount === 0) {
            // Unobserved in measurement, but cheap insurance for a name whose listed
            // strikes do not straddle spot at all.
            res = await massive<Contract>('/v3/reference/options/contracts', base, signal);
            truncated = isTruncated(res, LIMIT) || (res.results?.length ?? 0) >= LIMIT;
        }

        const seen = new Set<string>();
        for (const r of res.results ?? []) {
            if (r.expiration_date >= date) seen.add(r.expiration_date);
        }
        return { expirations: [...seen].sort(), truncated };
    });
    return c.json(out);

});
