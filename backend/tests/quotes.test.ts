import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index.js';

// Weekend-style snapshot: day/min zero, prevDay populated (as observed live).
const SNAPSHOT = {
    status: 'OK',
    tickers: [
        { ticker: 'AAPL', updated: 0,
          day:  { o: 0, h: 0, l: 0, c: 0, v: 0 },
          min:  { o: 0, h: 0, l: 0, c: 0, v: 0 },
          prevDay: { o: 314.72, h: 316.91, l: 312.17, c: 315.32, v: 3.4e7 } },
        // A "live regular hours" style row to exercise the fallback + non-null path.
        { ticker: 'MSFT', updated: 1710000000000000000,
          day:  { o: 380, h: 392, l: 379, c: 385.1, v: 1e6 },
          min:  { o: 385, h: 386, l: 384, c: 385.5, v: 1e4 },
          prevDay: { o: 387.8, h: 391.9, l: 381.5, c: 384.0, v: 2.4e7 } },
    ],
};
const STATUS = { market: 'closed', earlyHours: false, afterHours: false, serverTime: '2026-07-11T21:20:19-04:00' };

function mockFetch() {
    return vi.spyOn(global, 'fetch').mockImplementation(async (url) => {
        const u = String(url);
        if (u.includes('/snapshot/')) return new Response(JSON.stringify(SNAPSHOT), { status: 200 });
        if (u.includes('/marketstatus/')) return new Response(JSON.stringify(STATUS), { status: 200 });
        return new Response('{}', { status: 404 });
    });
}

describe('/quotes', () => {
    beforeEach(() => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.restoreAllMocks();
    });

    it('400s when symbols is missing', async () => {
        const r = await app.request('/quotes');
        expect(r.status).toBe(400);
    });

    it('normalizes zeros to null and applies the price fallback', async () => {
        mockFetch();
        const r = await app.request('/quotes?symbols=aapl,msft');
        expect(r.status).toBe(200);
        const body = await r.json() as any;
        expect(body.market).toBe('closed');
        const aapl = body.quotes.find((q: any) => q.symbol === 'AAPL');
        // All of day/min zero -> price falls back to prevDay.c; open/dayClose null.
        expect(aapl).toMatchObject({ price: 315.32, open: null, prevClose: 315.32, dayClose: null });
        const msft = body.quotes.find((q: any) => q.symbol === 'MSFT');
        expect(msft).toMatchObject({ price: 385.5, open: 380, prevClose: 384.0, dayClose: 385.1 });
    });

    it('dedupes the symbols query into a single snapshot call', async () => {
        const fetchSpy = mockFetch();
        await app.request('/quotes?symbols=AAPL,AAPL,MSFT');
        const snapUrls = fetchSpy.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/snapshot/'));
        expect(snapUrls).toHaveLength(1);
        expect(snapUrls[0]).toContain('tickers=AAPL%2CMSFT');
    });

    it('chunks a union larger than the batch size (no truncation), one marketstatus call', async () => {
        const fetchSpy = mockFetch();
        const syms = Array.from({ length: 60 }, (_, i) => `S${i}`); // 60 distinct -> [50, 10]
        await app.request(`/quotes?symbols=${syms.join(',')}`);
        const snapCalls = fetchSpy.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/snapshot/'));
        const statusCalls = fetchSpy.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/marketstatus/'));
        expect(snapCalls.length).toBe(2);
        expect(statusCalls.length).toBe(1);
    });
});
