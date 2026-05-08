# Replay mode & chart-visibility toggles — design

**Status:** approved (brainstorm)
**Date:** 2026-05-07
**Scope:** frontend only (no backend changes)

## Goal

Add three frontend-only features to the SPY options replay tool:

1. **Show/hide SPY pane** — a single toggle that adds or removes the candlestick pane.
2. **Show/hide MarketCycle panes** — one toggle that controls the *group* of three MC line panes (fast / mid / slow).
3. **Replay mode** — a play/pause-driven simulation that reveals minute candles one at a time starting at 9:30 ET, so the user can fake-trade an intraday session without look-ahead bias.

Replay is **minute-only**. In Daily timeframe the Replay button is rendered disabled with a tooltip ("Replay is minute-only").

## Non-goals

- No backend changes. The Massive API still returns the full session; clipping happens client-side.
- No replay for daily timeframe.
- No new tests beyond the two listed below.
- No frontend test scaffolding overhaul.
- No changes to entry math, OCC ticker construction, or P&L semantics beyond clipping max-gain/max-loss to the revealed window.

## User-visible behavior

### Toggles

- "SPY" and "MC" appear as small button-toggles in the top bar, styled like the existing Minute/Daily toggles. Off = pane(s) removed; On = pane(s) shown.
- Both default to On for new users. State is persisted via `useSettings` (localStorage).
- Toggling SPY off hides the candle pane along with the entry vertical line and the amber entry price line (those are SPY-pane artifacts). Re-enabling SPY restores them. The entry pin itself (in `useExplorer`) is preserved.
- Toggling MC off hides all three MC line panes. The MC fetch still runs in the background — no point gating it on a UI flag.

### Replay mode

- A "Replay" button toggles replay on/off. Disabled in Daily timeframe.
- Enabling replay (with data already loaded) **rewinds**: the cursor is clamped to the bar immediately before 9:30 ET, playback is paused, the existing entry pin is preserved.
- Disabling replay reveals all bars; the entry pin is preserved.
- When enabled, three additional controls appear inline in the top bar:
    - `▶ / ⏸` button (toggles `playing`).
    - Speed slider, range 0.2 – 5.0 s/bar, step 0.1, default 2.0. Label shows the current value, e.g. "2.0s/bar".
    - `↺` restart button. Always rendered while replay is on; **only enabled once playback has reached the last bar**. Pressing it rewinds to the bar before 9:30 ET, paused.
- Pressing **Spacebar** anywhere on the page toggles play/pause **iff** replay is enabled and the active element is not an `<input>` or `<textarea>` (so the date picker keeps its native space behavior).
- Reaching the last bar auto-pauses; cursor stays at the last timestamp; the `↺` button enables. Replay does not loop.
- Pre-market bars (4:00–9:29 ET) are visible from the moment replay is enabled — they're "before market open." Only bars at or after 9:30 ET are clipped/revealed by the cursor.
- The user can click any **revealed** SPY candle during replay to set or move the entry pin. The option contract loads (or reloads) and is itself clipped to the cursor in `visibleOptBars`.

### Persistence

- `useSettings` persists `showSpy`, `showMc`, `replay.enabled`, and `replay.speedSec`.
- `replay.playing` and the cursor are session-only (in `useExplorer`).
- `mergeDefaults: true` is already on, so existing localStorage records get the new keys filled in transparently.

## Architecture

### `useSettings.ts`

Grows to:

```ts
{
    date:      string,         // existing
    timeframe: 'minute' | 'daily',  // existing
    ctype:     'call' | 'put', // existing
    showSpy:   boolean,        // NEW, default true
    showMc:    boolean,        // NEW, default true
    replay:    {               // NEW
        enabled:  boolean,     // default false
        speedSec: number,      // default 2.0
    },
}
```

### `useExplorer.ts`

New session-only state:

```ts
const playing  = ref(false);
const cursorTs = ref<number | null>(null); // unix ms; null when replay disabled
```

Three new computeds replace the raw refs as ChartStack inputs:

```ts
const visibleSpyBars = computed(() =>
    settings().replay.enabled && cursorTs.value !== null
        ? spyBars.value.filter(b => b.t <= cursorTs.value!)
        : spyBars.value);

const visibleOptBars = computed(() =>
    settings().replay.enabled && cursorTs.value !== null
        ? optBars.value.filter(b => b.t <= cursorTs.value!)
        : optBars.value);

const visibleMc = computed(() => {
    if (!settings().replay.enabled || cursorTs.value === null) return mc.value;
    if (!mc.value) return null;
    const cutoff = cursorTs.value;
    return {
        fast: mc.value.fast.filter(p => p.t <= cutoff),
        mid:  mc.value.mid .filter(p => p.t <= cutoff),
        slow: mc.value.slow.filter(p => p.t <= cutoff),
    };
});
```

The existing MC step-projection in `ChartStack.projectStepwise` walks `props.spyBars`, so as long as the bar array is already clipped, step semantics work unchanged with no carry-in concerns.

**Replay engine** — a single `setTimeout`-driven loop owned by `useExplorer`:

```ts
function tick() {
    if (!playing.value || !settings().replay.enabled) return;
    const next = nextBarAfter(cursorTs.value, spyBars.value);
    if (next === null) {
        // reached end
        playing.value = false;
        return;
    }
    cursorTs.value = next;
    scheduleNextTick();
}
function scheduleNextTick() {
    timer = setTimeout(tick, settings().replay.speedSec * 1000);
}
```

- `nextBarAfter(ts, bars)` returns the timestamp of the first bar with `t > ts`, or `null` if none.
- Speed change while playing is best-effort: the in-flight timer keeps its old delay; subsequent ticks use the new speed. Acceptable.
- Watcher on `playing`: starts/cancels the timer.
- Watcher on `replay.enabled`: when flipping on, sets `cursorTs` to the bar just before 9:30 ET (using `etTimestamp(day, 9, 30) * 1000 - 1` so the first tick reveals 9:30); when flipping off, clears `cursorTs` and stops the timer.
- Watcher on `spyBars` (e.g. after `loadSpy`): if `replay.enabled`, re-clamp `cursorTs` to pre-9:30.

**Restart action** — sets `cursorTs` to the pre-9:30 sentinel and `playing = false`. Available as a method on the explorer; UI binds it to the `↺` button.

### `ChartStack.vue`

- Switch its three data props to `visibleSpyBars`, `visibleOptBars`, `visibleMc`.
- Add `showSpy: boolean` and `showMc: boolean` props. New watchers add/remove the relevant series:
    - SPY: add/remove the candlestick series and its associated price lines (entry, strike) and markers.
    - MC: add/remove `mcFastSeries`, `mcMidSeries`, `mcSlowSeries`.
- The chart instance stays alive across visibility toggles (no pan/zoom reset). Full rebuild remains the response to a `timeframe` change.
- The vertical-line overlays (9:30 OPEN, 16:00 CLOSE, ENTRY) are HTML siblings of the chart and anchored to fixed timestamps via `timeScale().timeToCoordinate(...)`. They keep working unchanged when SPY is hidden — but they look strange floating over no candles, so they're conditionally rendered only when `showSpy` is true.

### `StatsPanel.vue`

- Switch the max-gain / max-loss computation source from `optBars` to `visibleOptBars` so a paused replay doesn't reveal future highs.
- `entryOptPrice` and the live unrealized P&L row continue to come from full data (the entry price is "revealed" by definition once the entry has been set during replay).

### `TopBar.vue`

- Add three controls between the existing toggles group and the Load button:
    1. View toggles: "SPY" and "MC" button-toggles (lit when on).
    2. Replay button: "Replay" toggle (lit when on). Disabled in Daily timeframe with `title="Replay is minute-only"`.
    3. Replay controls — rendered only when `replay.enabled`:
        - `▶ / ⏸` button.
        - Horizontal `<input type="range" min="0.2" max="5" step="0.1">` with label.
        - `↺` button (disabled unless cursor is at the last bar).

### Keyboard binding

- A global `keydown` listener mounted at the App root.
- Toggles `playing` when:
    - `event.key === ' '` (Space)
    - AND `replay.enabled === true`
    - AND `document.activeElement` is not an `<input>`, `<textarea>`, or `[contenteditable]`.
- When triggered, the listener calls `event.preventDefault()` to suppress page scroll.

## Edge cases

- **Empty `spyBars` while replay enabled:** Play button disabled.
- **Replay enabled, no trading day inferable** (no bars yet): cursor stays `null`; first `loadSpy` triggers the watcher that re-clamps.
- **Toggle SPY off with entry pin set:** entry artifacts disappear with the pane; `useExplorer.entry` is unchanged. Re-enabling SPY restores everything.
- **Speed slider moved while playing:** in-flight tick keeps old delay; next tick uses new speed.
- **Replay enabled then user changes timeframe to Daily:** the Replay button becomes disabled. We auto-disable replay on timeframe change to avoid ghost state (clearing `replay.enabled`, `playing`, and `cursorTs`).
- **Reaching end of bars while paused:** clicking Play is a no-op (no next bar); the `↺` button is the only forward action.

## Tests

Frontend has no test scaffolding today. We add the minimum needed to lock in the cursor logic, deferring full Vue/DOM testing.

- **Cursor advancement** — pure function `nextBarAfter(ts, bars)` and a small reducer-style harness over the replay engine: given a sequence of fake `setTimeout` ticks, assert `cursorTs` lands on the right bar and that reaching the end transitions `playing` to `false`.
- **Visible-data clipping** — pure tests of `visibleSpyBars` / `visibleMc` semantics (cursor null → identity; cursor before all bars → empty SPY, empty MC; cursor mid-day → exact prefix).

These are pure-TS tests; we'll wire up Vitest for the frontend (mirror of backend setup) as part of the implementation plan. No DOM, no chart integration tests.

## Out of scope (for this iteration)

- Speed presets / per-symbol replay / replay across multiple days.
- Animating partial candles (we reveal whole minute bars; no intra-minute interpolation).
- Saving the replay-cursor position across reloads.
- Audio cues, hotkeys beyond Space, or step-forward/step-back.
- Restarting from an arbitrary timestamp (only "before 9:30").
