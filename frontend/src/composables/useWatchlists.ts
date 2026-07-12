import { ref, computed, watch, onScopeDispose, type Ref } from 'vue';
import { useStorage, useDocumentVisibility } from '@vueuse/core';
import {
	fetchQuotes, fetchWatchlists, createWatchlist, updateWatchlist, deleteWatchlist,
	type NormalizedQuote, type MarketStatus, type Watchlist,
} from './useApi';

// Module-level stale-request guard, mirroring strikesSeq/optionSeq in useExplorer.
let quotesSeq = 0;
const SYMBOL_RE = /^[A-Z.]{1,6}$/;

type Ui = {
	columnOpen: boolean;
	selectedIds: string[] | null; // null = all, [] = none, else explicit
	autoRefresh: boolean;
	collapsed: Record<string, boolean>;
};
const UI_DEFAULTS: Ui = { columnOpen: false, selectedIds: null, autoRefresh: true, collapsed: {} };

export type StoreMode = 'loading' | 'remote' | 'local' | 'error';

export function useWatchlists() {
	const watchlists = ref<Watchlist[]>([]);
	const quotes = ref(new Map<string, NormalizedQuote>());
	const market = ref<MarketStatus>({ market: 'closed', earlyHours: false, afterHours: false, serverTime: '' });
	const storeMode = ref<StoreMode>('loading');
	const storeReady = computed(() => storeMode.value === 'remote' || storeMode.value === 'local');
	const ui = useStorage<Ui>('findata.watchlist-ui', UI_DEFAULTS, localStorage, { mergeDefaults: true });
	const visible = useDocumentVisibility();

	// ---- store binding (three outcomes) --------------------------------------
	let localState: Ref<Watchlist[]> | null = null;

	// Top-level (in effect scope): mirror `watchlists` to localStorage in local mode.
	watch(watchlists, (v) => {
		if (storeMode.value === 'local' && localState) localState.value = v;
	}, { deep: false });

	async function retryProbe() {
		storeMode.value = 'loading';
		try {
			const res = await fetchWatchlists();
			if (res.persistent) {
				watchlists.value = res.watchlists;
				storeMode.value = 'remote';
			} else {
				localState = useStorage<Watchlist[]>('findata.watchlists', []);
				watchlists.value = localState.value;
				storeMode.value = 'local';
			}
			pruneSelection();
		} catch (e) {
			console.error('watchlist store probe failed', e);
			storeMode.value = 'error';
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
	function setColumnOpen(v: boolean) { ui.value = { ...ui.value, columnOpen: v }; }
	function setAutoRefresh(v: boolean) { ui.value = { ...ui.value, autoRefresh: v }; }

	// ---- mutations (optimistic + per-list serialized writes for remote) -------
	const writeChains = new Map<string, Promise<unknown>>();
	function enqueue(id: string, task: () => Promise<unknown>): Promise<unknown> {
		const prev = writeChains.get(id) ?? Promise.resolve();
		const next = prev.catch(() => {}).then(task);
		writeChains.set(id, next);
		return next;
	}
	async function persist(id: string, op: () => Promise<unknown>) {
		if (storeMode.value !== 'remote') return; // local: the watch() mirror already persisted
		try {
			await enqueue(id, op);
		} catch (e) {
			// Do NOT restore a whole-array snapshot — that would clobber concurrent optimistic
			// edits to OTHER lists. Resync authoritative state from the server instead.
			console.error('watchlist write failed; resyncing from server', e);
			try { watchlists.value = (await fetchWatchlists()).watchlists; }
			catch (e2) { console.error('resync failed; keeping optimistic state', e2); }
		}
	}

	async function createList(name: string) {
		const clean = name.trim();
		if (!clean) return;
		let w: Watchlist;
		if (storeMode.value === 'remote') {
			try { w = await createWatchlist(clean); }
			catch (e) { console.error('create failed', e); return; }
		} else {
			w = { id: crypto.randomUUID(), name: clean, symbols: [] };
		}
		watchlists.value = [...watchlists.value, w];
		if (ui.value.selectedIds !== null) {
			ui.value = { ...ui.value, selectedIds: [...ui.value.selectedIds, w.id] };
		}
	}
	function renameList(id: string, name: string) {
		const clean = name.trim();
		if (!clean) return;
		watchlists.value = watchlists.value.map((w) => (w.id === id ? { ...w, name: clean } : w));
		void persist(id, () => updateWatchlist(id, { name: clean }));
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
		void persist(id, () => deleteWatchlist(id));
	}
	function setSymbols(id: string, symbols: string[]) {
		watchlists.value = watchlists.value.map((w) => (w.id === id ? { ...w, symbols } : w));
		void persist(id, () => updateWatchlist(id, { symbols }));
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
	const shouldPoll = computed(() => ui.value.columnOpen && ui.value.autoRefresh && visible.value === 'visible');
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
	onScopeDispose(clearTimer);

	void retryProbe();

	return {
		watchlists, quotes, market, storeMode, storeReady, ui,
		selectedLists, symbolUnion,
		createList, renameList, removeList, addSymbol, removeSymbol,
		toggleSelected, toggleCollapsed, setColumnOpen, setAutoRefresh, retryProbe,
	};
}
