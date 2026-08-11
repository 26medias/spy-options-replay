import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index.js';

const SAMPLE = {
    status: 'OK',
    results: [
        {
            id: 'a1',
            title: 'Meta soars on AI',
            publisher: { name: 'The Motley Fool', logo_url: 'x' },
            published_utc: '2026-07-12T16:13:00Z',
            article_url: 'https://example.com/meta',
            tickers: ['META'],
            image_url: 'https://img/meta.jpg',
            description: 'A long description.',
        },
    ],
};

describe('/news', () => {
    beforeEach(() => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.restoreAllMocks();
    });

    it('400s when symbol is missing', async () => {
        const r = await app.request('/news');
        expect(r.status).toBe(400);
    });

    it('proxies to Massive with the (uppercased) ticker and normalizes articles', async () => {
        const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify(SAMPLE), { status: 200 }),
        );
        const r = await app.request('/news?symbol=meta&limit=5');
        expect(r.status).toBe(200);
        const body = (await r.json()) as unknown[];
        expect(body).toHaveLength(1);
        expect(body[0]).toMatchObject({
            id: 'a1',
            title: 'Meta soars on AI',
            publisher: 'The Motley Fool',
            publishedUtc: '2026-07-12T16:13:00Z',
            url: 'https://example.com/meta',
            tickers: ['META'],
            imageUrl: 'https://img/meta.jpg',
            description: 'A long description.',
        });
        const url = fetchSpy.mock.calls[0][0] as string;
        expect(url).toContain('/v2/reference/news');
        expect(url).toContain('ticker=META');
        expect(url).toContain('limit=5');
    });
});
