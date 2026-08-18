import { describe, it, expect } from 'vitest';
import { dayChange, preMarket, afterMarket, type QuoteLike } from './watchlistQuote';

const OPEN   = { market: 'open',            earlyHours: false, afterHours: false };
const PRE    = { market: 'extended-hours',  earlyHours: true,  afterHours: false };
const AFTER  = { market: 'extended-hours',  earlyHours: false, afterHours: true  };
const CLOSED = { market: 'closed',          earlyHours: false, afterHours: false };

describe('dayChange', () => {
	it('uses live price during regular hours', () => {
		const q: QuoteLike = { price: 101, open: 100, prevClose: 99, dayClose: 101 };
		expect(dayChange(q, OPEN)).toMatchObject({ display: '+1.0%', sign: 1 });
	});
	it('freezes at dayClose after hours (ignores the AH price drift)', () => {
		const q: QuoteLike = { price: 100.5, open: 100, prevClose: 99, dayClose: 101 };
		// (101 - 100)/100 = +1.0%, NOT (100.5-100)/100
		expect(dayChange(q, AFTER)).toMatchObject({ display: '+1.0%' });
	});
	it('is — when open is missing', () => {
		const q: QuoteLike = { price: 100, open: null, prevClose: 99, dayClose: null };
		expect(dayChange(q, CLOSED)).toMatchObject({ display: '—', sign: 0 });
	});
	it('surfaces the pre-market move before the opening bell (no regular-session open yet)', () => {
		const q: QuoteLike = { price: 102, open: null, prevClose: 100, dayClose: null };
		expect(dayChange(q, PRE)).toMatchObject({ display: '+2.0%', sign: 1 });
	});
	it('is — in pre-market before the first trade (price still at prevClose)', () => {
		const q: QuoteLike = { price: 100, open: null, prevClose: 100, dayClose: null };
		expect(dayChange(q, PRE)).toMatchObject({ display: '—', sign: 0 });
	});
});

describe('preMarket', () => {
	it('is live during pre-market', () => {
		const q: QuoteLike = { price: 102, open: null, prevClose: 100, dayClose: null };
		expect(preMarket(q, PRE)).toMatchObject({ display: '+2.0%' });
	});
	it('is the frozen gap once open is known', () => {
		const q: QuoteLike = { price: 105, open: 101, prevClose: 100, dayClose: 104 };
		expect(preMarket(q, OPEN)).toMatchObject({ display: '+1.0%' });
	});
	it('is — before pre-market with no open', () => {
		const q: QuoteLike = { price: 100, open: null, prevClose: 100, dayClose: null };
		expect(preMarket(q, CLOSED)).toMatchObject({ display: '—' });
	});
	it('is — when prevClose is missing (guards the NaN path)', () => {
		const q: QuoteLike = { price: 100, open: null, prevClose: null, dayClose: null };
		expect(preMarket(q, PRE)).toMatchObject({ display: '—' });
	});
	it('is — in pre-market before the first trade (price still at prevClose)', () => {
		const q: QuoteLike = { price: 100, open: null, prevClose: 100, dayClose: null };
		expect(preMarket(q, PRE)).toMatchObject({ display: '—' });
	});
});

describe('afterMarket', () => {
	it('shows the AH move only when afterHours', () => {
		const q: QuoteLike = { price: 100.5, open: 100, prevClose: 99, dayClose: 101 };
		expect(afterMarket(q, AFTER)).toMatchObject({ sign: -1 });
	});
	it('is — during pre-market even though market !== open', () => {
		const q: QuoteLike = { price: 102, open: null, prevClose: 100, dayClose: null };
		expect(afterMarket(q, PRE)).toMatchObject({ display: '—' });
	});
	it('is — on a fully closed day (no dayClose)', () => {
		const q: QuoteLike = { price: 99, open: null, prevClose: 99, dayClose: null };
		expect(afterMarket(q, CLOSED)).toMatchObject({ display: '—' });
	});
	it('is — during regular hours', () => {
		const q: QuoteLike = { price: 101, open: 100, prevClose: 99, dayClose: 101 };
		expect(afterMarket(q, OPEN)).toMatchObject({ display: '—' });
	});
	it('is — after-hours when dayClose is missing', () => {
		const q: QuoteLike = { price: 101, open: null, prevClose: 99, dayClose: null };
		expect(afterMarket(q, AFTER)).toMatchObject({ display: '—' });
	});
});

describe('delta', () => {
	it('is the same move in dollars per share, on the same base as the percent', () => {
		const q: QuoteLike = { price: 101, open: 100, prevClose: 99, dayClose: 101 };
		expect(dayChange(q, OPEN).delta).toBeCloseTo(1, 10);
	});
	it('is measured against prevClose before the bell, where the percent is too', () => {
		// The base switches with the session; a delta derived from open would be
		// NaN here and one derived from dayClose would contradict the +2.0%.
		const q: QuoteLike = { price: 102, open: null, prevClose: 100, dayClose: null };
		const m = dayChange(q, PRE);
		expect(m.display).toBe('+2.0%');
		expect(m.delta).toBeCloseTo(2, 10);
	});
	it('follows dayClose after hours, like the frozen percent does', () => {
		const q: QuoteLike = { price: 100.5, open: 100, prevClose: 99, dayClose: 101 };
		expect(dayChange(q, AFTER).delta).toBeCloseTo(1, 10);
		expect(afterMarket(q, AFTER).delta).toBeCloseTo(-0.5, 10);
	});
	it('is null wherever the metric is —', () => {
		const q: QuoteLike = { price: 100, open: null, prevClose: 99, dayClose: null };
		expect(dayChange(q, CLOSED).delta).toBeNull();
	});
});

describe('sign vs rounding', () => {
	it('renders a tiny negative as a neutral 0.0%', () => {
		const q: QuoteLike = { price: 100 - 0.0001, open: 100, prevClose: 99, dayClose: 100 - 0.0001 };
		const m = dayChange(q, OPEN);
		expect(m.display).toBe('0.0%');
		expect(m.sign).toBe(0);
	});
});
