# Senior Spec Reviewer — Memory Index

- [Watchlists feature](project_watchlists_feature.md) — dual deploy retired; Tauri desktop + Rust-owned SQLite is the live model; single trusted user
- [Backend serverless+pg hazards](review_backend_serverless_pg_hazards.md) — full GCF+pg checklist AND which items are moot because watchlists' pg is local-only; tsconfig interop verified
- [Watchlists snapshot data-correctness](project_watchlists_snapshot.md) — Massive/Polygon snapshot field semantics + quirks the /quotes % metrics rest on (day.c-frozen UNVERIFIED)
- [Frontend test + Vue traps](review_frontend_test_and_vue_traps.md) — defineExpose unwraps refs; vi.spyOn-on-namespace works, factory mocks throw on access not import; typed state literals in tests are a hidden gate
- [Watchlist tab + Massive aggs limits](project_watchlist_tab_and_massive_aggs.md) — user-locked choices; 5y equities + 2y OPTIONS wall, limit=base-scan budget, 7/30-day grids anchored to `from` (corrected); flat input pins MC at 50
- [Verify by execution](feedback_verify_by_execution.md) — run the plan's code against the plan's tests; reading alone missed failing tests twice
- [Two-gate review workflow](reference_review_workflow.md) — where specs/plans live and how the spec→plan double gate runs
- [Multi-branch shared app.db](project_multi_branch_shared_db.md) — one DB across local branches, so schema downgrade is a live risk on every migration review
- [Migration review checklist](feedback_migration_review_checklist.md) — run sqlite3, check the SCHEMA_VERSION constant, and distrust tests built on fresh in-memory DBs
- [MarketCycle warmup is ~120 bars, not 16](reference_marketcycle_warmup_convergence.md) — index 15 is where NaN stops, not where values converge; measured signal flips per prefetch length
- [Mutation-test the fixture, not just the assertions](feedback_mutation_test_fixtures.md) — smooth fixtures let source-series/valuation mutants survive a whole plan; prefer identity assertions
- [noEmit is not self-enforcing](reference_tsc_noemit_not_self_enforcing.md) — allowImportingTsExtensions without noEmit errors AND still emits .js into the imported repo; add noEmitOnError
- [Stale .js twin resolver order, measured](reference_stale_js_twin_resolution_order.md) — vitest loads the twin, tsx loads the .ts; a .ts specifier is immune; a stale *.test.js runs as an extra suite
- [Never probe into a live repo](feedback_never_probe_into_app_repo.md) — prove a directory guard RED against mkdtemp in a finally, never touch-then-rm inside the repo under test
- [Pre-registration dies on unpinned params](feedback_preregistration_free_params.md) — verdict gated on episodes<5 while `gap` was unspecified; same buys gave 2-6 episodes
