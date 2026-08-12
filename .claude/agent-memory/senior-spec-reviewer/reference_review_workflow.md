---
name: review-workflow
description: Where specs/plans live in this repo and how the user's two-gate review process works
metadata:
  type: reference
---

Design work here follows the `superpowers` skill layout:

- Specs: `docs/superpowers/specs/YYYY-MM-DD-<feature>-design.md`
- Plans: `docs/superpowers/plans/YYYY-MM-DD-<feature>.md`

The user runs a **two-gate review**: gate 1 reviews the spec, gate 2 reviews the
implementation plan against the *revised* spec. Gate-2 prompts state which of
gate 1's conclusions were accepted, rejected, or traded for a different
mitigation — judge the plan against the revised spec, and say so if a rejected
trade is wrong rather than relitigating a locked decision.

Return contract the user expects: blocking issues ranked by severity (each with
the concrete triggering input), non-blocking issues, then "left undecided" —
anything an implementer would still have to guess. Explicitly: "five real
findings beat twenty speculative ones", and say in one line where a task is
correct rather than inventing concerns.

The user is the commit gate — plans say "report, do not commit" and mean it.

Useful verified environment facts (re-check if stale): Node 24, TypeScript 5.9
(so `tsc -b --noEmit` is valid), vitest 2, hono 4, lightweight-charts 5,
`@types/node` 22. `backend/tsconfig.json` includes only `src/**`, so backend
**tests are not typechecked**; `frontend/tsconfig.json` includes `src/**/*.ts`,
so frontend **test files are typechecked** and subject to `noUnusedLocals`.

See [[verify-by-execution]].
