---
name: project-watchlists-feature
description: Watchlists feature — dual deployment; Postgres is LOCAL-mini-PC-only, GCP deploy has no DB (localStorage)
metadata:
  type: project
---

The watchlists feature (spec: `docs/superpowers/specs/2026-07-11-watchlists-design.md`, dated 2026-07-11; plan: `docs/superpowers/plans/2026-07-11-watchlists.md`) adds named symbol lists. It introduces the backend's first stateful/write path (`pg` + `/watchlists` CRUD + `/quotes`); previously the API was a read-only proxy over Massive.

**Deployment model (load-bearing — corrected 2026-07-11 after first review):** Two mutually-exclusive deployments. (1) **Local mini-PC on the LAN** — a single long-lived Node process with `DATABASE_URL` set, talking to a **local Postgres over plain TCP**; single trusted user. (2) **GCP Cloud Function** — **no Postgres** (`DATABASE_URL` unset) → watchlists fall back to `localStorage`. `deploy.sh` is unchanged and passes NO `DATABASE_URL` to GCP.

**Why:** Personal-use tool, single trusted user. Multi-tenant/auth is explicitly YAGNI.

**How to apply:** Because `pg` only ever runs in the single-process local deployment, the classic serverless-Postgres hazards do NOT apply to this feature — see [[review-backend-serverless-pg-hazards]] for exactly which prior blockers are moot (pool exhaustion, Cloud SQL connector/VPC/Secret-Manager, cross-instance CREATE TABLE race, internet-exposed writes). Server-side input caps here are data-hygiene, not internet-facing security. The residual trust boundary is "anyone who can reach the mini-PC's LAN port" (no auth, CORS `*`) — fine for a home LAN, not for internet exposure. Only re-raise the serverless concerns if the topology changes (GCP gains a DB).
