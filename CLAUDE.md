# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repo layout

Two independent npm packages, no monorepo tooling:

- `backend/` — Hono API on Node 22, deployable as a Google Cloud Function. Wraps the upstream Massive market-data API (Polygon-compatible).
- `frontend/` — Vue 3 + Vite SPA using `lightweight-charts` for the candle/option/MC panes.

The backend builds to `backend/dist/` (tsc) and the frontend to `frontend/dist/` (vite). Both have `.env` files (gitignored); examples are in `backend/.env.example` and `frontend/.env.example`.

## Commands

Backend (run from `backend/`):

```bash
npm run dev          # tsx watch src/index.ts — local API on $PORT (defaults to :3000)
npm run build        # tsc → dist/
npm test             # vitest run (one-shot)
npm run test:watch   # vitest watch
npx vitest run tests/marketcycle.test.ts   # single test file
```

Frontend (run from `frontend/`):

```bash
npm run dev          # vite — :5173
npm run build        # vue-tsc -b && vite build  (type-checks before bundling)
npm run preview      # serve built bundle
```

There's no lint step. `./local.sh [--backend] [--frontend]` from the repo root is the local dev entrypoint: it starts the backend on `API_PORT` (default **5172**, since :3000 is taken by another app on the dev machine) and pins the frontend's `VITE_API_BASE` to that same port. Both are overridable (`API_PORT=... ./local.sh`, `VITE_API_BASE=https://... ./local.sh --frontend`). Keep the port in `local.sh` and `frontend/.env` in sync — Vite gives an inline `VITE_*` env var precedence over `.env`, so `local.sh` wins when it's the launcher.

The frontend reads the API base from `VITE_API_BASE` (code fallback in `useApi.ts` is `http://localhost:3000`).

## Required env

- `backend/.env` → `MASSIVE_API_KEY=...` (Massive/Polygon bearer token; the backend throws 500 without it). `CORS_ORIGIN` defaults to `*`. `GCP_DEPLOY_BUCKET` is for deploys only.
- `frontend/.env` → `VITE_API_BASE=http://localhost:5172` (match `local.sh`'s `API_PORT`)

## Architecture

### Backend — five route modules over a Massive API helper

`src/index.ts` is dual-purpose: it both starts a local listener (when run as the entry script) and exports a `handler(req, res)` that adapts Node's `IncomingMessage`/`ServerResponse` to the Web Fetch API so Hono can run on Google Cloud Functions. Don't break either entrypoint when editing.

All upstream calls go through `src/massive.ts:massive()`, which converts non-2xx responses into `HTTPException`s carrying the upstream message. Hono surfaces those as JSON errors. Routes:

- `GET /spy?date&timeframe` — SPY OHLCV, minute or daily.
- `GET /expiry?date&timeframe` — for `minute`, returns the same date (0DTE). For `daily`, queries Massive's options-reference endpoint for the first call expiring ≥ `date+30d` (falls back to `date+30d` if none found).
- `GET /strikes?date&expiry&near` — strikes within ±6 % of `near` for the given expiry, deduped and sorted.
- `GET /option?ticker&from_date&timeframe` — option-contract OHLCV. Parses the OCC ticker format (`O:SPY{YYMMDD}{C|P}{strike×1000}`) to derive expiry; daily range stops at min(expiry, today).
- `GET /marketcycle?date&timeframe` — three-tier MC indicator (`fast/mid/slow`) computed in `src/lib/marketcycle.ts`. The route fans out three parallel Massive fetches with timeframe-specific lookbacks (minute: 1m/5m/15m bars over 2/5/11 days; daily: 1d/1w/1M bars over 6/24/96 months), trims `fast` to `dateStart` and keeps mid/slow plus exactly one "carry-in" point preceding `dateStart`. A single tier failing yields `[]` for that tier; the route still returns 200.

`src/lib/marketcycle.ts` is a faithful TypeScript port of a Python pandas-based indicator (`ress/marketcycle.py`, not in this repo). The implementation must stay numerically equivalent — RSI uses pandas-style `ewm(adjust=True, ignore_na=False)`, not Wilder's smoothing. The golden fixture at `tests/fixtures/mc-golden.json` pins this against the Python reference; if you change indicator math, regenerate the fixture or expect failures in `tests/marketcycle.test.ts`.

The backend uses `.js` import suffixes throughout (`from '../massive.js'`) because the build emits ESM — leave them in TS source even though they resolve to `.ts` at dev time.

### Frontend — single-page replay tool

The whole UI is driven by two composables:

- `composables/useSettings.ts` — `{ date, timeframe, ctype }` persisted to `localStorage` via `@vueuse/core`'s `useStorage`, with `mergeDefaults: true` so the shape can grow without breaking older clients.
- `composables/useExplorer.ts` — owns all chart/option/MC state. Loading is staged: `loadSpy → selectEntry → loadStrikes → selectStrike → loadOption`. Strike and option loads use module-level `strikesSeq` / `optionSeq` counters as a stale-request guard — fast user clicks must not let an older fetch overwrite newer state. The MarketCycle fetch is fire-and-forget with `void`: failures log to console and clear `mc.value`, never surfacing in `errorMsg`.

Position math: budget is hard-coded $1,000. `nContracts = max(1, floor(1000 / (entryPrice × 100)))` — we always buy at least one contract even if it exceeds budget, and surface the deficit on the "Over budget" row in `StatsPanel.vue`. Max gain/loss are computed from option closes at-or-after `entry.tsSec` (note the s vs ms unit shift when filtering bars).

OCC ticker construction lives in `frontend/src/lib/ticker.ts`. The format is mirrored on the backend in `routes/option.ts` (it slices the same bytes), so changes to the format need both sides.

`frontend/src/lib/time.ts` holds all date math. Use `etTimestamp` and `etFormat` for anything user-facing — the chart axis is in ET, not UTC, and `maxAvailableDate()` knows that Polygon publishes ~22:00 ET.

## Tests

- `backend/tests/marketcycle.test.ts` — pinned to `mc-golden.json` against pandas output (tolerance 1e-9). Treat it as a regression gate on indicator math.
- `backend/tests/marketcycle-route.test.ts` — full route test using `app.request()` and a `vi.spyOn(global, 'fetch')` triple-mock for the three Massive calls. Pattern to copy when testing other routes.
- `backend/tests/{spy,option,strikes,expiry}.test.ts` — same pattern, mocking a single `fetch`.
- No frontend tests yet.

## Conventions

- Indentation: **1 tab = 4 spaces**, everywhere.
- TypeScript `strict: true` on both sides; frontend additionally enforces `noUnusedLocals` / `noUnusedParameters`. CI only runs `tsc` (via `vue-tsc` for the frontend) and `vitest` — no separate lint.
- Backend imports use `.js` suffixes (ESM-emit requirement); don't strip them.
- All MC arrays are `number[]` with `NaN` (not `null`) for warmup/missing slots — preserve that contract when adding indicators.
