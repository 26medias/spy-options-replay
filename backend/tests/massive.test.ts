import { describe, it, expect, vi, afterEach } from 'vitest';
import { massive, isTruncated, REQUEST_TIMEOUT_MS } from '../src/massive.js';

afterEach(() => { vi.restoreAllMocks(); process.env.MASSIVE_API_KEY = 'test-key'; });

describe('massive()', () => {
    it('stops starting attempts once the retry budget is spent', async () => {
        // The same endpoint also answers slowly (18-25s observed). Without a budget
        // a call that burned 20s would still start three more, pinning one click
        // behind minutes of retries.
        process.env.MASSIVE_API_KEY = 'test-key';
        const spy = vi.spyOn(global, 'fetch').mockImplementation(async () => {
            // Simulate an attempt that eats the whole budget before failing.
            await new Promise((r) => setTimeout(r, 60));
            return new Response('bad gateway', { status: 502 });
        });
        const realNow = Date.now;
        let t = realNow();
        vi.spyOn(Date, 'now').mockImplementation(() => { t += 5_000; return t; });
        await expect(massive('/v3/reference/options/contracts', { limit: 1 })).rejects.toMatchObject({ status: 502 });
        // The budget is checked after each failure, so one retry slips through
        // before the clock passes it — the point is that it stops well short of
        // the 4 attempts an unbudgeted loop would make.
        expect(spy.mock.calls.length).toBeLessThan(4);
        expect(spy.mock.calls.length).toBeGreaterThan(0);
        vi.mocked(Date.now).mockRestore();
    });

    it('retries a 502 and returns the eventual success', async () => {
        // Measured 2026-08-11: /v3/reference/options/contracts 502s on ~12% of
        // identical calls. One blip emptied the expiration list and disabled 0DTE
        // for a symbol that plainly had a same-day contract.
        process.env.MASSIVE_API_KEY = 'test-key';
        const spy = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ ok: 1 }] }), { status: 200 }));
        const res = await massive('/v3/reference/options/contracts', { limit: 1 });
        expect(spy).toHaveBeenCalledTimes(2);
        expect(res.results).toEqual([{ ok: 1 }]);
    });

    it('gives up after 4 attempts and surfaces the last upstream status', async () => {
        process.env.MASSIVE_API_KEY = 'test-key';
        // A fresh Response per attempt: one instance cannot have its body read
        // three times, and reusing it would test the mock, not the retry.
        const spy = vi.spyOn(global, 'fetch').mockImplementation(() =>
            Promise.resolve(new Response(JSON.stringify({ message: 'bad gateway' }), { status: 502 })));
        await expect(massive('/v3/reference/options/contracts', { limit: 1 }))
            .rejects.toMatchObject({ status: 502 });
        expect(spy).toHaveBeenCalledTimes(4);
    }, 20_000);   // ~5.2s of real backoff

    it('does NOT retry a status that cannot fix itself', async () => {
        process.env.MASSIVE_API_KEY = 'test-key';
        for (const status of [401, 403, 404]) {
            const spy = vi.spyOn(global, 'fetch')
                .mockResolvedValue(new Response(JSON.stringify({ message: 'nope' }), { status }));
            await expect(massive('/v2/aggs/x', { limit: 1 })).rejects.toMatchObject({ status });
            expect(spy).toHaveBeenCalledTimes(1);
            vi.restoreAllMocks();
        }
    });

    it('retries a transient network error, not a caller abort', async () => {
        process.env.MASSIVE_API_KEY = 'test-key';
        const spy = vi.spyOn(global, 'fetch')
            .mockRejectedValueOnce(new TypeError('fetch failed: socket hang up'))
            .mockResolvedValueOnce(new Response(JSON.stringify({ results: [] }), { status: 200 }));
        await massive('/v2/aggs/x', { limit: 1 });
        expect(spy).toHaveBeenCalledTimes(2);

        // A caller that gave up must never be retried behind its back.
        vi.restoreAllMocks();
        const ac = new AbortController();
        const spy2 = vi.spyOn(global, 'fetch').mockImplementation(() => {
            ac.abort();
            return Promise.reject(new DOMException('aborted', 'AbortError'));
        });
        await expect(massive('/v2/aggs/x', { limit: 1 }, ac.signal)).rejects.toThrow();
        expect(spy2).toHaveBeenCalledTimes(1);
    });

    it('does not retry its own timeout — the budget is already spent', async () => {
        process.env.MASSIVE_API_KEY = 'test-key';
        const spy = vi.spyOn(global, 'fetch')
            .mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
        await expect(massive('/v2/aggs/x', { limit: 1 })).rejects.toMatchObject({ status: 504 });
        expect(spy).toHaveBeenCalledTimes(1);
    });

    it('passes an abort signal through to fetch and rejects when aborted', async () => {
        process.env.MASSIVE_API_KEY = 'test-key';
        const ac = new AbortController();
        vi.spyOn(global, 'fetch').mockImplementation((_url, init) =>
            new Promise((_res, rej) => {
                const sig = (init as RequestInit).signal!;
                sig.addEventListener('abort', () => rej(new Error('aborted')));
            }));
        const p = massive('/v2/aggs/x', { limit: 1 }, ac.signal);
        ac.abort();
        await expect(p).rejects.toThrow('aborted');
    });

    it('always attaches a signal even when the caller passes none', async () => {
        process.env.MASSIVE_API_KEY = 'test-key';
        let seen: AbortSignal | null = null;
        vi.spyOn(global, 'fetch').mockImplementation((_url, init) => {
            seen = (init as RequestInit).signal ?? null;
            return Promise.resolve(new Response(JSON.stringify({ results: [] }), { status: 200 }));
        });
        await massive('/v2/aggs/x', { limit: 1 });
        expect(seen).toBeInstanceOf(AbortSignal);
        expect(REQUEST_TIMEOUT_MS).toBe(30_000);
    });

    it('surfaces queryCount and next_url', async () => {
        process.env.MASSIVE_API_KEY = 'test-key';
        vi.spyOn(global, 'fetch').mockResolvedValue(new Response(
            JSON.stringify({ results: [], queryCount: 50000, next_url: 'https://x/y' }),
            { status: 200 }));
        const r = await massive('/v2/aggs/x', { limit: 50000 });
        expect(r.queryCount).toBe(50000);
        expect(r.next_url).toBe('https://x/y');
    });
});

describe('isTruncated()', () => {
    it('is true when the scan budget was exhausted or a cursor came back', () => {
        expect(isTruncated({ queryCount: 50000 }, 50000)).toBe(true);
        expect(isTruncated({ next_url: 'https://x' }, 50000)).toBe(true);
    });
    it('is false for a comfortably-inside response', () => {
        expect(isTruncated({ queryCount: 1200 }, 50000)).toBe(false);
        expect(isTruncated({}, 50000)).toBe(false);
    });
});
