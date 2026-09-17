---
name: marketcycle-warmup-convergence
description: marketCycle() stops printing NaN at index 15, but needs ~120+ bars before values stop depending on where the series starts — measured, with signal-flip counts
metadata:
  type: reference
---

`backend/src/lib/marketcycle.ts` — first non-NaN output is at index 15 (16 bars).
That is NOT the warmup requirement. `ewm()` uses `adjust=True`, so `rsi()` emits a
value from index 1 on an *expanding* window regardless of `span`; the value is
non-NaN long before it has converged. The binding NaN constraint is `sma(dco, 3)`
at index 15.

Measured 2026-09-10 (60 random walks x 100-bar evaluation windows, threshold 20):

| warmup bars before the window | worst \|MC diff\| vs 400-bar reference | buy/no-buy flips |
|---|---|---|
| 16  | 6.15 | 8 |
| 20  | 3.21 | 4 |
| 30  | 0.97 | 2 |
| 60  | 0.044 | 0 |
| 120 | 0.0002 | 0 |
| 170 | 0.0000 | 0 |

**Why:** any spec or route that trims the prefetch to "16 bars, that's the warmup"
will silently change MC values by several points near a threshold, flipping real
decisions, with no NaN and no error.

**How to apply:** treat ~120 bars as the practical floor for a converged MC and
demand a *stability* assertion (same window MC to <1e-3 under two different
prefetch lengths), never a NaN check. A NaN check passes at 16 bars.

Separately verified: MC at bar `i` is genuinely causal — scrambling every open
after `i` moved zero earlier values. The no-lookahead claim holds.
