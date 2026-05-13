import { Hono } from 'hono';
import { massive } from '../massive.js';

export const expiry = new Hono();

expiry.get('/', async (c) => {
    const date = c.req.query('date');
    const timeframe = c.req.query('timeframe') ?? 'minute';
    const symbol = c.req.query('symbol') ?? 'SPY';
    if (!date) return c.json({ message: 'date required' }, 400);

    if (timeframe === 'minute') {
        return c.json(date); // 0DTE
    }

    // Compute date + 30 days as fallback / lower bound
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 30);
    const minExp = d.toISOString().slice(0, 10);

    const data = await massive<{ expiration_date: string }>(
        '/v3/reference/options/contracts',
        {
            underlying_ticker: symbol,
            contract_type: 'call',
            'expiration_date.gte': minExp,
            as_of: date,
            limit: 1,
            sort: 'expiration_date',
            order: 'asc',
        },
    );
    const first = data.results?.[0]?.expiration_date;
    return c.json(first ?? minExp);
});
