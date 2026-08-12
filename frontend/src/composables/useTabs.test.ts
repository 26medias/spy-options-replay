import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/time', async (orig) => ({
    ...(await orig<typeof import('../lib/time')>()),
    maxAvailableDate: () => '2026-08-07',
}));

async function fresh() {
    vi.resetModules();
    localStorage.clear();
    delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
    return import('./useTabs');
}

describe('useTabs', () => {
    beforeEach(() => localStorage.clear());

    it('creates a default replay tab when the store is empty', async () => {
        const { useTabs } = await fresh();
        const t = useTabs();
        await t.init();
        expect(t.status.value).toBe('ready');
        expect(t.tabs.value).toHaveLength(1);
        expect(t.tabs.value[0].kind).toBe('replay');
        expect(t.activeId.value).toBe(t.tabs.value[0].id);
    });

    it('creates NOTHING when the store errors', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        vi.spyOn(desktop, 'tabsList').mockRejectedValueOnce(new Error('db down'));
        const t = useTabs();
        await t.init();
        expect(t.status.value).toBe('error');
        expect(t.tabs.value).toHaveLength(0);
    });

    it('clamps a persisted future date to the last available date', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        await desktop.tabsCreate('a', 'replay', JSON.stringify({ symbol: 'SPY', date: '2099-01-01' }));
        const t = useTabs();
        await t.init();
        expect((t.tabs.value[0].state as { date: string }).date).toBe('2026-08-07');
    });

    it('backfills missing fields from defaults', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        await desktop.tabsCreate('a', 'replay', JSON.stringify({ symbol: 'QQQ' }));
        const t = useTabs();
        await t.init();
        const s = t.tabs.value[0].state as { symbol: string; timeframe: string };
        expect(s.symbol).toBe('QQQ');
        expect(s.timeframe).toBe('minute');
    });

    it('keeps a tab whose state is unparseable, hydrating from defaults', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        await desktop.tabsCreate('a', 'replay', 'not json{');
        const t = useTabs();
        await t.init();
        expect(t.tabs.value).toHaveLength(1);
        expect((t.tabs.value[0].state as { symbol: string }).symbol).toBe('SPY');
    });

    it('activates the right-hand neighbour when the active tab closes', async () => {
        const { useTabs } = await fresh();
        const t = useTabs();
        await t.init();
        const a = t.tabs.value[0].id;
        const b = await t.createTab('replay');
        const c = await t.createTab('replay');
        t.setActive(b);
        await t.closeTab(b);
        expect(t.activeId.value).toBe(c);
        expect(t.tabs.value.map((x) => x.id)).toEqual([a, c]);
    });

    it('activates the left-hand neighbour when the last tab closes', async () => {
        const { useTabs } = await fresh();
        const t = useTabs();
        await t.init();
        const a = t.tabs.value[0].id;
        const b = await t.createTab('replay');
        t.setActive(b);
        await t.closeTab(b);
        expect(t.activeId.value).toBe(a);
    });

    it('replaces the final tab with a fresh default rather than going tabless', async () => {
        const { useTabs } = await fresh();
        const t = useTabs();
        await t.init();
        const only = t.tabs.value[0].id;
        await t.closeTab(only);
        expect(t.tabs.value).toHaveLength(1);
        expect(t.tabs.value[0].id).not.toBe(only);
        expect(t.activeId.value).toBe(t.tabs.value[0].id);
    });

    it('derives titles from kind and state', async () => {
        const { useTabs } = await fresh();
        const t = useTabs();
        await t.init();
        expect(t.title(t.tabs.value[0])).toBe('▶ SPY');
        const w = await t.createTab('watchlist');
        expect(t.title(t.tabs.value.find((x) => x.id === w)!)).toBe('☰ SPY');
    });

    it('coalesces rapid patches into one write and cancels it on close', async () => {
        vi.useFakeTimers();
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        const spy = vi.spyOn(desktop, 'tabsUpdateState');
        const t = useTabs();
        await t.init();
        const id = t.tabs.value[0].id;

        t.patchState(id, { symbol: 'AAPL' });
        t.patchState(id, { symbol: 'MSFT' });
        t.patchState(id, { symbol: 'NVDA' });
        expect(spy).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(400);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(JSON.parse(spy.mock.calls[0][1]).symbol).toBe('NVDA');

        spy.mockClear();
        t.patchState(id, { symbol: 'TSLA' });
        await t.closeTab(id);
        await vi.advanceTimersByTimeAsync(400);
        expect(spy).not.toHaveBeenCalled();   // pending write cancelled by close
        vi.useRealTimers();
    });

    it('stops retrying a permanently failing write instead of looping forever', async () => {
        // Regression gate. The first implementation cleared the retry counter from
        // cancelPending(), which schedulePersist() calls first — so every retry reset
        // its own budget and the cap was unreachable. A broken DB then spun forever.
        vi.useFakeTimers();
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        const spy = vi.spyOn(desktop, 'tabsUpdateState').mockRejectedValue(new Error('db down'));
        const t = useTabs();
        await t.init();
        const id = t.tabs.value[0].id;

        t.patchState(id, { symbol: 'AAPL' });
        // Far longer than the whole backoff ladder (400·2¹…2⁵ ≈ 25s).
        await vi.advanceTimersByTimeAsync(120_000);

        // 1 initial attempt + MAX_WRITE_RETRIES (5) = 6, then it gives up.
        expect(spy).toHaveBeenCalledTimes(6);

        // And it stays given up rather than resuming on its own.
        spy.mockClear();
        await vi.advanceTimersByTimeAsync(120_000);
        expect(spy).not.toHaveBeenCalled();
        vi.useRealTimers();
    });

    it('restores the retry budget after a write succeeds', async () => {
        vi.useFakeTimers();
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        const spy = vi.spyOn(desktop, 'tabsUpdateState')
            .mockRejectedValueOnce(new Error('transient'))
            .mockResolvedValue(undefined);
        const t = useTabs();
        await t.init();
        const id = t.tabs.value[0].id;

        t.patchState(id, { symbol: 'AAPL' });
        await vi.advanceTimersByTimeAsync(5_000);   // fail once, then succeed
        expect(spy).toHaveBeenCalledTimes(2);

        // A later permanent outage gets a full budget again, not a depleted one.
        spy.mockClear();
        spy.mockRejectedValue(new Error('db down'));
        t.patchState(id, { symbol: 'MSFT' });
        await vi.advanceTimersByTimeAsync(120_000);
        expect(spy).toHaveBeenCalledTimes(6);
        vi.useRealTimers();
    });
});

describe('watchlist tab state', () => {
    it('clamps the date on create, like a replay tab', async () => {
        const { useTabs } = await fresh();
        const { maxAvailableDate } = await import('../lib/time');
        const t = useTabs();
        await t.init();
        const id = await t.createTab('watchlist');
        const s = t.tabs.value.find((x) => x.id === id)!.state as { date: string };
        expect(s.date).toBe(maxAvailableDate());
    });

    it('gives each new watchlist tab its OWN empty selection array', async () => {
        // defaultsFor() shallow-spreads, so a literal [] in the defaults object
        // would be shared by every tab created in the session.
        const { useTabs } = await fresh();
        const t = useTabs();
        await t.init();
        const a = await t.createTab('watchlist');
        const b = await t.createTab('watchlist');
        const sa = t.tabs.value.find((x) => x.id === a)!.state as { watchlistSelectedIds: string[] };
        const sb = t.tabs.value.find((x) => x.id === b)!.state as { watchlistSelectedIds: string[] };
        expect(sa.watchlistSelectedIds).toEqual([]);
        expect(sb.watchlistSelectedIds).toEqual([]);
        expect(sa.watchlistSelectedIds).not.toBe(sb.watchlistSelectedIds);
    });

    it('clamps a stale persisted date and an unknown tf on hydrate', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        const { maxAvailableDate } = await import('../lib/time');
        // vi.spyOn, NOT vi.mocked: this file does not vi.mock('./useDesktop'), and
        // vi.mocked is only an identity cast — it type-checks and then throws
        // "mockResolvedValue is not a function" at runtime. Matches line 31's pattern.
        vi.spyOn(desktop, 'tabsList').mockResolvedValue([
            { id: 'w1', kind: 'watchlist', position: 0,
              state: JSON.stringify({ symbol: 'NVDA', date: '2099-01-01', tf: 'gone' }) },
        ]);
        const t = useTabs();
        await t.init();
        const s = t.tabs.value[0].state as { date: string; tf: string; symbol: string };
        expect(s.date).toBe(maxAvailableDate());
        expect(s.tf).toBe('1d');
        expect(s.symbol).toBe('NVDA');   // valid persisted fields survive
    });

    it('drops the legacy `name` key from a migrated watchlist tab', async () => {
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        vi.spyOn(desktop, 'tabsList').mockResolvedValue([
            { id: 'w1', kind: 'watchlist', position: 0, state: JSON.stringify({ name: 'Watchlist' }) },
        ]);
        const t = useTabs();
        await t.init();
        expect(t.tabs.value[0].state).not.toHaveProperty('name');
        expect(t.title(t.tabs.value[0])).toBe('☰ SPY');
    });


    it('persists a saved chart viewport, which also has no default', async () => {
        // Same trap as expiryMode: the watchlist allow-list is built from
        // WATCHLIST_DEFAULTS, and chartRange deliberately has no default
        // (undefined = "never zoomed", which is what makes the chart fit content).
        // Derived from the defaults alone it would be stripped on every load and the
        // zoom would never survive a restart.
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        vi.spyOn(desktop, 'tabsList').mockResolvedValue([
            {
                id: 'w1', kind: 'watchlist', position: 0,
                state: JSON.stringify({
                    symbol: 'SPY', tf: '1d',
                    chartRange: { from: 1700000000, to: 1800000000 },
                    name: 'legacy',
                }),
            },
        ]);
        const t = useTabs();
        await t.init();
        expect(t.tabs.value[0].state).toMatchObject({
            chartRange: { from: 1700000000, to: 1800000000 },
        });
        expect(t.tabs.value[0].state).not.toHaveProperty('name');
    });

    it('keeps a chosen expiryMode, which has no default to derive the allow-list from', async () => {
        // The allow-list is built from WATCHLIST_DEFAULTS, and expiryMode is
        // deliberately absent there (undefined = "never chosen", which is what lets
        // a cold chain still resolve intraday to 0DTE). Deriving the list from the
        // defaults alone silently strips it on every load, so the mode is written
        // by the panel and never survives a restart.
        const { useTabs } = await fresh();
        const { desktop } = await import('./useDesktop');
        vi.spyOn(desktop, 'tabsList').mockResolvedValue([
            {
                id: 'w1', kind: 'watchlist', position: 0,
                state: JSON.stringify({ symbol: 'SPY', tf: '1d', expiryMode: '0dte', name: 'legacy' }),
            },
        ]);
        const t = useTabs();
        await t.init();
        expect(t.tabs.value[0].state).toMatchObject({ expiryMode: '0dte' });
        expect(t.tabs.value[0].state).not.toHaveProperty('name');   // allow-list still filters
    });
});
