/**
 * Decides the minimal way to move a lightweight-charts series from the rows it
 * currently holds to the rows a refresh just returned.
 *
 * Pure on purpose: no chart import, so it is testable without a canvas.
 *
 * `prev` MUST be the caller's own shadow copy of the last array it applied —
 * never `series.data()`. The library returns rows with a different key order
 * than authored rows, so any structural comparison against `data()` marks every
 * row as changed, every refresh falls back to a wholesale redraw, and the whole
 * point of diffing is silently lost with every test still green.
 */

export type Keyed = { time: number };

/**
 * Longest run of trailing rows we push through `update()` before replacing
 * wholesale. Eight is ~4 minutes of 1m bars; a longer gap (a reactivation, a
 * suspended laptop) is cheaper and safer as one `setData`.
 *
 * Note `tail` includes the last known row, so this permits maxTail - 1 appends.
 */
export const DEFAULT_MAX_TAIL = 8;

export type PlanReason = 'first' | 'front-trim' | 'shrink' | 'interior' | 'gap';

export type Plan<T extends Keyed> =
    | { kind: 'setData'; data: T[]; reason: PlanReason }
    | { kind: 'update';  tail: T[] }
    | { kind: 'skip';    reason: 'invalid' };

/**
 * Rejects a payload the chart cannot accept, rather than letting it throw.
 *
 * A try/catch is NOT an adequate substitute. A non-ascending or duplicate-keyed
 * payload makes the update loop throw "Cannot update oldest data", and the
 * obvious recovery — setData(next) in the catch — throws AGAIN in the
 * development build ("data must be asc ordered by time"), which escapes a Vue
 * watcher into the scheduler and stalls the flush queue for the entire app. The
 * production build does not throw at all: it accepts the bad order silently, and
 * every later comparison against it is then nonsense. Two different failures on
 * two builds, so the payload is rejected before either can happen.
 *
 * Non-finite values are rejected for the same reason: a NaN throws an assertion
 * in the development build and is coerced to null in production.
 */
function isApplicable(rows: readonly Keyed[], fields: readonly string[]): boolean {
    for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (!Number.isFinite(row.time)) return false;
        if (i > 0 && !(row.time > rows[i - 1].time)) return false;
        for (const f of fields) {
            const v = (row as Record<string, unknown>)[f];
            if (typeof v === 'number' && !Number.isFinite(v)) return false;
        }
    }
    return true;
}

/**
 * Field-wise, never JSON.stringify: stringify is key-order sensitive, and it
 * also collapses NaN and null to the same text. `fields` must be exactly the
 * caller's emitted key set — omit one and a change to it is invisible forever,
 * and a non-finite value in it slips past isApplicable().
 */
function sameRow(a: Keyed, b: Keyed, fields: readonly string[]): boolean {
    if (a.time !== b.time) return false;
    for (const f of fields) {
        if ((a as Record<string, unknown>)[f] !== (b as Record<string, unknown>)[f]) return false;
    }
    return true;
}

export function planSeriesUpdate<T extends Keyed>(
    prev: readonly T[],
    next: readonly T[],
    fields: readonly string[],
    maxTail: number = DEFAULT_MAX_TAIL,
): Plan<T> {
    if (!isApplicable(next, fields)) return { kind: 'skip', reason: 'invalid' };

    if (prev.length === 0) return { kind: 'setData', data: [...next], reason: 'first' };
    // An empty payload against a live series is never a legitimate update; it is
    // a transient upstream hiccup. Replacing would blank the chart for one tick
    // and redraw it on the next, which reads as a flicker with no cause.
    if (next.length === 0) return { kind: 'skip', reason: 'invalid' };
    if (next.length < prev.length) return { kind: 'setData', data: [...next], reason: 'shrink' };
    // The backend returns a sliding window and there is no API to drop leading
    // rows, so a moved front would leave the chart holding bars the backend no
    // longer returns — permanently.
    if (next[0].time !== prev[0].time) return { kind: 'setData', data: [...next], reason: 'front-trim' };

    const lastPrev = prev[prev.length - 1].time;

    // Everything strictly before the last known row must be untouched; an
    // `adjusted` split rescales all of them at once.
    for (let i = 0; i < prev.length - 1; i += 1) {
        if (!sameRow(next[i], prev[i], fields)) {
            return { kind: 'setData', data: [...next], reason: 'interior' };
        }
    }
    // The last known row can also be WITHDRAWN rather than revised, at equal
    // length: the loop above stops one short, `shrink` sees equal length and
    // `front-trim` sees an unchanged front, so without this the planner emits an
    // update and the chart keeps a bar the backend no longer returns, forever.
    // Reachable on the watchlist tab, where the index's quorum grid can drop its
    // newest point below quorum while a newer timestamp arrives.
    // Index-safe: prev.length === 0 and next.length < prev.length both returned
    // above, so 0 <= prev.length - 1 < next.length here.
    if (next[prev.length - 1].time !== lastPrev) {
        return { kind: 'setData', data: [...next], reason: 'interior' };
    }

    // NOT next.slice(prev.length): that drops a mutated last row, which is the
    // single most common live case — an in-progress bar ticking, then rolling.
    const tail = next.filter((row) => row.time >= lastPrev);
    if (tail.length > maxTail) return { kind: 'setData', data: [...next], reason: 'gap' };
    return { kind: 'update', tail: tail.map((r) => ({ ...r })) };
}
