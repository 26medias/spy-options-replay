import { Hono } from 'hono';
import { massive } from '../massive.js';

export const quotes = new Hono();

const BATCH = 50; // Massive multi-ticker snapshot handles many tickers; chunk large unions, never truncate.

type Agg = { o: number; h: number; l: number; c: number; v: number };
type SnapshotTicker = { ticker: string; day: Agg; min: Agg; prevDay: Agg; updated: number };
type SnapshotResponse = { tickers?: SnapshotTicker[] };
type MarketStatus = { market: string; earlyHours: boolean; afterHours: boolean; serverTime: string };

export type NormalizedQuote = {
    symbol: string;
    price: number | null;
    open: number | null;
    prevClose: number | null;
    dayClose: number | null;
    updated: number;
};

// 0 (or undefined) is treated as "absent" — the snapshot uses 0 for no-data slots.
const nz = (n: number | undefined): number | null => (n ? n : null);

quotes.get('/', async (c) => {
    const raw = c.req.query('symbols');
    if (!raw) return c.json({ message: 'symbols required' }, 400);
    const symbols = [...new Set(
        raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
    )];
    if (symbols.length === 0) return c.json({ message: 'symbols required' }, 400);

    // Chunk the union into batches so a large selection is never silently truncated.
    const batches: string[][] = [];
    for (let i = 0; i < symbols.length; i += BATCH) batches.push(symbols.slice(i, i + BATCH));

    const [snaps, status] = await Promise.all([
        Promise.all(batches.map((b) =>
            massive('/v2/snapshot/locale/us/markets/stocks/tickers', { tickers: b.join(',') }) as unknown as Promise<SnapshotResponse>,
        )),
        massive('/v1/marketstatus/now', {}) as unknown as Promise<MarketStatus>,
    ]);

    const bySym = new Map<string, SnapshotTicker>();
    for (const snap of snaps) for (const t of snap.tickers ?? []) bySym.set(t.ticker, t);
    const quotesOut: NormalizedQuote[] = [];
    for (const sym of symbols) {
        const t = bySym.get(sym);
        if (!t) continue;
        quotesOut.push({
            symbol: t.ticker,
            price: nz(t.min?.c) ?? nz(t.day?.c) ?? nz(t.prevDay?.c),
            open: nz(t.day?.o),
            prevClose: nz(t.prevDay?.c),
            dayClose: nz(t.day?.c),
            updated: t.updated ?? 0,
        });
    }

    return c.json({
        market: status.market,
        earlyHours: status.earlyHours,
        afterHours: status.afterHours,
        serverTime: status.serverTime,
        quotes: quotesOut,
    });
});
