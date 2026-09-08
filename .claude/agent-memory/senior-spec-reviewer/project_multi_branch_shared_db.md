---
name: multi-branch-shared-db
description: User builds several local branches against ONE app.db, so schema downgrade (new DB opened by old binary) is a live risk on every migration review
metadata:
  type: project
---

Julien keeps several feature branches building locally and they all open the same
`~/.local/share/com.kaihive.findata/app.db`. There is no per-branch database.

**Why:** it came up during gate 1 of the Quick View tab spec (2026-09-07). A schema
v4 that widens `tabs.kind` is fine going forward, but the old binary opening a v4
database is a real, routine event here — not a theoretical downgrade scenario.

**How to apply:** on ANY spec that touches `src-tauri/src/db.rs` migrations, review
the downgrade direction explicitly, not just the upgrade. `migrate()` early-returns
when `user_version >= SCHEMA_VERSION`, so an old binary opens a newer DB silently
with no error. Trace what the old frontend does with the new rows — in particular
`useTabs.init()` re-persists any row whose hydrated state differs from what was
stored, so an old build will happily rewrite rows it does not understand. Ask for an
`app.db` backup note in the spec before the first launch of a version-bumping build.

Related: [[migration-review-checklist]]
