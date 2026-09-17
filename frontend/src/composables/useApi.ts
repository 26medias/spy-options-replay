import type { CompareTf } from '../lib/timeframes';
import { apiBase } from './useDesktop';

export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };
export type OptionResponse = { bars: Bar[]; expiry: string };

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
    // Resolved per request: the sidecar port is ephemeral and changes on every
    // respawn, so this must not be captured once at module load.
    const base = await apiBase();
    const r = await fetch(`${base}${path}`, { signal });
    let body: unknown;
    try {
        body = await r.json();
    } catch {
        body = { message: `HTTP ${r.status}` };
    }
    if (!r.ok) {
        const msg = (body as { message?: string }).message ?? `HTTP ${r.status}`;
        throw new Error(msg);
    }
    return body as T;
}

export function fetchUnderlying(symbol: string, date: string, timeframe: 'minute' | 'daily'): Promise<Bar[]> {
    return get<Bar[]>(`/underlying?date=${date}&timeframe=${timeframe}&symbol=${symbol}`);
}

export type ExpirationsResponse = { expirations: string[]; truncated: boolean };
export type StrikesResponse = { strikes: number[]; truncated: boolean };
export type OptionSeriesResponse = { bars: Bar[]; expiry: string; truncated: boolean };

export function fetchExpirations(
    symbol: string, date: string, near: number, signal?: AbortSignal,
): Promise<ExpirationsResponse> {
    return get<ExpirationsResponse>(
        `/expirations?symbol=${encodeURIComponent(symbol)}&date=${date}&near=${near}`, signal);
}

export function fetchStrikes(
    symbol: string, date: string, expiry: string, type: 'call' | 'put', signal?: AbortSignal,
): Promise<StrikesResponse> {
    // `near` is gone: the route no longer bands around spot, and ATM is computed
    // on this side from the entry price.
    return get<StrikesResponse>(
        `/strikes?symbol=${encodeURIComponent(symbol)}&date=${date}&expiry=${expiry}&type=${type}`, signal);
}

export function fetchOption(
    ticker: string, fromDate: string, timeframe: 'minute' | 'daily', signal?: AbortSignal,
): Promise<OptionResponse> {
    return get<OptionResponse>(
        `/option?ticker=${encodeURIComponent(ticker)}&from_date=${fromDate}&timeframe=${timeframe}`, signal);
}

export function fetchOptionSeries(
    ticker: string, date: string, tf: CompareTf, signal?: AbortSignal,
): Promise<OptionSeriesResponse> {
    return get<OptionSeriesResponse>(
        `/option-series?ticker=${encodeURIComponent(ticker)}&date=${date}&tf=${tf}`, signal);
}

export type McPoint = { t: number; v: number };
export type McResponse = { fast: McPoint[]; mid: McPoint[]; slow: McPoint[] };

export function fetchMarketcycle(
    symbol: string,
    date: string,
    timeframe: 'minute' | 'daily',
): Promise<McResponse> {
    return get<McResponse>(`/marketcycle?date=${date}&timeframe=${timeframe}&symbol=${symbol}`);
}

export type NormalizedQuote = {
    symbol: string;
    price: number | null;
    open: number | null;
    prevClose: number | null;
    dayClose: number | null;
    updated: number;
};
export type MarketStatus = { market: string; earlyHours: boolean; afterHours: boolean; serverTime: string };
export type QuotesResponse = MarketStatus & { quotes: NormalizedQuote[] };

export type { Watchlist } from './useDesktop';

export function fetchQuotes(symbols: string[]): Promise<QuotesResponse> {
    return get<QuotesResponse>(`/quotes?symbols=${encodeURIComponent(symbols.join(','))}`);
}

/**
 * Market status WITHOUT asking for quotes.
 *
 * `/quotes` also carries it, but that poll is gated on the auto-refresh toggle,
 * on a panel being open, and on at least one symbol being selected — and it
 * returns early on an empty symbol union BEFORE writing the status. Anything
 * that needs to know whether the market is open, and does not want quotes, has
 * to ask here or it sits on a seeded 'closed' all day.
 *
 * Takes a signal, unlike fetchQuotes: a hung request must not outlive the
 * toggle that started it.
 */
export function fetchMarketStatus(signal?: AbortSignal): Promise<MarketStatus> {
    return get<MarketStatus>('/market-status', signal);
}

export type NewsArticle = {
    id: string;
    title: string;
    publisher: string | null;
    publishedUtc: string;
    url: string;
    tickers: string[];
    imageUrl: string | null;
    description: string | null;
};

export function fetchNews(symbol: string, limit = 20): Promise<NewsArticle[]> {
    return get<NewsArticle[]>(`/news?symbol=${encodeURIComponent(symbol)}&limit=${limit}`);
}

export type SeriesResponse = { bars: Bar[]; mc: McPoint[]; truncated: boolean };
export type MemberInfo = { symbol: string; bars: number; contributed: number };
/** Mirrors the type in `backend/src/routes/basket-route.ts` — hand-synced pair. */
export type SkippedEntry = {
    symbol: string;
    reason: 'cap' | 'no-data' | 'error' | 'invalid' | 'no-qty' | 'unpriceable';
    status?: number;
    message?: string;
};
/** What the aggregate pane plots: a chain-linked index, or dollars held. */
export type Aggregate = 'index' | 'portfolio';
export type IndexResponse = SeriesResponse & {
    members: MemberInfo[];
    skipped: SkippedEntry[];
    mode: Aggregate;
    /** Portfolio mode: first fully-priceable timestamp, and what bounded it. */
    startedAt: number | null;
    limitedBy: string | null;
};

export function fetchSeries(
    symbol: string, date: string, tf: CompareTf, signal?: AbortSignal,
): Promise<SeriesResponse> {
    return get<SeriesResponse>(
        `/series?symbol=${encodeURIComponent(symbol)}&date=${date}&tf=${tf}`, signal);
}

export function fetchIndex(
    symbols: string[], date: string, tf: CompareTf, signal?: AbortSignal,
    opts?: { mode?: Aggregate; qty?: Map<string, number> },
): Promise<IndexResponse> {
    let url = `/index?symbols=${encodeURIComponent(symbols.join(','))}&date=${date}&tf=${tf}`;
    if (opts?.mode === 'portfolio') {
        // `SYMBOL:N` pairs rather than a bare positional list: the route drops
        // invalid tickers and applies a member cap, either of which would shift
        // positional quantities onto the wrong holding.
        const pairs = [...(opts.qty ?? new Map())]
            .filter(([, n]) => Number.isFinite(n) && n > 0)
            .map(([s, n]) => `${s}:${n}`);
        url += `&mode=portfolio&qty=${encodeURIComponent(pairs.join(','))}`;
    }
    return get<IndexResponse>(url, signal);
}
