import pg from 'pg';

let pool: pg.Pool | undefined;
let schemaPromise: Promise<void> | undefined;

// Postgres connection string. Prefer POSTGRES_CONN; DATABASE_URL kept as a fallback.
function connString(): string | undefined {
    return process.env.POSTGRES_CONN ?? process.env.DATABASE_URL;
}

export function isPersistent(): boolean {
    return !!connString();
}

export function getPool(): pg.Pool {
    if (!pool) {
        pool = new pg.Pool({
            connectionString: connString(),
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
