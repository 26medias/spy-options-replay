import { describe, it, expect, vi, afterEach } from 'vitest';
import { app } from '../src/app.js';

afterEach(() => vi.restoreAllMocks());

/** Descending, as upstream answers. 13:30 UTC = 09:30 ET in August. */
const bars = (n: number, startMs: number, stepMs: number) =>
    Array.from({ length: n }, (_, i) => ({
        t: startMs + i * stepMs, o: 1, h: 2, l: 0.5, c: 1.5, v: 10,
    })).reverse();

const ok = (results: unknown[], extra: Record<string, unknown> = {}) =>
    new Response(JSON.stringify({ results, ...extra }), { status: 200 });

/**
 * A Response body can only be read once, so a test issuing more than one request
 * must hand out a FRESH Response per fetch — `mockResolvedValue(ok(...))` shares
 * one instance and the second read throws "Body is unusable". Same reason
 * `index-route.test.ts` mocks with an implementation rather than a value.
 */
const alwaysOk = (results: unknown[], extra: Record<string, unknown> = {}) =>
    vi.spyOn(global, 'fetch').mockImplementation(() => Promise.resolve(ok(results, extra)));

const pathOf = (url: unknown) => new URL(String(url)).pathname;

describe('GET /option-series', () => {
    it('derives the SAME window as /series for the same date and tf', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        // The V15 regression gate. Multi-day buckets anchor to `from`, so a
        // divergent `from` silently interleaves the option pane with the symbol
        // pane instead of erroring — nothing else would catch it.
        const spy = alwaysOk([]);
        await app.request('/series?symbol=SPY&date=2026-08-11&tf=7d');
        await app.request('/option-series?ticker=O:SPY261218C00600000&date=2026-08-11&tf=7d');
        const win = (p: string) => /\/range\/\d+\/[a-z]+\/([\d-]+)\/([\d-]+)/.exec(p)!;
        const a = win(pathOf(spy.mock.calls[0][0]));
        const b = win(pathOf(spy.mock.calls[1][0]));
        expect(b[1]).toBe(a[1]);          // identical `from`
        expect(b[2]).toBe(a[2]);          // identical `to` (expiry is later than the window)
    });

    it('clips `to` down to the contract expiry, leaving `from` alone', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(ok([]));
        await app.request('/option-series?ticker=O:SPY260220C00600000&date=2026-08-11&tf=1d');
        const m = /\/range\/1\/day\/([\d-]+)\/([\d-]+)/.exec(pathOf(spy.mock.calls[0][0]))!;
        expect(m[2]).toBe('2026-02-20');                  // clipped to expiry
        expect(m[1]).toBe('2021-08-11');                  // 1826 days before 2026-08-11
    });

    it('sends the three load-bearing upstream params and reverses to ascending', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const t0 = Date.UTC(2026, 1, 2, 14, 0, 0);
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(ok(bars(3, t0, 86400000)));
        const body = await (await app.request(
            '/option-series?ticker=O:SPY260220C00600000&date=2026-02-20&tf=1d')).json();
        const p = Object.fromEntries(new URL(String(spy.mock.calls[0][0])).searchParams);
        expect(p.limit).toBe('50000');
        expect(p.sort).toBe('desc');
        expect(p.adjusted).toBe('true');
        expect(body.bars.map((b: { t: number }) => b.t)).toEqual([t0, t0 + 86400000, t0 + 2 * 86400000]);
        expect(body.expiry).toBe('2026-02-20');
    });

    it('session-filters intraday and leaves daily alone', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const preMarket = Date.UTC(2026, 1, 17, 12, 0, 0);   // 07:00 ET
        const inSession = Date.UTC(2026, 1, 17, 15, 0, 0);   // 10:00 ET
        alwaysOk([
            { t: inSession, o: 1, h: 1, l: 1, c: 1, v: 1 },
            { t: preMarket, o: 1, h: 1, l: 1, c: 1, v: 1 },
        ]);
        const intra = await (await app.request(
            '/option-series?ticker=O:SPY260220C00600000&date=2026-02-20&tf=15m')).json();
        expect(intra.bars.map((b: { t: number }) => b.t)).toEqual([inSession]);

        const daily = await (await app.request(
            '/option-series?ticker=O:SPY260220C00600000&date=2026-02-20&tf=1d')).json();
        expect(daily.bars).toHaveLength(2);
    });

    it('returns an empty 200 when the contract expired before the window opens', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(ok([]));
        // 1m looks back 14 days from 2026-08-11; this contract expired in February.
        const res = await app.request('/option-series?ticker=O:SPY260220C00600000&date=2026-08-11&tf=1m');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ bars: [], expiry: '2026-02-20', truncated: false });
        expect(spy).not.toHaveBeenCalled();     // no pointless upstream call
    });

    it('reports truncation', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        vi.spyOn(global, 'fetch').mockResolvedValue(ok([], { queryCount: 50000 }));
        const body = await (await app.request(
            '/option-series?ticker=O:SPY261218C00600000&date=2026-08-11&tf=1m')).json();
        expect(body.truncated).toBe(true);
    });

    it('400s on bad input', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        for (const q of [
            '?ticker=SPY&date=2026-08-11&tf=1d',                            // not OCC
            '?ticker=O:SPY261218C00600000&date=nope&tf=1d',                 // bad date
            '?ticker=O:SPY261218C00600000&date=2026-08-11&tf=5m',           // bad tf
            '?date=2026-08-11&tf=1d',                                       // no ticker
        ]) expect((await app.request(`/option-series${q}`)).status).toBe(400);
    });
});
