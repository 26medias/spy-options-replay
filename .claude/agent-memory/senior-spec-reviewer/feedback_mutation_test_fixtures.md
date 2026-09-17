---
name: mutation-test-fixtures
description: Smooth synthetic fixtures make source-series and valuation mutants unkillable; use decorrelated open/close noise and assert identities, not counts
metadata:
  type: feedback
---

When reviewing a verification plan in this codebase, **build the tests and run a
mutation matrix**; and be suspicious of the *fixture* before the assertions.

**Why:** measured on a gate-1 review (2026-09-10, rnd-marketcycle-dca). A smooth
sine-walk fixture where `close = open * (1 + small)` made "MC computed on closes
instead of opens" produce an *identical* signal set — the mutant survived the
whole plan. Regenerating the fixture with a decorrelated overnight gap
(`open = prevClose * (1+n1)`, `close = open * (1+n2)`) killed it immediately.
Window-boundary mutants were likewise a coin flip: they were caught by a
count-based test on one fixture and survived it on another; only the explicit
boundary-date assertion caught them every time.

**How to apply:**
- Any fixture must make every field the code reads *distinguishable* — distinct
  opens, `open !== close` on the first and last bar, at least one no-signal case.
- Prefer identity assertions over count assertions. `row.mc === reference[date]`
  is fixture-independent; `buys.length === expectedCount` is a lottery.
- A threshold test written as "value == 20 buys, 20.0001 does not" is not
  constructible against a real indicator — no synthetic input lands a smoothed
  oscillator exactly on 20, so `<` and `<=` are behaviourally identical and the
  mutant survives. Steer the *threshold* onto a printed value instead, or export
  the predicate.
