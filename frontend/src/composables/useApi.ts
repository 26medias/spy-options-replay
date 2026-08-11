const BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:3000';

export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };
export type OptionResponse = { bars: Bar[]; expiry: string };

async function get<T>(path: string): Promise<T> {
    const r = await fetch(`${BASE}${path}`);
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

export function fetchExpiry(symbol: string, date: string, timeframe: 'minute' | 'daily'): Promise<string> {
    return get<string>(`/expiry?date=${date}&timeframe=${timeframe}&symbol=${symbol}`);
}

export function fetchStrikes(
    symbol: string,
    date: string,
    expiry: string,
    near: number,
    type: 'call' | 'put',
): Promise<number[]> {
    return get<number[]>(
        `/strikes?date=${date}&expiry=${expiry}&near=${near}&type=${type}&symbol=${symbol}`,
    );
}

export function fetchOption(
    ticker: string,
    fromDate: string,
    timeframe: 'minute' | 'daily',
): Promise<OptionResponse> {
    return get<OptionResponse>(
        `/option?ticker=${ticker}&from_date=${fromDate}&timeframe=${timeframe}`,
    );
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

export type Watchlist = { id: string; name: string; symbols: string[] };
export type WatchlistsResponse = { persistent: boolean; watchlists: Watchlist[] };

export function fetchQuotes(symbols: string[]): Promise<QuotesResponse> {
    return get<QuotesResponse>(`/quotes?symbols=${encodeURIComponent(symbols.join(','))}`);
}

// GET /watchlists resolves for 200 (read .persistent); a 503 rejects (caller treats
// as "persistence configured but unavailable" — do NOT fall back to localStorage).
export function fetchWatchlists(): Promise<WatchlistsResponse> {
    return get<WatchlistsResponse>('/watchlists');
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await fetch(`${BASE}${path}`, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data: unknown = null;
    try { data = await r.json(); } catch { /* 204 / empty */ }
    if (!r.ok) throw new Error((data as { message?: string })?.message ?? `HTTP ${r.status}`);
    return data as T;
}

export const createWatchlist = (name: string) => send<Watchlist>('POST', '/watchlists', { name });
export const updateWatchlist = (id: string, patch: { name?: string; symbols?: string[] }) =>
    send<Watchlist>('PATCH', `/watchlists/${id}`, patch);
export const deleteWatchlist = (id: string) => send<void>('DELETE', `/watchlists/${id}`);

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
