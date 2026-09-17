---
name: stale-js-twin-resolution-order
description: Measured resolver order for a .js twin beside a .ts — vitest prefers the twin, tsx prefers the .ts; an explicit .ts specifier is immune; a stale *.test.js twin gets RUN as an extra suite
metadata:
  type: reference
---

Measured (vitest 2.1.9, tsx 4.23.13, Node 24) with a deliberately wrong
`marketcycle.js` planted beside `marketcycle.ts`:

| import specifier | vitest, no plugin | vitest + resolver plugin | tsx |
|---|---|---|---|
| `.../marketcycle.js` | **loads the twin** | loads the `.ts` | loads the `.ts` |
| `.../marketcycle.ts` | loads the `.ts` | loads the `.ts` | loads the `.ts` |

So the divergence is real and asymmetric: **tsx and un-plugin'd vitest disagree**,
which is how a unit suite can validate different code than the script that produces
the report. But an **explicit `.ts` import specifier is immune in every runner** — a
Vite `resolveId` plugin that rewrites `.js`→`.ts` is only load-bearing for `.js`
specifiers, i.e. for the app's own transitive imports, not for a shim that names `.ts`.

Two further measurements:
- `vitest.config.js` does **not** shadow `vitest.config.ts` (vitest 2.1 prefers `.ts`).
  The CLAUDE.md shadowing warning is about Vite's `vite.config.*` and `src/**/*.js`,
  not vitest's own config lookup.
- A stale `tests/foo.test.js` twin **is collected and run** alongside `tests/foo.test.ts`
  — vitest's default include matches both, so the suite silently grows a second, stale
  copy of every test rather than replacing one.

**How to apply:** when a design cites a `.js`-twin hazard, check which specifier form
it actually uses before crediting a resolver plugin as the guard. And check whether the
borrowed module has any imports at all — a leaf module makes the plugin dead code.

Related: [[tsc-noemit-not-self-enforcing]]
