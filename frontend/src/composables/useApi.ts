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

export function fetchSpy(symbol: string, date: string, timeframe: 'minute' | 'daily'): Promise<Bar[]> {
    return get<Bar[]>(`/spy?date=${date}&timeframe=${timeframe}&symbol=${symbol}`);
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
