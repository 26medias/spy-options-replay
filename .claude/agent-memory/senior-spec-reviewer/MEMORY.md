# Senior Spec Reviewer — Memory Index

- [Watchlists feature](project_watchlists_feature.md) — dual deploy retired; Tauri desktop + Rust-owned SQLite is the live model; single trusted user
- [Backend serverless+pg hazards](review_backend_serverless_pg_hazards.md) — full GCF+pg checklist AND which items are moot because watchlists' pg is local-only; tsconfig interop verified
- [Watchlists snapshot data-correctness](project_watchlists_snapshot.md) — Massive/Polygon snapshot field semantics + quirks the /quotes % metrics rest on (day.c-frozen UNVERIFIED)
- [Frontend test + Vue traps](review_frontend_test_and_vue_traps.md) — vitest env is jsdom & tests import src/app.js (both old traps fixed); defineExpose unwraps refs
- [Watchlist tab + Massive aggs limits](project_watchlist_tab_and_massive_aggs.md) — four user-locked design choices; 5y wall, limit=base-scan budget (~905 min/trading day), 7/30-day anchor-to-`to`; flat input pins MC at 50
- [Verify by execution](feedback_verify_by_execution.md) — run the plan's code against the plan's tests; reading alone missed failing tests twice
- [Two-gate review workflow](reference_review_workflow.md) — where specs/plans live and how the spec→plan double gate runs
