import { useStorage } from '@vueuse/core';
import { todayISO } from '../lib/time';

export type Timeframe    = 'minute' | 'daily';
export type ContractType = 'call' | 'put';

export interface ReplaySettings {
    /** When true, cursor is live and bars past it are hidden. */
    enabled:  boolean;
    /** Seconds between ticks while playing (default 2.0). */
    speedSec: number;
}

export interface Settings {
    symbol:    string;
    date:      string;
    timeframe: Timeframe;
    ctype:     ContractType;
    /** Show the underlying candlestick pane. */
    showPrice:   boolean;
    /** Show the underlying volume histogram pane. */
    showVolume: boolean;
    /** Show the three MarketCycle line panes (fast/mid/slow). */
    showMc:    boolean;
    /** Replay-mode preferences. `playing` and the cursor are NOT persisted. */
    replay:    ReplaySettings;
}

export const DEFAULTS: Settings = {
    symbol:    'SPY',
    date:      todayISO(),
    timeframe: 'minute',
    ctype:     'call',
    showPrice:   true,
    showVolume: true,
    showMc:    true,
    replay:    { enabled: false, speedSec: 2.0 },
};

export interface ReplayTabState extends Settings {
    /** Was global UI state in `findata.watchlist-ui`; now per tab. */
    watchlistOpen: boolean;
}
export interface WatchlistTabState { name: string }

export const REPLAY_DEFAULTS: ReplayTabState = { ...DEFAULTS, watchlistOpen: false };
export const WATCHLIST_DEFAULTS: WatchlistTabState = { name: 'Watchlist' };

export function useSettings() {
    // useStorage gives us a reactive ref auto-synced to localStorage.
    // mergeDefaults: true backfills missing fields when loading older shapes.
    return useStorage<Settings>('findata.settings', DEFAULTS, localStorage, {
        mergeDefaults: true,
    });
}
