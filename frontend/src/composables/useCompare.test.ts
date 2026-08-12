import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref, nextTick, effectScope, type EffectScope } from 'vue';
import { fetchSeries, fetchIndex } from './useApi';
import type { WatchlistTabState } from './useSettings';

vi.mock('./useApi', () => ({ fetchSeries: vi.fn(), fetchIndex: vi.fn() }));

const series = vi.mocked(fetchSeries);
const index = vi.mocked(fetchIndex);

const BASE: WatchlistTabState = {
    symbol: 'SPY', date: '2026-08-10', tf: '1d',
    showSymbolPrice: true, showIndexPrice: true, showSymbolMc: true, showIndexMc: true,
    watchlistOpen: true, watchlistSelectedIds: [],
};

const bar = (t: number) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 });

beforeEach(() => {
    series.mockReset();
    index.mockReset();
    series.mockResolvedValue({ bars: [bar(1)], mc: [], truncated: false });
    index.mockResolvedValue({ bars: [bar(1)], mc: [], members: [], skipped: [], truncated: false });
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
});
