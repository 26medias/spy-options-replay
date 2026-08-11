# Senior Spec Reviewer — Memory Index

- [Watchlists feature](project_watchlists_feature.md) — dual deploy retired; Tauri desktop + Rust-owned SQLite is the live model; single trusted user
- [Backend serverless+pg hazards](review_backend_serverless_pg_hazards.md) — full GCF+pg checklist AND which items are moot because watchlists' pg is local-only; tsconfig interop verified
- [Watchlists snapshot data-correctness](project_watchlists_snapshot.md) — Massive/Polygon snapshot field semantics + quirks the /quotes % metrics rest on (day.c-frozen UNVERIFIED)
- [Frontend test + Vue traps](review_frontend_test_and_vue_traps.md) — vitest env is 'node' (no localStorage); backend tests import src/index.ts; defineExpose unwraps refs
