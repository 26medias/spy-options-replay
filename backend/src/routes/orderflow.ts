import { Hono } from 'hono';
import { massive } from '../massive.js';

export const orderflow = new Hono();

const ET_HOUR = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    hour12: false,
});

/**
 * Returns the UTC millisecond timestamp for HH:MM ET on a YYYY-MM-DD date.
 * Handles DST via Intl: formats the naive UTC instant in ET to infer the offset.
 */
function etMs(date: string, hour: number, minute: number): number {
    const [y, m, d] = date.split('-').map(Number);
    const naiveMs = Date.UTC(y, m - 1, d, hour, minute, 0);
    const etHour = Number(ET_HOUR.format(new Date(naiveMs))) % 24;
    const offsetHours = (hour - etHour + 24) % 24;
    return naiveMs + offsetHours * 3_600_000;
}

type QuoteTick = { t: number; bid_size: number; ask_size: number };
export type OrderflowBar = { t: number; bid: number; ask: number };

orderflow.get('/', async (c) => {
    const date = c.req.query('date');
    const tf = c.req.query('timeframe') ?? 'daily';
    if (!date) return c.json({ message: 'date required' }, 400);

    if (tf !== 'minute') return c.json([]);

    const gteMs = etMs(date, 9, 30);
    const lteMs = etMs(date, 16, 0);

    // NOTE: limit=50000 may not cover a full trading day of SPY NBBO ticks on high-volume sessions; complete coverage would require paginating via Polygon's next_url cursor.
    const data = await massive<QuoteTick>('/v3/quotes/SPY', {
        'timestamp.gte': gteMs * 1_000_000,
        'timestamp.lte': lteMs * 1_000_000,
        sort: 'asc',
        limit: 50000,
    });

    const ticks = data.results ?? [];

    // Group ticks by 1-minute bucket; later ticks overwrite earlier ones
    // so the last quote in each minute is what's stored.
    const buckets = new Map<number, QuoteTick>();
    for (const tick of ticks) {
        const bucketMs = Math.floor(tick.t / 1_000_000 / 60_000) * 60_000;
        buckets.set(bucketMs, tick);
    }

    const bars: OrderflowBar[] = Array.from(buckets.entries())
        .sort(([a], [b]) => a - b)
        .map(([t, tick]) => ({ t, bid: tick.bid_size, ask: tick.ask_size }));

    return c.json(bars);
});
