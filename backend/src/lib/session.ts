import type { Bar } from '../massive.js';
import { TF_SPEC, type CompareTf } from './timeframes.js';

const ET_HM = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
});

/**
 * ET offset in minutes for a UTC day, memoised.
 *
 * Calling Intl per bar costs ~1.1 s of blocking event loop for one 100-member
 * `1m` index request (1.26M bars, measured on Node 24) — which also stalls the
 * concurrent /series call for the symbol pane. One Intl call per calendar day
 * plus integer arithmetic is ~100-1000× cheaper.
 */
const offsetCache = new Map<number, number>();

function etOffsetMinutes(ms: number): number {
    const utcDay = Math.floor(ms / 86_400_000);
    const hit = offsetCache.get(utcDay);
    if (hit !== undefined) return hit;
    // Probe at 18:00 UTC: inside the US session under both EST and EDT, and well
    // clear of the 06:00/07:00 UTC transition instant, so a changeover day still
    // resolves to the offset its session bars actually use.
    const probe = utcDay * 86_400_000 + 18 * 3_600_000;
    const parts = ET_HM.formatToParts(new Date(probe));
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24; // en-US emits "24" at midnight
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    const off = h * 60 + m - 18 * 60;
    offsetCache.set(utcDay, off);
    return off;
}

/** Minutes since ET midnight. */
export function etMinutes(ms: number): number {
    const utcMin = Math.floor(ms / 60_000) % 1440;
    return ((utcMin + etOffsetMinutes(ms)) % 1440 + 1440) % 1440;
}

const OPEN_MIN  = 9 * 60 + 30;   // 09:30 ET
const CLOSE_MIN = 16 * 60;       // 16:00 ET
const HOUR_OPEN_MIN = 9 * 60;    // the 09:00 ET hourly bar contains the open

/**
 * Regular-session membership by bar START.
 *
 * Intraday bars are filtered because an "equal-weight" index on a union grid is
 * really weighted by print frequency: a member printing on a fraction p of grid
 * points contributes to only ~p² of bars (the chain-link needs both endpoints).
 * Extended hours is where p collapses — measured 2026-08-07, NVDA printed 537
 * extended-hours minute bars against RMBS's 17, while the regular session held
 * 382-390 for every name in the same list.
 */
export function inSession(ms: number, tf: CompareTf): boolean {
    if (!TF_SPEC[tf].intraday) return true;
    const m = etMinutes(ms);
    const start = TF_SPEC[tf].timespan === 'hour' ? HOUR_OPEN_MIN : OPEN_MIN;
    return m >= start && m < CLOSE_MIN;
}

export function filterSession(bars: Bar[], tf: CompareTf): Bar[] {
    if (!TF_SPEC[tf].intraday) return bars;
    return bars.filter((b) => inSession(b.t, tf));
}
