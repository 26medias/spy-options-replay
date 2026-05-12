# SPY Volume Pane — Design Spec

**Date:** 2026-05-12
**Branch:** replay-trading-simulation

## Summary

Add a SPY volume histogram as a separate, independently-toggleable pane positioned immediately below the SPY candlestick pane. No backend changes required — `Bar.v` is already present in every bar returned by the API.

## Data

`Bar` already carries `v: number` (share volume). The volume pane reads directly from `spyBars` prop — no new fetch, no new API surface.

## Pane layout

`chartPanes.ts` is extended as follows:

**`ChartPaneVisibility`** gains `showVolume: boolean`.

**`ChartPaneLayout`** gains `volume: number | null`.

**Pane order** (sequential, skipping hidden panes):

```
spy → volume → mcFast → mcMid → mcSlow → option
```

Volume is independent of SPY visibility: it gets its own slot whether or not SPY is shown.

## Settings

`useSettings.ts` — add `showVolume: boolean` defaulting to `true` inside `DEFAULTS`. The existing `mergeDefaults: true` on `useStorage` handles clients with older persisted shapes.

## ChartStack.vue

- New prop: `showVolume: boolean`
- New module-level ref: `volSeries: ISeriesApi<'Histogram'> | null` (initialised `null`, cleared in `clearChartRefs`)
- `mountVolumeSeries()` — called from `makeChart()` when `props.showVolume`; adds `HistogramSeries` at `layout.volume`
- `applyVolumeData()` — maps `spyBars` to `HistogramData[]`:
  - `color`: `rgba(34,197,94,0.5)` if `close >= open`, `rgba(239,68,68,0.5)` if `close < open`
  - called from `populateChart()` and the existing `spyBars` watcher
- `clearChartRefs()` sets `volSeries = null`
- `watch(() => props.showVolume, () => rebuildChart())` — same pattern as `showSpy`/`showMc`
- `currentPaneLayout()` passes `showVolume: props.showVolume` to `chartPaneLayout()`

## TopBar.vue

- Add `'update:show-volume': [v: boolean]` to emits
- Add "VOL" toggle button in the existing SPY/MC toggle group, following the same `.tog` / `:class="{ on: settings.showVolume }"` pattern

## App.vue

- Add `@update:show-volume="(v) => (settings.showVolume = v)"` (matching the `setShowSpy`/`setShowMc` pattern)
- Pass `:show-volume="settings.showVolume"` to `<ChartStack>`

## Visual style

- Volume bars use semi-transparent green/red (`rgba(34,197,94,0.5)` / `rgba(239,68,68,0.5)`) so they don't visually compete with the SPY candles
- No price line, no last-value label (consistent with MC series options)
- Axis label format: default (raw volume integer)

## Out of scope

- VWAP or moving-average overlays on volume
- Volume relative to average (color by percentile)
- Volume on the option pane
