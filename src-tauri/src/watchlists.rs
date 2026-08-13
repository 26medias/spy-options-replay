use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

use crate::db::Db;

const MAX_NAME: usize = 64;
const MAX_SYMBOLS: usize = 100;

#[derive(Debug, Serialize)]
pub struct Watchlist {
    pub id: String,
    pub name: String,
    pub symbols: Vec<String>,
}

pub fn clean_name(v: &str) -> Option<String> {
    let s = v.trim();
    if s.is_empty() || s.chars().count() > MAX_NAME {
        None
    } else {
        Some(s.to_string())
    }
}

/// Mirrors the deleted Hono route: uppercase, `^[A-Z.]{1,6}$`. Shared with
/// `positions`, which must accept exactly the symbols a watchlist can hold — a
/// looser rule there would let a holding key that no row can ever join against.
pub fn clean_symbol(raw: &str) -> Option<String> {
    let s = raw.trim().to_uppercase();
    let ok = !s.is_empty()
        && s.len() <= 6
        && s.chars().all(|c| c.is_ascii_uppercase() || c == '.');
    if ok {
        Some(s)
    } else {
        None
    }
}

/// Cleans, dedupes and caps a symbol list at 100.
pub fn clean_symbols(v: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in v {
        if let Some(s) = clean_symbol(raw) {
            if !out.contains(&s) {
                out.push(s);
            }
        }
        if out.len() == MAX_SYMBOLS {
            break;
        }
    }
    out
}

fn row(conn: &Connection, id: &str) -> rusqlite::Result<Watchlist> {
    conn.query_row(
        "SELECT id, name, symbols FROM watchlists WHERE id = ?1",
        [id],
        |r| {
            let raw: String = r.get(2)?;
            Ok(Watchlist {
                id: r.get(0)?,
                name: r.get(1)?,
                symbols: serde_json::from_str(&raw).unwrap_or_default(),
            })
        },
    )
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<Watchlist>> {
    let mut stmt = conn
        .prepare("SELECT id, name, symbols FROM watchlists ORDER BY position, id")?;
    // Bound to a local rather than returned as the tail expression: the
    // MappedRows temporary borrows `stmt`, and a tail expression is dropped
    // after the block's locals, so returning it directly fails to borrow-check.
    let rows = stmt
        .query_map([], |r| {
            let raw: String = r.get(2)?;
            Ok(Watchlist {
                id: r.get(0)?,
                name: r.get(1)?,
                symbols: serde_json::from_str(&raw).unwrap_or_default(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn create(conn: &Connection, name: String) -> Result<Watchlist, String> {
    let name = clean_name(&name).ok_or("invalid name")?;
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO watchlists (id, name, symbols, position)
         VALUES (?1, ?2, '[]', (SELECT COALESCE(MAX(position), -1) + 1 FROM watchlists))",
        (&id, &name),
    )
    .map_err(|e| e.to_string())?;
    row(conn, &id).map_err(|e| e.to_string())
}

pub fn update(
    conn: &Connection,
    id: String,
    name: Option<String>,
    symbols: Option<Vec<String>>,
) -> Result<Watchlist, String> {
    if let Some(n) = name {
        let n = clean_name(&n).ok_or("invalid name")?;
        conn.execute(
            "UPDATE watchlists SET name = ?2, updated_at = unixepoch() WHERE id = ?1",
            (&id, &n),
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(s) = symbols {
        let json = serde_json::to_string(&clean_symbols(&s)).map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE watchlists SET symbols = ?2, updated_at = unixepoch() WHERE id = ?1",
            (&id, &json),
        )
        .map_err(|e| e.to_string())?;
    }
    row(conn, &id).map_err(|e| e.to_string())
}

pub fn delete(conn: &Connection, id: String) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM watchlists WHERE id = ?1", [&id])?;
    Ok(())
}

fn lock<'a>(db: &'a State<Db>) -> std::sync::MutexGuard<'a, Connection> {
    db.0.lock().expect("db mutex poisoned")
}

#[tauri::command]
pub fn watchlists_list(db: State<Db>) -> Result<Vec<Watchlist>, String> {
    list(&lock(&db)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn watchlists_create(db: State<Db>, name: String) -> Result<Watchlist, String> {
    create(&lock(&db), name)
}

#[tauri::command]
pub fn watchlists_update(
    db: State<Db>,
    id: String,
    name: Option<String>,
    symbols: Option<Vec<String>>,
) -> Result<Watchlist, String> {
    update(&lock(&db), id, name, symbols)
}

#[tauri::command]
pub fn watchlists_delete(db: State<Db>, id: String) -> Result<(), String> {
    delete(&lock(&db), id).map_err(|e| e.to_string())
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
    fn clean_name_trims_and_bounds() {
        assert_eq!(clean_name("  AI Chips  "), Some("AI Chips".to_string()));
        assert_eq!(clean_name("   "), None);
        assert_eq!(clean_name(&"x".repeat(65)), None);
        assert_eq!(clean_name(&"x".repeat(64)).unwrap().len(), 64);
    }

    #[test]
    fn clean_symbols_uppercases_dedupes_and_filters() {
        let got = clean_symbols(&[
            "spy".into(), "SPY".into(), "brk.b".into(), "".into(),
            "TOOLONG1".into(), "ok".into(), "NV1".into(),
        ]);
        // "NV1" is rejected: the filter mirrors the route's ^[A-Z.]{1,6}$, which
        // excludes digits. Fixtures for the cap test must therefore be letters only.
        assert_eq!(got, vec!["SPY", "BRK.B", "OK"]);
    }

    #[test]
    fn clean_symbols_caps_at_100() {
        // Letters only, <= 6 chars, all distinct: AAA, AAB, ... via base-26.
        let many: Vec<String> = (0..150u32)
            .map(|i| {
                let c = |n: u32| (b'A' + (n % 26) as u8) as char;
                format!("{}{}{}", c(i / 676), c(i / 26), c(i))
            })
            .collect();
        assert_eq!(many.len(), 150);
        assert_eq!(clean_symbols(&many).len(), 100);
    }

    #[test]
    fn create_assigns_max_position_plus_one() {
        let c = mem();
        let a = create(&c, "Alpha".into()).unwrap();
        let b = create(&c, "Beta".into()).unwrap();
        assert_eq!(a.symbols, Vec::<String>::new());
        let rows = list(&c).unwrap();
        assert_eq!(rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec![a.id, b.id]);
    }

    #[test]
    fn update_rejects_an_overlong_name() {
        let c = mem();
        let w = create(&c, "Alpha".into()).unwrap();
        assert!(update(&c, w.id.clone(), Some("y".repeat(65)), None).is_err());
        assert_eq!(list(&c).unwrap()[0].name, "Alpha");
    }

    #[test]
    fn update_symbols_round_trips_as_json() {
        let c = mem();
        let w = create(&c, "Alpha".into()).unwrap();
        let got = update(&c, w.id, None, Some(vec!["nvda".into(), "AMD".into()])).unwrap();
        assert_eq!(got.symbols, vec!["NVDA", "AMD"]);
    }

    #[test]
    fn delete_removes_the_row() {
        let c = mem();
        let w = create(&c, "Alpha".into()).unwrap();
        delete(&c, w.id).unwrap();
        assert!(list(&c).unwrap().is_empty());
    }
}
