import { Hono } from 'hono';
import { massive, todayISO, type Bar } from '../massive.js';

export const underlying = new Hono();

underlying.get('/', async (c) => {
    const date = c.req.query('date');
    const timeframe = c.req.query('timeframe') ?? 'daily';
    const symbol = c.req.query('symbol') ?? 'SPY';
    if (!date) return c.json({ message: 'date required' }, 400);

    const path =
        timeframe === 'minute'
            ? `/v2/aggs/ticker/${symbol}/range/1/minute/${date}/${date}`
            : `/v2/aggs/ticker/${symbol}/range/1/day/${date}/${todayISO()}`;
    const params: Record<string, string | number> =
        timeframe === 'minute'
            ? { limit: 1000, sort: 'asc' }
            : { limit: 500, sort: 'asc', adjusted: 'true' };

    const data = await massive<Bar>(path, params);
    return c.json(data.results ?? []);
});
