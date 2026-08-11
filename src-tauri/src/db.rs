use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;

pub const SCHEMA_VERSION: i64 = 1;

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
    }
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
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
    fn tabs_table_rejects_unknown_kind() {
        let conn = mem();
        let err = conn.execute(
            "INSERT INTO tabs (id, kind, position, state) VALUES ('a', 'bogus', 0, '{}')",
            [],
        );
        assert!(err.is_err(), "CHECK constraint should reject unknown kinds");
    }
}
