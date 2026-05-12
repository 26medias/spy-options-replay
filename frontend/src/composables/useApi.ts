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

export function fetchSpy(date: string, timeframe: 'minute' | 'daily'): Promise<Bar[]> {
    return get<Bar[]>(`/spy?date=${date}&timeframe=${timeframe}`);
}

export function fetchExpiry(date: string, timeframe: 'minute' | 'daily'): Promise<string> {
    return get<string>(`/expiry?date=${date}&timeframe=${timeframe}`);
}

export function fetchStrikes(
    date: string,
    expiry: string,
    near: number,
    type: 'call' | 'put',
): Promise<number[]> {
    return get<number[]>(
        `/strikes?date=${date}&expiry=${expiry}&near=${near}&type=${type}`,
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
    date: string,
    timeframe: 'minute' | 'daily',
): Promise<McResponse> {
    return get<McResponse>(`/marketcycle?date=${date}&timeframe=${timeframe}`);
}

export type OrderflowBar = { t: number; bid: number; ask: number };

export function fetchOrderflow(
    date: string,
    timeframe: 'minute' | 'daily',
): Promise<OrderflowBar[]> {
    return get<OrderflowBar[]>(`/orderflow?date=${date}&timeframe=${timeframe}`);
}
