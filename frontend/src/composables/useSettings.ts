import { todayISO } from '../lib/time';
import { LIVE_MS_DEFAULT } from '../lib/liveIntervals';
import { type CompareTf } from '../lib/timeframes';
import { type ExpiryMode } from '../lib/optionExpiry';
import { type Aggregate } from './useApi';

export type { Aggregate };

/**
 * A saved chart viewport, in UTC seconds. Optional everywhere: `undefined` means
 * "never panned/zoomed", which is what tells the chart to fit content instead of
 * restoring. Kept flat (two numbers) so it survives the JSON round-trip through
 * `tabs.state` unchanged.
 */
export interface ChartRange { from: number; to: number }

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
    /**
     * Optional so useExplorer.test.ts's Settings literal still typechecks — and
     * so mergeDefaults tolerates a tab persisted before this field existed.
     */
    expiryMode?: ExpiryMode;
    /** Saved zoom/pan. Undefined until the user moves the chart. */
    chartRange?: ChartRange;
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
    /**
     * User-chosen tab name. Undefined or empty means "derive it from the state".
     * Deliberately has NO default: like `expiryMode` and `chartRange` it must be
     * hand-listed in useTabs' key allow-lists, or it is stripped on every load
     * and the rename never survives a restart.
     */
    title?: string;
    /**
     * Live refresh: follow the current session and refetch on a timer.
     * Defaulted primitives, NOT optional — a defaulted key lands in
     * `Object.keys(...)` and so passes useTabs' allow-lists automatically, the
     * thing `expiryMode`, `chartRange` and `title` each had to be hand-listed
     * for. `liveMs` is per tab on purpose: a 33-member watchlist index and a
     * single Quick View pane do not deserve the same cadence.
     */
    live:   boolean;
    liveMs: number;
}
export interface WatchlistTabState {
    symbol: string;
    date:   string;
    tf:     CompareTf;
    showSymbolPrice: boolean;
    showIndexPrice:  boolean;
    showSymbolMc:    boolean;
    showIndexMc:     boolean;
    /** Show the option candlestick pane. */
    showOption:      boolean;
    /**
     * What the aggregate pane plots. `index` is the equal-weight chain-linked
     * basket of every selected symbol; `portfolio` is the dollar value of the
     * ones you actually hold. Defaulted rather than optional on purpose — an
     * optional key must be hand-added to useTabs' WATCHLIST_KEYS or it is
     * stripped on every load, which has bitten twice.
     */
    aggregate: Aggregate;
    /** Contract type for the tab's option selection. */
    ctype:  ContractType;
    /** Optional so a tab persisted before this field existed still merges. */
    expiryMode?: ExpiryMode;
    /** Saved zoom/pan. Undefined until the user moves the chart. */
    chartRange?: ChartRange;
    /** Mirrors ReplayTabState so WatchlistPanel.vue is reused unmodified. */
    watchlistOpen: boolean;
    watchlistSelectedIds: string[] | null;
    /**
     * User-chosen tab name. Undefined or empty means "derive it from the state".
     * Deliberately has NO default: like `expiryMode` and `chartRange` it must be
     * hand-listed in useTabs' key allow-lists, or it is stripped on every load
     * and the rename never survives a restart.
     */
    title?: string;
    /**
     * Live refresh: follow the current session and refetch on a timer.
     * Defaulted primitives, NOT optional — a defaulted key lands in
     * `Object.keys(...)` and so passes useTabs' allow-lists automatically, the
     * thing `expiryMode`, `chartRange` and `title` each had to be hand-listed
     * for. `liveMs` is per tab on purpose: a 33-member watchlist index and a
     * single Quick View pane do not deserve the same cadence.
     */
    live:   boolean;
    liveMs: number;
}

export const REPLAY_DEFAULTS: ReplayTabState = {
    ...DEFAULTS,
    // Open by default: the column is the fastest way to switch symbol, which is
    // the main thing a replay tab is for.
    watchlistOpen: true,
    watchlistSelectedIds: null,
    live:   false,
    liveMs: LIVE_MS_DEFAULT,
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
    // On by default: the pane only mounts once a contract is chosen (see
    // CompareChart.layout), so an unused tab looks exactly as it did before,
    // and picking a strike plots it without hunting for a toggle -- matching
    // the replay tab, which has no toggle at all.
    showOption:      true,
    aggregate: 'index',
    ctype:  'call',
    watchlistOpen: true,
    watchlistSelectedIds: null,
    live:   false,
    liveMs: LIVE_MS_DEFAULT,
};

export interface QuickViewTabState {
    date: string;
    tf:   CompareTf;
    mode: 'price' | 'mc';
    watchlistOpen: boolean;
    watchlistSelectedIds: string[] | null;
    chartRange?: ChartRange;
    /** Clicked marker in SECONDS — matching ChartRange and MouseEventParams.time. */
    markerTs?: number | null;
    /**
     * User-chosen tab name. Undefined or empty means "derive it from the state".
     * Deliberately has NO default: like `expiryMode` and `chartRange` it must be
     * hand-listed in useTabs' key allow-lists, or it is stripped on every load
     * and the rename never survives a restart.
     */
    title?: string;
    /**
     * Live refresh: follow the current session and refetch on a timer.
     * Defaulted primitives, NOT optional — a defaulted key lands in
     * `Object.keys(...)` and so passes useTabs' allow-lists automatically, the
     * thing `expiryMode`, `chartRange` and `title` each had to be hand-listed
     * for. `liveMs` is per tab on purpose: a 33-member watchlist index and a
     * single Quick View pane do not deserve the same cadence.
     */
    live:   boolean;
    liveMs: number;
}

/**
 * MUST STAY FLAT, like WATCHLIST_DEFAULTS: defaultsFor() shallow-spreads this,
 * so an array literal here would be shared by every tab in the session. `null`
 * is safe; createTab() assigns a fresh [] and hydrate() normalises null to [].
 */
export const QUICKVIEW_DEFAULTS: QuickViewTabState = {
    date: todayISO(),
    // '15m', not the watchlist tab's '1d': this tab answers "what is the market
    // doing now" across many names.
    tf:   '15m',
    mode: 'price',
    watchlistOpen: true,
    watchlistSelectedIds: null,
    markerTs: null,
    live:   false,
    liveMs: LIVE_MS_DEFAULT,
};
