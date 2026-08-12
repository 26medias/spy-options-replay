import { describe, it, expect, vi, afterEach } from 'vitest';
import { app } from '../src/app.js';

afterEach(() => vi.restoreAllMocks());

/** 40 ascending daily bars — comfortably past the 15-bar MC warmup. */
function makeBars(n: number) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const p = 100 + i;
        out.push({ t: Date.UTC(2026, 0, 5 + i, 5, 0, 0), o: p, h: p + 1, l: p - 1, c: p + 0.5, v: 1000 });
    }
    return out;
}

function mockAgg(results: unknown[], extra: Record<string, unknown> = {}) {
    return vi.spyOn(global, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ results, ...extra }), { status: 200 }),
    );
}

describe('GET /series', () => {
    it('returns ascending bars and MarketCycle points', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        // Upstream is queried with sort=desc, so the mock answers newest-first.
        mockAgg([...makeBars(40)].reverse(), { queryCount: 40 });
        const res = await app.request('/series?symbol=SPY&date=2026-03-01&tf=1d');
        expect(res.status).toBe(200);
        const body = await res.json();
        const ts = body.bars.map((b: { t: number }) => b.t);
        expect(ts).toEqual([...ts].sort((a, b) => a - b));
        expect(new Set(ts).size).toBe(ts.length);
        expect(body.mc.length).toBeGreaterThan(0);
        expect(body.truncated).toBe(false);
    });

    it('requests sort=desc, adjusted=true and the full scan budget', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = mockAgg(makeBars(5));
        await app.request('/series?symbol=SPY&date=2026-03-01&tf=1d');
        const url = String(spy.mock.calls[0][0]);
        expect(url).toContain('/range/1/day/');
        expect(url).toContain('sort=desc');
        expect(url).toContain('adjusted=true');
        expect(url).toContain('limit=50000');
    });

    it('flags truncation when the scan budget was exhausted', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockAgg([...makeBars(40)].reverse(), { queryCount: 50000 });
        const body = await (await app.request('/series?symbol=SPY&date=2026-03-01&tf=1d')).json();
        expect(body.truncated).toBe(true);
    });

    it('filters intraday bars to the regular session', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const t = (iso: string) => Date.parse(iso);
        mockAgg([
            { t: t('2026-08-07T22:00:00Z'), o: 1, h: 1, l: 1, c: 1, v: 1 },  // 18:00 ET
            { t: t('2026-08-07T18:00:00Z'), o: 1, h: 1, l: 1, c: 1, v: 1 },  // 14:00 ET
            { t: t('2026-08-07T12:00:00Z'), o: 1, h: 1, l: 1, c: 1, v: 1 },  // 08:00 ET
        ]);
        const body = await (await app.request('/series?symbol=SPY&date=2026-08-07&tf=1m')).json();
        expect(body.bars).toHaveLength(1);
        expect(body.bars[0].t).toBe(t('2026-08-07T18:00:00Z'));
    });

    it('400s on a bad timeframe and a bad date', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        expect((await app.request('/series?symbol=SPY&date=2026-03-01&tf=5m')).status).toBe(400);
        expect((await app.request('/series?symbol=SPY&date=nope&tf=1d')).status).toBe(400);
        expect((await app.request('/series?date=2026-03-01&tf=1d')).status).toBe(400);
    });

    it('returns empty arrays rather than erroring when upstream has no data', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockAgg([]);
        const body = await (await app.request('/series?symbol=SPY&date=2026-03-01&tf=1d')).json();
        expect(body.bars).toEqual([]);
        expect(body.mc).toEqual([]);
    });
});
