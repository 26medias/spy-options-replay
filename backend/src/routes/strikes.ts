import { Hono } from 'hono';
import { massive } from '../massive.js';

export const strikes = new Hono();

strikes.get('/', async (c) => {
    const date = c.req.query('date');
    const expiryParam = c.req.query('expiry');
    const nearStr = c.req.query('near');
    const symbol = c.req.query('symbol') ?? 'SPY';
    if (!date || !expiryParam || !nearStr) {
        return c.json({ message: 'date, expiry, and near are required' }, 400);
    }
    const near = Number(nearStr);

    const data = await massive<{ strike_price: number }>(
        '/v3/reference/options/contracts',
        {
            underlying_ticker: symbol,
            expiration_date: expiryParam,
            'strike_price.gte': Math.round(near * 0.94 * 100) / 100,
            'strike_price.lte': Math.round(near * 1.06 * 100) / 100,
            as_of: date,
            limit: 250,
            sort: 'strike_price',
            order: 'asc',
        },
    );

    const seen = new Set<number>();
    const result: number[] = [];
    for (const r of data.results ?? []) {
        if (!seen.has(r.strike_price)) {
            seen.add(r.strike_price);
            result.push(r.strike_price);
        }
    }
    return c.json(result);
});
