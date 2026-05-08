/**
 * Replay-mode helpers. Pure functions only — no Vue imports — so they
 * can be exhaustively unit-tested in `replay.test.ts`.
 */

/**
 * Returns the timestamp of the first bar strictly after `ts`, or `null`
 * if there is none. When `ts` is null, returns the first bar's timestamp
 * (or null if `bars` is empty).
 *
 * Bars are assumed to be sorted ascending by `t` (the existing API
 * contract — both SPY and option arrays come back sorted).
 */
export function nextBarAfter(
    ts: number | null,
    bars: { t: number }[],
): number | null {
    if (ts === null) {
        return bars.length ? bars[0].t : null;
    }
    for (const b of bars) {
        if (b.t > ts) return b.t;
    }
    return null;
}
