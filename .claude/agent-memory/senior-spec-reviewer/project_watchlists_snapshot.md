---
name: project-watchlists-snapshot
description: Watchlists feature design + the Massive/Polygon snapshot field semantics its % metrics depend on (some unverified live)
metadata:
  type: project
---

Watchlists feature (spec: docs/superpowers/specs/2026-07-11-watchlists-design.md, Approved 2026-07-11, production-bound). Symbol rows show current price + 3 percentages from a LIVE snapshot, independent of the replay Date. Percentage math lives in a tested frontend `lib/watchlistQuote.ts` (frontend owns number math, per app convention). New backend routes `/quotes` (thin proxy over Massive snapshot + `/v1/marketstatus/now`) and `/watchlists` (Postgres CRUD, localStorage fallback).

**Massive is Polygon-compatible. Snapshot field semantics (load-bearing for the % metrics):**
- Endpoint `/v2/snapshot/locale/us/markets/stocks/tickers` returns per ticker `day{o,h,l,c}`, `min{o,h,l,c}`, `prevDay{o,h,l,c}`, `todaysChange`, `updated` (ns ts, 0 = no trades). Payload key is `tickers[]`, NOT `results` — so the generic `massive()` helper's `MassiveResponse.results` type does not fit; the route must read `data.tickers` (cast).
- `min` updates during extended hours (pre/after); `day` is the regular-session aggregate and is ALL ZERO pre-open, on weekends/holidays.
- CONFIRMED quirk: Polygon-style `todaysChange = day.c - prevDay.c`, so pre-open (day.c=0) it equals `-prevClose` (garbage). => spec correctly IGNORES `todaysChange` and hand-computes with 0→null guards. This is right, not a mistake.
- **UNVERIFIED, must confirm live (the biggest correctness risk):** whether `day.o` == 09:30 regular open and `day.c` stays FROZEN at the 16:00 close during after-hours/overnight (vs drifting with extended-hours trades). The after-market metric `(min.c - day.c)/day.c` and any "regular-session" number depend on this. If day.c drifts, after-market is silently wrong.
- **ALSO load-bearing but omitted from the spec's verification gate:** the LIVE pre-market metric `(min.c - prevClose)/prevClose` and the after-market metric both require `min.c` to actually update with pre-market (04:00-09:30) and after-hours (16:00-20:00) trades. If `min.c` stays at prevClose/0 in extended hours, the marquee "live pre-market" feature silently shows 0.0% or —. The gate must verify min.c moves in BOTH extended windows, not just day.o/day.c.
- Exact reset timing of `day`/`min` back to 0 after 20:00 ET (Fri 20:00 vs Sun vs Mon open) is unknown — affects whether a stale AH% shows overnight/weekend.

**Why:** These behaviors are external-API facts not in the repo/CLAUDE.md and are the crux of every quotes-correctness review.
**How to apply:** When reviewing `/quotes`, `watchlistQuote.ts`, or any snapshot use, re-check these; treat the day.c-frozen assumption as unproven until verified during live market hours.

Key spec metric formulas under review: dayChange `(price-day.o)/day.o` (from OPEN not prevClose — decomposition gap+intraday, deliberate), preMarket `(day.o-prevDay.c)/prevDay.c` (overnight GAP, only shows post-open — mislabeled, no live pre-market number), afterMarket `(price-day.c)/day.c` shown when `market!=='open'`. price = first non-zero of `min.c → day.c → prevDay.c`.
