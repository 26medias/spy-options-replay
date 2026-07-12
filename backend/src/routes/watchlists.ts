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
