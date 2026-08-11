---
name: review-backend-serverless-pg-hazards
description: Recurring backend hazard class — GCF gen2 (Cloud Run) deploy shape drives pg.Pool sizing, connection exhaustion, secrets
metadata:
  type: feedback
---

The backend deploys as a Google Cloud Function gen2 (Cloud Run underneath) via `deploy.sh`: `--gen2 --allow-unauthenticated`, no `--concurrency` (so gen2 default concurrency = 1 request/instance), no `--max-instances` (gen2 default 100), no `--set-cloudsql-instances` / `--vpc-connector`, secrets passed as plaintext `--set-env-vars` with a `^|^` delimiter.

**Why:** This deploy shape is the root of most backend-review findings for this repo. Concurrency=1 means a `pg.Pool` never needs `max` > ~2 per instance; 100 instances × default pool max 10 = up to 1000 Cloud SQL connections → exhausts `max_connections` on any small/medium instance. There is no Cloud SQL socket/connector wired in deploy.sh, so "just set DATABASE_URL" won't actually reach Cloud SQL as written.

**How to apply:** When any spec adds Postgres/stateful backend work TO THE GCP-DEPLOYED PATH, check: (1) pool `max` tied to concurrency (1–2), `connectionTimeoutMillis` set (default 0 = wait forever), `idleTimeoutMillis` — note CPU is throttled between requests so idle timers/keepalive may not fire; (2) a `pool.on('error')` handler exists — unhandled idle-client errors CRASH the Node process and take down the unrelated market-data routes (failure-domain coupling); (3) `--max-instances` bounded and/or a pooler (PgBouncer/connector); (4) Cloud SQL reachability actually wired (`--set-cloudsql-instances` unix socket or VPC connector + SSL); (5) secrets via Secret Manager `--set-secrets`, not plaintext env — and a `|` in a value breaks the `^|^` delimiter.

**IMPORTANT scope caveat (2026-07-11):** For the watchlists feature, `pg` runs ONLY on the single-process local mini-PC — the GCP deploy has no DB (see [[project-watchlists-feature]]). So checks (1) idle-timer/keepalive, (3) max-instances/pooler, (4) Cloud SQL wiring, (5) Secret Manager are all MOOT for that feature. Check (2) `pool.on('error')` STILL applies — a long-lived local process must not crash on an idle-client error. The `pool.on('error')` handler, `ensureSchema()` reset-on-failure, `connectionTimeoutMillis`/`statement_timeout`, and `position = MAX+1` are all correctly present in the revised plan. Only apply the full serverless checklist when a spec puts Postgres on the Cloud Function path.

Verified project config (backend/tsconfig.json): `esModuleInterop: true`, `module: ESNext`, `moduleResolution: bundler`, `type: module`. So `import pg from 'pg'` + `pg.Pool` (value and type) typechecks and runs under Node ESM CJS interop — do NOT flag that as an interop problem.
