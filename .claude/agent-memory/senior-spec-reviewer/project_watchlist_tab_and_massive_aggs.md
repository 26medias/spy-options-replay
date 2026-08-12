---
name: project-watchlist-tab-and-massive-aggs
description: Watchlist-tab (symbol-vs-sector-index) design — the four user-locked choices, plus live-measured Massive aggregates limits (5y wall, limit=base-scan budget, 7/30-day anchor-to-end)
metadata:
  type: project
---

Spec: `docs/superpowers/specs/2026-08-11-watchlist-tab-design.md` (branch `feat/watchlist-tab`).
Turns the placeholder Watchlist tab into "chart one symbol against an equal-weight
index of that tab's selected watchlist groups", six timeframes, backend-computed.

## User-locked choices — do NOT relitigate these

Decided explicitly by the user on 2026-08-11. Critique execution only:

1. **Four separate panes**, not overlaid series (symbol candles, index candles, symbol MC, index MC).
2. **Single-tier MarketCycle**, not the replay tab's fast/mid/slow (tiering would triple upstream calls per index member).
3. **`7/day` + `30/day` multiplier aggregates**, not `1/week` + `1/month`.
4. **Chain-linked average member returns** for the index, not rebase-and-average.

**Why:** the tab answers "is this name leading or lagging its sector, and where is
each in its cycle" — shape comparison, not a tradable price.
**How to apply:** in any future review of this feature, aim findings at the algorithm,
the request budget and the frontend wiring, never at these four.

## Massive aggregates limits — measured live 2026-08-11, not assumed

These are external API facts, not derivable from this repo:

- **Five-year history wall.** Every timespan bottoms out at exactly five years before
  *today* (a moving date), regardless of how far back `from` reaches. "Max history"
  means five years.
- **`limit` caps base aggregates *scanned*, not bars returned** — reported as
  `queryCount`. Base unit is the minute for `minute`/`hour` timespans, the day for
  `day`/`week`/`month`. A small `limit` silently returns an empty series rather than
  erroring. **Always send `limit=50000`.** Ceiling is therefore ~50 000 base units per
  request per symbol.
- Measured: `1/hour`, 2026-06-01..2026-08-08 → `queryCount 43457`, `resultsCount 768`.
  That is **~905 base minutes per trading day** (aggregates include extended hours,
  08:00–23:59 UTC). The spec's own 844/day figure understates it by ~7%, which puts a
  55-trading-day `15m`/`1h` window at ~49.8k — inside 0.5% of the ceiling. Size intraday
  lookbacks off **905**, and prefer detecting truncation (`queryCount >= limit`) over
  trusting the arithmetic. `MassiveResponse` in `backend/src/massive.ts` does not
  currently expose `queryCount`/`next_url`.
- **`7/day` and `30/day` grids are built backwards from `to`, not forwards from `from`.**
  Verified with SPY (full history) and ARM (IPO 2023-09-14): both land the same final
  `7/day` bar and step back in exact 7-day multiples. So multi-day bars for different
  symbols align **for free iff every symbol is fetched with an identical `to`** — no
  timestamp snapping needed. This is a correctness dependency, not an optimisation.
  It was **not** verified for `1m`/`15m`/`1h`, where members genuinely have different
  timestamps (no print in a given minute).

## Recurring hazard worth remembering

`marketCycle()` returns exactly **50.0** for any flat input run (DCO/stochastic ranges
collapse to 0 → 50, RSI up=down=0 → 50). Verified by running the real
`backend/src/lib/marketcycle.ts`. Warmup is **15 bars consumed, first valid at index 15**;
the binding chain is DCO's `rollingMax(14) → sma(3)`, *not* `rsi(20) → …` (pandas-style
`ewm(adjust=True)` yields a value from the first observation, so rsi(20) resolves at
index 1). Consequence: any synthetic series that carries a value forward flat produces a
confident-looking neutral MC line rather than a visible gap — a silent-wrong-chart risk
for anything that builds bars by carry-forward.

Related: [[project-watchlists-feature]], [[project-watchlists-snapshot]],
[[review-frontend-test-and-vue-traps]].
