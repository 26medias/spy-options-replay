use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

use crate::db::Db;
use crate::watchlists::clean_symbol;

/// Sanity bound, not a business rule: it exists so a fat-fingered exponent
/// (1e300) cannot poison every value sum in the panel with an Infinity.
const MAX_QTY: f64 = 1.0e12;

#[derive(Debug, Serialize, PartialEq)]
pub struct Position {
    pub symbol: String,
    pub qty: f64,
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<Position>> {
    let mut stmt = conn.prepare("SELECT symbol, qty FROM positions ORDER BY symbol")?;
    // Bound to a local for the same borrow-check reason as watchlists::list.
    let rows = stmt
        .query_map([], |r| {
            Ok(Position {
                symbol: r.get(0)?,
                qty: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Upserts a holding. `qty == 0` DELETES the row rather than storing a zero:
/// "I hold none of this" and "I have never entered a quantity" are the same
/// state to the user, and keeping zeros would grow a junk row per symbol ever
/// typed into and then cleared.
pub fn set(conn: &Connection, symbol: String, qty: f64) -> Result<(), String> {
    let symbol = clean_symbol(&symbol).ok_or("invalid symbol")?;
    if !qty.is_finite() || qty < 0.0 || qty > MAX_QTY {
        // Rejected, never clamped or coerced to zero: a rejected write leaves the
        // stored qty intact, whereas silently zeroing would delete a real holding
        // on a typo.
        return Err("invalid qty".to_string());
    }
    if qty == 0.0 {
        conn.execute("DELETE FROM positions WHERE symbol = ?1", [&symbol])
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    conn.execute(
        "INSERT INTO positions (symbol, qty) VALUES (?1, ?2)
         ON CONFLICT(symbol) DO UPDATE SET qty = excluded.qty, updated_at = unixepoch()",
        rusqlite::params![&symbol, qty],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn lock<'a>(db: &'a State<Db>) -> std::sync::MutexGuard<'a, Connection> {
    db.0.lock().expect("db mutex poisoned")
}

#[tauri::command]
pub fn positions_list(db: State<Db>) -> Result<Vec<Position>, String> {
    list(&lock(&db)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn positions_set(db: State<Db>, symbol: String, qty: f64) -> Result<(), String> {
    set(&lock(&db), symbol, qty)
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
    fn set_upserts_rather_than_duplicating() {
        let c = mem();
        set(&c, "nvda".into(), 120.0).unwrap();
        set(&c, "NVDA".into(), 50.0).unwrap();
        assert_eq!(
            list(&c).unwrap(),
            vec![Position { symbol: "NVDA".into(), qty: 50.0 }],
        );
    }

    #[test]
    fn set_normalises_the_symbol_like_a_watchlist_does() {
        // The join is by symbol string, so a holding stored as "nvda" would
        // silently never match the "NVDA" a watchlist holds.
        let c = mem();
        set(&c, " brk.b ".into(), 10.0).unwrap();
        assert_eq!(list(&c).unwrap()[0].symbol, "BRK.B");
    }

    #[test]
    fn zero_clears_the_holding() {
        let c = mem();
        set(&c, "AMD".into(), 50.0).unwrap();
        set(&c, "AMD".into(), 0.0).unwrap();
        assert!(list(&c).unwrap().is_empty());
    }

    #[test]
    fn fractional_shares_round_trip() {
        let c = mem();
        set(&c, "SPY".into(), 2.5).unwrap();
        assert_eq!(list(&c).unwrap()[0].qty, 2.5);
    }

    #[test]
    fn a_rejected_qty_leaves_the_stored_holding_intact() {
        let c = mem();
        set(&c, "AMD".into(), 50.0).unwrap();
        assert!(set(&c, "AMD".into(), -1.0).is_err());
        assert!(set(&c, "AMD".into(), f64::INFINITY).is_err());
        assert!(set(&c, "AMD".into(), 1.0e13).is_err());
        assert_eq!(list(&c).unwrap()[0].qty, 50.0);
    }

    #[test]
    fn set_rejects_an_invalid_symbol() {
        let c = mem();
        assert!(set(&c, "TOOLONG1".into(), 1.0).is_err());
        assert!(set(&c, "".into(), 1.0).is_err());
        assert!(list(&c).unwrap().is_empty());
    }
}
