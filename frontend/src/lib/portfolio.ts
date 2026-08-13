/** Formatting and arithmetic for the watchlist's portfolio column. */

/** Market value of a holding, or null when either half is unknown. */
export function positionValue(qty: number | null, price: number | null | undefined): number | null {
    if (qty === null || price == null) return null;
    return qty * price;
}

/**
 * Sums the holdings in one group. Symbols with no qty, or with no quote yet,
 * contribute nothing — but the subtotal is null only when NOTHING is known, so a
 * group whose quotes are still loading shows a dash rather than a wrong $0.
 */
export function groupValue(
    symbols: readonly string[],
    valueOf: (symbol: string) => number | null,
): number | null {
    let total = 0;
    let any = false;
    for (const s of symbols) {
        const v = valueOf(s);
        if (v === null) continue;
        total += v;
        any = true;
    }
    return any ? total : null;
}

/**
 * Money for a 280px column: no cents (they are noise next to a $22k position),
 * thousands separated, and compacted past a million so a large holding cannot
 * push the row into a horizontal scroll.
 */
export function formatValue(v: number | null): string {
    if (v === null || !Number.isFinite(v)) return '—';
    if (Math.abs(v) >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
    return `$${Math.round(v).toLocaleString('en-US')}`;
}

/**
 * Share counts. Fractional shares are real (brokers sell them), so trailing
 * zeros are trimmed rather than a fixed precision applied: 120, not 120.000.
 */
export function formatQty(q: number | null): string {
    if (q === null || !Number.isFinite(q)) return '';
    if (Number.isInteger(q)) return q.toLocaleString('en-US');
    return String(Number(q.toFixed(4)));
}

/**
 * Parses the inline qty editor. Empty means "clear the holding", which is why it
 * maps to 0 and not to a rejection — blanking the box is how a user sells out.
 * Anything unparseable returns undefined so the caller can keep the editor open.
 */
export function parseQty(raw: string): number | undefined {
    const s = raw.trim().replace(/,/g, '');
    if (s === '') return 0;
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) return undefined;
    return n;
}
