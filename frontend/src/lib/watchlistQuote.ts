export type QuoteLike = {
	price: number | null;
	open: number | null;
	prevClose: number | null;
	dayClose: number | null;
};
export type MarketLike = { market: string; earlyHours: boolean; afterHours: boolean };
export type Metric = {
	value: number | null;
	display: string;
	sign: -1 | 0 | 1;
	/** The same move in dollars PER SHARE, against the same base as `value`. */
	delta: number | null;
};

const EMPTY: Metric = { value: null, display: '—', sign: 0, delta: null };

// Build a Metric from a move and the base it is measured against. Taking both
// rather than a ready-made ratio is what keeps the percentage and the dollar
// delta on the same base: dayChange measures from the session open but falls
// back to prevClose before the bell, and a separately-computed dollar figure
// would silently pick the wrong one on exactly those mornings.
//
// sign is derived from the ROUNDED percent, so -0.0001 renders a neutral
// "0.0%", not a red zero.
function metric(delta: number, base: number): Metric {
	const ratio = delta / base;
	const pct = Math.round(ratio * 1000) / 10; // one decimal place
	const sign: -1 | 0 | 1 = pct > 0 ? 1 : pct < 0 ? -1 : 0;
	const display = `${sign > 0 ? '+' : ''}${pct.toFixed(1)}%`;
	return { value: ratio, display, sign, delta };
}

export function dayChange(q: QuoteLike, s: MarketLike): Metric {
	// Before the opening bell the regular-session open/close aren't published yet (day.o/day.c
	// come back 0), so the headline change would be a blank dash. Surface the pre-market move
	// (last print vs prior close) instead — that's the number that matters at this hour.
	if (s.earlyHours) return preMarket(q, s);
	const ref = s.market === 'open' ? q.price : q.dayClose;
	if (ref == null || !q.open) return EMPTY;
	return metric(ref - q.open, q.open);
}

export function preMarket(q: QuoteLike, s: MarketLike): Metric {
	if (!q.prevClose) return EMPTY;
	if (s.earlyHours) {
		// Before the first pre-market trade, price falls back to prevClose — show — not a fake 0.0%.
		if (q.price == null || q.price === q.prevClose) return EMPTY;
		return metric(q.price - q.prevClose, q.prevClose);
	}
	if (q.open == null) return EMPTY;
	return metric(q.open - q.prevClose, q.prevClose);
}

export function afterMarket(q: QuoteLike, s: MarketLike): Metric {
	if (!s.afterHours || q.price == null || !q.dayClose) return EMPTY;
	return metric(q.price - q.dayClose, q.dayClose);
}
