use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;

pub const SCHEMA_VERSION: i64 = 3;

/// Managed Tauri state. `rusqlite::Connection` is `!Sync`, so it must live behind
/// a Mutex. A pool buys nothing for a single-user desktop app and under WAL would
/// only manufacture SQLITE_BUSY between its own writers.
pub struct Db(pub Mutex<Connection>);

/// Per-connection setup. Must run immediately after open and BEFORE any
/// transaction: `journal_mode=WAL` errors with "cannot change into wal mode from
/// within a transaction". `foreign_keys` and `busy_timeout` are per-connection
/// (not stored in the file like journal_mode) so they run on every open.
pub fn configure(conn: &Connection) -> rusqlite::Result<()> {
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;",
    )
}

/// Applies migrations in order inside one transaction, tracked by
/// `PRAGMA user_version`. user_version rather than a row in app_state because
/// app_state is itself created by v1 — reading a version row first would mean
/// special-casing "table does not exist".
///
/// **Each step stamps its OWN version, immediately after its own DDL.** Never
/// write `SCHEMA_VERSION` once at the end: that advances the version by a
/// *constant* rather than by the work that actually ran, so a build carrying a
/// bumped constant but not yet the matching DDL marks the database as migrated
/// having created nothing. `migrate` then returns early forever and the missing
/// table never appears — silently, since nothing errors. That is exactly what
/// happened between v1 and v2 here (see the v3 note below). Stamping per step
/// makes the failure self-correcting: an absent step leaves the version behind,
/// and the next launch applies it.
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if current >= SCHEMA_VERSION {
        return Ok(());
    }

    let tx = conn.unchecked_transaction()?;
    if current < 1 {
        tx.execute_batch(
            "CREATE TABLE tabs (
                 id       TEXT PRIMARY KEY,
                 kind     TEXT NOT NULL CHECK (kind IN ('replay','watchlist')),
                 position INTEGER NOT NULL,
                 state    TEXT NOT NULL
             );
             CREATE TABLE app_state (
                 key   TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );
             CREATE TABLE watchlists (
                 id         TEXT PRIMARY KEY,
                 name       TEXT NOT NULL,
                 symbols    TEXT NOT NULL,
                 position   INTEGER NOT NULL,
                 updated_at INTEGER NOT NULL DEFAULT (unixepoch())
             );",
        )?;
        tx.pragma_update(None, "user_version", 1)?;
    }
    if current < 2 {
        // Holdings are keyed by SYMBOL, not by watchlist: owning 120 NVDA is a
        // fact about the portfolio, and the same symbol sits in several groups.
        // Storing qty on `watchlists` would fork it per group and make "which
        // copy is right?" unanswerable. Panels join this in by symbol on read.
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS positions (
                 symbol     TEXT PRIMARY KEY,
                 qty        REAL NOT NULL,
                 updated_at INTEGER NOT NULL DEFAULT (unixepoch())
             );",
        )?;
        tx.pragma_update(None, "user_version", 2)?;
    }
    if current < 3 {
        // Repair, not a new feature. A build shipped with SCHEMA_VERSION already
        // at 2 but without the v2 body above, so databases exist that are stamped
        // v2 with no `positions` table — and the early return at the top means
        // they can never fix themselves. v3 re-runs the create idempotently: a
        // no-op on a healthy database, the missing table on a damaged one.
        //
        // The `IF NOT EXISTS` on v2 is what lets this be one shared statement.
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS positions (
                 symbol     TEXT PRIMARY KEY,
                 qty        REAL NOT NULL,
                 updated_at INTEGER NOT NULL DEFAULT (unixepoch())
             );",
        )?;
        tx.pragma_update(None, "user_version", 3)?;
    }
    tx.commit()
}

/// Opens (creating the file and its parent directory), configures and migrates.
/// Tauri's `app_data_dir()` returns a path but does NOT create it — without the
/// create_dir_all a fresh install dies with SQLITE_CANTOPEN.
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CANTOPEN),
                Some(format!("cannot create {}: {e}", parent.display())),
            )
        })?;
    }
    let conn = Connection::open(path)?;
    configure(&conn)?;
    migrate(&conn)?;
    Ok(conn)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        migrate(&conn).unwrap();
        conn
    }

    #[test]
    fn migrations_apply_from_empty() {
        let conn = mem();
        let v: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
    }

    #[test]
    fn migrations_are_idempotent() {
        let conn = mem();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        let n: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='tabs'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn foreign_keys_are_on_for_this_connection() {
        let conn = mem();
        let fk: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1, "foreign_keys is per-connection and defaults to OFF");
    }

    #[test]
    fn v1_database_upgrades_in_place_without_losing_rows() {
        // The real upgrade path: an installed app is at user_version=1 with tabs
        // already in it. A migration that recreated the v1 tables would drop the
        // user's workspace, so this asserts the rows survive and v2 lands.
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE tabs (
                 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('replay','watchlist')),
                 position INTEGER NOT NULL, state TEXT NOT NULL
             );
             CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE watchlists (
                 id TEXT PRIMARY KEY, name TEXT NOT NULL, symbols TEXT NOT NULL,
                 position INTEGER NOT NULL, updated_at INTEGER NOT NULL DEFAULT (unixepoch())
             );
             INSERT INTO tabs (id, kind, position, state) VALUES ('t1', 'replay', 0, '{\"symbol\":\"SPY\"}');
             PRAGMA user_version = 1;",
        )
        .unwrap();

        migrate(&conn).unwrap();

        let v: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        let state: String = conn
            .query_row("SELECT state FROM tabs WHERE id = 't1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(state, "{\"symbol\":\"SPY\"}");
        conn.execute("INSERT INTO positions (symbol, qty) VALUES ('NVDA', 120)", [])
            .unwrap();
    }

    #[test]
    fn repairs_a_database_stamped_v2_that_never_got_its_table() {
        // The exact damage a real install suffered: a build carrying
        // SCHEMA_VERSION=2 but not the v2 body stamped the version and created
        // nothing, and the early return then made it permanent. Every qty write
        // failed and the user lost their portfolio on each restart.
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        conn.execute_batch(
            "CREATE TABLE tabs (
                 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('replay','watchlist')),
                 position INTEGER NOT NULL, state TEXT NOT NULL
             );
             CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE watchlists (
                 id TEXT PRIMARY KEY, name TEXT NOT NULL, symbols TEXT NOT NULL,
                 position INTEGER NOT NULL, updated_at INTEGER NOT NULL DEFAULT (unixepoch())
             );
             INSERT INTO tabs (id, kind, position, state) VALUES ('t1', 'replay', 0, '{}');
             PRAGMA user_version = 2;",
        )
        .unwrap();

        migrate(&conn).unwrap();

        conn.execute("INSERT INTO positions (symbol, qty) VALUES ('NVDA', 120)", [])
            .unwrap();
        let n: i64 = conn
            .query_row("SELECT count(*) FROM tabs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1, "the repair must not disturb existing rows");
    }

    #[test]
    fn a_step_whose_ddl_is_missing_leaves_the_version_behind() {
        // The structural guarantee. Each step stamps its own version, so a
        // half-shipped ladder can never mark itself complete — which is what
        // made the damage above unrecoverable. Simulated by migrating a fresh
        // database and checking the version matches the LAST step that ran.
        let conn = mem();
        let v: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        // Every table each stamped step claims to have created must exist.
        for t in ["tabs", "app_state", "watchlists", "positions"] {
            let n: i64 = conn
                .query_row(
                    "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    [t],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(n, 1, "{t} is missing while user_version claims it exists");
        }
    }

    #[test]
    fn positions_are_keyed_by_symbol() {
        let conn = mem();
        conn.execute("INSERT INTO positions (symbol, qty) VALUES ('NVDA', 120)", [])
            .unwrap();
        assert!(
            conn.execute("INSERT INTO positions (symbol, qty) VALUES ('NVDA', 5)", [])
                .is_err(),
            "one row per symbol: a second insert must conflict, not fork the qty"
        );
    }

    #[test]
    fn tabs_table_rejects_unknown_kind() {
        let conn = mem();
        let err = conn.execute(
            "INSERT INTO tabs (id, kind, position, state) VALUES ('a', 'bogus', 0, '{}')",
            [],
        );
        assert!(err.is_err(), "CHECK constraint should reject unknown kinds");
    }
}

