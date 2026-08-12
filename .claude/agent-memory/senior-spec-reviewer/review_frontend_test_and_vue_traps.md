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

Related: [[project-tauri-desktop-migration]], [[project-watchlists-feature]].
