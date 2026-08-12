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

/**
 * Upstream returns transient 502s often enough to break a feature outright:
 * measured 2026-08-11, `/v3/reference/options/contracts` failed 3 of 25 identical
 * calls (~12%) while `/v2/aggs` was 15/15 clean. That endpoint is what /expirations
 * and /strikes use, so a single blip emptied the expiration list — which the panel
 * then rendered as "no contract expires on this date", disabling 0DTE for a symbol
 * that plainly has one. Every call here is a GET, so retrying is safe.
 */
const MAX_ATTEMPTS = 4;
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

/**
 * The failures come in BURSTS, not independently: sampled at ~150ms spacing the
 * endpoint produced runs of 6, 5 and 3 consecutive 502s. Three attempts inside a
 * 1.2s window could not span one, so the window is widened to ~5s.
 */
function backoffMs(attempt: number): number {
    return 400 * 3 ** (attempt - 1) * (0.5 + Math.random());
}

/**
 * Stop STARTING new attempts once this much wall-clock has gone. The same endpoint
 * also returns healthy-but-slow responses (18-25s observed), and without a budget a
 * request that burned 20s would go on to start three more, pinning a click behind
 * two minutes of retries. A slow attempt already in flight is left to finish.
 */
const RETRY_BUDGET_MS = 8_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const onAbort = () => { clearTimeout(timer); reject(signal!.reason); };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

export async function massive<T = unknown>(
    path: string,
    params: Record<string, string | number>,
    signal?: AbortSignal,
    /**
     * Attempt cap. Defaults to the full retry for single-call routes, where the
     * user is waiting on exactly one request. The /index fan-out passes a smaller
     * value: it issues up to 100 member calls at concurrency 6, so full-strength
     * retry on a broad outage would stack minutes onto a load the basket route is
     * already designed to survive with members missing.
     */
    maxAttempts: number = MAX_ATTEMPTS,
): Promise<MassiveResponse<T>> {
    const key = process.env.MASSIVE_API_KEY;
    if (!key) {
        throw new HTTPException(500, { message: 'MASSIVE_API_KEY not set' });
    }
    const qs = new URLSearchParams(
        Object.entries(params).map(([k, v]) => [k, String(v)]),
    );
    const url = `https://api.massive.com${path}?${qs}`;

    let status = 502;
    let message = 'upstream unavailable';
    const startedAt = Date.now();

    /** Another attempt is only worth starting inside both budgets. */
    const canRetry = (attempt: number) =>
        attempt < maxAttempts && Date.now() - startedAt < RETRY_BUDGET_MS;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        // A fresh deadline per attempt; the previous one is already spent.
        const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;

        let r: Response;
        try {
            r = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: sig });
        } catch (e) {
            // The CALLER gave up — a newer request superseded this one, or the tab
            // closed. Retrying would race a response nobody is waiting for.
            if (signal?.aborted) throw e;
            // Our own deadline. The budget is spent; another attempt would stack a
            // second 30s onto a wait the user is already sitting through.
            if (e instanceof DOMException && e.name === 'TimeoutError') {
                throw new HTTPException(504, {
                    message: `upstream did not respond within ${REQUEST_TIMEOUT_MS}ms`,
                });
            }
            // Socket hangup, DNS, connection reset: transient by nature.
            status = 502;
            message = e instanceof Error ? e.message : String(e);
            if (!canRetry(attempt)) break;
            await sleep(backoffMs(attempt), signal);
            continue;
        }

        if (r.ok) return (await r.json()) as MassiveResponse<T>;

        // Never let the error path throw its own error: a body that cannot be read
        // would replace a clean 502 with an opaque TypeError.
        let body = '';
        try { body = await r.text(); } catch { /* keep body empty */ }
        message = body || `HTTP ${r.status}`;
        try {
            message = (JSON.parse(body) as { message?: string }).message ?? message;
        } catch { /* leave message as the raw body */ }
        status = r.status;

        // 401/403/404 will not fix themselves; only retry what might.
        if (!RETRY_STATUS.has(r.status) || !canRetry(attempt)) break;
        await sleep(backoffMs(attempt), signal);
    }

    throw new HTTPException(
        status as 400 | 401 | 403 | 404 | 429 | 500 | 502 | 503 | 504,
        { message },
    );
}

export function todayISO(): string {
    return new Date().toISOString().slice(0, 10);
}
