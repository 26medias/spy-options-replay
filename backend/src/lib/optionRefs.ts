/**
 * Shared ticker validation. `/series` and `/index` previously inlined
 * `^[A-Z.]{1,6}$` each; one definition keeps them from drifting apart.
 */
export const SYMBOL_RE = /^[A-Z.]{1,6}$/;

/**
 * OCC option ticker: O:{underlying}{YYMMDD}{C|P}{strike x 1000, 8 digits}.
 *
 * The underlying class allows `.` because the frontend's `buildTicker`
 * interpolates the symbol verbatim. `parseTicker` in `frontend/src/lib/ticker.ts`
 * uses `[A-Z]+` and would disagree for a dotted underlying — this is the
 * permissive side of that pair on purpose: the route must not reject a ticker
 * the client can legitimately construct.
 */
export const OCC_RE = /^O:([A-Z.]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

/** ISO expiry encoded in an OCC ticker, or null when it does not parse. */
export function expiryFromTicker(ticker: string): string | null {
    const m = OCC_RE.exec(ticker);
    if (!m) return null;
    return `20${m[2]}-${m[3]}-${m[4]}`;
}

/**
 * Strike window used to DISCOVER expirations (spec V5-V7). Without a window the
 * 1000-row limit is consumed by the nearest few expirations' strikes: SPY
 * unwindowed returns 6 expirations, the same query at 2% returns 34.
 *
 * The $2.50 floor is what makes it work across the price range — 2% of a $2.11
 * stock is $0.04 and would straddle no listed strike at all. Measured against
 * unwindowed queries, this window found the identical expiration count on every
 * name from PLUG ($2.11) to SPY ($640).
 */
export function discoveryWindow(near: number): { lo: number; hi: number } {
    const half = Math.max(near * 0.02, 2.5);
    const round = (n: number) => Math.round(n * 100) / 100;
    return { lo: Math.max(0.01, round(near - half)), hi: round(near + half) };
}
