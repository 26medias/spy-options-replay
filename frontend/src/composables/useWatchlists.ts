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
    type Ui = {
        selectedIds: string[] | null; // null = all, [] = none, else explicit
        autoRefresh: boolean;
        collapsed: Record<string, boolean>;
    };
    const UI_DEFAULTS: Ui = { selectedIds: null, autoRefresh: true, collapsed: {} };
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
            pruneSelection();
        } catch (e) {
            console.error('watchlist load failed', e);
        }
    }

    // ---- selection ------------------------------------------------------------
    function pruneSelection() {
        if (ui.value.selectedIds === null) return;
        const live = new Set(watchlists.value.map((w) => w.id));
        // Keep an explicit set explicit — an empty [] ("show none") must survive reload,
        // so do NOT collapse it back to null here.
        ui.value = { ...ui.value, selectedIds: ui.value.selectedIds.filter((id) => live.has(id)) };
    }
    const selectedLists = computed<Watchlist[]>(() => {
        const sel = ui.value.selectedIds;
        if (sel === null) return watchlists.value;
        const set = new Set(sel);
        return watchlists.value.filter((w) => set.has(w.id));
    });
    const symbolUnion = computed<string[]>(() => {
        const s = new Set<string>();
        for (const w of selectedLists.value) for (const sym of w.symbols) s.add(sym);
        return [...s];
    });
    function toggleSelected(id: string) {
        const cur = ui.value.selectedIds ?? watchlists.value.map((w) => w.id);
        const set = new Set(cur);
        set.has(id) ? set.delete(id) : set.add(id);
        ui.value = { ...ui.value, selectedIds: [...set] };
    }
    function toggleCollapsed(id: string) {
        ui.value = { ...ui.value, collapsed: { ...ui.value.collapsed, [id]: !ui.value.collapsed[id] } };
    }
    function setAutoRefresh(v: boolean) { ui.value = { ...ui.value, autoRefresh: v }; }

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
        if (ui.value.selectedIds !== null) {
            ui.value = { ...ui.value, selectedIds: [...ui.value.selectedIds, w.id] };
        }
    }
    function renameList(id: string, name: string) {
        const clean = name.trim();
        if (!clean) return;
        watchlists.value = watchlists.value.map((w) => (w.id === id ? { ...w, name: clean } : w));
        void persist(id, () => desktop.watchlistsUpdate(id, clean));
    }
    function removeList(id: string) {
        watchlists.value = watchlists.value.filter((w) => w.id !== id);
        if (ui.value.selectedIds !== null) {
            // Preserve explicit-empty ("show none"); pruning to [] is not a collapse to null.
            ui.value = { ...ui.value, selectedIds: ui.value.selectedIds.filter((x) => x !== id) };
        }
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
    // The store is a singleton serving N panels, so "is anything showing me?"
    // is a count, not a boolean.
    const visibleCount = ref(0);
    function registerVisible(): () => void {
        visibleCount.value++;
        let done = false;
        return () => { if (!done) { done = true; visibleCount.value--; } };
    }

    const shouldPoll = computed(() =>
        visibleCount.value > 0 && ui.value.autoRefresh && visible.value === 'visible');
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
        watchlists, quotes, market, ui,
        selectedLists, symbolUnion,
        createList, renameList, removeList, addSymbol, removeSymbol,
        toggleSelected, toggleCollapsed, setAutoRefresh, registerVisible,
    };
});
