import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index.js';

const SAMPLE_BARS = [
    { t: 1774238400000, o: 6.04, h: 7.10, l: 5.80, c: 6.50, v: 520 },
    { t: 1774324800000, o: 5.50, h: 6.00, l: 4.20, c: 4.80, v: 310 },
];

describe('/option', () => {
    beforeEach(() => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.restoreAllMocks();
    });

    it('returns minute bars and parses expiry from OCC ticker', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ results: SAMPLE_BARS }), { status: 200 }),
        );

        const r = await app.request(
            '/option?ticker=O:SPY260424C00655000&from_date=2026-03-23&timeframe=minute',
        );
        expect(r.status).toBe(200);
        const body = (await r.json()) as { bars: unknown[]; expiry: string };
        expect(body.expiry).toBe('2026-04-24');
        expect(body.bars).toHaveLength(2);
    });

    it('returns daily bars and parses expiry from OCC ticker', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ results: SAMPLE_BARS }), { status: 200 }),
        );

        const r = await app.request(
            '/option?ticker=O:SPY260424C00655000&from_date=2026-03-23&timeframe=daily',
        );
        expect(r.status).toBe(200);
        const body = (await r.json()) as { bars: unknown[]; expiry: string };
        expect(body.expiry).toBe('2026-04-24');
        expect(body.bars).toHaveLength(2);
    });
});
