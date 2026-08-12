/**
 * MIRROR of `backend/src/lib/timeframes.ts`. There is no shared types package
 * (useApi.ts already redeclares `Bar`), so the two must be kept in sync by hand,
 * exactly as `lib/ticker.ts` mirrors `routes/option.ts`.
 *
 * Lives in lib/ rather than useSettings.ts because time.ts needs it and
 * useSettings.ts imports time.ts — the other placement is an import cycle.
 */
export type CompareTf = '1m' | '15m' | '1h' | '1d' | '7d' | '30d';

export const COMPARE_TFS: readonly CompareTf[] = ['1m', '15m', '1h', '1d', '7d', '30d'];

export function isCompareTf(v: unknown): v is CompareTf {
    return typeof v === 'string' && (COMPARE_TFS as readonly string[]).includes(v);
}

export function isIntradayTf(tf: CompareTf): boolean {
    return tf === '1m' || tf === '15m' || tf === '1h';
}

/** Labels for the timeframe selector. */
export const TF_LABEL: Record<CompareTf, string> = {
    '1m': '1m', '15m': '15min', '1h': '1h', '1d': '1d', '7d': '7 days', '30d': '30 days',
};
