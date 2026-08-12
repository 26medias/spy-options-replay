import { HTTPException } from 'hono/http-exception';

export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };

export type MassiveResponse<T = unknown> = {
    results?: T[];
    status?: string;
    message?: string;
    /** Base aggregates scanned upstream — compared against `limit` to detect truncation. */
    queryCount?: number;
    next_url?: string;
};

/** Wall-clock ceiling per upstream call. Node's global fetch defaults to 300s,
 *  which would let one stalled member hang a whole chart load with no error path. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** `limit` is a scan budget, not a row cap: hitting it means bars were dropped. */
export function isTruncated(res: MassiveResponse, limit: number): boolean {
    return Boolean(res.next_url) || (res.queryCount ?? 0) >= limit;
}

export async function massive<T = unknown>(
    path: string,
    params: Record<string, string | number>,
    signal?: AbortSignal,
): Promise<MassiveResponse<T>> {
    const key = process.env.MASSIVE_API_KEY;
    if (!key) {
        throw new HTTPException(500, { message: 'MASSIVE_API_KEY not set' });
    }
    const qs = new URLSearchParams(
        Object.entries(params).map(([k, v]) => [k, String(v)]),
    );
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const r = await fetch(`https://api.massive.com${path}?${qs}`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: sig,
    });
    if (!r.ok) {
        const body = await r.text();
        let msg = body;
        try {
            msg = (JSON.parse(body) as { message?: string }).message ?? body;
        } catch { /* leave msg = body */ }
        throw new HTTPException(r.status as 400 | 401 | 403 | 404 | 429 | 500, { message: msg });
    }
    return (await r.json()) as MassiveResponse<T>;
}

export function todayISO(): string {
    return new Date().toISOString().slice(0, 10);
}
