import { Hono } from 'hono';
import { massive, todayISO, type Bar } from '../massive.js';
import { marketCycle } from '../lib/marketcycle.js';

export const marketcycle = new Hono();

type Tier = 'fast' | 'mid' | 'slow';

interface TierSpec {
    path: (start: string, end: string) => string;
    /** Range start, given the user-requested `date`. */
    rangeStart: (date: string) => string;
    /** Range end. */
    rangeEnd: (date: string) => string;
    /** True when the tier is at the chart's native cadence and should be
     *  hard-trimmed to date_start. False keeps a single carry-in entry. */
    nativeCadence: boolean;
}

function isoMinusDays(date: string, days: number): string {
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
}

function isoMinusMonths(date: string, months: number): string {
    const d = new Date(date + 'T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().slice(0, 10);
}

const SPECS: Record<'minute' | 'daily', Record<Tier, TierSpec>> = {
    minute: {
        fast: {
            path: (s, e) => `/v2/aggs/ticker/SPY/range/1/minute/${s}/${e}`,
            rangeStart: (d) => isoMinusDays(d, 2),  // ~1 trading day, padded for weekends
            rangeEnd:   (d) => d,
            nativeCadence: true,
        },
        mid: {
            path: (s, e) => `/v2/aggs/ticker/SPY/range/5/minute/${s}/${e}`,
            rangeStart: (d) => isoMinusDays(d, 5),  // ~3 trading days padded
            rangeEnd:   (d) => d,
            nativeCadence: false,
        },
        slow: {
            path: (s, e) => `/v2/aggs/ticker/SPY/range/15/minute/${s}/${e}`,
            rangeStart: (d) => isoMinusDays(d, 11), // ~7 trading days padded
            rangeEnd:   (d) => d,
            nativeCadence: false,
        },
    },
    daily: {
        fast: {
            path: (s, e) => `/v2/aggs/ticker/SPY/range/1/day/${s}/${e}`,
            rangeStart: (d) => isoMinusMonths(d, 6),
            rangeEnd:   (_) => todayISO(),
            nativeCadence: true,
        },
        mid: {
            path: (s, e) => `/v2/aggs/ticker/SPY/range/1/week/${s}/${e}`,
            rangeStart: (d) => isoMinusMonths(d, 24),
            rangeEnd:   (_) => todayISO(),
            nativeCadence: false,
        },
        slow: {
            path: (s, e) => `/v2/aggs/ticker/SPY/range/1/month/${s}/${e}`,
            rangeStart: (d) => isoMinusMonths(d, 96),
            rangeEnd:   (_) => todayISO(),
            nativeCadence: false,
        },
    },
};

/** date_start = midnight UTC of `date` in ms. */
function dateStartMs(date: string): number {
    return Date.parse(date + 'T00:00:00Z');
}

/** Compute MC for a tier and trim per the spec. */
async function fetchTier(
    spec: TierSpec,
    date: string,
    dateStart: number,
): Promise<{ t: number; v: number }[]> {
    const start = spec.rangeStart(date);
    const end = spec.rangeEnd(date);
    let bars: Bar[] = [];
    try {
        const data = await massive<Bar>(spec.path(start, end), {
            limit: 50000,
            sort: 'asc',
            adjusted: 'true',
        });
        bars = data.results ?? [];
    } catch (err) {
        console.warn('[marketcycle] tier fetch failed:', err);
        return [];
    }
    if (bars.length === 0) return [];

    const opens = bars.map((b) => b.o);
    const mc = marketCycle(opens);

    const points: { t: number; v: number }[] = [];
    for (let i = 0; i < bars.length; i++) {
        const v = mc[i];
        if (Number.isNaN(v)) continue;
        points.push({ t: bars[i].t, v });
    }

    if (spec.nativeCadence) {
        return points.filter((p) => p.t >= dateStart);
    }

    // HTF tier: keep all points with t >= dateStart, plus exactly one
    // "carry-in" point — the most-recent point with t < dateStart.
    let carryInIdx = -1;
    for (let i = 0; i < points.length; i++) {
        if (points[i].t < dateStart) carryInIdx = i;
        else break;
    }
    if (carryInIdx === -1) {
        return points.filter((p) => p.t >= dateStart);
    }
    return points.slice(carryInIdx);
}

marketcycle.get('/', async (c) => {
    const date = c.req.query('date');
    const tf = c.req.query('timeframe') ?? 'daily';
    if (!date) return c.json({ message: 'date required' }, 400);
    if (tf !== 'minute' && tf !== 'daily') {
        return c.json({ message: 'timeframe must be minute or daily' }, 400);
    }

    const dateStart = dateStartMs(date);
    if (Number.isNaN(dateStart)) {
        return c.json({ message: 'date must be YYYY-MM-DD' }, 400);
    }

    const specs = SPECS[tf as 'minute' | 'daily'];

    const [fast, mid, slow] = await Promise.all([
        fetchTier(specs.fast, date, dateStart),
        fetchTier(specs.mid, date, dateStart),
        fetchTier(specs.slow, date, dateStart),
    ]);

    return c.json({ fast, mid, slow });
});
