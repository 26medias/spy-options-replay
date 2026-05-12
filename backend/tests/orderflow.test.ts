import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index.js';

describe('/orderflow', () => {
    beforeEach(() => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.restoreAllMocks();
    });

    it('returns 400 when date is missing', async () => {
        const r = await app.request('/orderflow?timeframe=minute');
        expect(r.status).toBe(400);
    });

    it('returns [] for daily timeframe without calling fetch', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch');
        const r = await app.request('/orderflow?date=2026-04-15&timeframe=daily');
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual([]);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('aggregates ticks into 1-minute buckets, last tick per bucket wins', async () => {
        // 2026-04-15 is EDT (UTC-4). 9:30 ET = 13:30 UTC.
        // Bucket boundaries (ms):
        //   1744896600000 = 2026-04-15T13:30:00Z (9:30 ET)
        //   1744896660000 = 2026-04-15T13:31:00Z (9:31 ET)
        //   1744896720000 = 2026-04-15T13:32:00Z (9:32 ET)
        const mockQuotes = {
            results: [
                // Two ticks in the 9:30 bucket — the second (bid=200, ask=120) wins
                { t: 1744896605000000000, bid_size: 100, ask_size: 150 }, // 9:30:05 ET
                { t: 1744896645000000000, bid_size: 200, ask_size: 120 }, // 9:30:45 ET
                { t: 1744896690000000000, bid_size:  50, ask_size:  80 }, // 9:31:30 ET
                { t: 1744896720000000000, bid_size: 300, ask_size: 250 }, // 9:32:00 ET
            ],
        };

        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
            new Response(JSON.stringify(mockQuotes), { status: 200 }),
        );

        const r = await app.request('/orderflow?date=2026-04-15&timeframe=minute');
        expect(r.status).toBe(200);

        const body = (await r.json()) as { t: number; bid: number; ask: number }[];
        expect(body).toHaveLength(3);
        expect(body[0]).toEqual({ t: 1744896600000, bid: 200, ask: 120 });
        expect(body[1]).toEqual({ t: 1744896660000, bid:  50, ask:  80 });
        expect(body[2]).toEqual({ t: 1744896720000, bid: 300, ask: 250 });
    });

    it('returns [] when upstream returns no results', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValueOnce(
            new Response(JSON.stringify({ results: [] }), { status: 200 }),
        );
        const r = await app.request('/orderflow?date=2026-04-15&timeframe=minute');
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual([]);
    });
});
