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
    date:      string;
    timeframe: Timeframe;
    ctype:     ContractType;
    /** Show the SPY candlestick pane. */
    showSpy:   boolean;
    /** Show the SPY volume histogram pane. */
    showVolume: boolean;
    /** Show the three MarketCycle line panes (fast/mid/slow). */
    showMc:    boolean;
    /** Show the orderflow bid/ask pane. */
    showOrderflow: boolean;
    /** Replay-mode preferences. `playing` and the cursor are NOT persisted. */
    replay:    ReplaySettings;
}

const DEFAULTS: Settings = {
    date:      todayISO(),
    timeframe: 'minute',
    ctype:     'call',
    showSpy:   true,
    showVolume: true,
    showMc:    true,
    showOrderflow: false,
    replay:    { enabled: false, speedSec: 2.0 },
};

export function useSettings() {
    // useStorage gives us a reactive ref auto-synced to localStorage.
    // mergeDefaults: true backfills missing fields when loading older shapes.
    return useStorage<Settings>('findata.settings', DEFAULTS, localStorage, {
        mergeDefaults: true,
    });
}
