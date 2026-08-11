import { Hono } from 'hono';
import { massive } from '../massive.js';

export const news = new Hono();

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

type MassiveArticle = {
    id: string;
    title: string;
    publisher?: { name?: string; logo_url?: string };
    published_utc: string;
    article_url: string;
    tickers?: string[];
    image_url?: string;
    description?: string;
};

export type NewsArticle = {
    id: string;
    title: string;
    publisher: string | null;
    publishedUtc: string;
    url: string;
    tickers: string[];
    imageUrl: string | null;
    description: string | null;
};

news.get('/', async (c) => {
    const symbol = c.req.query('symbol');
    if (!symbol) return c.json({ message: 'symbol required' }, 400);
    const limit = Math.min(Number(c.req.query('limit')) || DEFAULT_LIMIT, MAX_LIMIT);

    const data = await massive<MassiveArticle>('/v2/reference/news', {
        ticker: symbol.toUpperCase(),
        limit,
        order: 'desc',
        sort: 'published_utc',
    });

    const articles: NewsArticle[] = (data.results ?? []).map((a) => ({
        id: a.id,
        title: a.title,
        publisher: a.publisher?.name ?? null,
        publishedUtc: a.published_utc,
        url: a.article_url,
        tickers: a.tickers ?? [],
        imageUrl: a.image_url ?? null,
        description: a.description ?? null,
    }));
    return c.json(articles);
});
