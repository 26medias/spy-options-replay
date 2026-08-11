---
name: review-frontend-test-and-vue-traps
description: Repo-specific traps that keep showing up in reviews here — frontend vitest runs environment 'node' (no localStorage/DOM), backend tests import src/index.ts so any unguarded serve() binds sockets, and Vue defineExpose unwraps refs
metadata:
  type: feedback
---

Three traps in this repo that plans and PRs keep walking into. Check each one whenever a change touches tests, `backend/src/index.ts`, or component `defineExpose`.

**1. `frontend/vite.config.ts` sets `test.environment: 'node'`** and the frontend has no `jsdom`/`happy-dom` devDependency. Node 24 does not expose `localStorage` without `--experimental-webstorage`, so any new frontend test that touches `localStorage`, `document` or `window` throws `ReferenceError` on its first line. Fix: add a `setupFiles` in-memory `localStorage` shim (cheapest — keeps `environment: 'node'` and dodges jsdom's patchy `crypto.randomUUID`), or switch to `jsdom`/`happy-dom` and add the dep. Existing tests are all pure-TS `lib/` tests, which is why nobody has hit this yet.

**2. Every backend route test imports `{ app } from '../src/index.js'`** (`spy/underlying`, `option`, `strikes`, `expiry`, `quotes`, `news`, `marketcycle-route`). The only reason importing that module does not start a listener is the `isMain` guard (`import.meta.url === file://${process.argv[1]}`). Any change that removes the guard and calls `serve()` at module top level makes all seven suites bind real sockets and hold open handles — vitest then hangs at teardown. Fix: keep `src/index.ts` export-only and put `serve()` in a separate entry (`src/server.ts`), then point the esbuild bundle and any process spawner at that entry instead.

**3. `defineExpose()` runs its object through `proxyRefs`.** A `computed`/`ref` passed to `defineExpose` arrives at the parent **already unwrapped** — `inst.settings.value` is `undefined`, not the value. Plain objects-of-refs (like `useExplorer()`'s return) are *not* unwrapped, so `inst.explorer.playing.value` still works. Reviews of template-ref-based parent→child access must check for this asymmetry; the usual symptom is a `TypeError` on a keyboard shortcut.

Related: [[project-tauri-desktop-migration]], [[project-watchlists-feature]].
