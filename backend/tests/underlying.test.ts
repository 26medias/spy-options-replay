import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index.js';

const SAMPLE_BARS = [
    { t: 1774238400000, o: 658.07, h: 662.61, l: 653.94, c: 655.38, v: 134802732 },
    { t: 1774324800000, o: 651.32, h: 657.03, l: 649.88, c: 653.18, v:  96457478 },
];

describe('/underlying', () => {
    beforeEach(() => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.restoreAllMocks();
    });

    it('returns daily bars and uses the day endpoint', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ results: SAMPLE_BARS }), { status: 200 }),
        );

        const r = await app.request('/underlying?date=2026-03-23&timeframe=daily');
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual(SAMPLE_BARS);

        const url = (fetchSpy.mock.calls[0][0] as string);
        expect(url).toContain('/range/1/day/');
        expect(url).toContain('SPY');
    });

    it('returns minute bars and uses the minute endpoint', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ results: SAMPLE_BARS }), { status: 200 }),
        );

        const r = await app.request('/underlying?date=2026-03-23&timeframe=minute');
        expect(r.status).toBe(200);
        expect((await r.json()) as unknown[]).toHaveLength(2);

        expect(fetchSpy.mock.calls[0][0]).toContain('/range/1/minute/');
    });

    it('returns empty list when upstream has no results', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({}), { status: 200 }),
        );

        const r = await app.request('/underlying?date=2026-03-23&timeframe=daily');
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual([]);
    });

    it('uses the provided symbol in the Polygon path', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ results: SAMPLE_BARS }), { status: 200 }),
        );

        const r = await app.request('/underlying?date=2026-03-23&timeframe=daily&symbol=QQQ');
        expect(r.status).toBe(200);

        const url = fetchSpy.mock.calls[0][0] as string;
        expect(url).toContain('QQQ');
        expect(url).not.toContain('SPY');
    });
});
