import { describe, it, expect, vi, afterEach } from 'vitest';
import { app } from '../src/app.js';

afterEach(() => vi.restoreAllMocks());

function barsFor(n: number, base: number) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const p = base * (1 + i * 0.01);
        out.push({ t: Date.UTC(2026, 0, 5 + i, 5, 0, 0), o: p, h: p, l: p, c: p, v: 100 });
    }
    return out.reverse();   // upstream answers desc
}

/** Routes fetch per symbol; dispatch the mock on the ticker in the URL. */
function mockPerSymbol(handler: (sym: string) => Response | Promise<Response>) {
    return vi.spyOn(global, 'fetch').mockImplementation((url) => {
        const m = /\/ticker\/([A-Z.]+)\//.exec(String(url));
        return Promise.resolve(handler(m ? m[1] : '?')).then((r) => r);
    });
}

describe('GET /index', () => {
    it('builds an index and reports per-member contribution', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol((sym) => new Response(JSON.stringify({
            results: barsFor(40, sym === 'AAA' ? 100 : 50), queryCount: 40,
        }), { status: 200 }));
        const res = await app.request('/index?symbols=AAA,BBB&date=2026-03-01&tf=1d');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.bars[0].c).toBe(100);
        expect(body.members.map((m: { symbol: string }) => m.symbol).sort()).toEqual(['AAA', 'BBB']);
        for (const m of body.members) expect(m.contributed).toBeGreaterThan(0);
        expect(body.skipped).toEqual([]);
    });

    it('caps membership at 100 and reports the overflow', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        // 120 distinct symbols: AA..  generated as three-letter names.
        const syms = Array.from({ length: 120 }, (_, i) =>
            `S${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);
        const body = await (await app.request(
            `/index?symbols=${syms.join(',')}&date=2026-03-01&tf=1d`)).json();
        expect(body.members).toHaveLength(100);
        const capped = body.skipped.filter((s: { reason: string }) => s.reason === 'cap');
        expect(capped).toHaveLength(20);
    });

    it('dedupes symbols', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        const body = await (await app.request('/index?symbols=AAA,BBB,AAA&date=2026-03-01&tf=1d')).json();
        expect(body.members).toHaveLength(2);
    });

    it('isolates a single failing member instead of failing the request', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol((sym) => sym === 'BAD'
            ? new Response(JSON.stringify({ message: 'boom' }), { status: 500 })
            : new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        const res = await app.request('/index?symbols=AAA,BBB,BAD&date=2026-03-01&tf=1d');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.members).toHaveLength(2);
        expect(body.skipped).toEqual([
            expect.objectContaining({ symbol: 'BAD', reason: 'error', status: 500 }),
        ]);
    });

    it('reports a member with no bars as no-data', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol((sym) => new Response(JSON.stringify({
            results: sym === 'EMPTY' ? [] : barsFor(40, 100),
        }), { status: 200 }));
        const body = await (await app.request('/index?symbols=AAA,BBB,EMPTY&date=2026-03-01&tf=1d')).json();
        expect(body.skipped).toEqual([
            expect.objectContaining({ symbol: 'EMPTY', reason: 'no-data' }),
        ]);
    });

    it('propagates the status when EVERY member fails the same way', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        // A bad API key must not read as "an index of nothing" with a 200.
        mockPerSymbol(() => new Response(JSON.stringify({ message: 'unauthorized' }), { status: 401 }));
        const res = await app.request('/index?symbols=AAA,BBB&date=2026-03-01&tf=1d');
        expect(res.status).toBe(401);
    });

    it('reports an invalid symbol instead of quietly dropping it', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        const body = await (await app.request('/index?symbols=AAA,BB99BB,CCC&date=2026-03-01&tf=1d')).json();
        expect(body.members).toHaveLength(2);
        expect(body.skipped).toEqual([
            expect.objectContaining({ symbol: 'BB99BB', reason: 'invalid' }),
        ]);
    });

    it('issues the SAME window as /series for the same date and tf', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        // Grid alignment across members depends on an identical `to` (spec §4), and
        // the symbol pane must share it too. A divergence degrades to a flat line
        // rather than to an error, so nothing else would catch it.
        const spy = mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        await app.request('/series?symbol=AAA&date=2026-03-01&tf=1d');
        await app.request('/index?symbols=BBB,CCC&date=2026-03-01&tf=1d');
        const windows = new Set(spy.mock.calls.map((call) => {
            const m = /\/range\/\d+\/[a-z]+\/([\d-]+)\/([\d-]+)/.exec(String(call[0]))!;
            return `${m[1]}..${m[2]}`;
        }));
        expect(spy.mock.calls.length).toBe(3);
        expect(windows.size).toBe(1);
    });

    it('drops carry-forward timestamps from mc so a flat bar cannot read as a neutral 50', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        // Both members carry an unusable high at the SAME bar, so nobody contributes
        // there and buildIndex carries the previous close forward. marketCycle() on a
        // flat run returns exactly 50.0 — a confident neutral cycle drawn over a bar
        // with no data behind it. The bar must still appear in `bars`, just not in `mc`.
        const HOLE_T = Date.UTC(2026, 0, 24, 5, 0, 0);   // well past the 15-bar warmup
        const withHole = (base: number) =>
            barsFor(40, base).map((b) => (b.t === HOLE_T ? { ...b, h: NaN } : b));
        mockPerSymbol((sym) => new Response(JSON.stringify({
            results: withHole(sym === 'AAA' ? 100 : 50),
        }), { status: 200 }));

        const body = await (await app.request('/index?symbols=AAA,BBB&date=2026-03-01&tf=1d')).json();
        expect(body.mc.length).toBeGreaterThan(0);                                   // not vacuous
        expect(body.bars.some((b: { t: number }) => b.t === HOLE_T)).toBe(true);     // bar survives
        expect(body.mc.some((p: { t: number }) => p.t === HOLE_T)).toBe(false);      // MC does not
    });

    it('400s on bad input', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        expect((await app.request('/index?symbols=AAA&date=2026-03-01&tf=5m')).status).toBe(400);
        expect((await app.request('/index?symbols=AAA&date=nope&tf=1d')).status).toBe(400);
        expect((await app.request('/index?symbols=&date=2026-03-01&tf=1d')).status).toBe(400);
    });
});

describe('GET /index?mode=portfolio', () => {
    it('returns dollar values and only fetches the held symbols', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const fetched: string[] = [];
        mockPerSymbol((sym) => {
            fetched.push(sym);
            return new Response(JSON.stringify({
                results: barsFor(40, sym === 'AAA' ? 100 : 50), queryCount: 40,
            }), { status: 200 });
        });
        const body = await (await app.request(
            '/index?symbols=AAA,BBB,CCC&date=2026-03-01&tf=1d&mode=portfolio&qty=AAA:2,BBB:10',
        )).json();

        expect(body.mode).toBe('portfolio');
        // 2 × 100 + 10 × 50 = 700. Never 100 — a portfolio is not an index.
        expect(body.bars[0].c).toBeCloseTo(700, 6);
        // CCC has no quantity, so it is neither a member nor an upstream request:
        // fetching it would spend a call per unheld name in a 100-symbol group.
        expect(fetched).not.toContain('CCC');
        expect(body.skipped).toContainEqual({ symbol: 'CCC', reason: 'no-qty' });
    });

    it('ignores the qty parameter in index mode', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        const body = await (await app.request(
            '/index?symbols=AAA,BBB&date=2026-03-01&tf=1d&qty=AAA:2')).json();
        expect(body.mode).toBe('index');
        expect(body.bars[0].c).toBe(100);
        expect(body.members).toHaveLength(2);
    });

    it('matches quantities by NAME, so a dropped symbol cannot shift them', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol((sym) => new Response(JSON.stringify({
            results: barsFor(40, sym === 'AAA' ? 100 : 50),
        }), { status: 200 }));
        // "B1D" is rejected by SYMBOL_RE (digits). Positional quantities would
        // slide BBB's 10 onto AAA and value the portfolio at 1000 + 100.
        const body = await (await app.request(
            '/index?symbols=B1D,AAA,BBB&date=2026-03-01&tf=1d&mode=portfolio&qty=AAA:2,BBB:10',
        )).json();
        expect(body.bars[0].c).toBeCloseTo(700, 6);
    });

    it('answers empty rather than erroring when nothing in the selection is held', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        const spy = mockPerSymbol(() => new Response(JSON.stringify({ results: [] }), { status: 200 }));
        const res = await app.request('/index?symbols=AAA,BBB&date=2026-03-01&tf=1d&mode=portfolio');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.bars).toEqual([]);
        expect(body.members).toEqual([]);
        expect(spy).not.toHaveBeenCalled();   // no upstream calls for a held-nothing view
        expect(body.skipped.map((s: { reason: string }) => s.reason)).toEqual(['no-qty', 'no-qty']);
    });

    it('reports the holding that bounds the history, and only when it does', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        // BBB lists 35 bars late: it is priceable only over the last 5 of AAA's 40.
        mockPerSymbol((sym) => new Response(JSON.stringify({
            results: sym === 'AAA' ? barsFor(40, 100) : barsFor(40, 100).slice(0, 5),
        }), { status: 200 }));
        const body = await (await app.request(
            '/index?symbols=AAA,BBB&date=2026-03-01&tf=1d&mode=portfolio&qty=AAA:1,BBB:1')).json();
        expect(body.limitedBy).toBe('BBB');
        expect(body.startedAt).toBe(body.bars[0].t);
        expect(body.bars).toHaveLength(5);
    });

    it('blames nobody for the start when every holding begins together', async () => {
        // Otherwise whichever member is scanned first is named as the bound, and
        // the caller goes hunting for a truncation that never happened.
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(40, 100) }), { status: 200 }));
        const body = await (await app.request(
            '/index?symbols=AAA,BBB&date=2026-03-01&tf=1d&mode=portfolio&qty=AAA:1,BBB:1')).json();
        expect(body.limitedBy).toBeNull();
        expect(body.bars).toHaveLength(40);
    });

    it('still computes MarketCycle on the portfolio series', async () => {
        process.env.MASSIVE_API_KEY = 'k';
        mockPerSymbol(() => new Response(JSON.stringify({ results: barsFor(120, 100) }), { status: 200 }));
        const body = await (await app.request(
            '/index?symbols=AAA,BBB&date=2026-03-01&tf=1d&mode=portfolio&qty=AAA:2,BBB:3')).json();
        expect(body.mc.length).toBeGreaterThan(0);
        for (const p of body.mc) expect(Number.isFinite(p.v)).toBe(true);
    });
});
