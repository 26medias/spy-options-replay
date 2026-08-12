export type ExpiryMode = '0dte' | 'future';

const ET_DATE_FULL = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

const LONG_DATE = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric',
});

/** Noon UTC pins day arithmetic clear of DST and midnight edges, as time.ts does. */
function noonUtc(dateStr: string): number {
    const [y, m, d] = dateStr.split('-').map(Number);
    return Date.UTC(y, m - 1, d, 12, 0, 0);
}

function toISO(ms: number): string {
    const dt = new Date(ms);
    return [
        dt.getUTCFullYear(),
        String(dt.getUTCMonth() + 1).padStart(2, '0'),
        String(dt.getUTCDate()).padStart(2, '0'),
    ].join('-');
}

/**
 * Earliest date whose option AGGREGATES are authorized: today minus two calendar
 * years. Measured 2026-08-11 — 2024-08-10 returns 403, 2024-08-11 returns 200.
 *
 * Computed, never derived from a response: the wall moves daily, and a request
 * behind it 403s rather than reporting where the wall is. The reference chain
 * happily lists expirations ~5 years back, which is exactly why this gate has to
 * run BEFORE any request rather than being inferred from a failure.
 */
export function optionsHistoryStart(): string {
    const [y, m, d] = ET_DATE_FULL.format(new Date()).split('-').map(Number);
    return toISO(Date.UTC(y - 2, m - 1, d, 12, 0, 0));
}

/** Calendar days from `from` to `to`. Negative when `to` precedes `from`. */
export function daysBetween(from: string, to: string): number {
    return Math.round((noonUtc(to) - noonUtc(from)) / 86_400_000);
}

/** "August 30, 2026 - in 20 days". Distance is from the ENTRY date, not today. */
export function formatExpiryLabel(expiry: string, from: string): string {
    const n = daysBetween(from, expiry);
    return `${LONG_DATE.format(noonUtc(expiry))} - in ${n} ${n === 1 ? 'day' : 'days'}`;
}

/** Expirations strictly after the entry date; the entry date itself is 0DTE. */
export function futureExpirations(all: string[], entryDate: string): string[] {
    return all.filter((e) => e > entryDate);
}

export function defaultExpiry(
    all: string[], entryDate: string, prefer: 'near' | 'far',
): { mode: ExpiryMode; expiry: string } | null {
    const usable = all.filter((e) => e >= entryDate).sort();
    if (!usable.length) return null;

    if (prefer === 'near') {
        const first = usable[0];
        return { mode: first === entryDate ? '0dte' : 'future', expiry: first };
    }

    // 'far' — a longer-dated contract, matching the replay tab's daily intent.
    const cutoff = toISO(noonUtc(entryDate) + 30 * 86_400_000);
    const far = usable.find((e) => e >= cutoff);
    // Falling back to the LAST real expiration is deliberate. The retired /expiry
    // returned a synthetic entryDate+30 here, which is usually not a listed
    // expiration at all, and buildTicker then produced a ticker for a contract
    // that does not exist. Do not "restore" that behaviour.
    const expiry = far ?? usable[usable.length - 1];
    return { mode: expiry === entryDate ? '0dte' : 'future', expiry };
}

/**
 * Apply the re-click compatibility rules (spec §5) to the expiration.
 *
 * A stale FUTURE selection resolves within futureExpirations, keeping the mode.
 * Sending it to defaultExpiry instead would return '0dte' for any symbol with
 * dailies — silently reclassifying the contract, contradicting "mode is kept as
 * an intent", and rewriting the persisted expiryMode preference on a chart click.
 */
export function reconcileExpiry(
    prev: { mode: ExpiryMode | null; expiry: string | null },
    all: string[], entryDate: string, prefer: 'near' | 'far',
): { mode: ExpiryMode; expiry: string } | null {
    if (!all.length) return null;

    // Cold chain — no resolved expiry to keep. The MODE is still an intent, but
    // only when the user actually expressed one: `mode: null` means "never chosen",
    // which is why the field is tri-state rather than defaulting to 'future'.
    // Honouring a defaulted 'future' here would stop intraday from ever resolving
    // to 0DTE, which is the behaviour the replay tab has today.
    if (prev.expiry === null) {
        const seeded = prev.mode === 'future' ? resolveFuture(all, entryDate, prefer) : null;
        return seeded ?? defaultExpiry(all, entryDate, prefer);
    }

    if (prev.mode === '0dte') {
        if (all.includes(entryDate)) return { mode: '0dte', expiry: entryDate };
        const future = futureExpirations(all, entryDate);
        // The common case: only mega-caps list daily expirations.
        return future.length
            ? { mode: 'future', expiry: future[0] }
            : defaultExpiry(all, entryDate, prefer);
    }

    if (all.includes(prev.expiry) && prev.expiry > entryDate) {
        return { mode: 'future', expiry: prev.expiry };
    }

    // Nothing ahead: 0DTE is the only remaining contract class.
    return resolveFuture(all, entryDate, prefer) ?? defaultExpiry(all, entryDate, prefer);
}

/** Best Future expiration under `prefer`, or null when nothing is ahead of the entry. */
function resolveFuture(
    all: string[], entryDate: string, prefer: 'near' | 'far',
): { mode: ExpiryMode; expiry: string } | null {
    const future = futureExpirations(all, entryDate);
    if (!future.length) return null;
    const cutoff = toISO(noonUtc(entryDate) + 30 * 86_400_000);
    const pick = prefer === 'far'
        ? (future.find((e) => e >= cutoff) ?? future[future.length - 1])
        : future[0];
    return { mode: 'future', expiry: pick };
}

/** Keep an exact strike or clear it. Never substitute a neighbour (spec §5). */
export function reconcileStrike(prevStrike: number | null, strikes: number[]): number | null {
    return prevStrike !== null && strikes.includes(prevStrike) ? prevStrike : null;
}
