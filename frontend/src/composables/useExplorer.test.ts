import { describe, it, expect, vi, beforeEach } from 'vitest';
import { effectScope } from 'vue';
import type { Settings } from './useSettings';

const deferred = () => {
    let resolve!: (v: unknown) => void;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
};

const bar = (t: number) => ({ t, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 });

const gates: Array<ReturnType<typeof deferred>> = [];
vi.mock('./useApi', () => ({
    fetchUnderlying: vi.fn(() => {
        const d = deferred();
        gates.push(d);
        return d.promise;
    }),
    fetchExpiry: vi.fn(() => Promise.resolve('2026-08-15')),
    fetchStrikes: vi.fn(() => Promise.resolve([500])),
    fetchOption: vi.fn(() => Promise.resolve({ bars: [], expiry: '2026-08-15' })),
    fetchMarketcycle: vi.fn(() => Promise.resolve({ fast: [], mid: [], slow: [] })),
}));

const settings = (symbol: string): Settings => ({
    symbol, date: '2026-08-07', timeframe: 'minute', ctype: 'call',
    showPrice: true, showVolume: true, showMc: true,
    replay: { enabled: false, speedSec: 2 },
});

describe('useExplorer instance isolation', () => {
    beforeEach(() => { gates.length = 0; });

    it('two concurrent instances both finish loading with their own bars', async () => {
        const { useExplorer } = await import('./useExplorer');
        const scope = effectScope();
        try {
            // MUST await: scope.run() returns the callback's promise, and without
            // awaiting it the test resolves before a single expect() runs — the
            // assertions then surface (if at all) as a detached unhandled
            // rejection, so the gate would pass against the buggy code too.
            await scope.run(async () => {
                const a = useExplorer(() => settings('SPY'), () => true);
                const b = useExplorer(() => settings('QQQ'), () => true);

                // fetchUnderlying is called synchronously before the first await,
                // so gates[0] is A's and gates[1] is B's.
                void a.loadUnderlying();
                void b.loadUnderlying();

                // Resolve out of order: A's request started first but lands second.
                // With module-level counters, B's load bumps the shared counter and
                // A's response is discarded at the seq check — including the
                // `finally` that clears `loading`, stranding a permanent spinner.
                gates[1].resolve([bar(2)]);
                gates[0].resolve([bar(1)]);
                await new Promise((r) => setTimeout(r, 0));

                expect(a.loading.value).toBe(false);
                expect(b.loading.value).toBe(false);
                expect(a.underlyingBars.value).toHaveLength(1);
                expect(b.underlyingBars.value).toHaveLength(1);
                expect(a.underlyingBars.value[0].t).toBe(1);
                expect(b.underlyingBars.value[0].t).toBe(2);
            })!;
        } finally {
            scope.stop();
        }
    });
});
