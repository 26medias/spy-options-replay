import { ref } from 'vue';
import { createGlobalState } from '@vueuse/core';
import { desktop } from './useDesktop';

/**
 * Portfolio holdings, keyed by symbol.
 *
 * A singleton like useWatchlists, and for a stronger reason: a holding is global
 * by definition. The same symbol appears in several groups and in several open
 * tabs, and editing the qty in one place must move it everywhere at once. Panels
 * join this in on read — nothing about a holding is stored on a watchlist.
 */
export const usePositions = createGlobalState(() => {
    const qtys = ref(new Map<string, number>());
    const status = ref<'loading' | 'ready' | 'error'>('loading');

    async function load() {
        try {
            const rows = await desktop.positionsList();
            qtys.value = new Map(rows.map((p) => [p.symbol, p.qty]));
            status.value = 'ready';
        } catch (e) {
            // Keep whatever is already held rather than blanking to zero: an
            // empty map renders as "you own nothing", which is a lie a failed
            // read must not tell.
            console.error('positions load failed', e);
            status.value = 'error';
        }
    }

    /** null = no holding recorded, which renders differently from a zero. */
    function qty(symbol: string): number | null {
        return qtys.value.get(symbol) ?? null;
    }

    // Serialized per symbol, mirroring useWatchlists: two quick edits to the same
    // symbol must land in order, while edits to different symbols stay parallel.
    const writeChains = new Map<string, Promise<unknown>>();

    /**
     * Optimistic. `0` (or null) clears the holding. Returns false for a value the
     * store would reject, so the caller can keep the editor open on the bad input
     * instead of silently discarding the keystrokes.
     */
    function setQty(symbol: string, next: number | null): boolean {
        const sym = symbol.trim().toUpperCase();
        const v = next ?? 0;
        if (!/^[A-Z.]{1,6}$/.test(sym) || !Number.isFinite(v) || v < 0 || v > 1e12) return false;

        const m = new Map(qtys.value);
        if (v === 0) m.delete(sym); else m.set(sym, v);
        qtys.value = m;

        const prev = writeChains.get(sym) ?? Promise.resolve();
        const chain = prev
            .catch(() => {})
            .then(() => desktop.positionsSet(sym, v))
            .catch(async (e) => {
                // Resync from the store rather than restoring a snapshot: a snapshot
                // taken before the write would clobber a concurrent edit to another
                // symbol, exactly as it would in useWatchlists.
                console.error('position write failed; resyncing', e);
                await load();
            });
        writeChains.set(sym, chain);
        return true;
    }

    void load();

    return { qtys, status, qty, setQty, load };
});
