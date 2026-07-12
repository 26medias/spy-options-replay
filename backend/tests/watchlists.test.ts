import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('pg', () => {
    const Pool = vi.fn(() => ({ query, on: vi.fn(), end: vi.fn() }));
    return { default: { Pool }, Pool }; // support both `import pg from 'pg'` and `import { Pool }`
});

// Import AFTER the mock is registered.
const { app } = await import('../src/index.js');

describe('/watchlists — not persistent', () => {
    beforeEach(() => {
        delete process.env.POSTGRES_CONN;
        delete process.env.DATABASE_URL;
        query.mockReset();
    });

    it('GET reports persistent:false with no connection string', async () => {
        const r = await app.request('/watchlists');
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({ persistent: false, watchlists: [] });
        expect(query).not.toHaveBeenCalled();
    });

    it('mutations 501 with no connection string', async () => {
        const post = await app.request('/watchlists', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Tech' }),
        });
        expect(post.status).toBe(501);
    });
});

describe('/watchlists — persistent', () => {
    beforeEach(() => {
        delete process.env.DATABASE_URL;
        process.env.POSTGRES_CONN = 'postgres://localhost/test'; // primary var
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
    afterEach(() => { delete process.env.POSTGRES_CONN; delete process.env.DATABASE_URL; });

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
