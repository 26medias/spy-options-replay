import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index.js';

describe('/strikes', () => {
    beforeEach(() => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.restoreAllMocks();
    });

    it('returns sorted unique strike prices', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({
                    results: [
                        { strike_price: 650 },
                        { strike_price: 655 },
                        { strike_price: 660 },
                    ],
                }),
                { status: 200 },
            ),
        );

        const r = await app.request(
            '/strikes?date=2026-03-23&expiry=2026-04-24&near=655&type=call',
        );
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual([650, 655, 660]);
    });

    it('deduplicates strikes when both call and put contracts come back', async () => {
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({
                    results: [
                        { strike_price: 650, contract_type: 'call' },
                        { strike_price: 650, contract_type: 'put' },
                        { strike_price: 655, contract_type: 'call' },
                        { strike_price: 655, contract_type: 'put' },
                    ],
                }),
                { status: 200 },
            ),
        );

        const r = await app.request(
            '/strikes?date=2026-03-23&expiry=2026-04-24&near=652&type=call',
        );
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual([650, 655]);
    });

    it('passes the symbol to Polygon as underlying_ticker', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({ results: [{ strike_price: 480 }] }),
                { status: 200 },
            ),
        );

        const r = await app.request(
            '/strikes?date=2026-03-23&expiry=2026-04-24&near=480&type=call&symbol=QQQ',
        );
        expect(r.status).toBe(200);

        const url = fetchSpy.mock.calls[0][0] as string;
        expect(url).toContain('QQQ');
        expect(url).not.toContain('SPY');
    });
});
