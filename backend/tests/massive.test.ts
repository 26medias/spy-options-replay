import { describe, it, expect, vi, afterEach } from 'vitest';
import { massive, isTruncated, REQUEST_TIMEOUT_MS } from '../src/massive.js';

afterEach(() => { vi.restoreAllMocks(); process.env.MASSIVE_API_KEY = 'test-key'; });

describe('massive()', () => {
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
