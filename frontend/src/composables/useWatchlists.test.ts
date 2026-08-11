import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref } from 'vue';
import { fetchQuotes } from './useApi';

const LISTS = [
    { id: 'chips', name: 'AI Chips', symbols: ['NVDA', 'AMD'] },
    { id: 'power', name: 'Power', symbols: ['CEG', 'VST'] },
    { id: 'reits', name: 'REITs', symbols: ['EQIX', 'NVDA'] },   // NVDA overlaps `chips`
];

// Declare the spies inside the (hoisted) factories, then drive them through
// vi.mocked(). Referencing an outer vi.fn from a factory misbehaves here.
vi.mock('./useApi', () => ({ fetchQuotes: vi.fn() }));
vi.mock('./useDesktop', () => ({
    desktop: {
        watchlistsList: vi.fn(),
        watchlistsCreate: vi.fn(),
        watchlistsUpdate: vi.fn(),
        watchlistsDelete: vi.fn(),
        appStateGet: vi.fn(),
        appStateSet: vi.fn(),
    },
}));

const quotes = vi.mocked(fetchQuotes);

beforeEach(async () => {
    const { desktop } = await import('./useDesktop');
    vi.mocked(desktop.watchlistsList).mockResolvedValue(LISTS);
    vi.mocked(desktop.appStateGet).mockResolvedValue(null);
    vi.mocked(desktop.appStateSet).mockResolvedValue(undefined);
    quotes.mockReset();
    quotes.mockImplementation(async (symbols: string[]) => ({
        quotes: symbols.map((symbol) => ({
            symbol, price: 1, open: 1, prevClose: 1, dayClose: 1, updated: 0,
        })),
        market: 'open' as const, earlyHours: false, afterHours: false, serverTime: '',
    }));
});

// createGlobalState memoises, so each test needs a fresh module registry.
async function freshStore() {
    vi.resetModules();
    const { useWatchlists } = await import('./useWatchlists');
    const wl = useWatchlists();
    await vi.waitFor(() => expect(wl.watchlists.value).toHaveLength(3));
    return wl;
}

const polled = () => [...new Set(quotes.mock.calls.flatMap((c) => c[0]))].sort();

describe('useWatchlists per-tab selection', () => {
    it('listsFor resolves null as all, [] as none, and ignores dead ids', async () => {
        const wl = await freshStore();
        expect(wl.listsFor(null).map((w) => w.id)).toEqual(['chips', 'power', 'reits']);
        expect(wl.listsFor([])).toEqual([]);
        expect(wl.listsFor(['power']).map((w) => w.id)).toEqual(['power']);
        // A list deleted in another tab leaves a stale id behind; it must be inert,
        // not a crash and not an empty render.
        expect(wl.listsFor(['power', 'gone']).map((w) => w.id)).toEqual(['power']);
    });

    it('polls the UNION of what visible tabs have selected', async () => {
        const wl = await freshStore();
        // Tab A watches chips, tab B watches power. Neither may lose quotes —
        // this is the whole point of moving selection per-tab.
        wl.registerConsumer(() => ['NVDA', 'AMD']);
        wl.registerConsumer(() => ['CEG', 'VST']);
        await vi.waitFor(() => expect(quotes).toHaveBeenCalled());
        expect([...wl.symbolUnion.value].sort()).toEqual(['AMD', 'CEG', 'NVDA', 'VST']);
        expect(polled()).toEqual(['AMD', 'CEG', 'NVDA', 'VST']);
    });

    it('deduplicates a symbol two tabs both watch', async () => {
        const wl = await freshStore();
        wl.registerConsumer(() => ['NVDA', 'AMD']);
        wl.registerConsumer(() => ['EQIX', 'NVDA']);
        await vi.waitFor(() => expect(quotes).toHaveBeenCalled());
        expect(wl.symbolUnion.value.filter((s) => s === 'NVDA')).toHaveLength(1);
    });

    it('drops a tab’s symbols from the poll set once it unregisters', async () => {
        const wl = await freshStore();
        wl.registerConsumer(() => ['NVDA']);
        const off = wl.registerConsumer(() => ['CEG']);
        await vi.waitFor(() => expect([...wl.symbolUnion.value].sort()).toEqual(['CEG', 'NVDA']));

        off();
        expect(wl.symbolUnion.value).toEqual(['NVDA']);
        off();   // idempotent — a double unregister must not corrupt the set
        expect(wl.symbolUnion.value).toEqual(['NVDA']);
    });

    it('follows a tab’s selection changing, with no re-registration', async () => {
        const wl = await freshStore();
        // A ref, not a plain variable: symbolUnion is a computed that calls each
        // registered getter, so it only invalidates when the getter reads
        // REACTIVE state. In the app that state is WatchlistPanel's
        // `props.selectedIds`, which is reactive — a getter closing over a plain
        // `let` would silently never update the poll set.
        const selection = ref(['NVDA']);
        wl.registerConsumer(() => selection.value);
        await vi.waitFor(() => expect(wl.symbolUnion.value).toEqual(['NVDA']));

        selection.value = ['CEG', 'VST'];
        await vi.waitFor(() => expect([...wl.symbolUnion.value].sort()).toEqual(['CEG', 'VST']));
    });
});
