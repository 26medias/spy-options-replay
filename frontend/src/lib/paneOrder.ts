import type { Watchlist } from '../composables/useDesktop';

/**
 * Pane order for Quick View: groups in selection order, symbols in group order,
 * duplicates collapsed to their first occurrence. Stability matters — the user
 * learns where a name sits in the column, so adding a group must not renumber
 * the panes above it.
 */
export function paneOrder(lists: Watchlist[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const l of lists) {
        for (const s of l.symbols) {
            if (seen.has(s)) continue;
            seen.add(s);
            out.push(s);
        }
    }
    return out;
}
