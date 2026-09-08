import { ref, type Ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type TabKind = 'replay' | 'watchlist' | 'quickview';
export type TabRow = { id: string; kind: TabKind; position: number; state: string };
export type Watchlist = { id: string; name: string; symbols: string[] };
/** A portfolio holding. Keyed by symbol and shared by every watchlist showing it. */
export type Position = { symbol: string; qty: number };

/**
 * Tauri injects __TAURI_INTERNALS__ into the webview. Outside it (plain
 * `vite dev` in a browser) we fall back to localStorage so the frontend stays
 * verifiable in Chrome for everything except the Rust boundary itself.
 */
export const isDesktop = typeof (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ !== 'undefined';

// ---- API base -------------------------------------------------------------
// A re-resolvable ref, not a one-shot promise: the sidecar's port is ephemeral
// and changes on every respawn, so a cached base would point at a dead port for
// the rest of the session with no error surfaced.
let base: string | null = null;
let failure: string | null = null;
const waiters: Array<{ resolve: (v: string) => void; reject: (e: Error) => void }> = [];

function settle() {
    while (waiters.length) {
        const w = waiters.shift()!;
        if (base) w.resolve(base);
        else if (failure) w.reject(new Error(failure));
    }
}

export function apiBase(): Promise<string> {
    if (base) return Promise.resolve(base);
    if (failure) return Promise.reject(new Error(failure));
    return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
}

/** Surfaced as a banner by App.vue. Set by both failure events. */
export const sidecarError: Ref<string | null> = ref(null);

if (isDesktop) {
    void listen<{ base: string }>('sidecar-ready', (e) => {
        base = e.payload.base;
        failure = null;
        sidecarError.value = null;
        settle();
    });
    void listen<{ reason: string }>('sidecar-failed', (e) => {
        base = null;
        failure = e.payload.reason;
        sidecarError.value = e.payload.reason;
        // Terminal failure must reject, not hang: a pending promise would leave
        // every tab at loading===true with no error and no recovery.
        settle();
    });
    // A separate event on purpose: the no-key case must not touch `base`/`failure`,
    // because a later sidecar-ready would otherwise clear the banner.
    void listen<{ reason: string }>('sidecar-no-key', (e) => {
        sidecarError.value = e.payload.reason;
    });
    // Seed from state rather than relying on events: start() runs in setup() and
    // can emit before this module's listeners are registered. Tauri does not
    // replay events, so without this an early failure is lost forever.
    void invoke<{ base: string | null; error: string | null }>('sidecar_status').then((s) => {
        if (s.base && !base) { base = s.base; settle(); }
        if (s.error && !s.base) {
            sidecarError.value = s.error;
            if (!base) { failure = s.error; settle(); }
        }
    });
} else {
    base = import.meta.env.VITE_API_BASE ?? 'http://localhost:5172';
}

// ---- store interface ------------------------------------------------------
export interface DesktopStore {
    tabsList(): Promise<TabRow[]>;
    tabsCreate(id: string, kind: TabKind, state: string): Promise<TabRow>;
    tabsUpdateState(id: string, state: string): Promise<void>;
    tabsClose(id: string): Promise<void>;
    appStateGet(key: string): Promise<string | null>;
    appStateSet(key: string, value: string): Promise<void>;
    watchlistsList(): Promise<Watchlist[]>;
    watchlistsCreate(name: string): Promise<Watchlist>;
    watchlistsUpdate(id: string, name?: string, symbols?: string[]): Promise<Watchlist>;
    watchlistsDelete(id: string): Promise<void>;
    positionsList(): Promise<Position[]>;
    /** `qty === 0` clears the holding. Rejects a negative or non-finite qty. */
    positionsSet(symbol: string, qty: number): Promise<void>;
}

// ---- localStorage fallback store -----------------------------------------
const LS_TABS = 'findata.tabs';
const LS_STATE = 'findata.app-state';
// Deliberately NOT 'findata.watchlists' — that key belonged to the retired
// local-mode store, and reusing it would surface a stale blob in the dev loop.
const LS_WL = 'findata.browser-watchlists';
const LS_POS = 'findata.browser-positions';

function lsGet<T>(key: string, fallback: T): T {
    try { return JSON.parse(localStorage.getItem(key) ?? '') as T; }
    catch { return fallback; }
}
const lsSet = (key: string, v: unknown) => localStorage.setItem(key, JSON.stringify(v));

const browserStore: DesktopStore = {
    tabsList: async (): Promise<TabRow[]> =>
        lsGet<TabRow[]>(LS_TABS, []).slice().sort((a, b) => a.position - b.position),
    tabsCreate: async (id: string, kind: TabKind, state: string): Promise<TabRow> => {
        const rows = lsGet<TabRow[]>(LS_TABS, []);
        const position = rows.reduce((m, r) => Math.max(m, r.position), -1) + 1;
        const row = { id, kind, position, state };
        lsSet(LS_TABS, [...rows, row]);
        return row;
    },
    tabsUpdateState: async (id: string, state: string): Promise<void> => {
        const rows = lsGet<TabRow[]>(LS_TABS, []);
        if (!rows.some((r) => r.id === id)) return;   // never resurrect
        lsSet(LS_TABS, rows.map((r) => (r.id === id ? { ...r, state } : r)));
    },
    tabsClose: async (id: string): Promise<void> =>
        lsSet(LS_TABS, lsGet<TabRow[]>(LS_TABS, []).filter((r) => r.id !== id)),
    appStateGet: async (key: string): Promise<string | null> =>
        lsGet<Record<string, string>>(LS_STATE, {})[key] ?? null,
    appStateSet: async (key: string, value: string): Promise<void> =>
        lsSet(LS_STATE, { ...lsGet<Record<string, string>>(LS_STATE, {}), [key]: value }),
    watchlistsList: async (): Promise<Watchlist[]> => lsGet<Watchlist[]>(LS_WL, []),
    watchlistsCreate: async (name: string): Promise<Watchlist> => {
        const w = { id: crypto.randomUUID(), name: name.trim(), symbols: [] };
        lsSet(LS_WL, [...lsGet<Watchlist[]>(LS_WL, []), w]);
        return w;
    },
    watchlistsUpdate: async (id: string, name?: string, symbols?: string[]): Promise<Watchlist> => {
        const rows = lsGet<Watchlist[]>(LS_WL, []).map((w) =>
            w.id === id ? { ...w, ...(name !== undefined ? { name } : {}), ...(symbols !== undefined ? { symbols } : {}) } : w,
        );
        lsSet(LS_WL, rows);
        return rows.find((w) => w.id === id)!;
    },
    watchlistsDelete: async (id: string): Promise<void> =>
        lsSet(LS_WL, lsGet<Watchlist[]>(LS_WL, []).filter((w) => w.id !== id)),
    positionsList: async (): Promise<Position[]> => lsGet<Position[]>(LS_POS, []),
    positionsSet: async (symbol: string, qty: number): Promise<void> => {
        // Mirrors positions::set in Rust, rejection included — the browser store is
        // the dev loop's only backend, so a rule enforced on one side only would
        // make `./local.sh --browser` disagree with the app it stands in for.
        const sym = symbol.trim().toUpperCase();
        if (!/^[A-Z.]{1,6}$/.test(sym)) throw new Error('invalid symbol');
        if (!Number.isFinite(qty) || qty < 0 || qty > 1e12) throw new Error('invalid qty');
        const rows = lsGet<Position[]>(LS_POS, []).filter((p) => p.symbol !== sym);
        lsSet(LS_POS, qty === 0 ? rows : [...rows, { symbol: sym, qty }].sort(
            (a, b) => a.symbol.localeCompare(b.symbol)));
    },
};

const tauriStore: DesktopStore = {
    tabsList: () => invoke<TabRow[]>('tabs_list'),
    tabsCreate: (id: string, kind: TabKind, state: string) =>
        invoke<TabRow>('tabs_create', { id, kind, state }),
    tabsUpdateState: (id: string, state: string) =>
        invoke<void>('tabs_update_state', { id, state }),
    tabsClose: (id: string) => invoke<void>('tabs_close', { id }),
    appStateGet: (key: string) => invoke<string | null>('app_state_get', { key }),
    appStateSet: (key: string, value: string) => invoke<void>('app_state_set', { key, value }),
    watchlistsList: () => invoke<Watchlist[]>('watchlists_list'),
    watchlistsCreate: (name: string) => invoke<Watchlist>('watchlists_create', { name }),
    watchlistsUpdate: (id: string, name?: string, symbols?: string[]) =>
        invoke<Watchlist>('watchlists_update', { id, name: name ?? null, symbols: symbols ?? null }),
    watchlistsDelete: (id: string) => invoke<void>('watchlists_delete', { id }),
    positionsList: () => invoke<Position[]>('positions_list'),
    positionsSet: (symbol: string, qty: number) => invoke<void>('positions_set', { symbol, qty }),
};

export const desktop: DesktopStore = isDesktop ? tauriStore : browserStore;
