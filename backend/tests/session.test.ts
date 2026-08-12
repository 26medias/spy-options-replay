import { describe, it, expect } from 'vitest';
import { etMinutes, inSession, filterSession } from '../src/lib/session.js';
import type { Bar } from '../src/massive.js';

const bar = (t: number): Bar => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 });
const ms = (iso: string) => Date.parse(iso);

describe('etMinutes', () => {
    it('converts to minutes since ET midnight on both sides of DST', () => {
        expect(etMinutes(ms('2026-08-07T13:30:00Z'))).toBe(9 * 60 + 30);  // EDT, UTC-4
        expect(etMinutes(ms('2026-01-15T14:30:00Z'))).toBe(9 * 60 + 30);  // EST, UTC-5
    });
    it('reads ET midnight as 0, not 1440', () => {
        expect(etMinutes(ms('2026-08-07T04:00:00Z'))).toBe(0);
    });
});

describe('inSession', () => {
    it('keeps 09:30 and excludes 16:00 for minute timeframes', () => {
        expect(inSession(ms('2026-08-07T13:30:00Z'), '1m')).toBe(true);   // 09:30 ET
        expect(inSession(ms('2026-08-07T19:59:00Z'), '1m')).toBe(true);   // 15:59 ET
        expect(inSession(ms('2026-08-07T20:00:00Z'), '1m')).toBe(false);  // 16:00 ET
        expect(inSession(ms('2026-08-07T13:29:00Z'), '1m')).toBe(false);  // 09:29 ET
        expect(inSession(ms('2026-08-07T12:00:00Z'), '15m')).toBe(false); // 08:00 ET
    });
    it('keeps the 09:00 ET hourly bar, which contains the open', () => {
        expect(inSession(ms('2026-08-07T13:00:00Z'), '1h')).toBe(true);   // 09:00 ET
        expect(inSession(ms('2026-08-07T12:00:00Z'), '1h')).toBe(false);  // 08:00 ET
        expect(inSession(ms('2026-08-07T19:00:00Z'), '1h')).toBe(true);   // 15:00 ET
        expect(inSession(ms('2026-08-07T20:00:00Z'), '1h')).toBe(false);  // 16:00 ET
    });
    it('passes everything through for day-based timeframes', () => {
        for (const tf of ['1d', '7d', '30d'] as const) {
            expect(inSession(ms('2026-08-07T04:00:00Z'), tf)).toBe(true);
        }
    });
});

describe('filterSession', () => {
    it('drops extended-hours bars and preserves order', () => {
        const bars = [
            bar(ms('2026-08-07T12:00:00Z')),  // 08:00 ET — pre
            bar(ms('2026-08-07T13:30:00Z')),  // 09:30 ET — in
            bar(ms('2026-08-07T18:00:00Z')),  // 14:00 ET — in
            bar(ms('2026-08-07T22:00:00Z')),  // 18:00 ET — post
        ];
        const out = filterSession(bars, '1m');
        expect(out).toHaveLength(2);
        expect(out.map((b) => b.t)).toEqual([bars[1].t, bars[2].t]);
    });
    it('is identity for day timeframes', () => {
        const bars = [bar(ms('2026-08-07T04:00:00Z')), bar(ms('2026-08-08T04:00:00Z'))];
        expect(filterSession(bars, '1d')).toHaveLength(2);
    });

    it('filters a realistic 1m load without blocking the event loop', () => {
        // 100 members × 14 days × ~900 raw bars is the real shape of a 1m index
        // request. An Intl call per bar costs ~1.1s here, which stalls the
        // concurrent /series fetch too.
        const day = ms('2026-08-07T08:00:00Z');
        const bars = Array.from({ length: 200_000 }, (_, i) => bar(day + i * 60_000));
        const t0 = performance.now();
        filterSession(bars, '1m');
        expect(performance.now() - t0).toBeLessThan(500);
    });
});
