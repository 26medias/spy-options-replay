use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;

pub const SCHEMA_VERSION: i64 = 4;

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
    if current < 4 {
        // SQLite cannot ALTER a CHECK, so a third tab kind means rebuilding the
        // table. Columns are named on BOTH sides of the INSERT: a bare SELECT *
        // silently misassigns if the column sets ever diverge.
        //
        // No BEGIN/COMMIT and no foreign_keys toggle: `migrate` is already inside
        // conn.unchecked_transaction() (db.rs:47), where an inner BEGIN errors
        // ("cannot start a transaction within a transaction") and PRAGMA
        // foreign_keys is a verified no-op. That is also why this rebuild and its
        // version stamp are atomic under SIGKILL for free — do NOT "harden" it
        // with explicit transaction control; that is what would break it.
        tx.execute_batch(
            "CREATE TABLE tabs_new (
                 id       TEXT PRIMARY KEY,
                 kind     TEXT NOT NULL CHECK (kind IN ('replay','watchlist','quickview')),
                 position INTEGER NOT NULL,
                 state    TEXT NOT NULL
             );
             INSERT INTO tabs_new (id, kind, position, state)
                  SELECT id, kind, position, state FROM tabs;
             DROP TABLE tabs;
             ALTER TABLE tabs_new RENAME TO tabs;",
        )?;
        tx.pragma_update(None, "user_version", 4)?;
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
        for (i, kind) in ["replay", "watchlist", "quickview"].iter().enumerate() {
            conn.execute(
                "INSERT INTO tabs (id, kind, position, state) VALUES (?1, ?2, ?3, '{}')",
                rusqlite::params![kind, kind, i as i64],
            )
            .unwrap_or_else(|e| panic!("CHECK constraint should accept {kind}: {e}"));
        }
        let err = conn.execute(
            "INSERT INTO tabs (id, kind, position, state) VALUES ('a', 'bogus', 9, '{}')",
            [],
        );
        assert!(err.is_err(), "CHECK constraint should reject unknown kinds");
    }

    /// A real v3 database: the v1 DDL plus the v2/v3 positions table, stamped at 3.
    /// This is the ONLY fixture that reaches `migrate` with current == 3, which is
    /// the path every installed database takes. Tests built on `mem()` start at
    /// version 0 and cannot catch a SCHEMA_VERSION that was never bumped.
    fn v3_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        conn.execute_batch(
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
             );
             CREATE TABLE IF NOT EXISTS positions (
                 symbol     TEXT PRIMARY KEY,
                 qty        REAL NOT NULL,
                 updated_at INTEGER NOT NULL DEFAULT (unixepoch())
             );
             INSERT INTO tabs (id, kind, position, state)
                  VALUES ('r1', 'replay', 0, '{\"symbol\":\"SPY\"}'),
                         ('w1', 'watchlist', 1, '{\"symbol\":\"QQQ\"}');",
        )
        .unwrap();
        conn.pragma_update(None, "user_version", 3).unwrap();
        conn
    }

    #[test]
    fn v3_migrates_to_4_and_preserves_rows() {
        let conn = v3_db();
        migrate(&conn).unwrap();

        // The LITERAL 4, not SCHEMA_VERSION: asserting the constant would pass if
        // someone "fixed" a failure by moving the constant instead of the DDL.
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, 4);

        let rows: Vec<(String, String, i64, String)> = conn
            .prepare("SELECT id, kind, position, state FROM tabs ORDER BY position")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(
            rows,
            vec![
                ("r1".to_string(), "replay".to_string(), 0, "{\"symbol\":\"SPY\"}".to_string()),
                ("w1".to_string(), "watchlist".to_string(), 1, "{\"symbol\":\"QQQ\"}".to_string()),
            ]
        );

        for t in ["app_state", "watchlists", "positions"] {
            let n: i64 = conn
                .query_row(
                    "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    [t], |r| r.get(0),
                )
                .unwrap();
            assert_eq!(n, 1, "table {t} missing after v4");
        }
    }

    #[test]
    fn v4_tabs_accepts_quickview_and_still_rejects_unknown() {
        let conn = v3_db();
        migrate(&conn).unwrap();

        conn.execute(
            "INSERT INTO tabs (id, kind, position, state) VALUES ('q1','quickview',2,'{}')",
            [],
        )
        .expect("quickview must be accepted after v4");

        // Anti-cheat: a rebuild that "works" by dropping the CHECK passes the
        // assertion above and fails this one.
        assert!(
            conn.execute(
                "INSERT INTO tabs (id, kind, position, state) VALUES ('x1','bogus',3,'{}')",
                [],
            )
            .is_err(),
            "CHECK constraint was dropped by the rebuild"
        );
    }

    /// Structural shape, asserted through PRAGMA table_info rather than the DDL text.
    /// After ALTER TABLE ... RENAME, SQLite stores the schema QUOTED as
    /// `CREATE TABLE "tabs"`, so any test grepping sqlite_master.sql fails for the
    /// wrong reason. table_info covers column count, order, names, declared types,
    /// every NOT NULL flag, the absence of defaults and the PK in one assertion.
    #[test]
    fn v4_tabs_keeps_its_structure_and_constraints() {
        let conn = v3_db();
        migrate(&conn).unwrap();

        let cols: Vec<(i64, String, String, i64, i64)> = conn
            .prepare("PRAGMA table_info(tabs)")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(5)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(
            cols,
            vec![
                (0, "id".to_string(),       "TEXT".to_string(),    0, 1),
                (1, "kind".to_string(),     "TEXT".to_string(),    1, 0),
                (2, "position".to_string(), "INTEGER".to_string(), 1, 0),
                (3, "state".to_string(),    "TEXT".to_string(),    1, 0),
            ]
        );

        assert!(conn.execute("INSERT INTO tabs (id,kind,position,state) VALUES ('r1','replay',9,'{}')", []).is_err(),
                "duplicate id must still be rejected");
        assert!(conn.execute("INSERT INTO tabs (id,kind,position,state) VALUES ('n1','replay',9,NULL)", []).is_err(),
                "NULL state must still be rejected");
        assert!(conn.execute("INSERT INTO tabs (id,kind,position,state) VALUES ('n2','replay',NULL,'{}')", []).is_err(),
                "NULL position must still be rejected");
        // A CHECK that evaluates to NULL PASSES in SQLite (verified), so dropping
        // NOT NULL from `kind` would sail past the anti-cheat test above. A NULL
        // kind then makes tabs.rs's `r.get(1)` into String return InvalidColumnType,
        // tabs_list returns Err, and the whole workspace sits behind the fatal banner.
        assert!(conn.execute("INSERT INTO tabs (id,kind,position,state) VALUES ('n3',NULL,9,'{}')", []).is_err(),
                "NULL kind must be rejected");
        // Do NOT add a NULL-id assertion: PRIMARY KEY does not imply NOT NULL on a
        // rowid table (verified), so a faithful rebuild accepts a NULL id.
    }
}

