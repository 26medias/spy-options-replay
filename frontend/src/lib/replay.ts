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

export interface ReplayState {
    cursorTs: number | null;
    playing:  boolean;
}

/**
 * Pure state transition for one replay tick. The engine in `useExplorer`
 * wraps a `setTimeout` around this function — keeping the transition pure
 * means the cursor logic is fully covered without timer plumbing.
 *
 * - On a normal advance, returns the next bar's timestamp; `playing`
 *   carries through unchanged.
 * - When there is no next bar (end of session), pins the cursor to its
 *   current value and flips `playing` to false ("auto-pause, stay revealed").
 */
export function tickReducer(
    state: ReplayState,
    bars:  { t: number }[],
): ReplayState {
    const next = nextBarAfter(state.cursorTs, bars);
    if (next === null) {
        return { cursorTs: state.cursorTs, playing: false };
    }
    return { cursorTs: next, playing: state.playing };
}

/**
 * Clip a sorted-by-`t` array to entries whose `t` is <= `cursor`.
 * When `cursor` is null, returns the input reference (cheap pass-through
 * lets Vue's reactivity treat it as identity).
 */
export function clipBarsToCursor<T extends { t: number }>(
    items:  T[],
    cursor: number | null,
): T[] {
    if (cursor === null) return items;
    return items.filter((b) => b.t <= cursor);
}

/**
 * Clip an `McResponse`-shaped value (or null) by cursor, applying
 * `clipBarsToCursor` to each tier. Mirrors `clipBarsToCursor`'s null
 * pass-through.
 */
export interface McLikeResponse {
    fast: { t: number; v: number }[];
    mid:  { t: number; v: number }[];
    slow: { t: number; v: number }[];
}
export function clipMcToCursor(
    mc:     McLikeResponse | null,
    cursor: number | null,
): McLikeResponse | null {
    if (mc === null) return null;
    if (cursor === null) return mc;
    return {
        fast: clipBarsToCursor(mc.fast, cursor),
        mid:  clipBarsToCursor(mc.mid,  cursor),
        slow: clipBarsToCursor(mc.slow, cursor),
    };
}
