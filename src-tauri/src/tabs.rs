use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::db::Db;

#[derive(Debug, Serialize)]
pub struct TabRow {
    pub id: String,
    pub kind: String,
    pub position: i64,
    pub state: String,
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<TabRow>> {
    let mut stmt =
        conn.prepare("SELECT id, kind, position, state FROM tabs ORDER BY position, id")?;
    let rows = stmt
        .query_map([], |r| {
            Ok(TabRow {
                id: r.get(0)?,
                kind: r.get(1)?,
                position: r.get(2)?,
                state: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn create(
    conn: &Connection,
    id: String,
    kind: String,
    state: String,
) -> rusqlite::Result<TabRow> {
    // MAX(position)+1, never count(): after any close, count() collides with an
    // existing row and ORDER BY position becomes arbitrary across restarts.
    conn.execute(
        "INSERT INTO tabs (id, kind, position, state)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(position), -1) + 1 FROM tabs), ?3)",
        (&id, &kind, &state),
    )?;
    conn.query_row(
        "SELECT id, kind, position, state FROM tabs WHERE id = ?1",
        [&id],
        |r| {
            Ok(TabRow {
                id: r.get(0)?,
                kind: r.get(1)?,
                position: r.get(2)?,
                state: r.get(3)?,
            })
        },
    )
}

/// UPDATE, never UPSERT — see the closed-tab test.
pub fn update_state(conn: &Connection, id: String, state: String) -> rusqlite::Result<()> {
    conn.execute("UPDATE tabs SET state = ?2 WHERE id = ?1", (&id, &state))?;
    Ok(())
}

pub fn close(conn: &Connection, id: String) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM tabs WHERE id = ?1", [&id])?;
    Ok(())
}

pub fn state_get(conn: &Connection, key: String) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT value FROM app_state WHERE key = ?1", [&key], |r| {
        r.get(0)
    })
    .optional()
}

pub fn state_set(conn: &Connection, key: String, value: String) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (&key, &value),
    )?;
    Ok(())
}

fn lock<'a>(db: &'a State<Db>) -> std::sync::MutexGuard<'a, Connection> {
    db.0.lock().expect("db mutex poisoned")
}

#[tauri::command]
pub fn tabs_list(db: State<Db>) -> Result<Vec<TabRow>, String> {
    list(&lock(&db)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn tabs_create(
    db: State<Db>,
    id: String,
    kind: String,
    state: String,
) -> Result<TabRow, String> {
    create(&lock(&db), id, kind, state).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn tabs_update_state(db: State<Db>, id: String, state: String) -> Result<(), String> {
    update_state(&lock(&db), id, state).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn tabs_close(db: State<Db>, id: String) -> Result<(), String> {
    close(&lock(&db), id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn app_state_get(db: State<Db>, key: String) -> Result<Option<String>, String> {
    state_get(&lock(&db), key).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn app_state_set(db: State<Db>, key: String, value: String) -> Result<(), String> {
    state_set(&lock(&db), key, value).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn mem() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        db::configure(&conn).unwrap();
        db::migrate(&conn).unwrap();
        conn
    }

    #[test]
    fn create_assigns_max_position_plus_one_and_list_is_ordered() {
        let c = mem();
        create(&c, "a".into(), "replay".into(), "{}".into()).unwrap();
        create(&c, "b".into(), "replay".into(), "{}".into()).unwrap();
        create(&c, "z".into(), "watchlist".into(), "{}".into()).unwrap();
        let rows = list(&c).unwrap();
        assert_eq!(
            rows.iter().map(|r| r.position).collect::<Vec<_>>(),
            vec![0, 1, 2]
        );
        assert_eq!(rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["a", "b", "z"]);
    }

    #[test]
    fn position_does_not_collide_after_a_close() {
        // count() would give the new tab position 2 while `z` already holds 2,
        // making ORDER BY position arbitrary and silently reordering tabs.
        let c = mem();
        for id in ["a", "b", "z"] {
            create(&c, id.into(), "replay".into(), "{}".into()).unwrap();
        }
        close(&c, "b".into()).unwrap();
        let fresh = create(&c, "n".into(), "replay".into(), "{}".into()).unwrap();
        assert_eq!(fresh.position, 3);
        let rows = list(&c).unwrap();
        assert_eq!(rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["a", "z", "n"]);
    }

    #[test]
    fn update_state_round_trips_unicode_and_quotes() {
        let c = mem();
        create(&c, "a".into(), "replay".into(), "{}".into()).unwrap();
        let blob = r#"{"symbol":"SPY","note":"café \"quoted\" ☰▶"}"#;
        update_state(&c, "a".into(), blob.into()).unwrap();
        assert_eq!(list(&c).unwrap()[0].state, blob);
    }

    #[test]
    fn update_state_does_not_resurrect_a_closed_tab() {
        // A debounced write can land after the tab was closed. An UPSERT here
        // would bring the row back from the dead.
        let c = mem();
        create(&c, "a".into(), "replay".into(), "{}".into()).unwrap();
        close(&c, "a".into()).unwrap();
        update_state(&c, "a".into(), r#"{"symbol":"QQQ"}"#.into()).unwrap();
        assert!(list(&c).unwrap().is_empty());
    }

    #[test]
    fn app_state_round_trips_and_overwrites() {
        let c = mem();
        assert_eq!(state_get(&c, "active_tab_id".into()).unwrap(), None);
        state_set(&c, "active_tab_id".into(), "a".into()).unwrap();
        state_set(&c, "active_tab_id".into(), "b".into()).unwrap();
        assert_eq!(state_get(&c, "active_tab_id".into()).unwrap(), Some("b".into()));
    }
}
