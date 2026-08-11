import 'dotenv/config';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { serve } from '@hono/node-server';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { underlying } from './routes/underlying.js';
import { expiry } from './routes/expiry.js';
import { strikes } from './routes/strikes.js';
import { option } from './routes/option.js';
import { marketcycle } from './routes/marketcycle.js';
import { quotes } from './routes/quotes.js';
import { watchlists } from './routes/watchlists.js';
import { news } from './routes/news.js';
import { closePool } from './lib/db.js';

export const app = new Hono();

app.use('*', cors({
    origin: process.env.CORS_ORIGIN ?? '*',
    allowMethods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
}));

app.get('/', (c) => c.text('findata-api ok'));
app.route('/underlying', underlying);
app.route('/expiry', expiry);
app.route('/strikes', strikes);
app.route('/option', option);
app.route('/marketcycle', marketcycle);
app.route('/news', news);
app.route('/quotes', quotes);
app.route('/watchlists', watchlists);

// Google Cloud Functions HTTP handler — adapts Node req/res to Web Fetch API.
// Deploy with: gcloud functions deploy findata-api --entry-point handler ...
export async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const protocol = (req.headers['x-forwarded-proto'] as string) ?? 'https';
    const host = req.headers.host ?? 'localhost';
    const url = new URL(req.url ?? '/', `${protocol}://${host}`);

    // Read request body (if any) into a Buffer
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;

    const fetchReq = new Request(url.toString(), {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: body && req.method !== 'GET' && req.method !== 'HEAD' ? body : undefined,
    });

    const fetchRes = await app.fetch(fetchReq);

    res.statusCode = fetchRes.status;
    fetchRes.headers.forEach((value, key) => res.setHeader(key, value));
    const respBody = Buffer.from(await fetchRes.arrayBuffer());
    res.end(respBody);
}

// Local dev listener (only when run directly, not when imported)
const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
    const port = Number(process.env.PORT ?? 3000);
    serve({ fetch: app.fetch, port }, (info) => {
        console.log(`findata-api listening on :${info.port}`);
    });
    process.on('SIGTERM', async () => { await closePool(); process.exit(0); });
}
