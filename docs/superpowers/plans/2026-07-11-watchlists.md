# Watchlists Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add named watchlists (symbols + live price / day / pre-market / after-market %) in a toggleable far-right column, persisted to Postgres on the local mini-PC or localStorage on GCP.

**Architecture:** Backend gains two thin routes — `/quotes` (proxies Massive's snapshot + market-status) and `/watchlists` (Postgres CRUD, active only when `DATABASE_URL` is set). The frontend picks a Remote or Local store by probing `GET /watchlists`, computes the three percentages in a tested pure lib, and drives one polling loop from a single `shouldPoll` predicate.

**Tech Stack:** Hono + `pg` (Node 22, ESM) backend; Vue 3 + `@vueuse/core` frontend; vitest both sides.

## Global Constraints

- Indentation: **1 tab = 4 spaces**, everywhere.
- Backend imports use `.js` suffixes (ESM-emit requirement), even for `.ts` sources.
- TypeScript `strict: true` both sides; frontend also `noUnusedLocals`/`noUnusedParameters`.
- **Commits are the user's job, not the agent's.** Where a step says "Stage", run `git add` only — do **not** run `git commit`. The user reviews and commits.
- Branch is already `feat/watchlists` (do not create another).
- MC/quote arrays use `null` for missing numeric slots (never `0`) — preserve this.
- All Postgres queries use `pg` positional params (`$1`, `$2`, …). Never string-interpolate `id`/`name`/`symbols`.
- ⚠️ Before shipping, verify live during market hours (see spec "Verification gate"; cannot be checked on a weekend): (a) `day.o` == the 09:30 open; (b) `day.c` freezes at the 16:00 close while `min.c` keeps moving; (c) `min.c` actually updates with extended-hours prints in BOTH the pre-market (~08:00 ET) and after-hours (~17:00 ET) windows — the live pre-market and after-market metrics depend on it.

---

### Task 1: Backend `/quotes` route

**Files:**
- Create: `backend/src/routes/quotes.ts`
- Test: `backend/tests/quotes.test.ts`
- Modify: `backend/src/index.ts` (mount route + explicit CORS methods)

**Interfaces:**
- Consumes: `massive(path, params)` from `../massive.js`.
- Produces: `GET /quotes?symbols=A,B` → `{ market, earlyHours, afterHours, serverTime, quotes: NormalizedQuote[] }` where `NormalizedQuote = { symbol, price, open, prevClose, dayClose, updated }` (numeric fields `number | null`, `updated` a number).

- [ ] **Step 1: Write the failing test**

Create `backend/tests/quotes.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index.js';

// Weekend-style snapshot: day/min zero, prevDay populated (as observed live).
const SNAPSHOT = {
    status: 'OK',
    tickers: [
        { ticker: 'AAPL', updated: 0,
          day:  { o: 0, h: 0, l: 0, c: 0, v: 0 },
          min:  { o: 0, h: 0, l: 0, c: 0, v: 0 },
          prevDay: { o: 314.72, h: 316.91, l: 312.17, c: 315.32, v: 3.4e7 } },
        // A "live regular hours" style row to exercise the fallback + non-null path.
        { ticker: 'MSFT', updated: 1710000000000000000,
          day:  { o: 380, h: 392, l: 379, c: 385.1, v: 1e6 },
          min:  { o: 385, h: 386, l: 384, c: 385.5, v: 1e4 },
          prevDay: { o: 387.8, h: 391.9, l: 381.5, c: 384.0, v: 2.4e7 } },
    ],
};
const STATUS = { market: 'closed', earlyHours: false, afterHours: false, serverTime: '2026-07-11T21:20:19-04:00' };

function mockFetch() {
    return vi.spyOn(global, 'fetch').mockImplementation(async (url) => {
        const u = String(url);
        if (u.includes('/snapshot/')) return new Response(JSON.stringify(SNAPSHOT), { status: 200 });
        if (u.includes('/marketstatus/')) return new Response(JSON.stringify(STATUS), { status: 200 });
        return new Response('{}', { status: 404 });
    });
}

describe('/quotes', () => {
    beforeEach(() => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.restoreAllMocks();
    });

    it('400s when symbols is missing', async () => {
        const r = await app.request('/quotes');
        expect(r.status).toBe(400);
    });

    it('normalizes zeros to null and applies the price fallback', async () => {
        mockFetch();
        const r = await app.request('/quotes?symbols=aapl,msft');
        expect(r.status).toBe(200);
        const body = await r.json() as any;
        expect(body.market).toBe('closed');
        const aapl = body.quotes.find((q: any) => q.symbol === 'AAPL');
        // All of day/min zero -> price falls back to prevDay.c; open/dayClose null.
        expect(aapl).toMatchObject({ price: 315.32, open: null, prevClose: 315.32, dayClose: null });
        const msft = body.quotes.find((q: any) => q.symbol === 'MSFT');
        expect(msft).toMatchObject({ price: 385.5, open: 380, prevClose: 384.0, dayClose: 385.1 });
    });

    it('dedupes the symbols query into a single snapshot call', async () => {
        const fetchSpy = mockFetch();
        await app.request('/quotes?symbols=AAPL,AAPL,MSFT');
        const snapUrls = fetchSpy.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/snapshot/'));
        expect(snapUrls).toHaveLength(1);
        expect(snapUrls[0]).toContain('tickers=AAPL%2CMSFT');
    });

    it('chunks a union larger than the batch size (no truncation), one marketstatus call', async () => {
        const fetchSpy = mockFetch();
        const syms = Array.from({ length: 60 }, (_, i) => `S${i}`); // 60 distinct -> [50, 10]
        await app.request(`/quotes?symbols=${syms.join(',')}`);
        const snapCalls = fetchSpy.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/snapshot/'));
        const statusCalls = fetchSpy.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/marketstatus/'));
        expect(snapCalls.length).toBe(2);
        expect(statusCalls.length).toBe(1);
    });
});
```

- [ ] **Step 2: Run the test, verify it fails**

Run: `cd backend && npx vitest run tests/quotes.test.ts`
Expected: FAIL (route not mounted → 404, or import error).

- [ ] **Step 3: Create the route**

Create `backend/src/routes/quotes.ts`:

```ts
import { Hono } from 'hono';
import { massive } from '../massive.js';

export const quotes = new Hono();

const BATCH = 50; // Massive multi-ticker snapshot handles many tickers; chunk large unions, never truncate.

type Agg = { o: number; h: number; l: number; c: number; v: number };
type SnapshotTicker = { ticker: string; day: Agg; min: Agg; prevDay: Agg; updated: number };
type SnapshotResponse = { tickers?: SnapshotTicker[] };
type MarketStatus = { market: string; earlyHours: boolean; afterHours: boolean; serverTime: string };

export type NormalizedQuote = {
    symbol: string;
    price: number | null;
    open: number | null;
    prevClose: number | null;
    dayClose: number | null;
    updated: number;
};

// 0 (or undefined) is treated as "absent" — the snapshot uses 0 for no-data slots.
const nz = (n: number | undefined): number | null => (n ? n : null);

quotes.get('/', async (c) => {
    const raw = c.req.query('symbols');
    if (!raw) return c.json({ message: 'symbols required' }, 400);
    const symbols = [...new Set(
        raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
    )];
    if (symbols.length === 0) return c.json({ message: 'symbols required' }, 400);

    // Chunk the union into batches so a large selection is never silently truncated.
    const batches: string[][] = [];
    for (let i = 0; i < symbols.length; i += BATCH) batches.push(symbols.slice(i, i + BATCH));

    const [snaps, status] = await Promise.all([
        Promise.all(batches.map((b) =>
            massive('/v2/snapshot/locale/us/markets/stocks/tickers', { tickers: b.join(',') }) as unknown as Promise<SnapshotResponse>,
        )),
        massive('/v1/marketstatus/now', {}) as unknown as Promise<MarketStatus>,
    ]);

    const bySym = new Map<string, SnapshotTicker>();
    for (const snap of snaps) for (const t of snap.tickers ?? []) bySym.set(t.ticker, t);
    const quotesOut: NormalizedQuote[] = [];
    for (const sym of symbols) {
        const t = bySym.get(sym);
        if (!t) continue;
        quotesOut.push({
            symbol: t.ticker,
            price: nz(t.min?.c) ?? nz(t.day?.c) ?? nz(t.prevDay?.c),
            open: nz(t.day?.o),
            prevClose: nz(t.prevDay?.c),
            dayClose: nz(t.day?.c),
            updated: t.updated ?? 0,
        });
    }

    return c.json({
        market: status.market,
        earlyHours: status.earlyHours,
        afterHours: status.afterHours,
        serverTime: status.serverTime,
        quotes: quotesOut,
    });
});
```

- [ ] **Step 4: Mount the route + pin CORS methods**

In `backend/src/index.ts`, add the import beside the others:

```ts
import { quotes } from './routes/quotes.js';
```

Change the CORS line to pin methods (so a future Hono default change can't drop POST/PATCH/DELETE):

```ts
app.use('*', cors({
    origin: process.env.CORS_ORIGIN ?? '*',
    allowMethods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
}));
```

Add the route mount beside the others:

```ts
app.route('/quotes', quotes);
```

- [ ] **Step 5: Run the test, verify it passes**

Run: `cd backend && npx vitest run tests/quotes.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 6: Stage (do not commit)**

```bash
git add backend/src/routes/quotes.ts backend/tests/quotes.test.ts backend/src/index.ts
```

---

### Task 2: Backend `lib/db.ts` + `/watchlists` CRUD

**Files:**
- Modify: `backend/package.json` (add `pg` + `@types/pg`)
- Create: `backend/src/lib/db.ts`
- Create: `backend/src/routes/watchlists.ts`
- Test: `backend/tests/watchlists.test.ts`
- Modify: `backend/src/index.ts` (mount + SIGTERM), `backend/.env.example`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: `GET /watchlists` → `{ persistent: boolean, watchlists: Watchlist[] }` (503 if configured-but-unreachable); `POST` `{name}` → `Watchlist`; `PATCH /:id` `{name?,symbols?}` → `Watchlist`; `DELETE /:id` → 204. `Watchlist = { id: string, name: string, symbols: string[] }`. Helpers `isPersistent()`, `getPool()`, `ensureSchema()`, `closePool()` from `../lib/db.js`.

- [ ] **Step 1: Add the pg dependency**

```bash
cd backend && npm install pg && npm install -D @types/pg
```

Verify `backend/package.json` now lists `pg` under dependencies and `@types/pg` under devDependencies.

- [ ] **Step 2: Write the failing test**

Create `backend/tests/watchlists.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('pg', () => {
    const Pool = vi.fn(() => ({ query, on: vi.fn(), end: vi.fn() }));
    return { default: { Pool }, Pool }; // support both `import pg from 'pg'` and `import { Pool }`
});

// Import AFTER the mock is registered.
const { app } = await import('../src/index.js');

describe('/watchlists — not persistent', () => {
    beforeEach(() => { delete process.env.DATABASE_URL; query.mockReset(); });

    it('GET reports persistent:false with no DATABASE_URL', async () => {
        const r = await app.request('/watchlists');
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({ persistent: false, watchlists: [] });
        expect(query).not.toHaveBeenCalled();
    });

    it('mutations 501 with no DATABASE_URL', async () => {
        const post = await app.request('/watchlists', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Tech' }),
        });
        expect(post.status).toBe(501);
    });
});

describe('/watchlists — persistent', () => {
    beforeEach(() => {
        process.env.DATABASE_URL = 'postgres://localhost/test';
        query.mockReset();
        query.mockImplementation((sql: string) => {
            if (sql.includes('CREATE TABLE')) return Promise.resolve({ rows: [] });
            if (sql.trimStart().startsWith('SELECT')) return Promise.resolve({ rows: [
                { id: 'a', name: 'Tech', symbols: ['AAPL'] },
            ] });
            if (sql.includes('INSERT')) return Promise.resolve({ rows: [{ id: 'b', name: 'ETFs', symbols: [] }] });
            if (sql.includes('UPDATE')) return Promise.resolve({ rows: [{ id: 'a', name: 'Tech', symbols: ['AAPL', 'MSFT'] }] });
            if (sql.includes('DELETE')) return Promise.resolve({ rows: [] });
            return Promise.resolve({ rows: [] });
        });
    });
    afterEach(() => { delete process.env.DATABASE_URL; });

    it('GET returns rows and persistent:true', async () => {
        const r = await app.request('/watchlists');
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({ persistent: true, watchlists: [{ id: 'a', name: 'Tech', symbols: ['AAPL'] }] });
    });

    it('POST validates and returns the created list', async () => {
        const r = await app.request('/watchlists', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'ETFs' }),
        });
        expect(r.status).toBe(201);
        expect(await r.json()).toEqual({ id: 'b', name: 'ETFs', symbols: [] });
    });

    it('POST rejects an empty name', async () => {
        const r = await app.request('/watchlists', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: '  ' }),
        });
        expect(r.status).toBe(400);
    });

    it('PATCH filters invalid symbols and returns the row', async () => {
        const r = await app.request('/watchlists/a', {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ symbols: ['aapl', 'msft', 'not a ticker!'] }),
        });
        expect(r.status).toBe(200);
        // The symbols param passed to pg must be the cleaned, uppercased JSON.
        const call = query.mock.calls.find((c) => String(c[0]).includes('UPDATE'))!;
        expect(call[1][2]).toBe(JSON.stringify(['AAPL', 'MSFT']));
    });

    it('DELETE returns 204', async () => {
        const r = await app.request('/watchlists/a', { method: 'DELETE' });
        expect(r.status).toBe(204);
    });

    it('GET returns 503 when the query rejects', async () => {
        query.mockReset();
        query.mockRejectedValue(new Error('db down'));
        const r = await app.request('/watchlists');
        expect(r.status).toBe(503);
    });
});
```

- [ ] **Step 3: Run the test, verify it fails**

Run: `cd backend && npx vitest run tests/watchlists.test.ts`
Expected: FAIL (routes not mounted).

- [ ] **Step 4: Create `lib/db.ts`**

Create `backend/src/lib/db.ts`:

```ts
import pg from 'pg';

let pool: pg.Pool | undefined;
let schemaPromise: Promise<void> | undefined;

export function isPersistent(): boolean {
    return !!process.env.DATABASE_URL;
}

export function getPool(): pg.Pool {
    if (!pool) {
        pool = new pg.Pool({
            connectionString: process.env.DATABASE_URL,
            max: 4,
            connectionTimeoutMillis: 5000,
            statement_timeout: 10000,
        });
        // Without this, an idle-client error crashes the long-lived process.
        pool.on('error', (e) => console.error('pg idle client error', e));
    }
    return pool;
}

export function ensureSchema(): Promise<void> {
    if (!schemaPromise) {
        schemaPromise = getPool().query(
            `CREATE TABLE IF NOT EXISTS watchlists (
                id         TEXT PRIMARY KEY,
                name       TEXT NOT NULL,
                symbols    JSONB NOT NULL DEFAULT '[]',
                position   INTEGER NOT NULL DEFAULT 0,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )`,
        ).then(() => undefined).catch((e) => {
            // Don't memoize a transient failure — let the next request retry.
            schemaPromise = undefined;
            throw e;
        });
    }
    return schemaPromise;
}

export async function closePool(): Promise<void> {
    if (pool) { await pool.end(); pool = undefined; }
}
```

- [ ] **Step 5: Create `routes/watchlists.ts`**

Create `backend/src/routes/watchlists.ts`:

```ts
import { Hono } from 'hono';
import { isPersistent, getPool, ensureSchema } from '../lib/db.js';

export const watchlists = new Hono();

const SYMBOL_RE = /^[A-Z.]{1,6}$/;
const MAX_SYMBOLS_PER_LIST = 100;
const MAX_NAME = 64;

type Row = { id: string; name: string; symbols: string[] };
const toWatchlist = (r: Row) => ({ id: r.id, name: r.name, symbols: r.symbols ?? [] });

function cleanName(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    const s = v.trim();
    return s && s.length <= MAX_NAME ? s : null;
}

function cleanSymbols(v: unknown): string[] | null {
    if (!Array.isArray(v)) return null;
    return [...new Set(
        v.map((s) => String(s).trim().toUpperCase()).filter((s) => SYMBOL_RE.test(s)),
    )].slice(0, MAX_SYMBOLS_PER_LIST);
}

watchlists.get('/', async (c) => {
    if (!isPersistent()) return c.json({ persistent: false, watchlists: [] });
    try {
        await ensureSchema();
        const { rows } = await getPool().query('SELECT id, name, symbols FROM watchlists ORDER BY position, id');
        return c.json({ persistent: true, watchlists: (rows as Row[]).map(toWatchlist) });
    } catch (e) {
        console.error('watchlists GET failed', e);
        return c.json({ message: 'persistence unavailable' }, 503);
    }
});

watchlists.post('/', async (c) => {
    if (!isPersistent()) return c.json({ message: 'not persistent' }, 501);
    const body = (await c.req.json().catch(() => null)) ?? {};
    const name = cleanName(body.name);
    if (!name) return c.json({ message: 'invalid name' }, 400);
    await ensureSchema();
    const id = crypto.randomUUID();
    const { rows } = await getPool().query(
        `INSERT INTO watchlists (id, name, symbols, position)
         VALUES ($1, $2, '[]'::jsonb, (SELECT COALESCE(MAX(position), -1) + 1 FROM watchlists))
         RETURNING id, name, symbols`,
        [id, name],
    );
    return c.json(toWatchlist(rows[0] as Row), 201);
});

watchlists.patch('/:id', async (c) => {
    if (!isPersistent()) return c.json({ message: 'not persistent' }, 501);
    const body = (await c.req.json().catch(() => null)) ?? {};

    let name: string | null = null;
    if (body.name !== undefined) {
        name = cleanName(body.name);
        if (name === null) return c.json({ message: 'invalid name' }, 400);
    }
    let symbolsJson: string | null = null;
    if (body.symbols !== undefined) {
        const cleaned = cleanSymbols(body.symbols);
        if (cleaned === null) return c.json({ message: 'invalid symbols' }, 400);
        symbolsJson = JSON.stringify(cleaned);
    }

    await ensureSchema();
    const { rows } = await getPool().query(
        `UPDATE watchlists
         SET name = COALESCE($2, name),
             symbols = COALESCE($3::jsonb, symbols),
             updated_at = now()
         WHERE id = $1
         RETURNING id, name, symbols`,
        [c.req.param('id'), name, symbolsJson],
    );
    if (rows.length === 0) return c.json({ message: 'not found' }, 404);
    return c.json(toWatchlist(rows[0] as Row));
});

watchlists.delete('/:id', async (c) => {
    if (!isPersistent()) return c.json({ message: 'not persistent' }, 501);
    await ensureSchema();
    await getPool().query('DELETE FROM watchlists WHERE id = $1', [c.req.param('id')]);
    return c.body(null, 204);
});
```

- [ ] **Step 6: Mount + SIGTERM in `index.ts`, update `.env.example`**

In `backend/src/index.ts` add imports:

```ts
import { watchlists } from './routes/watchlists.js';
import { closePool } from './lib/db.js';
```

Add the mount beside the others:

```ts
app.route('/watchlists', watchlists);
```

Inside the existing `if (isMain) { ... }` block, after `serve(...)`, add a clean-shutdown hook:

```ts
    process.on('SIGTERM', async () => { await closePool(); process.exit(0); });
```

Append to `backend/.env.example`:

```
# Local mini-PC only — set to a Postgres connection string to persist watchlists.
# Leave unset (e.g. on GCP) to fall back to browser localStorage.
DATABASE_URL=
```

- [ ] **Step 7: Run the tests, verify they pass**

Run: `cd backend && npx vitest run tests/watchlists.test.ts`
Expected: PASS (all cases). Then run the whole backend suite to confirm no regressions:
Run: `cd backend && npm test`
Expected: PASS (existing + new).

- [ ] **Step 8: Stage (do not commit)**

```bash
git add backend/src/lib/db.ts backend/src/routes/watchlists.ts backend/tests/watchlists.test.ts backend/src/index.ts backend/.env.example backend/package.json backend/package-lock.json
```

---

### Task 3: Frontend `lib/watchlistQuote.ts` (metric math)

**Files:**
- Create: `frontend/src/lib/watchlistQuote.ts`
- Test: `frontend/src/lib/watchlistQuote.test.ts`

**Interfaces:**
- Consumes: nothing (self-contained types in this file for now; Task 4 re-exports the same shapes from `useApi`).
- Produces: `dayChange(q, s)`, `preMarket(q, s)`, `afterMarket(q, s)` → `Metric = { value: number | null; display: string; sign: -1|0|1 }`. Input types `QuoteLike = { price; open; prevClose; dayClose: number | null }` and `MarketLike = { market: string; earlyHours: boolean; afterHours: boolean }`.

- [ ] **Step 1: Write the failing test**

Create `frontend/src/lib/watchlistQuote.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { dayChange, preMarket, afterMarket, type QuoteLike } from './watchlistQuote';

const OPEN   = { market: 'open',            earlyHours: false, afterHours: false };
const PRE    = { market: 'extended-hours',  earlyHours: true,  afterHours: false };
const AFTER  = { market: 'extended-hours',  earlyHours: false, afterHours: true  };
const CLOSED = { market: 'closed',          earlyHours: false, afterHours: false };

describe('dayChange', () => {
    it('uses live price during regular hours', () => {
        const q: QuoteLike = { price: 101, open: 100, prevClose: 99, dayClose: 101 };
        expect(dayChange(q, OPEN)).toMatchObject({ display: '+1.0%', sign: 1 });
    });
    it('freezes at dayClose after hours (ignores the AH price drift)', () => {
        const q: QuoteLike = { price: 100.5, open: 100, prevClose: 99, dayClose: 101 };
        // (101 - 100)/100 = +1.0%, NOT (100.5-100)/100
        expect(dayChange(q, AFTER)).toMatchObject({ display: '+1.0%' });
    });
    it('is — when open is missing', () => {
        const q: QuoteLike = { price: 100, open: null, prevClose: 99, dayClose: null };
        expect(dayChange(q, CLOSED)).toMatchObject({ display: '—', sign: 0 });
    });
});

describe('preMarket', () => {
    it('is live during pre-market', () => {
        const q: QuoteLike = { price: 102, open: null, prevClose: 100, dayClose: null };
        expect(preMarket(q, PRE)).toMatchObject({ display: '+2.0%' });
    });
    it('is the frozen gap once open is known', () => {
        const q: QuoteLike = { price: 105, open: 101, prevClose: 100, dayClose: 104 };
        expect(preMarket(q, OPEN)).toMatchObject({ display: '+1.0%' });
    });
    it('is — before pre-market with no open', () => {
        const q: QuoteLike = { price: 100, open: null, prevClose: 100, dayClose: null };
        expect(preMarket(q, CLOSED)).toMatchObject({ display: '—' });
    });
    it('is — when prevClose is missing (guards the NaN path)', () => {
        const q: QuoteLike = { price: 100, open: null, prevClose: null, dayClose: null };
        expect(preMarket(q, PRE)).toMatchObject({ display: '—' });
    });
    it('is — in pre-market before the first trade (price still at prevClose)', () => {
        const q: QuoteLike = { price: 100, open: null, prevClose: 100, dayClose: null };
        expect(preMarket(q, PRE)).toMatchObject({ display: '—' });
    });
});

describe('afterMarket', () => {
    it('shows the AH move only when afterHours', () => {
        const q: QuoteLike = { price: 100.5, open: 100, prevClose: 99, dayClose: 101 };
        expect(afterMarket(q, AFTER)).toMatchObject({ sign: -1 });
    });
    it('is — during pre-market even though market !== open', () => {
        const q: QuoteLike = { price: 102, open: null, prevClose: 100, dayClose: null };
        expect(afterMarket(q, PRE)).toMatchObject({ display: '—' });
    });
    it('is — on a fully closed day (no dayClose)', () => {
        const q: QuoteLike = { price: 99, open: null, prevClose: 99, dayClose: null };
        expect(afterMarket(q, CLOSED)).toMatchObject({ display: '—' });
    });
    it('is — during regular hours', () => {
        const q: QuoteLike = { price: 101, open: 100, prevClose: 99, dayClose: 101 };
        expect(afterMarket(q, OPEN)).toMatchObject({ display: '—' });
    });
    it('is — after-hours when dayClose is missing', () => {
        const q: QuoteLike = { price: 101, open: null, prevClose: 99, dayClose: null };
        expect(afterMarket(q, AFTER)).toMatchObject({ display: '—' });
    });
});

describe('sign vs rounding', () => {
    it('renders a tiny negative as a neutral 0.0%', () => {
        const q: QuoteLike = { price: 100 - 0.0001, open: 100, prevClose: 99, dayClose: 100 - 0.0001 };
        const m = dayChange(q, OPEN);
        expect(m.display).toBe('0.0%');
        expect(m.sign).toBe(0);
    });
});
```

- [ ] **Step 2: Run the test, verify it fails**

Run: `cd frontend && npx vitest run src/lib/watchlistQuote.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Create the lib**

Create `frontend/src/lib/watchlistQuote.ts`:

```ts
export type QuoteLike = {
    price: number | null;
    open: number | null;
    prevClose: number | null;
    dayClose: number | null;
};
export type MarketLike = { market: string; earlyHours: boolean; afterHours: boolean };
export type Metric = { value: number | null; display: string; sign: -1 | 0 | 1 };

const EMPTY: Metric = { value: null, display: '—', sign: 0 };

// Build a Metric from a ratio (0.01 => +1.0%). sign is derived from the
// ROUNDED percent, so -0.0001 renders a neutral "0.0%", not a red zero.
function metric(ratio: number): Metric {
    const pct = Math.round(ratio * 1000) / 10; // one decimal place
    const sign: -1 | 0 | 1 = pct > 0 ? 1 : pct < 0 ? -1 : 0;
    const display = `${sign > 0 ? '+' : ''}${pct.toFixed(1)}%`;
    return { value: ratio, display, sign };
}

export function dayChange(q: QuoteLike, s: MarketLike): Metric {
    const ref = s.market === 'open' ? q.price : q.dayClose;
    if (ref == null || !q.open) return EMPTY;
    return metric((ref - q.open) / q.open);
}

export function preMarket(q: QuoteLike, s: MarketLike): Metric {
    if (!q.prevClose) return EMPTY;
    if (s.earlyHours) {
        // Before the first pre-market trade, price falls back to prevClose — show — not a fake 0.0%.
        if (q.price == null || q.price === q.prevClose) return EMPTY;
        return metric((q.price - q.prevClose) / q.prevClose);
    }
    if (q.open == null) return EMPTY;
    return metric((q.open - q.prevClose) / q.prevClose);
}

export function afterMarket(q: QuoteLike, s: MarketLike): Metric {
    if (!s.afterHours || q.price == null || !q.dayClose) return EMPTY;
    return metric((q.price - q.dayClose) / q.dayClose);
}
```

- [ ] **Step 4: Run the test, verify it passes**

Run: `cd frontend && npx vitest run src/lib/watchlistQuote.test.ts`
Expected: PASS (all cases).

- [ ] **Step 5: Stage (do not commit)**

```bash
git add frontend/src/lib/watchlistQuote.ts frontend/src/lib/watchlistQuote.test.ts
```

---

### Task 4: Frontend `useApi.ts` additions

**Files:**
- Modify: `frontend/src/composables/useApi.ts`

**Interfaces:**
- Consumes: existing `BASE` and `get<T>()` in the file.
- Produces (exports): `NormalizedQuote`, `MarketStatus`, `QuotesResponse`, `Watchlist`, `WatchlistsResponse` types; `fetchQuotes(symbols)`, `fetchWatchlists()`, `createWatchlist(name)`, `updateWatchlist(id, patch)`, `deleteWatchlist(id)`.

- [ ] **Step 1: Append to `useApi.ts`**

Add to the end of `frontend/src/composables/useApi.ts`:

```ts
export type NormalizedQuote = {
    symbol: string;
    price: number | null;
    open: number | null;
    prevClose: number | null;
    dayClose: number | null;
    updated: number;
};
export type MarketStatus = { market: string; earlyHours: boolean; afterHours: boolean; serverTime: string };
export type QuotesResponse = MarketStatus & { quotes: NormalizedQuote[] };

export type Watchlist = { id: string; name: string; symbols: string[] };
export type WatchlistsResponse = { persistent: boolean; watchlists: Watchlist[] };

export function fetchQuotes(symbols: string[]): Promise<QuotesResponse> {
    return get<QuotesResponse>(`/quotes?symbols=${encodeURIComponent(symbols.join(','))}`);
}

// GET /watchlists resolves for 200 (read .persistent); a 503 rejects (caller treats
// as "persistence configured but unavailable" — do NOT fall back to localStorage).
export function fetchWatchlists(): Promise<WatchlistsResponse> {
    return get<WatchlistsResponse>('/watchlists');
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await fetch(`${BASE}${path}`, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data: unknown = null;
    try { data = await r.json(); } catch { /* 204 / empty */ }
    if (!r.ok) throw new Error((data as { message?: string })?.message ?? `HTTP ${r.status}`);
    return data as T;
}

export const createWatchlist = (name: string) => send<Watchlist>('POST', '/watchlists', { name });
export const updateWatchlist = (id: string, patch: { name?: string; symbols?: string[] }) =>
    send<Watchlist>('PATCH', `/watchlists/${id}`, patch);
export const deleteWatchlist = (id: string) => send<void>('DELETE', `/watchlists/${id}`);
```

- [ ] **Step 2: Typecheck**

Run: `cd frontend && npx vue-tsc -b`
Expected: no errors.

- [ ] **Step 3: Stage (do not commit)**

```bash
git add frontend/src/composables/useApi.ts
```

---

### Task 5: Frontend `useWatchlists.ts` composable

**Files:**
- Create: `frontend/src/composables/useWatchlists.ts`

**Interfaces:**
- Consumes: `fetchQuotes`, `fetchWatchlists`, `createWatchlist`, `updateWatchlist`, `deleteWatchlist`, and the `NormalizedQuote`/`MarketStatus`/`Watchlist` types from `./useApi`.
- Produces: `useWatchlists()` returning `{ watchlists, quotes, market, storeMode, storeReady, ui, selectedLists, symbolUnion, createList, renameList, removeList, addSymbol, removeSymbol, toggleSelected, toggleCollapsed, setColumnOpen, setAutoRefresh, retryProbe }`. `storeMode: Ref<'loading'|'remote'|'local'|'error'>`; `quotes: Ref<Map<string, NormalizedQuote>>`; `market: Ref<MarketStatus>`; `ui` holds `{ columnOpen, selectedIds: string[]|null, autoRefresh, collapsed }`.

- [ ] **Step 1: Create the composable**

Create `frontend/src/composables/useWatchlists.ts`:

```ts
import { ref, computed, watch, onScopeDispose, type Ref } from 'vue';
import { useStorage, useDocumentVisibility } from '@vueuse/core';
import {
    fetchQuotes, fetchWatchlists, createWatchlist, updateWatchlist, deleteWatchlist,
    type NormalizedQuote, type MarketStatus, type Watchlist,
} from './useApi';

// Module-level stale-request guard, mirroring strikesSeq/optionSeq in useExplorer.
let quotesSeq = 0;
const SYMBOL_RE = /^[A-Z.]{1,6}$/;

type Ui = {
    columnOpen: boolean;
    selectedIds: string[] | null; // null = all, [] = none, else explicit
    autoRefresh: boolean;
    collapsed: Record<string, boolean>;
};
const UI_DEFAULTS: Ui = { columnOpen: false, selectedIds: null, autoRefresh: true, collapsed: {} };

export type StoreMode = 'loading' | 'remote' | 'local' | 'error';

export function useWatchlists() {
    const watchlists = ref<Watchlist[]>([]);
    const quotes = ref(new Map<string, NormalizedQuote>());
    const market = ref<MarketStatus>({ market: 'closed', earlyHours: false, afterHours: false, serverTime: '' });
    const storeMode = ref<StoreMode>('loading');
    const storeReady = computed(() => storeMode.value === 'remote' || storeMode.value === 'local');
    const ui = useStorage<Ui>('findata.watchlist-ui', UI_DEFAULTS, localStorage, { mergeDefaults: true });
    const visible = useDocumentVisibility();

    // ---- store binding (three outcomes) --------------------------------------
    let localState: Ref<Watchlist[]> | null = null;

    // Top-level (in effect scope): mirror `watchlists` to localStorage in local mode.
    watch(watchlists, (v) => {
        if (storeMode.value === 'local' && localState) localState.value = v;
    }, { deep: false });

    async function retryProbe() {
        storeMode.value = 'loading';
        try {
            const res = await fetchWatchlists();
            if (res.persistent) {
                watchlists.value = res.watchlists;
                storeMode.value = 'remote';
            } else {
                localState = useStorage<Watchlist[]>('findata.watchlists', []);
                watchlists.value = localState.value;
                storeMode.value = 'local';
            }
            pruneSelection();
        } catch (e) {
            console.error('watchlist store probe failed', e);
            storeMode.value = 'error';
        }
    }

    // ---- selection ------------------------------------------------------------
    function pruneSelection() {
        if (ui.value.selectedIds === null) return;
        const live = new Set(watchlists.value.map((w) => w.id));
        // Keep an explicit set explicit — an empty [] ("show none") must survive reload,
        // so do NOT collapse it back to null here.
        ui.value = { ...ui.value, selectedIds: ui.value.selectedIds.filter((id) => live.has(id)) };
    }
    const selectedLists = computed<Watchlist[]>(() => {
        const sel = ui.value.selectedIds;
        if (sel === null) return watchlists.value;
        const set = new Set(sel);
        return watchlists.value.filter((w) => set.has(w.id));
    });
    const symbolUnion = computed<string[]>(() => {
        const s = new Set<string>();
        for (const w of selectedLists.value) for (const sym of w.symbols) s.add(sym);
        return [...s];
    });
    function toggleSelected(id: string) {
        const cur = ui.value.selectedIds ?? watchlists.value.map((w) => w.id);
        const set = new Set(cur);
        set.has(id) ? set.delete(id) : set.add(id);
        ui.value = { ...ui.value, selectedIds: [...set] };
    }
    function toggleCollapsed(id: string) {
        ui.value = { ...ui.value, collapsed: { ...ui.value.collapsed, [id]: !ui.value.collapsed[id] } };
    }
    function setColumnOpen(v: boolean) { ui.value = { ...ui.value, columnOpen: v }; }
    function setAutoRefresh(v: boolean) { ui.value = { ...ui.value, autoRefresh: v }; }

    // ---- mutations (optimistic + per-list serialized writes for remote) -------
    const writeChains = new Map<string, Promise<unknown>>();
    function enqueue(id: string, task: () => Promise<unknown>): Promise<unknown> {
        const prev = writeChains.get(id) ?? Promise.resolve();
        const next = prev.catch(() => {}).then(task);
        writeChains.set(id, next);
        return next;
    }
    async function persist(id: string, op: () => Promise<unknown>) {
        if (storeMode.value !== 'remote') return; // local: the watch() mirror already persisted
        try {
            await enqueue(id, op);
        } catch (e) {
            // Do NOT restore a whole-array snapshot — that would clobber concurrent optimistic
            // edits to OTHER lists. Resync authoritative state from the server instead.
            console.error('watchlist write failed; resyncing from server', e);
            try { watchlists.value = (await fetchWatchlists()).watchlists; }
            catch (e2) { console.error('resync failed; keeping optimistic state', e2); }
        }
    }

    async function createList(name: string) {
        const clean = name.trim();
        if (!clean) return;
        let w: Watchlist;
        if (storeMode.value === 'remote') {
            try { w = await createWatchlist(clean); }
            catch (e) { console.error('create failed', e); return; }
        } else {
            w = { id: crypto.randomUUID(), name: clean, symbols: [] };
        }
        watchlists.value = [...watchlists.value, w];
        if (ui.value.selectedIds !== null) {
            ui.value = { ...ui.value, selectedIds: [...ui.value.selectedIds, w.id] };
        }
    }
    function renameList(id: string, name: string) {
        const clean = name.trim();
        if (!clean) return;
        watchlists.value = watchlists.value.map((w) => (w.id === id ? { ...w, name: clean } : w));
        void persist(id, () => updateWatchlist(id, { name: clean }));
    }
    function removeList(id: string) {
        watchlists.value = watchlists.value.filter((w) => w.id !== id);
        if (ui.value.selectedIds !== null) {
            // Preserve explicit-empty ("show none"); pruning to [] is not a collapse to null.
            ui.value = { ...ui.value, selectedIds: ui.value.selectedIds.filter((x) => x !== id) };
        }
        if (ui.value.collapsed[id] !== undefined) {
            const c = { ...ui.value.collapsed }; delete c[id];
            ui.value = { ...ui.value, collapsed: c };
        }
        void persist(id, () => deleteWatchlist(id));
    }
    function setSymbols(id: string, symbols: string[]) {
        watchlists.value = watchlists.value.map((w) => (w.id === id ? { ...w, symbols } : w));
        void persist(id, () => updateWatchlist(id, { symbols }));
    }
    function addSymbol(id: string, raw: string) {
        const sym = raw.trim().toUpperCase();
        if (!SYMBOL_RE.test(sym)) return;
        const w = watchlists.value.find((x) => x.id === id);
        if (!w || w.symbols.includes(sym) || w.symbols.length >= 100) return;
        setSymbols(id, [...w.symbols, sym]);
    }
    function removeSymbol(id: string, sym: string) {
        const w = watchlists.value.find((x) => x.id === id);
        if (!w) return;
        setSymbols(id, w.symbols.filter((s) => s !== sym));
    }

    // ---- refresh loop (one predicate, one recursive timer) --------------------
    const shouldPoll = computed(() => ui.value.columnOpen && ui.value.autoRefresh && visible.value === 'visible');
    let timer: ReturnType<typeof setTimeout> | null = null;
    function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }

    async function refresh() {
        const syms = symbolUnion.value;
        if (syms.length === 0) return; // backend 400s on empty; keep last-good
        const seq = ++quotesSeq;
        try {
            const res = await fetchQuotes(syms);
            if (seq !== quotesSeq) return;
            const m = new Map(quotes.value);
            for (const q of res.quotes) m.set(q.symbol, q);
            quotes.value = m;
            market.value = { market: res.market, earlyHours: res.earlyHours, afterHours: res.afterHours, serverTime: res.serverTime };
        } catch (e) {
            if (seq !== quotesSeq) return;
            console.error('quotes refresh failed', e); // keep last-good, retry next tick
        }
    }
    function scheduleTick() {
        clearTimer();
        if (!shouldPoll.value) return;
        const ms = market.value.market === 'closed' ? 60000 : 15000;
        timer = setTimeout(async () => { await refresh(); scheduleTick(); }, ms);
    }

    watch(shouldPoll, (on) => {
        if (on) void refresh().then(scheduleTick);
        else clearTimer();
    }, { immediate: true });
    // Re-fetch when the SELECTED symbol set actually changes (keyed on the joined string so a
    // rename or an edit to a non-selected list doesn't trigger a redundant fetch).
    watch(() => symbolUnion.value.join(','), () => { if (shouldPoll.value) void refresh(); });
    onScopeDispose(clearTimer);

    void retryProbe();

    return {
        watchlists, quotes, market, storeMode, storeReady, ui,
        selectedLists, symbolUnion,
        createList, renameList, removeList, addSymbol, removeSymbol,
        toggleSelected, toggleCollapsed, setColumnOpen, setAutoRefresh, retryProbe,
    };
}
```

- [ ] **Step 2: Typecheck**

Run: `cd frontend && npx vue-tsc -b`
Expected: no errors. (If `vue-tsc` complains about an unused local, remove it — `noUnusedLocals` is on.)

- [ ] **Step 3: Stage (do not commit)**

```bash
git add frontend/src/composables/useWatchlists.ts
```

---

### Task 6: `WatchlistPanel.vue`

**Files:**
- Create: `frontend/src/components/WatchlistPanel.vue`

**Interfaces:**
- Consumes: the object returned by `useWatchlists()` (passed in as a single prop `wl`), plus the metric functions from `../lib/watchlistQuote`.
- Produces: a self-contained column component. No emits — it calls `wl` methods directly.

- [ ] **Step 1: Create the component**

Create `frontend/src/components/WatchlistPanel.vue`:

```vue
<script setup lang="ts">
import { ref, computed } from 'vue';
import type { useWatchlists } from '../composables/useWatchlists';
import { dayChange, preMarket, afterMarket } from '../lib/watchlistQuote';
import type { NormalizedQuote } from '../composables/useApi';

const props = defineProps<{ wl: ReturnType<typeof useWatchlists> }>();
const wl = props.wl;

const dropdownOpen = ref(false);
const newName = ref('');
const addInputs = ref<Record<string, string>>({});

const marketLabel = computed(() => {
    const m = wl.market.value;
    if (m.earlyHours) return 'pre-market';
    if (m.afterHours) return 'after-hours';
    return m.market; // 'open' | 'closed' | 'extended-hours'
});

function q(symbol: string): NormalizedQuote | undefined { return wl.quotes.value.get(symbol); }
function priceText(symbol: string): string {
    const p = q(symbol)?.price;
    return p == null ? '—' : p.toFixed(2);
}

function submitNew() {
    const n = newName.value.trim();
    if (!n) return;
    void wl.createList(n);
    newName.value = '';
}
function submitSymbol(id: string) {
    const v = (addInputs.value[id] ?? '').trim();
    if (!v) return;
    wl.addSymbol(id, v);
    addInputs.value = { ...addInputs.value, [id]: '' };
}
function renamePrompt(id: string, current: string) {
    const next = window.prompt('Rename watchlist', current);
    if (next && next.trim()) wl.renameList(id, next.trim());
}
function confirmDelete(id: string, name: string) {
    if (window.confirm(`Delete watchlist "${name}"?`)) wl.removeList(id);
}
</script>

<template>
    <aside class="watchlist">
        <div class="wl-head">
            <div class="dropdown">
                <button class="wl-btn" @click="dropdownOpen = !dropdownOpen">Lists ▾</button>
                <div v-if="dropdownOpen" class="dropdown-menu" @mouseleave="dropdownOpen = false">
                    <label v-for="w in wl.watchlists.value" :key="w.id" class="dd-item">
                        <input
                            type="checkbox"
                            :checked="wl.selectedLists.value.some((s) => s.id === w.id)"
                            @change="wl.toggleSelected(w.id)"
                        />
                        {{ w.name }}
                    </label>
                    <div v-if="!wl.watchlists.value.length" class="dd-empty">no lists yet</div>
                </div>
            </div>
            <button
                class="wl-btn"
                :class="{ on: wl.ui.value.autoRefresh }"
                title="Auto-refresh"
                @click="wl.setAutoRefresh(!wl.ui.value.autoRefresh)"
            >⟳</button>
            <span class="mkt" :class="marketLabel">{{ marketLabel }}</span>
        </div>

        <div class="new-list">
            <input
                v-model="newName"
                class="wl-input"
                placeholder="+ New watchlist"
                @keydown.enter="submitNew"
            />
        </div>

        <div v-if="wl.storeMode.value === 'loading'" class="wl-msg">loading…</div>
        <div v-else-if="wl.storeMode.value === 'error'" class="wl-msg">
            persistence unavailable
            <button class="wl-btn" @click="wl.retryProbe()">retry</button>
        </div>
        <template v-else>
            <div v-if="!wl.selectedLists.value.length" class="wl-msg">
                {{ wl.watchlists.value.length ? 'pick a list above' : 'create a watchlist to begin' }}
            </div>

            <div v-for="w in wl.selectedLists.value" :key="w.id" class="list">
                <div class="list-head">
                    <button class="chevron" @click="wl.toggleCollapsed(w.id)">
                        {{ wl.ui.value.collapsed[w.id] ? '▸' : '▾' }}
                    </button>
                    <span class="list-name" @dblclick="renamePrompt(w.id, w.name)">{{ w.name }}</span>
                    <button class="icon" title="Rename" @click="renamePrompt(w.id, w.name)">✎</button>
                    <button class="icon" title="Delete" @click="confirmDelete(w.id, w.name)">🗑</button>
                </div>

                <div v-if="!wl.ui.value.collapsed[w.id]" class="list-body">
                    <input
                        :value="addInputs[w.id] ?? ''"
                        class="wl-input sym-input"
                        placeholder="+ symbol"
                        @input="addInputs = { ...addInputs, [w.id]: ($event.target as HTMLInputElement).value.toUpperCase() }"
                        @keydown.enter="submitSymbol(w.id)"
                    />
                    <div v-if="!w.symbols.length" class="wl-msg small">no symbols</div>
                    <div v-for="sym in w.symbols" :key="sym" class="row">
                        <div class="row-main">
                            <span class="sym">{{ sym }}</span>
                            <span class="price">{{ priceText(sym) }}</span>
                            <span
                                class="chg"
                                :class="q(sym) ? { up: dayChange(q(sym)!, wl.market.value).sign > 0, down: dayChange(q(sym)!, wl.market.value).sign < 0 } : {}"
                            >{{ q(sym) ? dayChange(q(sym)!, wl.market.value).display : '—' }}</span>
                            <button class="icon rm" title="Remove" @click="wl.removeSymbol(w.id, sym)">×</button>
                        </div>
                        <div v-if="q(sym)" class="row-sub">
                            <span v-if="preMarket(q(sym)!, wl.market.value).value !== null">
                                PM {{ preMarket(q(sym)!, wl.market.value).display }}
                            </span>
                            <span v-if="afterMarket(q(sym)!, wl.market.value).value !== null">
                                · AH {{ afterMarket(q(sym)!, wl.market.value).display }}
                            </span>
                        </div>
                    </div>
                </div>
            </div>
        </template>
    </aside>
</template>

<style scoped>
.watchlist {
    width: 280px; flex-shrink: 0; display: flex; flex-direction: column; gap: 8px;
    background: var(--surface); border: 1px solid var(--border); border-radius: var(--r);
    padding: 10px; overflow-y: auto;
}
.wl-head { display: flex; align-items: center; gap: 6px; }
.dropdown { position: relative; }
.dropdown-menu {
    position: absolute; top: 100%; left: 0; z-index: 10; margin-top: 4px; min-width: 160px;
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    padding: 6px; display: flex; flex-direction: column; gap: 4px;
}
.dd-item { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text); cursor: pointer; }
.dd-empty, .wl-msg { color: var(--text-dimmer); font-size: 12px; padding: 6px 2px; }
.wl-msg.small { padding: 2px; }
.wl-btn {
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text-dim); font-size: 12px; padding: 4px 10px; cursor: pointer;
}
.wl-btn.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.mkt { margin-left: auto; font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-dimmer); }
.mkt.open { color: var(--green, #22c55e); }
.wl-input {
    width: 100%; background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text); font-size: 12px; padding: 5px 8px; outline: none;
}
.wl-input:focus { border-color: var(--accent); }
.list { border-top: 1px solid var(--border); padding-top: 6px; }
.list-head { display: flex; align-items: center; gap: 4px; }
.chevron { background: none; border: none; color: var(--text-dim); cursor: pointer; font-size: 12px; }
.list-name { flex: 1; font-weight: 600; font-size: 13px; color: var(--text); cursor: default; }
.icon { background: none; border: none; color: var(--text-dimmer); cursor: pointer; font-size: 12px; }
.icon:hover { color: var(--text); }
.list-body { display: flex; flex-direction: column; gap: 3px; margin-top: 4px; }
.sym-input { margin-bottom: 4px; }
.row { padding: 2px 0; }
.row-main { display: grid; grid-template-columns: 1fr auto auto 18px; align-items: center; gap: 6px; }
.sym { font-family: var(--mono); font-size: 12px; color: var(--text); }
.price { font-family: var(--mono); font-size: 12px; color: var(--text-dim); text-align: right; }
.chg { font-family: var(--mono); font-size: 12px; text-align: right; color: var(--text-dim); }
.chg.up { color: var(--green, #22c55e); }
.chg.down { color: var(--red, #ef4444); }
.rm { justify-self: end; }
.row-sub { font-size: 10px; color: var(--text-dimmer); font-family: var(--mono); padding-left: 2px; }
</style>
```

- [ ] **Step 2: Typecheck + build**

Run: `cd frontend && npx vue-tsc -b && npm run build`
Expected: build succeeds.

- [ ] **Step 3: Stage (do not commit)**

```bash
git add frontend/src/components/WatchlistPanel.vue
```

---

### Task 7: Wire `TopBar.vue` toggle + `App.vue` integration (browser-verified)

**Files:**
- Modify: `frontend/src/components/TopBar.vue` (toggle button + prop/emit)
- Modify: `frontend/src/App.vue` (instantiate `useWatchlists`, mount panel, wire toggle, mobile stacking)

**Interfaces:**
- Consumes: `useWatchlists()`; `WatchlistPanel.vue`.
- Produces: the fully wired feature.

- [ ] **Step 1: Add the toggle to `TopBar.vue`**

Add to the `defineProps` object:

```ts
    watchlistOpen: boolean;
```

Add to the `defineEmits` object:

```ts
    'update:watchlist-open': [v: boolean];
```

In the template, add a toggle button right after the closing `</div>` of the show-spy/vol/mc `.toggles` group (before the Replay button):

```html
        <button
            class="tog"
            :class="{ on: watchlistOpen }"
            title="Toggle watchlist column"
            @click="emit('update:watchlist-open', !watchlistOpen)"
        >Watch</button>
```

- [ ] **Step 2: Wire `App.vue`**

In `<script setup>` of `frontend/src/App.vue`, add the imports and instance:

```ts
import WatchlistPanel from './components/WatchlistPanel.vue';
import { useWatchlists } from './composables/useWatchlists';
```

After `const explorer = useExplorer(() => settings.value);` add:

```ts
const watchlists = useWatchlists();
```

Pass the prop + handler to `<TopBar>` (add these two lines among its bindings):

```html
            :watchlist-open="watchlists.ui.value.columnOpen"
            @update:watchlist-open="watchlists.setColumnOpen"
```

Add the panel to the template, immediately after the closing `</aside>` of `.sidebar` and before `</main>`:

```html
            <WatchlistPanel v-if="watchlists.ui.value.columnOpen" :wl="watchlists" />
```

- [ ] **Step 3: Mobile stacking**

The existing `@media (max-width: 1023px)` block in `App.vue` sets `.main { flex-direction: column }`, so the panel stacks automatically. Add one rule inside that media block so the column goes full-width when stacked:

```css
    .watchlist { width: 100%; }
```

(`.watchlist` is scoped to `WatchlistPanel.vue`; add this rule there instead, inside a `@media (max-width: 1023px)` block, to respect scoping.)

Concretely, append to `WatchlistPanel.vue`'s `<style scoped>`:

```css
@media (max-width: 1023px) {
    .watchlist { width: 100%; }
}
```

- [ ] **Step 4: Typecheck + build**

Run: `cd frontend && npx vue-tsc -b && npm run build`
Expected: build succeeds.

- [ ] **Step 5: Browser verification (required — this repo's rule: green build ≠ working feature)**

Start both servers (backend `npm run dev` in `backend/`, frontend `npm run dev` in `frontend/`). In the browser at `http://localhost:5173`:

1. Click **Watch** in the top bar → the far-right column appears; chart narrows.
2. Type a name in "+ New watchlist", press Enter → a list header appears.
3. Expand it, type `AAPL`, Enter → a row appears; within ~15s a price and day% render (or `—` if the market is closed — check the market-status label).
4. Add `MSFT`; remove `AAPL` with `×`.
5. Toggle the **Lists ▾** dropdown; uncheck the list → it disappears from the column; re-check → returns.
6. Toggle auto-refresh (⟳) off, then on.
7. Collapse/expand a list via the chevron.
8. Reload the page → column-open state, selection, collapse, and (localStorage mode) the lists persist.
9. Toggle **Watch** off → column hides, chart reclaims width.

Note any discrepancy and fix before staging. Confirm `backend/.env` has no `DATABASE_URL` for the localStorage path (or a reachable Postgres for the persistent path).

- [ ] **Step 6: Stage (do not commit)**

```bash
git add frontend/src/components/TopBar.vue frontend/src/App.vue frontend/src/components/WatchlistPanel.vue
```

---

## Notes for the executor

- **Do not run `git commit`** — staging only. The user commits after review.
- Frontend component/composable behavior is verified by typecheck + build + the browser checklist (Task 7 Step 5), not unit tests — this repo's vitest is `environment: 'node'` and only picks up pure-TS `*.test.ts` (no component testing setup). The metric math (Task 3) and backend routes (Tasks 1–2) carry the automated coverage.
- The market-status label in the column contextualizes price freshness; per-row staleness badges are out of scope.
