---
name: tsc-noemit-not-self-enforcing
description: allowImportingTsExtensions without noEmit ERRORS (TS5096) but still EMITS .js — only noEmitOnError or outDir actually stops it
metadata:
  type: reference
---

`allowImportingTsExtensions: true` with `noEmit` removed does **not** refuse to compile.
Measured on TypeScript 5.9.3 / Node 24:

```
tsconfig.json(11,39): error TS5096: Option 'allowImportingTsExtensions' can only be
used when either 'noEmit' or 'emitDeclarationOnly' is set.
exit=2
```
…and `tsc` **still wrote every `.js`**, including into the *imported* module's
directory — i.e. a sibling project importing `spy-options-replay/backend/src/lib/
marketcycle.ts` emits `marketcycle.js` **beside the app's source**. With no `rootDir`
set, the common source root spans both trees, so emit escapes the invoking project.

That twin is not covered by the app's `.gitignore` (root or `backend/`), so it lands
as untracked, and it shadows the `.ts` for any `.js` import specifier — which is what
every backend module already uses.

**Why:** a plan claimed "`allowImportingTsExtensions` requires `noEmit`, so the safe
config enforces itself." It does not. The error is advisory; emission proceeds.

**How to apply:** whenever a spec leans on `noEmit` alone as the emission guard,
demand a second, non-advisory guard. Measured to actually work:
- `noEmitOnError: true` — exit 1, **zero files written**. Cheapest fix; add alongside `noEmit`.
- `outDir: "<project-local>"` — still errors, still emits, but every artifact is
  contained inside the invoking project instead of the app tree.
`noEmit` + `noEmitOnError` together is the belt-and-braces.

Related: [[stale-js-twin-resolution-order]]
