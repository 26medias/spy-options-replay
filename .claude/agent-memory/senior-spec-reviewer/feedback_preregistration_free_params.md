---
name: preregistration-free-params
description: A pre-registered verdict gate is void while any parameter feeding it is still unpinned; find the free knob and demand a number before the first live run
metadata:
  type: feedback
---

When a spec pre-registers a verdict rule ("no conclusion if X < 5"), **trace every
input of X back to a literal constant before accepting the pre-registration**. If
any input is still a free parameter at plan time, the rule is decorative: the
executor picks the knob after seeing the data, which is exactly what
pre-registration exists to prevent.

**Why:** measured on the gate-2 review of `rnd-marketcycle-dca`
(2026-09-10). The verdict gated on `episodeCount < 5`, and `episodes(buys, rows,
gap)` never had `gap` pinned anywhere in spec, plan or `config.ts`. On a
representative buy pattern the same buys yielded **2 to 6 episodes** across
plausible `gap` values, straddling the gate in both directions — and the expected
real answer sat at ~5, on the boundary. One unstated integer decided the headline.

**How to apply:**
- List the verdict's inputs; for each, grep the plan for a literal. No literal, no
  pre-registration — raise it as a blocker, not a nit.
- Test the gate at its **boundary value**, not only either side of it. A rule that
  flips at 5 needs a test at exactly 5; the interesting runs land there.
- Same failure family as [[mutation-test-fixtures]]: check whether the test data
  actually differs under `>` vs `>=`. A single example that passes under both
  comparators pins nothing.
