/** Build an OCC option ticker: O:{symbol}{YYMMDD}{C|P}{strike×1000 padded to 8 digits}. */
export function buildTicker(symbol: string, strike: number, type: 'call' | 'put', expiry: string): string {
    const d = new Date(expiry + 'T12:00:00Z');
    const yy = String(d.getUTCFullYear()).slice(2);
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const cp = type === 'call' ? 'C' : 'P';
    const sp = String(Math.round(strike * 1000)).padStart(8, '0');
    return `O:${symbol}${yy}${mm}${dd}${cp}${sp}`;
}

/** Parse an OCC option ticker into its components. */
export function parseTicker(ticker: string): {
    strike: number;
    type: 'call' | 'put';
    expiry: string;
} | null {
    const m = ticker.match(/^O:([A-Z]+)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
    if (!m) return null;
    return {
        expiry: `20${m[2]}-${m[3]}-${m[4]}`,
        type: m[5] === 'C' ? 'call' : 'put',
        strike: Number(m[6]) / 1000,
    };
}
