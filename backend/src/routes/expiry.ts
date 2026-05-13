import { Hono } from 'hono';
import { massive } from '../massive.js';

export const expiry = new Hono();

expiry.get('/', async (c) => {
    const date = c.req.query('date');
    const timeframe = c.req.query('timeframe') ?? 'minute';
    const symbol = c.req.query('symbol') ?? 'SPY';
    if (!date) return c.json({ message: 'date required' }, 400);

    // For daily, the minimum expiry is 30 days out (we want a longer-dated contract).
    // For minute, we want the nearest expiry on or after today — 0DTE for symbols
    // that have daily options (SPY), or the next weekly/monthly for others (NVDA, QQQ…).
    let minExp = date;
    if (timeframe === 'daily') {
        const d = new Date(date + 'T00:00:00Z');
        d.setUTCDate(d.getUTCDate() + 30);
        minExp = d.toISOString().slice(0, 10);
    }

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
