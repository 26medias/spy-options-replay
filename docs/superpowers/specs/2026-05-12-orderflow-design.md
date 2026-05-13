# SPY Order Flow Balance Pane — Design Spec

**Date:** 2026-05-12
**Status:** Approved

## Summary

Add a new toggleable pane to the ChartStack that visualises SPY NBBO bid/ask size imbalance as mirrored histogram bars. Bid size grows upward (green), ask size grows downward (red). Available in minute timeframe only; hidden in daily mode.

---

## Architecture

Nine files touched, one new backend route, mirrors the existing MarketCycle pattern throughout.

| File | Change |
|------|--------|
| `backend/src/routes/orderflow.ts` | New route |
| `backend/src/index.ts` | Register route |
| `frontend/src/composables/useApi.ts` | `OrderflowBar` type + `fetchOrderflow` |
| `frontend/src/lib/replay.ts` | `clipOrderflowToCursor` helper |
| `frontend/src/composables/useExplorer.ts` | `orderflow` ref, fire-and-forget fetch in `loadSpy` |
| `frontend/src/composables/useSettings.ts` | `showOrderflow: boolean` persisted setting |
| `frontend/src/lib/chartPanes.ts` | `showOrderflow` visibility + `orderflow` pane slot |
| `frontend/src/components/TopBar.vue` | `OFB` toggle button |
| `frontend/src/App.vue` | Wire `toggle-orderflow` end-to-end |
| `frontend/src/components/ChartStack.vue` | Two mirrored HistogramSeries + `showOrderflow` prop |

New test: `backend/tests/orderflow.test.ts`

---

## Backend Route

**Endpoint:** `GET /orderflow?date=YYYY-MM-DD&timeframe=minute|daily`

**Daily:** Returns `[]` immediately with no upstream call.

**Minute:**
1. Convert `date` to ET timestamps: `gte` = 9:30:00 ET, `lte` = 16:00:00 ET (Unix nanoseconds).
2. Call `GET /v3/quotes/SPY` with `{ timestamp.gte, timestamp.lte, sort: 'asc', limit: 50000 }`.
3. Aggregate ticks into 1-minute buckets (floor timestamp to minute boundary). For each bucket, take the **last** tick's `bid_size` and `ask_size` (end-of-minute snapshot).
4. Return `{ t: unixMs, bid: number, ask: number }[]` — one entry per minute that had at least one quote.

**Response type:**
```ts
type OrderflowBar = { t: number; bid: number; ask: number };
// Response body: OrderflowBar[]
```

**Error handling:** Non-2xx upstream errors propagate as `HTTPException` via the existing `massive()` helper. Missing `date` query param returns `400`.

**Truncation:** 50 000 ticks covers the full 6.5-hour SPY session on most days. On extreme-volume days the response may be silently truncated to the first ~50 k ticks; the frontend handles this gracefully (partial data is displayed, no error).

---

## Frontend Data Layer

### `useApi.ts`
```ts
export type OrderflowBar = { t: number; bid: number; ask: number };

export function fetchOrderflow(
    date: string,
    timeframe: 'minute' | 'daily',
): Promise<OrderflowBar[]>
```

### `useSettings.ts`
Add `showOrderflow: boolean` (default `false`) to the persisted settings shape. `mergeDefaults: true` on `useStorage` ensures existing localStorage values are not broken.

### `useExplorer.ts`
- Add `orderflow = ref<OrderflowBar[]>([])`.
- Add `visibleOrderflow = computed<OrderflowBar[]>(() => clipOrderflowToCursor(orderflow.value, effectiveCursor.value))` — keeps the pane from leaking future data during replay. `clipOrderflowToCursor` filters to bars with `t <= cursor` (same logic as `clipBarsToCursor`).
- In `loadSpy`, after the SPY bars fetch succeeds, fire-and-forget:
  ```ts
  void fetchOrderflow(s.date, s.timeframe)
      .then(data => { if (seq === spySeq) orderflow.value = data; })
      .catch(e => {
          console.warn('[useExplorer] orderflow fetch failed:', e);
          if (seq === spySeq) orderflow.value = [];
      });
  ```
- Clear `orderflow.value = []` at the top of `loadSpy` (before the fetch), same as `mc`.
- Expose `orderflow` and `visibleOrderflow` in the return object. App.vue passes `visibleOrderflow` as the `orderflow` prop to ChartStack.

---

## Chart Pane

### `chartPanes.ts`
```ts
export interface ChartPaneVisibility {
    showSpy:        boolean;
    showVolume:     boolean;
    showMc:         boolean;
    showOption:     boolean;
    showOrderflow:  boolean;  // new
}

export interface ChartPaneLayout {
    spy:        number | null;
    volume:     number | null;
    mcFast:     number | null;
    mcMid:      number | null;
    mcSlow:     number | null;
    option:     number | null;
    orderflow:  number | null;  // new — slotted after option
}
```

### `ChartStack.vue`

**New props:**
```ts
showOrderflow: boolean;
orderflow: OrderflowBar[];
```

**Two HistogramSeries in the same pane**, both assigned to `priceScaleId: 'right'`:
- `ofbBidSeries` — values `+bid_size`, color `rgba(34,197,94,0.65)`
- `ofbAskSeries` — values `-ask_size`, color `rgba(239,68,68,0.65)`

**Symmetric autoscale:** both series share an `autoscaleInfoProvider` returning `{ priceRange: { minValue: -peak, maxValue: +peak } }` where `peak = max(maxBid, maxAsk)` across the current dataset. Recomputed in `applyOrderflowData()`.

**Zero baseline:** a `createPriceLine({ price: 0, ... axisLabelVisible: false })` on the bid series anchors the visual midpoint.

**Lifecycle:** `mountOrderflowSeries()` / `applyOrderflowData()` follow the same mount/apply split used by volume and MC. `watch(() => props.showOrderflow, () => rebuildChart())` follows the existing pattern.

---

## TopBar Toggle

- Button label: **`OFB`** (Order Flow Balance), same style as `VOL` / `MC`.
- Emits: `toggle-orderflow` (no payload).
- Active state bound to `showOrderflow` prop passed from `App.vue`.

---

## Wiring in `App.vue`

- Handle `toggle-orderflow` → flip `settings.showOrderflow`.
- Pass `showOrderflow` and `orderflow` as props to `ChartStack`.

---

## Testing

`backend/tests/orderflow.test.ts` — using `app.request()` + `vi.spyOn(global, 'fetch')`:
- **Minute mode:** mock a `/v3/quotes/SPY` response with a handful of ticks across three minute windows; assert the route returns exactly three aggregated bars with correct `t`, `bid`, `ask`.
- **Daily mode:** assert the route returns `[]` without calling `fetch`.
- **Missing date param:** assert `400`.

Pattern copied from `backend/tests/marketcycle-route.test.ts`.

---

## Out of Scope

- Daily mode data (returns `[]`; pane hidden when `timeframe === 'daily'`).
- Pagination for extreme-volume days (50 k tick limit accepted).
