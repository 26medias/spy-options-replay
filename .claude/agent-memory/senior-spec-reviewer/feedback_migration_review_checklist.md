---
name: migration-review-checklist
description: How to review a db.rs migration step here - run sqlite3 rather than reasoning, and check the SCHEMA_VERSION constant and the fresh-DB test blind spot
metadata:
  type: feedback
---

When reviewing a `src-tauri/src/db.rs` migration, verify by executing, not by
reasoning. `sqlite3` is on PATH (anaconda build). Build a fixture at the OLD
version and run the proposed DDL against it.

**Why:** the standing instruction on this project is that reviewers must RUN
things — a gate that reads a document and agrees with it has bought nothing. In
the Quick View gate 1 review, running sqlite3 was what turned three "this looks
suspicious" notes into three proven blockers (a pragma that is a silent no-op
inside a transaction, a `BEGIN` that hard-errors, and an index the spec's test
claimed to protect that does not exist).

**How to apply:** three checks that have each caught something real, and none of
which are visible by reading:

1. Does the spec bump `SCHEMA_VERSION` in the same commit as the DDL? The early
   return at the top of `migrate()` means DDL-without-constant silently never runs
   on a live database. Constant-without-DDL is the *safe* ordering here (empty
   transaction, version stays behind, self-corrects) — which is the opposite of
   the intuition, so say it out loud in the review.
2. Every test in `db.rs` builds from a FRESH in-memory database, which never hits
   the early return. So migration tests written against `mem()` go green on a
   build where the migration never runs for real users. Demand a hand-built
   fixture at the previous version, and demand it assert the literal target
   version, not `SCHEMA_VERSION`.
3. Migration steps run inside a transaction the runner already opened. Anything in
   a spec sketch that says "outside the transaction" (pragmas, `BEGIN`/`COMMIT`)
   is unimplementable in a step and must be deleted, not relocated.
4. When a rebuild of `tabs` is reviewed, demand the structural test assert via
   `PRAGMA table_info` (a `Vec` of cid/name/type/notnull/dflt/pk in one
   `assert_eq!`), never against `sqlite_master.sql`. `ALTER TABLE ... RENAME`
   stores the DDL quoted as `CREATE TABLE "tabs"`, so text greps fail for the
   wrong reason. Two SQLite quirks make hand-written assertions wrong in both
   directions and both are verified here: a `CHECK (kind IN (...))` that evaluates
   to NULL **passes**, so dropping `NOT NULL` from `kind` defeats the CHECK and
   every "unknown kind rejected" test; and `PRIMARY KEY` does **not** imply
   `NOT NULL` on a rowid table, so a NULL `id` is accepted and asserting otherwise
   goes red on a correct rebuild. `table_info` covers both in one line.

Related: [[multi-branch-shared-db]]
