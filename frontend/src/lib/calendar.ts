/**
 * Month-grid arithmetic for the in-page date picker.
 *
 * WebKitGTK renders `<input type="date">`'s picker as a GTK popup that takes a
 * pointer grab outside the web content: the webview never sees clicks made while
 * it is open, so nothing in the page can dismiss it and only the window losing
 * focus releases it. The app therefore draws its own calendar, and this module
 * is the arithmetic behind it.
 *
 * Every date is a `YYYY-MM-DD` string, which orders lexicographically exactly as
 * it orders chronologically — that is what lets the range checks be plain string
 * comparisons. All arithmetic pins to noon UTC, the same convention `time.ts`
 * uses, so DST and midnight edges cannot shift a day.
 */

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function pad(n: number): string { return String(n).padStart(2, '0'); }

function toISO(dt: Date): string {
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/**
 * True only for a real calendar day. The shape test alone would accept
 * "2026-02-31", which `Date.UTC` silently rolls into March — a picker that
 * accepts it would jump the user somewhere they did not ask to go.
 */
export function isValidISO(s: string): boolean {
    if (!ISO.test(s)) return false;
    const [y, m, d] = s.split('-').map(Number);
    if (m < 1 || m > 12 || d < 1) return false;
    return d <= daysInMonth(y, m);
}

export function daysInMonth(year: number, month: number): number {
    // Day 0 of the next month is the last day of this one.
    return new Date(Date.UTC(year, month, 0, 12)).getUTCDate();
}

/** The `YYYY-MM` a date belongs to — what the grid is rendered from. */
export function monthOf(iso: string): string { return iso.slice(0, 7); }

/** Shifts a `YYYY-MM` by whole months, carrying the year. */
export function addMonths(ym: string, n: number): string {
    const [y, m] = ym.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + n, 1, 12));
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}`;
}

/** Shifts a date by whole days. */
export function addDays(iso: string, n: number): string {
    const [y, m, d] = iso.split('-').map(Number);
    return toISO(new Date(Date.UTC(y, m - 1, d + n, 12)));
}

const MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];

export function monthLabel(ym: string): string {
    const [y, m] = ym.split('-').map(Number);
    return `${MONTHS[m - 1]} ${y}`;
}

/**
 * Six weeks of cells for a month, Monday first, `null` for the leading and
 * trailing padding.
 *
 * Always 42 cells, never the 35 a short month would fill: a grid that changes
 * height re-lays the popover out under the pointer as you page through months,
 * and the day you were aiming at moves.
 */
export function monthGrid(ym: string): (string | null)[] {
    const [y, m] = ym.split('-').map(Number);
    // getUTCDay is Sunday-first; rotate so Monday is 0.
    const lead = (new Date(Date.UTC(y, m - 1, 1, 12)).getUTCDay() + 6) % 7;
    const days = daysInMonth(y, m);
    const cells: (string | null)[] = [];
    for (let i = 0; i < 42; i++) {
        const day = i - lead + 1;
        cells.push(day >= 1 && day <= days ? `${y}-${pad(m)}-${pad(day)}` : null);
    }
    return cells;
}

/** Inclusive on both ends; an absent bound does not constrain. */
export function inRange(iso: string, min?: string, max?: string): boolean {
    if (min && iso < min) return false;
    if (max && iso > max) return false;
    return true;
}

export function clampISO(iso: string, min?: string, max?: string): string {
    if (min && iso < min) return min;
    if (max && iso > max) return max;
    return iso;
}

/** True when no day in the month is selectable — the arrow that reaches it is disabled. */
export function monthOutOfRange(ym: string, min?: string, max?: string): boolean {
    const [y, m] = ym.split('-').map(Number);
    const first = `${y}-${pad(m)}-01`;
    const last = `${y}-${pad(m)}-${pad(daysInMonth(y, m))}`;
    if (max && first > max) return true;
    if (min && last < min) return true;
    return false;
}
