import { ref, computed } from 'vue';
import { createGlobalState } from '@vueuse/core';
import { desktop, type TabKind, type TabRow } from './useDesktop';
import {
    REPLAY_DEFAULTS, WATCHLIST_DEFAULTS,
    type ReplayTabState, type WatchlistTabState,
} from './useSettings';
import { maxAvailableDate } from '../lib/time';
import { isCompareTf } from '../lib/timeframes';

export type TabState = ReplayTabState | WatchlistTabState;
export type Tab = { id: string; kind: TabKind; state: TabState };

const DEBOUNCE_MS = 400;
/** Consecutive failed writes for one tab before we stop retrying it. */
const MAX_WRITE_RETRIES = 5;
const ACTIVE_KEY = 'active_tab_id';

function defaultsFor(kind: TabKind): TabState {
    return kind === 'replay' ? { ...REPLAY_DEFAULTS } : { ...WATCHLIST_DEFAULTS };
}

/**
 * Backfills missing fields and clamps the date. The clamp used to live in
 * App.vue's onMounted; it must run for BOTH creation and restore, or a fresh
 * install before Polygon publishes (~22:00 ET) opens on a date with no data.
 */
/** Keys a watchlist tab is allowed to persist. Anything else — notably the legacy
 *  `name` — is dropped, or the spread below would keep writing it back forever.
 *
 *  `expiryMode` is listed by hand because it deliberately has NO default: undefined
 *  means "the user never chose a mode", which is what lets a cold chain still
 *  resolve intraday to 0DTE. Deriving the allow-list from the defaults alone would
 *  therefore strip it on every load — the field would be written and never survive
 *  a restart. */
const WATCHLIST_KEYS = new Set([...Object.keys(WATCHLIST_DEFAULTS), 'expiryMode', 'chartRange']);

function hydrate(kind: TabKind, raw: string): TabState {
    let parsed: Record<string, unknown> = {};
    try {
        const v = JSON.parse(raw);
        if (v && typeof v === 'object') parsed = v as Record<string, unknown>;
    } catch {
        // Unparseable state hydrates from defaults and KEEPS the tab — dropping
        // it would lose the workspace permanently once the shorter list persists.
    }
    if (kind === 'watchlist') {
        parsed = Object.fromEntries(
            Object.entries(parsed).filter(([k]) => WATCHLIST_KEYS.has(k)),
        );
    }
    const state = { ...defaultsFor(kind), ...parsed } as TabState;

    // Both kinds carry a date now. A tab restored on a Saturday, or before the
    // ~22:00 ET publish, would otherwise open on a date with no data.
    const s = state as ReplayTabState & WatchlistTabState;
    const max = maxAvailableDate();
    if (!s.date || s.date > max) s.date = max;

    // A persisted tf that was later renamed or removed would reach windowFor and 400.
    if (kind === 'watchlist' && !isCompareTf(s.tf)) s.tf = WATCHLIST_DEFAULTS.tf;

    return state;
}

export const useTabs = createGlobalState(() => {
    const tabs = ref<Tab[]>([]);
    const activeId = ref<string | null>(null);
    const status = ref<'loading' | 'ready' | 'error'>('loading');
    const active = computed(() => tabs.value.find((t) => t.id === activeId.value) ?? null);

    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    // Serializes writes per tab so two blobs cannot land out of order, mirroring
    // the writeChains pattern in useWatchlists.ts:90-96.
    const chains = new Map<string, Promise<unknown>>();
    const retries = new Map<string, number>();

    /**
     * Cancels the pending timer only. It must NOT clear the retry counter:
     * schedulePersist() calls this first, so clearing here would reset the
     * budget on every retry and the cap could never be reached.
     */
    function cancelPending(id: string) {
        const t = timers.get(id);
        if (t) { clearTimeout(t); timers.delete(id); }
    }

    /** Drops every trace of a tab — used on close. */
    function forget(id: string) {
        cancelPending(id);
        retries.delete(id);
        chains.delete(id);
    }

    function write(id: string): Promise<unknown> {
        const tab = tabs.value.find((t) => t.id === id);
        if (!tab) return Promise.resolve();
        const prev = chains.get(id) ?? Promise.resolve();
        const next = prev
            .catch(() => {})
            .then(() => desktop.tabsUpdateState(id, JSON.stringify(tab.state)));
        chains.set(id, next);
        return next;
    }

    function schedulePersist(id: string) {
        cancelPending(id);
        timers.set(id, setTimeout(() => {
            timers.delete(id);
            void write(id)
                .then(() => { retries.delete(id); })   // a good write restores the budget
                .catch((e) => {
                    // Capped backoff, not a flat 400ms forever: a permanently broken
                    // DB would otherwise spin at 2.5 writes/sec with console spam.
                    const n = (retries.get(id) ?? 0) + 1;
                    retries.set(id, n);
                    console.error(`tab state write failed (attempt ${n})`, e);
                    if (n <= MAX_WRITE_RETRIES) {
                        // Tracked in `timers` so close and flush can cancel it.
                        timers.set(id, setTimeout(() => schedulePersist(id), DEBOUNCE_MS * 2 ** n));
                    }
                });
        }, DEBOUNCE_MS));
    }

    /** Force every pending write out — called from the close handshake. */
    async function flush() {
        const ids = [...timers.keys()];
        ids.forEach(cancelPending);
        await Promise.all(ids.map((id) => write(id).catch(() => {})));
    }

    async function init() {
        status.value = 'loading';
        let rows: TabRow[];
        try {
            rows = await desktop.tabsList();
        } catch (e) {
            // A failed list is NOT an empty list. Creating a default here would
            // orphan the user's real tabs behind a fresh one and persist it.
            console.error('tabs_list failed', e);
            status.value = 'error';
            return;
        }
        tabs.value = rows.map((r) => ({ id: r.id, kind: r.kind, state: hydrate(r.kind, r.state) }));
        status.value = 'ready';

        // Persist repairs so a corrupt row does not re-warn on every launch.
        for (const r of rows) {
            const repaired = tabs.value.find((t) => t.id === r.id)!;
            if (JSON.stringify(repaired.state) !== r.state) schedulePersist(r.id);
        }

        if (tabs.value.length === 0) {
            await createTab('replay');
            return;
        }
        const saved = await desktop.appStateGet(ACTIVE_KEY).catch(() => null);
        activeId.value = tabs.value.some((t) => t.id === saved) ? saved : tabs.value[0].id;
    }

    async function createTab(kind: TabKind): Promise<string> {
        const id = crypto.randomUUID();
        const state = defaultsFor(kind);
        (state as ReplayTabState & WatchlistTabState).date = maxAvailableDate();
        if (kind === 'watchlist') {
            // A fresh array per tab: the defaults object is shallow-spread, and
            // `null` would mean "all groups" — 181 symbols for this user, which
            // would hit the member cap and misrepresent a third of them as the whole.
            (state as WatchlistTabState).watchlistSelectedIds = [];
        }
        tabs.value = [...tabs.value, { id, kind, state }];
        setActive(id);
        // Structural writes are immediate — they must survive a hard kill.
        await desktop.tabsCreate(id, kind, JSON.stringify(state));
        return id;
    }

    async function closeTab(id: string) {
        forget(id);
        const idx = tabs.value.findIndex((t) => t.id === id);
        if (idx === -1) return;
        const remaining = tabs.value.filter((t) => t.id !== id);
        tabs.value = remaining;
        await desktop.tabsClose(id);

        if (remaining.length === 0) {
            await createTab('replay');
            return;
        }
        if (activeId.value === id) {
            setActive((remaining[idx] ?? remaining[idx - 1]).id);
        }
    }

    function setActive(id: string) {
        activeId.value = id;
        void desktop.appStateSet(ACTIVE_KEY, id).catch((e) => console.error('active write failed', e));
    }

    function patchState(id: string, partial: Partial<ReplayTabState> & Partial<WatchlistTabState>) {
        const tab = tabs.value.find((t) => t.id === id);
        if (!tab) return;
        tab.state = { ...tab.state, ...partial } as TabState;
        schedulePersist(id);
    }

    function title(tab: Tab): string {
        return tab.kind === 'replay'
            ? `▶ ${(tab.state as ReplayTabState).symbol}`
            : `☰ ${(tab.state as WatchlistTabState).symbol}`;
    }

    return { tabs, activeId, active, status, init, createTab, closeTab, setActive, patchState, flush, title };
});
