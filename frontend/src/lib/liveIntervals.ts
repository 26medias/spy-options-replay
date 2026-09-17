/**
 * Live-refresh cadences, in one leaf module so both the tab state (useSettings)
 * and the clock (useLiveClock) can import them without either depending on the
 * other.
 */

/** The cadences offered in the UI. Per tab: a fast tab and a slow tab coexist. */
export const LIVE_INTERVALS_MS = [15_000, 30_000, 60_000, 300_000] as const;

export const LIVE_MS_DEFAULT = 30_000;

export const LIVE_INTERVAL_LABEL: Record<number, string> = {
    15_000: '15s',
    30_000: '30s',
    60_000: '1m',
    300_000: '5m',
};

/**
 * A persisted cadence outside the offered set — a hand-edited blob, or one
 * written by a future build with more choices — would otherwise drive an
 * arbitrary interval that no control in the UI can display or correct.
 */
export function clampLiveMs(ms: unknown): number {
    return (LIVE_INTERVALS_MS as readonly number[]).includes(ms as number)
        ? (ms as number)
        : LIVE_MS_DEFAULT;
}
