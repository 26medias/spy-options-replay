import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index.js';

describe('/expiry', () => {
    beforeEach(() => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.restoreAllMocks();
    });

    it('minute timeframe returns nearest expiry from API', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({ results: [{ expiration_date: '2026-03-23' }] }),
                { status: 200 },
            ),
        );

        const r = await app.request('/expiry?date=2026-03-23&timeframe=minute');
        expect(r.status).toBe(200);
        expect(await r.json()).toBe('2026-03-23');
    });

    it('minute timeframe falls back to same date when API has no results', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ results: [] }), { status: 200 }),
        );

        const r = await app.request('/expiry?date=2026-03-23&timeframe=minute');
        expect(r.status).toBe(200);
        expect(await r.json()).toBe('2026-03-23');
    });

    it('minute timeframe returns next-Friday expiry for weekly-only symbols', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({ results: [{ expiration_date: '2026-03-27' }] }),
                { status: 200 },
            ),
        );

        // 2026-03-23 is a Monday; nearest NVDA expiry is the following Friday
        const r = await app.request('/expiry?date=2026-03-23&timeframe=minute&symbol=NVDA');
        expect(r.status).toBe(200);
        expect(await r.json()).toBe('2026-03-27');
    });

    it('minute timeframe passes symbol and date to Polygon', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({ results: [{ expiration_date: '2026-03-27' }] }),
                { status: 200 },
            ),
        );

        await app.request('/expiry?date=2026-03-23&timeframe=minute&symbol=NVDA');

        const url = fetchSpy.mock.calls[0][0] as string;
        expect(url).toContain('NVDA');
        expect(url).toContain('expiration_date.gte=2026-03-23');
    });

    it('daily timeframe returns first expiry from API', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({ results: [{ expiration_date: '2026-04-24' }] }),
                { status: 200 },
            ),
        );

        const r = await app.request('/expiry?date=2026-03-23&timeframe=daily');
        expect(r.status).toBe(200);
        expect(await r.json()).toBe('2026-04-24');
    });

    it('daily timeframe falls back to date+30d when API has no results', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ results: [] }), { status: 200 }),
        );

        const r = await app.request('/expiry?date=2026-03-23&timeframe=daily');
        expect(r.status).toBe(200);
        // 2026-03-23 + 30 days = 2026-04-22
        expect(await r.json()).toBe('2026-04-22');
    });

    it('daily timeframe passes the symbol to Polygon', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({ results: [{ expiration_date: '2026-04-24' }] }),
                { status: 200 },
            ),
        );

        const r = await app.request('/expiry?date=2026-03-23&timeframe=daily&symbol=QQQ');
        expect(r.status).toBe(200);
        expect(await r.json()).toBe('2026-04-24');

        const url = fetchSpy.mock.calls[0][0] as string;
        expect(url).toContain('QQQ');
        expect(url).not.toContain('SPY');
    });
});
