import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { app } from '../src/app.js';
import { clearRefCache } from '../src/lib/refCache.js';

afterEach(() => vi.restoreAllMocks());
// Process-wide cache: without this, one case's response is served to the next
// and its fetch mock is never consulted.
beforeEach(() => clearRefCache());

const strikesRes = (ks: number[]) =>
    new Response(JSON.stringify({ results: ks.map((k) => ({ strike_price: k })) }), { status: 200 });

describe('GET /strikes', () => {
    it('returns every strike, deduped and ascending, with no band around spot', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(strikesRes([300, 640, 300, 1000]));
        const body = await (await app.request(
            '/strikes?symbol=SPY&date=2026-08-11&expiry=2026-09-18&type=call')).json();
        expect(body).toEqual({ strikes: [300, 640, 1000], truncated: false });
        const p = Object.fromEntries(new URL(String(spy.mock.calls[0][0])).searchParams);
        // The +/-6% clamp is gone: a band around spot excluded far strikes the
        // user explicitly asked for, and for a long expiry it excluded most of them.
        expect(p['strike_price.gte']).toBeUndefined();
        expect(p['strike_price.lte']).toBeUndefined();
        // limit 250 would return SPY's lowest 250 of 321 strikes -- the list stops
        // in the mid-500s and the ATM strike near 640 is absent, silently.
        expect(p.limit).toBe('1000');
        // Previously accepted and never forwarded, costing 2x the rows.
        expect(p.contract_type).toBe('call');
        expect(p.as_of).toBe('2026-08-11');
        expect(p.expiration_date).toBe('2026-09-18');
    });

    it('forwards put as the contract type', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = vi.spyOn(global, 'fetch').mockResolvedValue(strikesRes([100]));
        await app.request('/strikes?symbol=SPY&date=2026-08-11&expiry=2026-09-18&type=put');
        const p = Object.fromEntries(new URL(String(spy.mock.calls[0][0])).searchParams);
        expect(p.contract_type).toBe('put');
    });

    it('flags truncation at the limit', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        vi.spyOn(global, 'fetch').mockResolvedValue(
            strikesRes(Array.from({ length: 1000 }, (_, i) => i + 1)));
        const body = await (await app.request(
            '/strikes?symbol=SPY&date=2026-08-11&expiry=2026-09-18&type=call')).json();
        expect(body.truncated).toBe(true);
    });

    it('400s on bad input', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        for (const q of [
            '?symbol=SPY&date=2026-08-11&type=call',                     // no expiry
            '?symbol=SPY&expiry=2026-09-18&type=call',                   // no date
            '?symbol=SPY&date=2026-08-11&expiry=2026-09-18&type=x',      // bad type
            '?symbol=bb99&date=2026-08-11&expiry=2026-09-18&type=call',  // bad symbol
        ]) expect((await app.request(`/strikes${q}`)).status).toBe(400);
    });
});
