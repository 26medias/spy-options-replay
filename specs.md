# SPY Options Explorer — Technical Specs

Live: https://options.leap-forward.ca/

## Overview

Two independent npm packages sharing no build tooling:

| Layer | Package | Deployment |
|-------|---------|------------|
| Backend | `backend/` | Google Cloud Functions gen2 (Node 22, us-central1) |
| Frontend | `frontend/` | GCS static bucket (`gs://options.leap-forward.ca`) |

---

## Languages & Runtimes

| | Backend | Frontend |
|-|---------|----------|
| Language | TypeScript 5.5, `strict: true`, ES2022, ESM | TypeScript 5.5, `strict: true` + `noUnusedLocals` / `noUnusedParameters` |
| Runtime | Node.js 22 | Browser (ES2022 target) |
| Module format | ESM (`.js` import suffixes required in source) | ESM via Vite bundler |

---

## Backend

### Framework
- **Hono v4.6** — lightweight web framework, runs on Node via `@hono/node-server v1.13`
- Dual-entrypoint: local HTTP listener (`src/index.ts`) + exported `handler(req, res)` adapter for Cloud Functions

### Data Source
- **Massive API** (Polygon-compatible) — all market data via `src/massive.ts`
- Auth: Bearer token (`MASSIVE_API_KEY` env var)
- Non-2xx responses throw `HTTPException` with upstream message

### Routes

| Route | Description |
|-------|-------------|
| `GET /spy` | SPY OHLCV bars (minute or daily) |
| `GET /expiry` | Nearest options expiry for the given date/timeframe |
| `GET /strikes` | Strikes within ±6% of a reference price, deduped & sorted |
| `GET /option` | Option contract OHLCV (OCC ticker format) |
| `GET /marketcycle` | Three-tier MC indicator (fast/mid/slow) |

### MarketCycle Indicator (`src/lib/marketcycle.ts`)
- TypeScript port of a Python/pandas reference implementation
- RSI uses **pandas-style `ewm(adjust=True, ignore_na=False)`** — not Wilder's smoothing
- Three tiers fan out three parallel Massive fetches with timeframe-specific lookbacks:
  - Minute: 1m/5m/15m bars over 2/5/11 days
  - Daily: 1d/1w/1M bars over 6/24/96 months
- Output arrays use `NaN` (not `null`) for warmup/missing slots

### Build & Dev
| Command | Tool |
|---------|------|
| `npm run dev` | `tsx watch` v4.16 (hot-reload, no compile step) |
| `npm run build` | `tsc` → `dist/` |
| `npm test` | Vitest v2, one-shot |

---

## Frontend

### Framework & Build
- **Vue 3.5** (Composition API, `<script setup>`)
- **Vite 5.4** dev server + bundler
- **vue-tsc 2.1** — full TypeScript type-check runs before every production build

### Charting
- **lightweight-charts v5.0** (TradingView) — all chart rendering
- Multi-pane layout: SPY candlesticks, Volume histogram, MarketCycle ×3, Option area series
- Pane indices computed dynamically by `src/lib/chartPanes.ts` based on visibility flags
- Interactive overlays: HTML-positioned vertical lines (OPEN / CLOSE / ENTRY / trade in-out)
- Series markers and dashed price lines via the library's built-in plugin API

### State Management
Two composables, no store library:

| Composable | Responsibility |
|------------|---------------|
| `useSettings.ts` | `{ symbol, date, timeframe, ctype, showSpy, showVolume, showMc, replay }` — persisted to `localStorage` via `@vueuse/core`'s `useStorage` |
| `useExplorer.ts` | All chart/option/MC/replay/trade state; staged loading pipeline: `loadSpy → selectEntry → loadStrikes → selectStrike → loadOption` |

Stale-request guard: module-level sequence counters (`strikesSeq`, `optionSeq`) discard out-of-order fetch responses.

### Key Libraries
| Library | Version | Use |
|---------|---------|-----|
| `vue` | ^3.5 | UI framework |
| `lightweight-charts` | ^5.0 | All charting |
| `@vueuse/core` | ^11.0 | `useStorage` for settings persistence |

### Styling
- Scoped `<style scoped>` per component — no CSS preprocessor, no utility framework
- Dark theme via CSS custom properties in `src/theme.css`
- Responsive breakpoint: **≤ 1023px** → stacked column layout (chart above, sidebar below); **≥ 1024px** → side-by-side

### Fonts
- UI: **Inter** (system-ui fallback)
- Data / monospace: **JetBrains Mono** (Fira Code → ui-monospace fallback)

### Build & Dev
| Command | Tool |
|---------|------|
| `npm run dev` | Vite dev server on `:5173` |
| `npm run build` | `vue-tsc -b && vite build` |
| `npm test` | Vitest v2, pass-with-no-tests |

---

## Testing

All tests in `backend/tests/`, none on the frontend yet.

| File | What it tests |
|------|---------------|
| `marketcycle.test.ts` | Pins MC indicator output against `fixtures/mc-golden.json` (tolerance 1e-9 vs Python/pandas reference) |
| `marketcycle-route.test.ts` | Full route via `app.request()`, triple-mock `fetch` for three Massive calls |
| `spy.test.ts` | `/spy` route, single mocked fetch |
| `option.test.ts` | `/option` route |
| `strikes.test.ts` | `/strikes` route |
| `expiry.test.ts` | `/expiry` route |

Pattern: `vi.spyOn(global, 'fetch')` — no HTTP server started for route tests.

---

## Infrastructure

| Resource | Detail |
|----------|--------|
| Cloud provider | Google Cloud Platform (project `qs-trading`) |
| Backend | Cloud Functions gen2, `nodejs22` runtime, 256MB, 0.1666 vCPU, us-central1 |
| Frontend CDN | GCS bucket served as static website with `Cache-Control` headers |
| Backend URL | `https://findata-api-uv67ojrpvq-uc.a.run.app` |
| Frontend URL | `https://options.leap-forward.ca/` |
| Deploy script | `./deploy.sh --api` / `--frontend` (rewrites `frontend/.env` with live API URL before bundling) |

---

## OCC Ticker Format

Option tickers follow OCC format: `O:SPY{YYMMDD}{C|P}{strike×1000}`

Example: `O:SPY260117C00580000` = SPY $580 call expiring 2026-01-17

Parsing lives in `frontend/src/lib/ticker.ts`; the backend mirrors the same byte-slice logic in `routes/option.ts`. Changes require updating both sides.
