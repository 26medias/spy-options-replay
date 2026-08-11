#!/usr/bin/env node
// One-shot: copy watchlists from the dev Postgres into the Tauri app.db.
//
//   RUN ORDER MATTERS: launch the app once and quit it first. app.db and its
//   schema exist only after Rust has applied migration v1 — this script must
//   never create tables, or it would duplicate the DDL and leave user_version
//   unset so v1 later re-runs against existing tables.
//
//   Usage: node scripts/pg-to-sqlite.mjs
//
//   psql is NOT installed locally; Postgres is reachable only via the container.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DB = join(homedir(), '.local/share/com.kaihive.findata/app.db');
const CONTAINER = process.env.PG_CONTAINER ?? 'dev-postgres';
const PG_USER = process.env.PG_USER ?? 'app';
const PG_DB = process.env.PG_DB ?? 'stock';
const PG_PASS = process.env.PG_PASS ?? 'local_dev_pw';

if (!existsSync(DB)) {
    console.error(`${DB} not found — launch the app once and quit it first.`);
    process.exit(1);
}

const sql = `SELECT COALESCE(json_agg(row_to_json(t)), '[]') FROM
    (SELECT id, name, symbols, position FROM watchlists ORDER BY position, id) t`;
const raw = execFileSync('docker', [
    'exec', '-e', `PGPASSWORD=${PG_PASS}`, CONTAINER,
    'psql', '-U', PG_USER, '-d', PG_DB, '-tAc', sql,
], { encoding: 'utf8' }).trim();
const rows = JSON.parse(raw || '[]');
console.log(`read ${rows.length} watchlists from postgres`);

const esc = (s) => `'${String(s).replace(/'/g, "''")}'`;
const stmts = [
    // `.timeout`, not `PRAGMA busy_timeout` — the pragma emits a result row that
    // would be scraped along with the count below.
    '.timeout 5000',
    'BEGIN;',
    // DO NOTHING, not INSERT OR REPLACE: the latter is idempotent only against
    // an untouched target — re-running after a rename in the app would silently
    // revert it to the Postgres snapshot.
    ...rows.map((r) =>
        `INSERT INTO watchlists (id, name, symbols, position) VALUES (` +
        `${esc(r.id)}, ${esc(r.name)}, ${esc(JSON.stringify(r.symbols))}, ${Number(r.position)}` +
        `) ON CONFLICT(id) DO NOTHING;`),
    'COMMIT;',
    'SELECT count(*) FROM watchlists;',
].join('\n');

const out = execFileSync('sqlite3', [DB], { input: stmts, encoding: 'utf8' }).trim();
console.log(`app.db now holds ${out} watchlists`);
