import { describe, it, expect, vi } from 'vitest';
import { ref, nextTick } from 'vue';
import { useQuickView } from './useQuickView';
import { QUICKVIEW_DEFAULTS } from './useSettings';

const ok = () => ({ bars: [{ t: 1000, o: 1, h: 2, l: 0, c: 1, v: 10 }], mc: [{ t: 1000, v: 50 }], truncated: false });

function harness(symbols: string[], fetcher: ReturnType<typeof vi.fn>) {
    const st = ref({ ...QUICKVIEW_DEFAULTS });
    const syms = ref(symbols);
    const active = ref(true);
    const qv = useQuickView(() => st.value, () => syms.value, () => active.value, fetcher as never);
    return { qv, st, syms, active };
}

describe('useQuickView', () => {
    it('keeps two instances independent and neither stuck loading', async () => {
        const slow = vi.fn().mockImplementation(() => new Promise((r) => setTimeout(() => r(ok()), 10)));
        const a = harness(['SPY'], slow);
        const b = harness(['QQQ'], slow);
        await vi.waitFor(() => {
            expect(a.qv.loading.value).toBe(false);
            expect(b.qv.loading.value).toBe(false);
        });
        expect(a.qv.panes.value[0].status).toBe('ok');
        expect(b.qv.panes.value[0].status).toBe('ok');
    });

    it('aborts superseded requests when the timeframe changes rapidly', async () => {
        const signals: AbortSignal[] = [];
        const f = vi.fn().mockImplementation((_s, _d, _tf, signal: AbortSignal) => {
            signals.push(signal);
            return new Promise((r) => setTimeout(() => r(ok()), 50));
        });
        const h = harness(['SPY'], f);
        await nextTick();
        h.st.value = { ...h.st.value, tf: '1h' };
        await nextTick();
        h.st.value = { ...h.st.value, tf: '1d' };
        await vi.waitFor(() => expect(signals.length).toBeGreaterThan(1));
        expect(signals[0].aborted).toBe(true);
    });

    it('does NOT refetch when only the marker moves', async () => {
        const f = vi.fn().mockResolvedValue(ok());
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        f.mockClear();
        h.st.value = { ...h.st.value, markerTs: 12345 };
        h.st.value = { ...h.st.value, chartRange: { from: 1, to: 2 } as never };
        await new Promise((r) => setTimeout(r, 700));
        expect(f).not.toHaveBeenCalled();
    });

    it('leaves the other panes ok when one symbol fails', async () => {
        const f = vi.fn().mockImplementation((s: string) =>
            s === 'QQQ' ? Promise.reject(new Error('502')) : Promise.resolve(ok()));
        const h = harness(['SPY', 'QQQ', 'IWM'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        expect(Object.fromEntries(h.qv.panes.value.map((p) => [p.symbol, p.status])))
            .toEqual({ SPY: 'ok', QQQ: 'error', IWM: 'ok' });
        expect(h.qv.failedCount.value).toBe(1);
    });

    it('fetches ONLY the added symbol and leaves the survivors intact', async () => {
        const f = vi.fn().mockResolvedValue(ok());
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        f.mockClear();

        h.syms.value = ['SPY', 'QQQ', 'AMD'];
        // Poll the assertion itself — the membership watcher is debounced 500ms,
        // so waiting on `loading` or on panes.length resolves at ~0ms and would
        // assert before the fetch is ever issued.
        await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1), { timeout: 3000 });
        expect(f.mock.calls[0][0]).toBe('AMD');

        // The property that actually matters: an implementation that clears the
        // map and refetches only `added` passes the call-count assertion while
        // leaving every survivor blank forever.
        const others = h.qv.panes.value.filter((p) => p.symbol !== 'AMD');
        expect(others.every((p) => p.status === 'ok' && p.bars.length > 0)).toBe(true);
    });

    it('drops a removed symbol without refetching the survivor', async () => {
        const f = vi.fn().mockResolvedValue(ok());
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        f.mockClear();

        h.syms.value = ['SPY'];
        // Settle PAST the 500ms debounce before asserting no refetch, or a
        // wholesale-refetch implementation passes this test.
        await new Promise((r) => setTimeout(r, 900));
        expect(h.qv.panes.value.map((p) => p.symbol)).toEqual(['SPY']);
        expect(f).not.toHaveBeenCalled();
        expect(h.qv.panes.value[0].status).toBe('ok');
        expect(h.qv.panes.value[0].bars.length).toBeGreaterThan(0);
    });

    it('never has more than six requests in flight', async () => {
        let inFlight = 0, peak = 0;
        const f = vi.fn().mockImplementation(() => {
            inFlight += 1; peak = Math.max(peak, inFlight);
            return new Promise((r) => setTimeout(() => { inFlight -= 1; r(ok()); }, 5));
        });
        const h = harness(Array.from({ length: 20 }, (_, i) => `S${i}`), f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false), { timeout: 5000 });
        expect(peak).toBeLessThanOrEqual(6);
    });

    it('reload("failed") refetches only the failed panes', async () => {
        let failQQQ = true;
        const f = vi.fn().mockImplementation((s: string) =>
            s === 'QQQ' && failQQQ ? Promise.reject(new Error('502')) : Promise.resolve(ok()));
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        f.mockClear();
        failQQQ = false;

        await h.qv.reload('failed');
        await vi.waitFor(() => expect(h.qv.panes.value.every((p) => p.status === 'ok')).toBe(true));
        expect(f).toHaveBeenCalledTimes(1);
        expect(f.mock.calls[0][0]).toBe('QQQ');
    });

    it('reports the OLDEST pane stamp, not the newest', async () => {
        const f = vi.fn().mockResolvedValue(ok());
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        const before = h.qv.oldestFetchAt.value;
        // `!` is erased at compile time: on a build that never stamps, `before`
        // is null and the closing assertion degenerates to null === null.
        expect(before).toBeTypeOf('number');
        await new Promise((r) => setTimeout(r, 30));
        h.qv.panes.value[0].status = 'error';           // force one pane failed
        await h.qv.reload('failed');
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        // SPY refetched, QQQ did not — the stamp must still reflect QQQ.
        expect(h.qv.oldestFetchAt.value).toBe(before);
    });

    it('refetches when the DATE changes, not only the timeframe', async () => {
        // The watcher must key on [date, tf]. A watcher keyed on tf alone leaves
        // every pane showing another day's candles.
        const f = vi.fn().mockResolvedValue(ok());
        const h = harness(['SPY'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        f.mockClear();
        h.st.value = { ...h.st.value, date: '2026-08-03' };
        await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1), { timeout: 3000 });
        expect(f.mock.calls[0][1]).toBe('2026-08-03');
    });

    it('prunes a removed symbol from the map, so re-adding it refetches', async () => {
        // `panes` projects getSymbols(), so a removed symbol leaves the list
        // whether or not the entry was pruned. Re-adding is what exposes a stale
        // entry: without the prune it is served from the map and never refetched.
        const f = vi.fn().mockResolvedValue(ok());
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));

        h.syms.value = ['SPY'];
        await new Promise((r) => setTimeout(r, 900));
        f.mockClear();

        h.syms.value = ['SPY', 'QQQ'];
        await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1), { timeout: 3000 });
        expect(f.mock.calls[0][0]).toBe('QQQ');
    });

    it('keeps PaneData identities stable for panes that did not change', async () => {
        // QuickViewChart diffs per pane on object identity (Task 6 Step 3). If an
        // arrival rebuilds every entry, the initial load becomes N^2 setData calls
        // across ~80 canvases.
        let resolveQQQ: (v: unknown) => void = () => {};
        const f = vi.fn().mockImplementation((sym: string) =>
            sym === 'QQQ' ? new Promise((r) => { resolveQQQ = r; }) : Promise.resolve(ok()));
        const h = harness(['SPY', 'QQQ'], f);
        await vi.waitFor(() => expect(h.qv.panes.value[0].status).toBe('ok'));
        const spyBefore = h.qv.panes.value[0];

        resolveQQQ(ok());
        await vi.waitFor(() => expect(h.qv.loading.value).toBe(false));
        expect(h.qv.panes.value[0]).toBe(spyBefore);
    });

    it('does not fetch while inactive, and catches up on reactivation', async () => {
        const f = vi.fn().mockResolvedValue(ok());
        const st = ref({ ...QUICKVIEW_DEFAULTS });
        const active = ref(false);
        const qv = useQuickView(() => st.value, () => ['SPY'], () => active.value, f as never);
        await nextTick();
        expect(f).not.toHaveBeenCalled();
        active.value = true;
        await vi.waitFor(() => expect(f).toHaveBeenCalled());
        void qv;
    });
});
