/**
 * The six timeframes of the Watchlist comparison tab.
 *
 * MIRRORED in `frontend/src/lib/timeframes.ts` — there is no shared types
 * package (useApi.ts already redeclares `Bar`), so the two must be kept in sync
 * by hand, exactly as `lib/ticker.ts` mirrors `routes/option.ts`.
 */
export type CompareTf = '1m' | '15m' | '1h' | '1d' | '7d' | '30d';

export const COMPARE_TFS: readonly CompareTf[] = ['1m', '15m', '1h', '1d', '7d', '30d'];

export function isCompareTf(v: string): v is CompareTf {
    return (COMPARE_TFS as readonly string[]).includes(v);
}

/**
 * Upstream `limit` is a budget of BASE aggregates scanned, not a row cap — for
 * minute/hour timespans the base unit is the minute. A small value silently
 * returns an empty series instead of erroring, so this is always 50000.
 */
export const AGG_LIMIT = 50000;

export interface TfSpec {
    multiplier: number;
    timespan: 'minute' | 'hour' | 'day';
    /** Calendar days subtracted from `date` to get the window start. */
    lookbackDays: number;
    intraday: boolean;
}

/**
 * Lookbacks. Intraday budget burns ~905 base minutes per trading day (measured:
 * 1/hour over 2026-06-01..2026-08-08 → queryCount 43457 across ~48 trading days).
 *
 * 1m is MEMORY-bound, not budget-bound: the index holds every member's bars at
 * once to build the grid, so 14 days × ~390 session bars × 100 members is the
 * ceiling.
 *
 * 15m/1h are budget-bound at 60 days ≈ 42 trading days ≈ 38k base minutes. A
 * 90-day window was tried and rejected: ~62 trading days ≈ 56k would truncate on
 * EVERY request, leaving the caveat permanently lit. `sort: 'desc'` still makes
 * truncation cost the oldest bars when it happens — the window is just sized so
 * that it does not happen routinely. The cost is real: 1h yields only ~294 bars.
 */
export const TF_SPEC: Record<CompareTf, TfSpec> = {
    '1m':  { multiplier: 1,  timespan: 'minute', lookbackDays: 14,   intraday: true },
    '15m': { multiplier: 15, timespan: 'minute', lookbackDays: 60,   intraday: true },
    '1h':  { multiplier: 1,  timespan: 'hour',   lookbackDays: 60,   intraday: true },
    '1d':  { multiplier: 1,  timespan: 'day',    lookbackDays: 1826, intraday: false },
    '7d':  { multiplier: 7,  timespan: 'day',    lookbackDays: 1826, intraday: false },
    '30d': { multiplier: 30, timespan: 'day',    lookbackDays: 1826, intraday: false },
};

/** YYYY-MM-DD `days` before `date`. Noon UTC pins the arithmetic clear of DST edges. */
function minusDays(date: string, days: number): string {
    const [y, m, d] = date.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d - days, 12, 0, 0));
    return [
        dt.getUTCFullYear(),
        String(dt.getUTCMonth() + 1).padStart(2, '0'),
        String(dt.getUTCDate()).padStart(2, '0'),
    ].join('-');
}

/**
 * The window both routes share. Grids align across members because every member
 * is asked for the SAME `from` — measured 2026-08-11: multi-day buckets start at
 * `from` and step forward by the multiplier in calendar days, so shifting `from`
 * one day shifts every bucket one day (SPY 7/day, `to` held at 2026-08-11:
 * from=06-01 → last bucket 08-10; from=06-02 → 08-11; from=06-03 → 08-05).
 *
 * An earlier comment here claimed the opposite — that buckets anchor to the range
 * END and a shared `to` aligned them for free. That is false, and acting on it is
 * a live hazard: any caller deriving its own `from` (an option contract's entry
 * date, say) lands its bars BETWEEN the shared grid's bars while believing they
 * align. Clipping `to` is the safe half — it changes which buckets come back, not
 * where they start (verified: to=08-04/08-05/08-07 all end at bucket 08-03).
 *
 * Intraday is immune either way: minute/hour buckets are clock-anchored.
 */
export function windowFor(tf: CompareTf, date: string): { from: string; to: string } {
    return { from: minusDays(date, TF_SPEC[tf].lookbackDays), to: date };
}

export function aggPath(symbol: string, tf: CompareTf, from: string, to: string): string {
    const { multiplier, timespan } = TF_SPEC[tf];
    return `/v2/aggs/ticker/${symbol}/range/${multiplier}/${timespan}/${from}/${to}`;
}
