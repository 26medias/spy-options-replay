/**
 * A tiny in-process TTL cache for OPTION REFERENCE data only.
 *
 * Why this exists: `/v3/reference/options/contracts` is unreliable in bursts.
 * Measured 2026-08-11 at a human click cadence (2.5s apart), 5 of 20 requests
 * still failed *after* four retries spanning ~5s, because the outages last longer
 * than any retry window worth waiting through. Retrying harder only adds load to
 * an endpoint that is already failing.
 *
 * What makes caching correct here rather than a workaround: a contract chain is a
 * property of (underlying, as_of date), and for any date in the past it is
 * immutable — the set of contracts listed on 2026-05-13 cannot change. For today
 * it changes only when a new contract is listed, which is not a sub-minute event.
 * So a short TTL costs nothing and turns every repeat click on the same candle —
 * picking a different expiration, flipping type, re-picking a strike — into a hit
 * that cannot fail at all.
 *
 * This does NOT make the sidecar stateful in the sense CLAUDE.md rules out: it
 * owns no storage, nothing is persisted, and a restart starts empty. Only
 * successful responses are stored; a rejection is never cached, so a blip can
 * never be pinned for the whole TTL.
 *
 * Aggregates are deliberately NOT cached: they are large, and the same probe found
 * `/v2/aggs` answering 15/15 cleanly.
 */

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 500;

type Entry = { at: number; value: unknown };

const store = new Map<string, Entry>();
/** In-flight loads, so N concurrent identical requests make ONE upstream call. */
const inflight = new Map<string, Promise<unknown>>();

/** Test seam — the suite needs a clean slate between cases. */
export function clearRefCache(): void {
    store.clear();
    inflight.clear();
}

export async function cachedRef<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = store.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value as T;
    if (hit) store.delete(key);

    // Single-flight: a burst of identical requests (two watchlist tabs on the same
    // symbol, or a double click) would otherwise multiply load on the exact
    // endpoint that fails under load.
    const pending = inflight.get(key);
    if (pending) return pending as Promise<T>;

    const p = load()
        .then((value) => {
            store.set(key, { at: Date.now(), value });
            // Map preserves insertion order, so the oldest key is first.
            while (store.size > MAX_ENTRIES) {
                const oldest = store.keys().next().value;
                if (oldest === undefined) break;
                store.delete(oldest);
            }
            return value;
        })
        .finally(() => { inflight.delete(key); });

    inflight.set(key, p);
    return p;
}
