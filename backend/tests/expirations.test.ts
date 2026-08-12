import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { app } from '../src/app.js';
import { clearRefCache } from '../src/lib/refCache.js';

afterEach(() => vi.restoreAllMocks());
// Process-wide cache: without this, one case's response is served to the next
// and its fetch mock is never consulted.
beforeEach(() => clearRefCache());

const contracts = (dates: string[]) =>
    new Response(JSON.stringify({ results: dates.map((d) => ({ expiration_date: d })) }), { status: 200 });

const params = (url: string) => Object.fromEntries(new URL(String(url)).searchParams);

describe('GET /expirations', () => {
    it('dedupes, sorts ascending, and reports the window it used', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(
            contracts(['2026-09-18', '2026-08-14', '2026-09-18', '2026-08-21']));
        const res = await app.request('/expirations?symbol=SPY&date=2026-08-11&near=640');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            expirations: ['2026-08-14', '2026-08-21', '2026-09-18'], truncated: false,
        });
        const p = params(spy.mock.calls[0][0] as string);
        expect(p['strike_price.gte']).toBe('627.2');
        expect(p['strike_price.lte']).toBe('652.8');
        expect(p.contract_type).toBe('call');
        // as_of is load-bearing (spec V12): without it every historical
        // expiration resolves against today's chain and returns nothing.
        expect(p.as_of).toBe('2026-08-11');
        expect(p['expiration_date.gte']).toBe('2026-08-11');
    });

    it('retries ONCE at half width when the first query truncates', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const full = Array.from({ length: 1000 }, () => '2026-08-14');
        const spy = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(contracts(full))
            .mockResolvedValueOnce(contracts(['2026-08-14', '2026-09-18']));
        const body = await (await app.request('/expirations?symbol=SPY&date=2026-08-11&near=640')).json();
        expect(spy).toHaveBeenCalledTimes(2);
        expect(body.expirations).toEqual(['2026-08-14', '2026-09-18']);
        expect(body.truncated).toBe(false);
        const p = params(spy.mock.calls[1][0] as string);
        expect(p['strike_price.gte']).toBe('633.6');   // half of 12.8 = 6.4
        expect(p['strike_price.lte']).toBe('646.4');
    });

    it('retries ONCE unwindowed when the first query is empty, and flags truncation there', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const full = Array.from({ length: 1000 }, (_, i) => `2026-08-${String((i % 20) + 10)}`);
        const spy = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(contracts([]))
            .mockResolvedValueOnce(contracts(full));
        const body = await (await app.request('/expirations?symbol=ZZZ&date=2026-08-11&near=50')).json();
        expect(spy).toHaveBeenCalledTimes(2);
        const p = params(spy.mock.calls[1][0] as string);
        expect(p['strike_price.gte']).toBeUndefined();
        expect(p['strike_price.lte']).toBeUndefined();
        // An unwindowed query at the limit is the worst outcome to report silently.
        expect(body.truncated).toBe(true);
    });

    it('never fires both retries', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const full = Array.from({ length: 1000 }, () => '2026-08-14');
        const spy = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(contracts(full))
            .mockResolvedValueOnce(contracts([]));       // half-width retry comes back empty
        await app.request('/expirations?symbol=SPY&date=2026-08-11&near=640');
        expect(spy).toHaveBeenCalledTimes(2);
    });

    it('propagates a 403 rather than reporting an empty chain', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        vi.spyOn(global, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ message: 'not authorized' }), { status: 403 }));
        expect((await app.request('/expirations?symbol=SPY&date=2026-08-11&near=640')).status).toBe(403);
    });

    it('drops any expiration before the requested date', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        vi.spyOn(global, 'fetch').mockResolvedValue(contracts(['2026-08-01', '2026-08-14']));
        const body = await (await app.request('/expirations?symbol=SPY&date=2026-08-11&near=640')).json();
        expect(body.expirations).toEqual(['2026-08-14']);
    });

    it('400s on bad input', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        for (const q of [
            '?symbol=SPY&date=2026-08-11',              // near missing
            '?symbol=SPY&date=2026-08-11&near=0',       // near non-positive
            '?symbol=SPY&date=2026-08-11&near=abc',     // near non-finite
            '?symbol=SPY&date=nope&near=640',           // date not ISO
            '?symbol=bb99&date=2026-08-11&near=640',    // symbol invalid
        ]) expect((await app.request(`/expirations${q}`)).status).toBe(400);
    });
});
