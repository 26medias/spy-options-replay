/** Formatting and arithmetic for the watchlist's portfolio column. */

/** Market value of a holding, or null when either half is unknown. */
export function positionValue(qty: number | null, price: number | null | undefined): number | null {
    if (qty === null || price == null) return null;
    return qty * price;
}

/**
 * Sums a per-symbol dollar figure across one group — the holdings' market value,
 * or their move on the day. Symbols with no qty, or with no quote yet,
 * contribute nothing — but the total is null only when NOTHING is known, so a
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
 * A signed dollar move and the colour it should carry — used for one holding's
 * day change and for a whole group's, so a row and its group header can never
 * round or sign the same kind of figure differently.
 *
 * The sign is taken from the ROUNDED dollars, matching how the percentage
 * derives its own — a move worth 1.5 cents renders "$0" and must not be painted
 * red beside a neutral "0.0%". An empty display means "nothing to say here"
 * (no holding, or no quote yet), which the caller renders as a blank cell rather
 * than a dash: a dash in a column that is empty for most symbols reads as
 * missing data.
 */
export function signedDollars(v: number | null): { display: string; sign: -1 | 0 | 1 } {
    if (v === null || !Number.isFinite(v)) return { display: '', sign: 0 };
    // Magnitude first, sign from it: rounding the signed value instead would let
    // Math.round(-0.5) land on -0 while Math.round(0.5) lands on 1, printing an
    // uncoloured "$1". The displayed number and its colour come from one figure.
    const abs = Math.abs(v);
    const whole = Math.round(abs);
    const sign: -1 | 0 | 1 = whole === 0 ? 0 : v > 0 ? 1 : -1;
    const lead = sign > 0 ? '+' : sign < 0 ? '-' : '';
    const body = abs >= 1_000_000
        ? `${(abs / 1_000_000).toFixed(2)}M`
        : whole.toLocaleString('en-US');
    return { display: `${lead}$${body}`, sign };
}

/**
 * What today's move is worth on a holding: the per-share dollar delta times the
 * shares held, or null when the pair cannot be formed.
 *
 * `deltaPerShare` must come from the same Metric as the percentage shown beside
 * it (`Metric.delta`), never recomputed from price − prevClose: before the
 * opening bell the headline change is measured against the prior close and for
 * the rest of the day against the session open, and a second derivation would
 * disagree with the percentage on exactly those mornings.
 */
export function positionDelta(
    deltaPerShare: number | null,
    qty: number | null,
): number | null {
    if (deltaPerShare === null || qty === null || qty === 0) return null;
    const v = deltaPerShare * qty;
    return Number.isFinite(v) ? v : null;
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
