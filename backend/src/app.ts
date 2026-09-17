import { Hono } from 'hono';
import { cors } from 'hono/cors';

import { underlying } from './routes/underlying.js';
import { expirations } from './routes/expirations.js';
import { strikes } from './routes/strikes.js';
import { option } from './routes/option.js';
import { optionSeries } from './routes/optionSeries.js';
import { marketcycle } from './routes/marketcycle.js';
import { quotes } from './routes/quotes.js';
import { marketStatus } from './routes/marketStatus.js';
import { news } from './routes/news.js';
import { series } from './routes/series.js';
import { basket } from './routes/basket-route.js';

export const app = new Hono();

// The webview is served from tauri://localhost, which is cross-origin to this
// loopback listener — without CORS every market-data fetch fails opaquely.
// http://localhost:5173 keeps `vite dev` in a browser working as a dev target.
app.use('*', cors({
    origin: ['tauri://localhost', 'http://tauri.localhost', 'http://localhost:5173'],
    allowMethods: ['GET', 'HEAD', 'OPTIONS'],
}));

app.get('/', (c) => c.text('findata-api ok'));
app.route('/underlying', underlying);
app.route('/expirations', expirations);
app.route('/strikes', strikes);
app.route('/option', option);
app.route('/option-series', optionSeries);
app.route('/marketcycle', marketcycle);
app.route('/news', news);
app.route('/quotes', quotes);
app.route('/market-status', marketStatus);
app.route('/series', series);
app.route('/index', basket);
