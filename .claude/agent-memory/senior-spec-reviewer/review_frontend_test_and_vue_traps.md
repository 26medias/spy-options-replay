---
name: review-frontend-test-and-vue-traps
description: Repo-specific traps that keep showing up in reviews here — Vue defineExpose unwraps refs; the vitest-env and backend-test-entry traps below were both FIXED (see notes)
metadata:
  type: feedback
---

Three traps in this repo that plans and PRs keep walking into. Check each one whenever a change touches tests, `backend/src/index.ts`, or component `defineExpose`.

**1. ~~vitest environment~~ — RESOLVED (verified 2026-08-11).** `frontend/vite.config.ts` now sets `test.environment: 'jsdom'` with the comment that `useDesktop`'s browser-fallback store and `useTabs` are localStorage-backed. New frontend tests may use `localStorage` / `document` / `crypto.randomUUID` freely. Do not repeat the old "add a localStorage shim" advice.

**2. ~~backend tests import `src/index.ts`~~ — RESOLVED (verified 2026-08-11).** `src/app.ts` now exports the Hono app with no side effects and `src/index.ts` is the executable entry that calls `serve()`. Route tests import `../src/app.js`. The remaining rule: **never move `serve()` back into `app.ts`**, and any new route test must import `app.js`, not `index.js` — importing the entry binds a real socket per test file and hangs the vitest worker.

**3. `defineExpose()` runs its object through `proxyRefs`.** A `computed`/`ref` passed to `defineExpose` arrives at the parent **already unwrapped** — `inst.settings.value` is `undefined`, not the value. Plain objects-of-refs (like `useExplorer()`'s return) are *not* unwrapped, so `inst.explorer.playing.value` still works. Reviews of template-ref-based parent→child access must check for this asymmetry; the usual symptom is a `TypeError` on a keyboard shortcut.

**4. Vitest mocking semantics here — both probed 2026-08-11 on vitest 2.1.9 + this repo's Vite SSR transform, so stop guessing:**
- `vi.spyOn(namespaceImport, 'exportName')` **works** and intercepts a named import used inside a *different* module. `vi.mocked(thatSpy).mockRejectedValueOnce(...)` also works, because `vi.spyOn` already made it a mock. (Still false for a plain un-mocked method — see [[verify-by-execution]].)
- `vi.mock('./mod', factory)` that **omits an export does NOT throw at import**. The throw (`[vitest] No "x" export is defined on the "./mod" mock`) happens on first property *access*. Consequence: an existing suite whose factory mock is missing a newly-added export keeps passing as long as no test path calls it — so "the old test still passes" is not evidence the mock is complete.

**5. Typed-state object literals in test files are a hidden regression gate.** `frontend/tsconfig.json` includes `src/**/*.ts`, so `vue-tsc -b` typechecks test files. Adding a **required** field to `Settings` / `ReplayTabState` / `WatchlistTabState` breaks any test that builds one as a literal (`useCompare.test.ts`'s `BASE` does; `useTabs.test.ts` is immune because it stores tab state as an opaque `JSON.stringify` string). Whenever a plan says an existing test "must pass unmodified", check for literals of every type it touches before believing it.

Related: [[project-tauri-desktop-migration]], [[project-watchlists-feature]], [[verify-by-execution]].
