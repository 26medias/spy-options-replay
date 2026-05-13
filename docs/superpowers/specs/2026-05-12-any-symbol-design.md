# Any-Symbol Support Design

**Date:** 2026-05-12
**Status:** Approved

## Overview

Replace the hardcoded `SPY` ticker with a user-configurable symbol (default `'SPY'`) stored in `localStorage`. Users type a symbol in the TopBar and press Enter to load it.

## Data Flow

`symbol` is added to `Settings` and persists via `useStorage` (existing mechanism). It flows: `useSettings` → `App.vue` → `useExplorer(settings)` → individual fetch calls. Changing the symbol emits `update:symbol` → `App.vue.setSymbol(v)` writes to settings and calls `explorer.loadSpy()` — identical to how `setDate` works.

## Backend Changes

Four routes accept a new `?symbol=` query param (falling back to `'SPY'` when absent so existing tests and callers remain unbroken):

- **`routes/spy.ts`** — substitute into `/v2/aggs/ticker/{symbol}/range/...`
- **`routes/expiry.ts`** — substitute into `underlying_ticker`
- **`routes/strikes.ts`** — substitute into `underlying_ticker`
- **`routes/marketcycle.ts`** — substitute into all six Polygon path templates

No server-side validation of the symbol: Polygon returns a clear error for unknown tickers, and `massive()` already converts non-2xx responses to `HTTPException`.

## Frontend Changes

### `useSettings.ts`
- Add `symbol: string` to `Settings` interface and `DEFAULTS` (`'SPY'`).
- `mergeDefaults: true` handles existing localStorage shapes without breaking older clients.

### `useApi.ts`
- Add `symbol: string` param to `fetchSpy`, `fetchExpiry`, `fetchStrikes`, and `fetchMarketcycle`.
- Each appends `&symbol=${symbol}` to its query string.

### `useExplorer.ts`
- Pass `settings().symbol` to each of the four fetch calls.
- Change the "No SPY data for this date." error string to `"No data for ${s.symbol} on this date."`.

### `TopBar.vue`
- Add a text input (same style as `.date`) placed before the date controls.
- Displays `settings.symbol`; uppercases on input; emits `update:symbol` on Enter or blur.
- Logo changes from `"SPY Options · v2"` to `"${symbol} Options · v2"`.
- SPY toggle button label updates to show the current symbol.
- Adds `'update:symbol': [v: string]` to emits.

### `App.vue`
- Add `setSymbol(v: string)` — writes to settings and calls `explorer.loadSpy()`.
- Wire `@update:symbol="setSymbol"` on `<TopBar>`.

## Out of Scope

- Server-side symbol validation
- Predefined symbol dropdown
- URL-based symbol persistence
- Changes to tests (existing tests use the `'SPY'` default implicitly)
