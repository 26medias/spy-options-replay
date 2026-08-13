import { isIntradayTf, type CompareTf } from './timeframes';

const ET_TIME = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
});

const ET_DATE_FULL = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

const ET_HOUR = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    hour12: false,
});

/** Format a Unix-second timestamp as HH:MM in ET (minute mode) or YYYY-MM-DD (daily). */
export function etFormat(unixSec: number, tf: 'minute' | 'daily'): string {
    const d = new Date(unixSec * 1000);
    if (tf === 'minute') return ET_TIME.format(d);
    return ET_DATE_FULL.format(d); // en-CA produces YYYY-MM-DD
}

export function todayISO(): string {
    return ET_DATE_FULL.format(new Date());
}

/** YYYY-MM-DD that's the calendar day before `dateStr`. */
export function previousDay(dateStr: string): string {
    const [y, m, d] = dateStr.split('-').map(Number);
    // Pin to noon UTC so day arithmetic isn't affected by DST/midnight edge cases.
    const dt = new Date(Date.UTC(y, m - 1, d - 1, 12, 0, 0));
    return [
        dt.getUTCFullYear(),
        String(dt.getUTCMonth() + 1).padStart(2, '0'),
        String(dt.getUTCDate()).padStart(2, '0'),
    ].join('-');
}

/** YYYY-MM-DD that's the calendar day after `dateStr`. */
export function nextDay(dateStr: string): string {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
    return [
        dt.getUTCFullYear(),
        String(dt.getUTCMonth() + 1).padStart(2, '0'),
        String(dt.getUTCDate()).padStart(2, '0'),
    ].join('-');
}

/** UTC weekday for a YYYY-MM-DD: 0=Sun, 6=Sat. */
function utcWeekday(dateStr: string): number {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
}

/** Walk back day-by-day until landing on Mon–Fri. */
export function previousTradingDay(dateStr: string): string {
    let out = previousDay(dateStr);
    while (utcWeekday(out) === 0 || utcWeekday(out) === 6) {
        out = previousDay(out);
    }
    return out;
}

/** Walk forward day-by-day until landing on Mon–Fri. */
export function nextTradingDay(dateStr: string): string {
    let out = nextDay(dateStr);
    while (utcWeekday(out) === 0 || utcWeekday(out) === 6) {
        out = nextDay(out);
    }
    return out;
}

/**
 * Latest date the upstream API serves data for. Weekdays are always selectable
 * (intraday data is available throughout the trading day). Weekend days fall
 * back to the most recent Friday.
 */
export function maxAvailableDate(): string {
    const today = todayISO();
    const dow = utcWeekday(today);
    if (dow >= 1 && dow <= 5) return today; // Mon–Fri
    return previousTradingDay(today);        // Sat/Sun → last Friday
}

/**
 * Compact "x ago" for an ISO timestamp, relative to `now` (default: real now).
 * News is live, so this is always vs the wall clock — not the replay date.
 */
export function timeAgo(iso: string, now: number = Date.now()): string {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return '';
    const sec = Math.max(0, Math.floor((now - then) / 1000));
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.floor(hr / 24);
    if (day < 30) return `${day}d ago`;
    const mon = Math.floor(day / 30);
    if (mon < 12) return `${mon}mo ago`;
    return `${Math.floor(day / 365)}y ago`;
}

/** Same compact "x ago", from an epoch-ms instant rather than an ISO string. */
export function timeAgoMs(ms: number, now: number = Date.now()): string {
    return timeAgo(new Date(ms).toISOString(), now);
}

/** YYYY-MM-DD one calendar year before `dateStr` (defaults to today). */
export function oneYearAgo(dateStr: string = todayISO()): string {
    const [y, m, d] = dateStr.split('-').map(Number);
    // Pin to noon UTC so the subtraction isn't affected by DST/midnight edges.
    const dt = new Date(Date.UTC(y - 1, m - 1, d, 12, 0, 0));
    return [
        dt.getUTCFullYear(),
        String(dt.getUTCMonth() + 1).padStart(2, '0'),
        String(dt.getUTCDate()).padStart(2, '0'),
    ].join('-');
}

/**
 * Returns the Unix-second timestamp for HH:MM ET on the given YYYY-MM-DD.
 * Handles DST automatically by inferring the offset from Intl.
 */
export function etTimestamp(dateStr: string, hour: number, minute: number): number {
    const [y, m, d] = dateStr.split('-').map(Number);
    const naiveMs = Date.UTC(y, m - 1, d, hour, minute, 0);
    // Format the UTC instant in ET — the resulting hour tells us the offset.
    // en-US returns "24" at midnight; modulo 24 normalises to 0.
    const etHour = Number(ET_HOUR.format(naiveMs)) % 24;
    const offsetHours = (hour - etHour + 24) % 24;
    return Math.floor((naiveMs + offsetHours * 3600 * 1000) / 1000);
}

/** Axis/crosshair label for a comparison timeframe: time intraday, date otherwise. */
export function etFormatTf(unixSec: number, tf: CompareTf): string {
    return etFormat(unixSec, isIntradayTf(tf) ? 'minute' : 'daily');
}

/**
 * Earliest date upstream serves. The account holds five years of history and the
 * wall MOVES daily, so it is computed, never derived from a response — a date
 * before the wall returns zero bars, leaving no earliest bar to read from.
 */
export function minAvailableDate(): string {
    const [y, m, d] = todayISO().split('-').map(Number);
    // Noon UTC pins the arithmetic clear of DST/midnight edges, as elsewhere here.
    const dt = new Date(Date.UTC(y - 5, m - 1, d, 12, 0, 0));
    return [
        dt.getUTCFullYear(),
        String(dt.getUTCMonth() + 1).padStart(2, '0'),
        String(dt.getUTCDate()).padStart(2, '0'),
    ].join('-');
}
