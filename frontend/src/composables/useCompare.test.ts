import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref, reactive, nextTick, effectScope, type EffectScope } from 'vue';
import {
    fetchSeries, fetchIndex, fetchExpirations, fetchStrikes, fetchOptionSeries,
} from './useApi';
import type { WatchlistTabState } from './useSettings';

// useCompare's chain reaches useApi through useOptionChain, so the three option
// fetchers have to be part of this factory. A factory mock missing an export does
// NOT fail at import — it throws on first access, mid-test, from inside a
// composable that never mentions the missing name.
vi.mock('./useApi', () => ({
    fetchSeries: vi.fn(), fetchIndex: vi.fn(),
    fetchExpirations: vi.fn(), fetchStrikes: vi.fn(), fetchOptionSeries: vi.fn(),
}));

const series = vi.mocked(fetchSeries);
const index = vi.mocked(fetchIndex);
const expirations = vi.mocked(fetchExpirations);
const strikes = vi.mocked(fetchStrikes);
const optionSeries = vi.mocked(fetchOptionSeries);

const BASE: WatchlistTabState = {
    symbol: 'SPY', date: '2026-08-10', tf: '1d',
    showSymbolPrice: true, showIndexPrice: true, showSymbolMc: true, showIndexMc: true,
    showOption: false, ctype: 'call', aggregate: 'index',
    watchlistOpen: true, watchlistSelectedIds: [],
    live: false, liveMs: 30_000,
};

const bar = (t: number) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 });

beforeEach(() => {
    series.mockReset();
    index.mockReset();
    expirations.mockReset();
    strikes.mockReset();
    optionSeries.mockReset();
    series.mockResolvedValue({ bars: [bar(1)], mc: [], truncated: false });
    index.mockResolvedValue({
        bars: [bar(1)], mc: [], members: [], skipped: [], truncated: false,
        mode: 'index', startedAt: null, limitedBy: null,
    });
    expirations.mockResolvedValue({
        expirations: ['2026-08-14', '2026-08-21', '2026-09-18'], truncated: false,
    });
    strikes.mockResolvedValue({ strikes: [90, 95, 100, 105], truncated: false });
    optionSeries.mockResolvedValue({ bars: [bar(1)], expiry: '2026-09-18', truncated: false });
});

// Each instance owns four watchers. Without a scope they outlive their test and
// leak into every later one in the file — the reason useExplorer.test.ts wraps
// its instances the same way.
const scopes: EffectScope[] = [];
afterEach(() => { for (const s of scopes.splice(0)) s.stop(); });

function scoped<T>(fn: () => T): T {
    const scope = effectScope();
    scopes.push(scope);
    return scope.run(fn)!;
}

async function mk(state = BASE, members: string[] = ['AAA'], active = true) {
    const { useCompare } = await import('./useCompare');
    const s = ref(state);
    const m = ref(members);
    const a = ref(active);
    const c = scoped(() => useCompare(() => s.value, () => m.value, () => a.value));
    return { c, s, m, a };
}

describe('useCompare', () => {
    it('fetches the symbol series and the index independently', async () => {
        const { c } = await mk();
        await c.loadAll();
        expect(series).toHaveBeenCalledTimes(1);
        expect(index).toHaveBeenCalledTimes(1);
        expect(c.symbolBars.value).toHaveLength(1);
        expect(c.indexBars.value).toHaveLength(1);
    });

    it('does not call /index when the tab has no members', async () => {
        const { c } = await mk(BASE, []);
        await c.loadAll();
        expect(series).toHaveBeenCalledTimes(1);
        expect(index).not.toHaveBeenCalled();
        expect(c.indexBars.value).toEqual([]);
    });

    it('lets the index fail without taking the symbol pane down', async () => {
        index.mockRejectedValue(new Error('upstream 500'));
        const { c } = await mk();
        await c.loadAll();
        expect(c.symbolBars.value).toHaveLength(1);
        expect(c.errorIndex.value).toContain('upstream 500');
        expect(c.errorSymbol.value).toBeNull();
        expect(c.loadingIndex.value).toBe(false);
    });

    // The regression gate. Two instances must not invalidate each other — the
    // seq counters have to live inside the factory closure. Both must end with
    // loading false, so a half-fix that clears it unconditionally cannot pass.
    it('keeps two instances independent and neither stuck loading', async () => {
        let resolveA: (v: unknown) => void = () => {};
        series
            .mockImplementationOnce(() => new Promise((r) => { resolveA = r as never; }))
            .mockImplementationOnce(() => Promise.resolve({ bars: [bar(2)], mc: [], truncated: false }));

        const { useCompare } = await import('./useCompare');
        const a = scoped(() => useCompare(() => BASE, () => [], () => true));
        const b = scoped(() => useCompare(() => ({ ...BASE, symbol: 'QQQ' }), () => [], () => true));

        const pa = a.loadSymbol();
        const pb = b.loadSymbol();
        await pb;
        resolveA({ bars: [bar(1)], mc: [], truncated: false });
        await pa;

        expect(a.loadingSymbol.value).toBe(false);
        expect(b.loadingSymbol.value).toBe(false);
        // Identity, not just length. A module-scope seq counter strands A at
        // loading === true with no bars, which the loading assertions catch — but
        // only these catch the two instances receiving each other's response.
        expect(a.symbolBars.value[0].t).toBe(1);
        expect(b.symbolBars.value[0].t).toBe(2);
    });

    it('aborts a superseded load instead of leaving it in flight', async () => {
        // A seq guard discards the response; only the AbortController stops the work.
        const signals: (AbortSignal | undefined)[] = [];
        series.mockImplementation((_sym, _date, _tf, signal) => {
            signals.push(signal);
            return new Promise((resolve) => {
                signal?.addEventListener('abort',
                    () => resolve({ bars: [], mc: [], truncated: false }));
            });
        });
        const { c } = await mk();
        void c.loadSymbol();
        void c.loadSymbol();
        expect(signals).toHaveLength(2);
        expect(signals[0]!.aborted).toBe(true);
        expect(signals[1]!.aborted).toBe(false);
    });

    it('does not fetch while inactive, and catches up once activated', async () => {
        const { c, m, a } = await mk(BASE, ['AAA'], false);
        await c.loadAll();
        index.mockClear();

        m.value = ['AAA', 'BBB'];       // a watchlist edit while hidden
        await nextTick();
        await new Promise((r) => setTimeout(r, 600));   // past the debounce
        expect(index).not.toHaveBeenCalled();

        a.value = true;                  // reactivated → one catch-up fetch
        await nextTick();
        await new Promise((r) => setTimeout(r, 600));
        expect(index).toHaveBeenCalledTimes(1);
    });

    const entryAt = (iso: string, price = 640) => ({
        idx: 0, tsSec: Math.floor(Date.parse(iso) / 1000), price,
    });

    it('drops the option chain when the symbol changes', async () => {
        // Otherwise the 5th pane keeps plotting SPY's contract on an AMD chart and
        // StatsPanel keeps pricing it, with nothing indicating the mismatch.
        const state = reactive<WatchlistTabState>({ ...BASE, symbol: 'SPY' });
        const { useCompare } = await import('./useCompare');
        await scoped(async () => {
            const c = useCompare(() => state, () => ['SPY'], () => true);
            await c.chain.setEntry(entryAt('2026-08-11T18:00:00Z'));
            expect(c.chain.entry.value).not.toBeNull();
            state.symbol = 'AMD';
            await nextTick();
            expect(c.chain.entry.value).toBeNull();
            expect(c.chain.ticker.value).toBeNull();
        });
    });

    it('drops the option chain when the timeframe changes', async () => {
        // entry.idx indexes the OLD symbolBars, the grid re-anchors, prefer() flips
        // near<->far, and the reachable date range moves (1m spans 14 days, 1d 1826).
        const state = reactive<WatchlistTabState>({ ...BASE, tf: '1d' });
        const { useCompare } = await import('./useCompare');
        await scoped(async () => {
            const c = useCompare(() => state, () => ['SPY'], () => true);
            await c.chain.setEntry(entryAt('2026-08-11T18:00:00Z'));
            expect(c.chain.entry.value).not.toBeNull();
            state.tf = '1m';
            await nextTick();
            expect(c.chain.entry.value).toBeNull();
        });
    });
});

describe('useCompare — portfolio basis', () => {
    // The real store, not a mock: outside Tauri it is localStorage-backed, so the
    // symbol→qty join under test is the same one the app performs.
    async function positions() {
        const { usePositions } = await import('./usePositions');
        return usePositions();
    }
    async function setQtys(entries: Record<string, number>) {
        const p = await positions();
        for (const sym of p.qtys.value.keys()) p.setQty(sym, 0);
        for (const [sym, n] of Object.entries(entries)) p.setQty(sym, n);
        await nextTick();
    }
    const PORT: WatchlistTabState = { ...BASE, aggregate: 'portfolio' };

    beforeEach(async () => { await setQtys({}); });

    it('sends only the held symbols, with their quantities', async () => {
        await setQtys({ AAA: 10, CCC: 5 });
        const { c } = await mk(PORT, ['AAA', 'BBB', 'CCC']);
        await c.loadIndex();
        const [syms, , , , opts] = index.mock.calls[0];
        // BBB is unheld: fetching it would spend an upstream call per unheld name.
        expect(syms).toEqual(['AAA', 'CCC']);
        expect(opts?.mode).toBe('portfolio');
        expect([...(opts?.qty ?? [])]).toEqual([['AAA', 10], ['CCC', 5]]);
        expect(c.heldInView.value.size).toBe(2);
    });

    it('requests nothing when none of the selected symbols is held', async () => {
        const { c } = await mk(PORT, ['AAA', 'BBB']);
        await c.loadIndex();
        expect(index).not.toHaveBeenCalled();
        expect(c.indexBars.value).toEqual([]);
        expect(c.heldInView.value.size).toBe(0);
    });

    it('sends no mode or quantities in index mode', async () => {
        await setQtys({ AAA: 10 });
        const { c } = await mk(BASE, ['AAA', 'BBB']);
        await c.loadIndex();
        const [syms, , , , opts] = index.mock.calls[0];
        expect(syms).toEqual(['AAA', 'BBB']);   // every member, held or not
        expect(opts?.mode).toBe('index');
    });

    it('reloads when a quantity changes in portfolio mode', async () => {
        await setQtys({ AAA: 10 });
        const { c } = await mk(PORT, ['AAA']);
        await c.loadIndex();
        index.mockClear();
        const p = await positions();
        p.setQty('AAA', 25);
        await new Promise((r) => setTimeout(r, 600));   // past the debounce
        expect(index).toHaveBeenCalledTimes(1);
        expect([...(index.mock.calls[0][4]?.qty ?? [])]).toEqual([['AAA', 25]]);
    });

    it('does NOT reload on a quantity change in index mode', async () => {
        // The index does not depend on quantities, so a keystroke in the panel
        // must not refetch 33 symbols in every open watchlist tab.
        await setQtys({ AAA: 10 });
        const { c } = await mk(BASE, ['AAA']);
        await c.loadIndex();
        index.mockClear();
        const p = await positions();
        p.setQty('AAA', 25);
        await new Promise((r) => setTimeout(r, 600));
        expect(index).not.toHaveBeenCalled();
    });

    it('switches basis immediately, without waiting out the member debounce', async () => {
        await setQtys({ AAA: 10 });
        const { c, s } = await mk(BASE, ['AAA']);
        await c.loadIndex();
        index.mockClear();
        s.value = { ...BASE, aggregate: 'portfolio' };
        await nextTick();
        await nextTick();
        // Flipping the basis is one deliberate click; a 500ms lag would leave the
        // old series on screen after the button visibly changed state.
        expect(index).toHaveBeenCalledTimes(1);
        expect(index.mock.calls[0][4]?.mode).toBe('portfolio');
    });

    it('surfaces the holding that bounds the history', async () => {
        await setQtys({ AAA: 10 });
        index.mockResolvedValue({
            bars: [bar(1)], mc: [], members: [], skipped: [], truncated: false,
            mode: 'portfolio', startedAt: 1, limitedBy: 'AAA',
        });
        const { c } = await mk(PORT, ['AAA']);
        await c.loadIndex();
        expect(c.limitedBy.value).toBe('AAA');
    });
});
