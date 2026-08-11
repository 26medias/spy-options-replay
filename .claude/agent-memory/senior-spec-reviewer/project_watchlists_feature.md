---
name: project-watchlists-feature
description: Deployment model history — watchlists shipped dual-deploy (local Postgres / GCP+localStorage); as of 2026-08-10 both targets are being dropped for a Tauri desktop app + SQLite
metadata:
  type: project
---

The watchlists feature (spec: `docs/superpowers/specs/2026-07-11-watchlists-design.md`) adds named symbol lists. It introduced the backend's first stateful/write path (`pg` + `/watchlists` CRUD + `/quotes`); previously the API was a read-only proxy over Massive.

**CURRENT deployment decision (2026-08-10 — supersedes the model below):** both deploy targets are being retired in favour of a **Tauri 2 desktop app (Linux)** with a **bundled Node sidecar** for market data and **SQLite owned by the Rust side** for all local state. Spec: `docs/superpowers/specs/2026-08-10-tauri-tabs-design.md` (approved design, implementation plan pending as of 2026-08-10). Consequences the user has decided and that should NOT be re-litigated: `deploy.sh`, the GCS frontend bucket, the Cloud Function, `backend/src/lib/db.ts`, `backend/src/routes/watchlists.ts`, the `pg` dependency, `VITE_API_BASE`/`API_PORT=5172` and `vite dev`-in-a-browser all go away. Same phase also converts the single global `useSettings`/`useExplorer` pair into per-tab instances behind a tab bar.

**Why:** the user wants several workspaces (symbol/date/timeframe) open at once and a desktop app rather than a browser pointed at a Cloud Function. Rust owns SQLite (not the sidecar) so the tab bar renders from the first frame without waiting on Node to bind a port; the sidecar exists so `lib/marketcycle.ts` is never ported to Rust and keeps its `mc-golden.json` 1e-9 regression gate.

**How to apply:** treat any GCP/Cloud-Function/localStorage-fallback reasoning in older specs and in [[review-backend-serverless-pg-hazards]] as historical. The live hazards moved to: single-webview N-instance state (module-level singletons in `useExplorer`/`useWatchlists`), sidecar process lifecycle, and Postgres→SQLite migration. Single trusted user and "server-side limits are data-hygiene, not security" still hold.

**Historical (pre-2026-08-10):** two mutually-exclusive deployments — (1) local mini-PC, long-lived Node process, `POSTGRES_CONN`/`DATABASE_URL` set, local Postgres over plain TCP; (2) GCP Cloud Function with **no** Postgres, watchlists falling back to `localStorage` under key `findata.watchlists`. That localStorage key is the only copy of anything created via the deployed web app and is a live data-loss risk in the SQLite migration.
