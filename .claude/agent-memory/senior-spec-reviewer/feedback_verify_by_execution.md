---
name: verify-by-execution
description: Review findings in this repo must be produced by executing the plan's own code against the plan's own tests, not by reading them
metadata:
  type: feedback
---

When reviewing a spec or implementation plan here, extract the proposed
implementation into a scratchpad file and **run it against the plan's own test
assertions**. Also probe library semantics with a throwaway file inside
`frontend/src/` (vitest's include is scoped to `src/**`) rather than asserting
from memory.

**Why:** The user asks explicitly for "run your adversarial inputs against the
code **as written in the plan**, not the spec's pseudocode." On the
2026-08-11 watchlist-tab plan, execution found three failures that careful
reading had rated as fine, and refuted one failure that reading had rated as
real:
- a quorum-grid test that throws (`bars[1]` undefined) because n=2 collapsed
  the grid to a single point;
- a `contributed` assertion off by one because the finite-guard only checks
  `prev.c`, not the whole previous bar;
- `vi.mocked(obj.method).mockResolvedValue(...)` throwing at runtime —
  `vi.mocked` is an identity cast, so it only works on an already-mocked module
  (`vi.mock(...)`), never on a plain method (use `vi.spyOn`);
- and, refuted: `mockImplementationOnce(() => new Promise(r => ...))` does
  *not* type-error, because the mock's return type contextually types the
  `new Promise`.

**How to apply:** Before calling any test "adequate", ask whether it would fail
against a plausible wrong implementation, and prove it by running the wrong
implementation. Benchmark hot loops (e.g. per-bar `Intl.formatToParts`) instead
of hand-waving cost. See [[review-workflow]].
