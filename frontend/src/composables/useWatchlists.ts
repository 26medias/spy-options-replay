import { ref, computed, watch } from 'vue';
import { createGlobalState, useDocumentVisibility } from '@vueuse/core';
import { fetchQuotes, type NormalizedQuote, type MarketStatus } from './useApi';
import { desktop, type Watchlist } from './useDesktop';

// Module-level stale-request guard, mirroring the per-instance guards in useExplorer.
// Safe at module level only because createGlobalState makes this store a true
// singleton: one instance, one seq, one poll timer no matter how many panels mount.
let quotesSeq = 0;
const SYMBOL_RE = /^[A-Z.]{1,6}$/;

export const useWatchlists = createGlobalState(() => {
    const watchlists = ref<Watchlist[]>([]);
    const quotes = ref(new Map<string, NormalizedQuote>());
    const market = ref<MarketStatus>({ market: 'closed', earlyHours: false, afterHours: false, serverTime: '' });
    const visible = useDocumentVisibility();

    // ---- UI prefs (app_state, not localStorage) -------------------------------
    // Which groups are *shown* is per-tab (ReplayTabState.watchlistSelectedIds) so
    // two replay tabs can watch different sectors. What stays global is genuinely
    // global: the refresh toggle, and per-group collapse.
    type Ui = {
        autoRefresh: boolean;
        collapsed: Record<string, boolean>;
        /** Whether the qty/value columns are shown. Global: a holding is not per-tab. */
        showPortfolio: boolean;
    };
    const UI_DEFAULTS: Ui = { autoRefresh: true, collapsed: {}, showPortfolio: false };
    const ui = ref<Ui>({ ...UI_DEFAULTS });

    void desktop.appStateGet('watchlist_ui').then((raw) => {
        if (!raw) return;
        try { ui.value = { ...UI_DEFAULTS, ...JSON.parse(raw) }; }
        catch { /* keep defaults */ }
    });
    watch(ui, (v) => void desktop.appStateSet('watchlist_ui', JSON.stringify(v)), { deep: true });

    // ---- store binding --------------------------------------------------------
    async function load() {
        try {
            watchlists.value = await desktop.watchlistsList();
        } catch (e) {
            console.error('watchlist load failed', e);
        }
    }

    /**
     * Resolves a tab's selection against the live lists. `null` = all. Ids that no
     * longer exist are simply not returned, so a deleted list needs no cross-tab
     * pruning pass — every tab's stale id is inert on read.
     */
    function listsFor(selectedIds: string[] | null): Watchlist[] {
        if (selectedIds === null) return watchlists.value;
        const set = new Set(selectedIds);
        return watchlists.value.filter((w) => set.has(w.id));
    }

    function toggleCollapsed(id: string) {
        ui.value = { ...ui.value, collapsed: { ...ui.value.collapsed, [id]: !ui.value.collapsed[id] } };
    }
    function setAutoRefresh(v: boolean) { ui.value = { ...ui.value, autoRefresh: v }; }
    function setShowPortfolio(v: boolean) { ui.value = { ...ui.value, showPortfolio: v }; }

    // ---- mutations (optimistic + per-list serialized writes) ------------------
    const writeChains = new Map<string, Promise<unknown>>();
    function enqueue(id: string, task: () => Promise<unknown>): Promise<unknown> {
        const prev = writeChains.get(id) ?? Promise.resolve();
        const next = prev.catch(() => {}).then(task);
        writeChains.set(id, next);
        return next;
    }
    async function persist(id: string, op: () => Promise<unknown>) {
        try {
            await enqueue(id, op);
        } catch (e) {
            // Do NOT restore a whole-array snapshot — that would clobber concurrent optimistic
            // edits to OTHER lists. Resync authoritative state from the store instead.
            console.error('watchlist write failed; resyncing', e);
            try { watchlists.value = await desktop.watchlistsList(); }
            catch (e2) { console.error('resync failed; keeping optimistic state', e2); }
        }
    }

    async function createList(name: string) {
        const clean = name.trim();
        if (!clean) return;
        let w: Watchlist;
        try { w = await desktop.watchlistsCreate(clean); }
        catch (e) { console.error('create failed', e); return; }
        watchlists.value = [...watchlists.value, w];
        return w.id;   // the creating tab adds it to its own selection
    }
    function renameList(id: string, name: string) {
        const clean = name.trim();
        if (!clean) return;
        watchlists.value = watchlists.value.map((w) => (w.id === id ? { ...w, name: clean } : w));
        void persist(id, () => desktop.watchlistsUpdate(id, clean));
    }
    function removeList(id: string) {
        watchlists.value = watchlists.value.filter((w) => w.id !== id);
        // No cross-tab selection pruning: listsFor() filters against live lists, so
        // a stale id left in some other tab's state is inert.
        if (ui.value.collapsed[id] !== undefined) {
            const c = { ...ui.value.collapsed }; delete c[id];
            ui.value = { ...ui.value, collapsed: c };
        }
        void persist(id, () => desktop.watchlistsDelete(id));
    }
    function setSymbols(id: string, symbols: string[]) {
        watchlists.value = watchlists.value.map((w) => (w.id === id ? { ...w, symbols } : w));
        void persist(id, () => desktop.watchlistsUpdate(id, undefined, symbols));
    }
    function addSymbol(id: string, raw: string) {
        const sym = raw.trim().toUpperCase();
        if (!SYMBOL_RE.test(sym)) return;
        const w = watchlists.value.find((x) => x.id === id);
        if (!w || w.symbols.includes(sym) || w.symbols.length >= 100) return;
        setSymbols(id, [...w.symbols, sym]);
    }
    function removeSymbol(id: string, sym: string) {
        const w = watchlists.value.find((x) => x.id === id);
        if (!w) return;
        setSymbols(id, w.symbols.filter((s) => s !== sym));
    }

    // ---- refresh loop (one predicate, one recursive timer) --------------------
    // The store is a singleton serving N panels with DIFFERENT selections, so each
    // visible panel registers the symbols it needs and we poll the union on one
    // timer. A count alone is not enough any more: it would tell us something is
    // watching but not what.
    let consumerSeq = 0;
    const consumers = ref(new Map<number, () => string[]>());

    function registerConsumer(symbols: () => string[]): () => void {
        const key = ++consumerSeq;
        consumers.value = new Map(consumers.value).set(key, symbols);
        let done = false;
        return () => {
            if (done) return;
            done = true;
            const next = new Map(consumers.value);
            next.delete(key);
            consumers.value = next;
        };
    }

    const symbolUnion = computed<string[]>(() => {
        const s = new Set<string>();
        for (const get of consumers.value.values()) for (const sym of get()) s.add(sym);
        return [...s];
    });

    const shouldPoll = computed(() =>
        consumers.value.size > 0 && ui.value.autoRefresh && visible.value === 'visible');
    /** Epoch ms of the last poll that actually returned quotes; null until then. */
    const lastRefreshAt = ref<number | null>(null);
    let timer: ReturnType<typeof setTimeout> | null = null;
    function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }

    async function refresh() {
        const syms = symbolUnion.value;
        if (syms.length === 0) return; // backend 400s on empty; keep last-good
        const seq = ++quotesSeq;
        try {
            const res = await fetchQuotes(syms);
            if (seq !== quotesSeq) return;
            const m = new Map(quotes.value);
            for (const q of res.quotes) m.set(q.symbol, q);
            quotes.value = m;
            market.value = { market: res.market, earlyHours: res.earlyHours, afterHours: res.afterHours, serverTime: res.serverTime };
            // Stamped on SUCCESS only. "Last refreshed" has to mean "how old are
            // the numbers on screen" — bumping it on a failed poll would show a
            // reassuring "2s ago" over quotes that have been frozen for an hour.
            lastRefreshAt.value = Date.now();
        } catch (e) {
            if (seq !== quotesSeq) return;
            console.error('quotes refresh failed', e); // keep last-good, retry next tick
        }
    }
    function scheduleTick() {
        clearTimer();
        if (!shouldPoll.value) return;
        const ms = market.value.market === 'closed' ? 60000 : 15000;
        timer = setTimeout(async () => { await refresh(); scheduleTick(); }, ms);
    }

    watch(shouldPoll, (on) => {
        if (on) void refresh().then(scheduleTick);
        else clearTimer();
    }, { immediate: true });
    // Re-fetch when the SELECTED symbol set actually changes (keyed on the joined string so a
    // rename or an edit to a non-selected list doesn't trigger a redundant fetch).
    watch(() => symbolUnion.value.join(','), () => { if (shouldPoll.value) void refresh(); });

    void load();

    return {
        watchlists, quotes, market, ui, lastRefreshAt,
        symbolUnion, listsFor,
        createList, renameList, removeList, addSymbol, removeSymbol,
        toggleCollapsed, setAutoRefresh, setShowPortfolio, registerConsumer,
    };
});
