import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index.js';

/** Build a synthetic Massive response: returns N bars starting at `startMs`,
 * separated by `stepMs`, with prices following a sin wave so MC produces
 * varied (non-flat) output. */
function makeBars(startMs: number, stepMs: number, n: number): { results: unknown[] } {
    const results = [];
    for (let i = 0; i < n; i++) {
        const v = 100 + 5 * Math.sin(i / 7);
        results.push({ t: startMs + i * stepMs, o: v, h: v, l: v, c: v, v: 1000 });
    }
    return { results };
}

describe('/marketcycle', () => {
    beforeEach(() => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.restoreAllMocks();
    });

    it('rejects when date is missing', async () => {
        const r = await app.request('/marketcycle?timeframe=minute');
        expect(r.status).toBe(400);
    });

    it('rejects when date is malformed', async () => {
        const r = await app.request('/marketcycle?date=garbage&timeframe=minute');
        expect(r.status).toBe(400);
        const body = (await r.json()) as { message: string };
        expect(body.message).toMatch(/date/i);
    });

    it('returns { fast, mid, slow } for minute timeframe', async () => {
        const dateStartMs = Date.UTC(2026, 2, 23, 13, 30); // 09:30 ET = 13:30 UTC
        const fast = makeBars(dateStartMs - 24 * 3600_000, 60_000, 1000);
        const mid = makeBars(dateStartMs - 3 * 24 * 3600_000, 5 * 60_000, 600);
        const slow = makeBars(dateStartMs - 7 * 24 * 3600_000, 15 * 60_000, 600);

        const fetchSpy = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(new Response(JSON.stringify(fast), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify(mid),  { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify(slow), { status: 200 }));

        const r = await app.request('/marketcycle?date=2026-03-23&timeframe=minute');
        expect(r.status).toBe(200);
        const body = (await r.json()) as {
            fast: { t: number; v: number }[];
            mid:  { t: number; v: number }[];
            slow: { t: number; v: number }[];
        };
        expect(Array.isArray(body.fast)).toBe(true);
        expect(Array.isArray(body.mid)).toBe(true);
        expect(Array.isArray(body.slow)).toBe(true);
        // fast tier is trimmed to date_start (midnight UTC): every entry t >= midnight.
        const dateMidnightMs = Date.UTC(2026, 2, 23); // midnight UTC
        expect(body.fast.every((p) => p.t >= dateMidnightMs)).toBe(true);
        // mid/slow keep at most one carry-in entry with t < date_start.
        const midPre = body.mid.filter((p) => p.t < dateStartMs).length;
        const slowPre = body.slow.filter((p) => p.t < dateStartMs).length;
        expect(midPre).toBeLessThanOrEqual(1);
        expect(slowPre).toBeLessThanOrEqual(1);
        // All v values are finite numbers in [0, 100].
        for (const tier of [body.fast, body.mid, body.slow]) {
            for (const p of tier) {
                expect(Number.isFinite(p.v)).toBe(true);
                expect(p.v).toBeGreaterThanOrEqual(0);
                expect(p.v).toBeLessThanOrEqual(100);
            }
        }
        expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it('returns { fast, mid, slow } for daily timeframe', async () => {
        const dateStartMs = Date.UTC(2024, 0, 2); // 2024-01-02
        const fast = makeBars(dateStartMs - 200 * 86400_000, 86400_000, 500);
        const mid = makeBars(dateStartMs - 800 * 86400_000, 7 * 86400_000, 200);
        const slow = makeBars(dateStartMs - 3000 * 86400_000, 30 * 86400_000, 150);

        vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(new Response(JSON.stringify(fast), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify(mid),  { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify(slow), { status: 200 }));

        const r = await app.request('/marketcycle?date=2024-01-02&timeframe=daily');
        expect(r.status).toBe(200);
        const body = (await r.json()) as {
            fast: { t: number; v: number }[];
            mid:  { t: number; v: number }[];
            slow: { t: number; v: number }[];
        };
        expect(body.fast.length).toBeGreaterThan(0);
        expect(body.mid.length).toBeGreaterThan(0);
        expect(body.slow.length).toBeGreaterThan(0);
    });

    it('a failing tier yields an empty array, route stays 200', async () => {
        const dateStartMs = Date.UTC(2026, 2, 23, 13, 30);
        const fast = makeBars(dateStartMs - 24 * 3600_000, 60_000, 1000);
        const slow = makeBars(dateStartMs - 7 * 24 * 3600_000, 15 * 60_000, 600);

        vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(new Response(JSON.stringify(fast), { status: 200 }))
            .mockResolvedValueOnce(new Response('upstream blew up', { status: 502 }))
            .mockResolvedValueOnce(new Response(JSON.stringify(slow), { status: 200 }));

        const r = await app.request('/marketcycle?date=2026-03-23&timeframe=minute');
        expect(r.status).toBe(200);
        const body = (await r.json()) as {
            fast: unknown[]; mid: unknown[]; slow: unknown[];
        };
        expect(body.fast.length).toBeGreaterThan(0);
        expect(body.mid).toEqual([]);
        expect(body.slow.length).toBeGreaterThan(0);
    });

    it('passes the symbol to all three Polygon paths', async () => {
        const makeResp = (n: number) => {
            const results = Array.from({ length: n }, (_, i) => ({
                t: Date.UTC(2026, 2, 20) + i * 60_000,
                o: 100, h: 100, l: 100, c: 100, v: 1000,
            }));
            return new Response(JSON.stringify({ results }), { status: 200 });
        };

        const fetchSpy = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(makeResp(200))
            .mockResolvedValueOnce(makeResp(200))
            .mockResolvedValueOnce(makeResp(200));

        const r = await app.request('/marketcycle?date=2026-03-23&timeframe=minute&symbol=QQQ');
        expect(r.status).toBe(200);

        for (const call of fetchSpy.mock.calls) {
            const url = call[0] as string;
            expect(url).toContain('QQQ');
            expect(url).not.toContain('SPY');
        }
    });
});
