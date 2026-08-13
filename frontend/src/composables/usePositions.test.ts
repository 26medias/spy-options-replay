import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./useDesktop', () => ({
    desktop: {
        positionsList: vi.fn(),
        positionsSet: vi.fn(),
    },
}));

beforeEach(async () => {
    const { desktop } = await import('./useDesktop');
    // vi.resetModules() does NOT re-run the mock factory, so these spies are
    // shared across tests — reset them or one test's implementation and call
    // count leak into the next.
    vi.mocked(desktop.positionsList).mockReset();
    vi.mocked(desktop.positionsSet).mockReset();
    vi.mocked(desktop.positionsList).mockResolvedValue([
        { symbol: 'NVDA', qty: 120 },
        { symbol: 'AMD', qty: 50 },
    ]);
    vi.mocked(desktop.positionsSet).mockResolvedValue(undefined);
});

// createGlobalState memoises, so each test needs a fresh module registry.
async function fresh() {
    vi.resetModules();
    const { usePositions } = await import('./usePositions');
    const store = usePositions();
    await vi.waitFor(() => expect(store.status.value).not.toBe('loading'));
    return store;
}

describe('usePositions', () => {
    it('loads holdings keyed by symbol', async () => {
        const p = await fresh();
        expect(p.status.value).toBe('ready');
        expect(p.qty('NVDA')).toBe(120);
        expect(p.qty('AMD')).toBe(50);
    });

    it('reports an unheld symbol as null, not zero', async () => {
        // The panel renders these differently: null offers the "+" editor,
        // whereas a 0 would claim the user holds exactly none.
        const p = await fresh();
        expect(p.qty('SPY')).toBeNull();
    });

    it('updates optimistically and persists', async () => {
        const p = await fresh();
        const { desktop } = await import('./useDesktop');
        expect(p.setQty('SPY', 10)).toBe(true);
        expect(p.qty('SPY')).toBe(10);   // before the write resolves
        await vi.waitFor(() => expect(desktop.positionsSet).toHaveBeenCalledWith('SPY', 10));
    });

    it('normalises the symbol so the join by symbol cannot miss', async () => {
        const p = await fresh();
        const { desktop } = await import('./useDesktop');
        p.setQty(' nvda ', 7);
        expect(p.qty('NVDA')).toBe(7);
        await vi.waitFor(() => expect(desktop.positionsSet).toHaveBeenCalledWith('NVDA', 7));
    });

    it('clears the holding on zero and on null', async () => {
        const p = await fresh();
        p.setQty('NVDA', 0);
        expect(p.qty('NVDA')).toBeNull();
        p.setQty('AMD', null);
        expect(p.qty('AMD')).toBeNull();
    });

    it('rejects a bad value WITHOUT touching the stored qty', async () => {
        const p = await fresh();
        const { desktop } = await import('./useDesktop');
        expect(p.setQty('NVDA', -1)).toBe(false);
        expect(p.setQty('NVDA', Number.NaN)).toBe(false);
        expect(p.setQty('TOOLONG1', 5)).toBe(false);
        expect(p.qty('NVDA')).toBe(120);
        expect(desktop.positionsSet).not.toHaveBeenCalled();
    });

    it('resyncs from the store when a write fails, rather than keeping a lie', async () => {
        const p = await fresh();
        const { desktop } = await import('./useDesktop');
        vi.mocked(desktop.positionsSet).mockRejectedValueOnce(new Error('db down'));
        p.setQty('NVDA', 999);
        expect(p.qty('NVDA')).toBe(999);                       // optimistic
        await vi.waitFor(() => expect(p.qty('NVDA')).toBe(120)); // authoritative
    });

    it('keeps the last-good map when the initial load fails', async () => {
        // An empty map would render as "you own nothing" — a lie a failed read
        // must not tell.
        vi.resetModules();
        const { desktop } = await import('./useDesktop');
        vi.mocked(desktop.positionsList).mockRejectedValueOnce(new Error('db down'));
        const { usePositions } = await import('./usePositions');
        const p = usePositions();
        await vi.waitFor(() => expect(p.status.value).toBe('error'));
        expect(p.qtys.value.size).toBe(0);

        vi.mocked(desktop.positionsList).mockResolvedValue([{ symbol: 'NVDA', qty: 120 }]);
        await p.load();
        expect(p.status.value).toBe('ready');
        expect(p.qty('NVDA')).toBe(120);
    });

    it('serializes writes to the same symbol so they land in order', async () => {
        const p = await fresh();
        const { desktop } = await import('./useDesktop');
        const order: number[] = [];
        vi.mocked(desktop.positionsSet).mockImplementation(async (_s, qty) => {
            // First write is slower — without a chain it would land last.
            await new Promise((r) => setTimeout(r, qty === 1 ? 20 : 0));
            order.push(qty);
        });
        p.setQty('NVDA', 1);
        p.setQty('NVDA', 2);
        await vi.waitFor(() => expect(order).toEqual([1, 2]));
    });
});
