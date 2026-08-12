import { todayISO } from '../lib/time';
import { type CompareTf } from '../lib/timeframes';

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
    /**
     * Which watchlist groups this tab shows. `null` = all, `[]` = none, else an
     * explicit set of ids. Per tab so two replay tabs can watch different sectors;
     * the store still polls the union across visible tabs on one timer.
     */
    watchlistSelectedIds: string[] | null;
}
export interface WatchlistTabState {
    symbol: string;
    date:   string;
    tf:     CompareTf;
    showSymbolPrice: boolean;
    showIndexPrice:  boolean;
    showSymbolMc:    boolean;
    showIndexMc:     boolean;
    /** Mirrors ReplayTabState so WatchlistPanel.vue is reused unmodified. */
    watchlistOpen: boolean;
    watchlistSelectedIds: string[] | null;
}

export const REPLAY_DEFAULTS: ReplayTabState = {
    ...DEFAULTS,
    // Open by default: the column is the fastest way to switch symbol, which is
    // the main thing a replay tab is for.
    watchlistOpen: true,
    watchlistSelectedIds: null,
};
/**
 * MUST STAY FLAT. defaultsFor() shallow-spreads this, so any array or object
 * literal here is shared by every tab created in the session. `null` is safe;
 * createTab() assigns a fresh [] for watchlist tabs.
 */
export const WATCHLIST_DEFAULTS: WatchlistTabState = {
    symbol: 'SPY',
    date:   todayISO(),
    tf:     '1d',
    showSymbolPrice: true,
    showIndexPrice:  true,
    showSymbolMc:    true,
    showIndexMc:     true,
    watchlistOpen: true,
    watchlistSelectedIds: null,
};
