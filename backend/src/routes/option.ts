import { Hono } from 'hono';
import { massive, todayISO, type Bar } from '../massive.js';

export const option = new Hono();

option.get('/', async (c) => {
    const ticker = c.req.query('ticker');
    const fromDate = c.req.query('from_date');
    const timeframe = c.req.query('timeframe') ?? 'daily';
    if (!ticker || !fromDate) {
        return c.json({ message: 'ticker and from_date are required' }, 400);
    }

    // OCC ticker format: O:SPY{YYMMDD}{C|P}{strike×1000 padded to 8}
    const raw = ticker.slice(5, 11);
    const expiryDate = `20${raw.slice(0, 2)}-${raw.slice(2, 4)}-${raw.slice(4, 6)}`;
    const end = expiryDate < todayISO() ? expiryDate : todayISO();

    const path =
        timeframe === 'minute'
            ? `/v2/aggs/ticker/${ticker}/range/1/minute/${fromDate}/${fromDate}`
            : `/v2/aggs/ticker/${ticker}/range/1/day/${fromDate}/${end}`;
    const params: Record<string, string | number> =
        timeframe === 'minute'
            ? { limit: 1000, sort: 'asc' }
            : { limit: 500, sort: 'asc' };

    const data = await massive<Bar>(path, params);
    return c.json({ bars: data.results ?? [], expiry: expiryDate });
});
