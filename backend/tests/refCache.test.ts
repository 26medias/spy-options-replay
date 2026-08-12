import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cachedRef, clearRefCache } from '../src/lib/refCache.js';

beforeEach(() => clearRefCache());

describe('cachedRef', () => {
    it('serves a repeat call from cache without touching the loader', async () => {
        const load = vi.fn().mockResolvedValue({ expirations: ['2026-08-14'] });
        expect(await cachedRef('k', load)).toEqual({ expirations: ['2026-08-14'] });
        expect(await cachedRef('k', load)).toEqual({ expirations: ['2026-08-14'] });
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('collapses concurrent identical loads into ONE upstream call', async () => {
        // Two watchlist tabs on the same symbol, or a double click, would otherwise
        // multiply load on the exact endpoint that fails under load.
        let resolve!: (v: unknown) => void;
        const load = vi.fn(() => new Promise((r) => { resolve = r; }));
        const a = cachedRef('k', load);
        const b = cachedRef('k', load);
        resolve({ ok: 1 });
        expect(await a).toEqual({ ok: 1 });
        expect(await b).toEqual({ ok: 1 });
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('never caches a failure — a blip must not be pinned for the whole TTL', async () => {
        const load = vi.fn()
            .mockRejectedValueOnce(new Error('502'))
            .mockResolvedValue({ ok: 1 });
        await expect(cachedRef('k', load)).rejects.toThrow('502');
        expect(await cachedRef('k', load)).toEqual({ ok: 1 });
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('keys are independent', async () => {
        const load = vi.fn().mockResolvedValue({ ok: 1 });
        await cachedRef('a', load);
        await cachedRef('b', load);
        expect(load).toHaveBeenCalledTimes(2);
    });
});
