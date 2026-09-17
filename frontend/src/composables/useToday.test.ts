import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick, watch } from 'vue';

// 2026-09-16 23:59 ET (EDT, UTC-4) — one minute before the rollover to Thursday.
const WED_2359_ET = new Date('2026-09-17T03:59:00Z');

async function freshToday() {
    // createGlobalState caches per module instance; a fresh import per test
    // keeps one test's timer and clock from leaking into the next.
    vi.resetModules();
    return (await import('./useToday')).useToday();
}

describe('useToday', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('moves maxDate to the new day on its own after the ET rollover', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(WED_2359_ET);
        const { maxDate, minDate } = await freshToday();
        expect(maxDate.value).toBe('2026-09-16');
        expect(minDate.value).toBe('2021-09-16');

        const seen: string[] = [];
        watch(maxDate, (v) => seen.push(v));

        vi.advanceTimersByTime(2 * 60_000);   // wall clock AND timers: now Thu 00:01 ET
        await nextTick();
        expect(maxDate.value).toBe('2026-09-17');
        expect(minDate.value).toBe('2021-09-17');
        expect(seen).toEqual(['2026-09-17']);
    });

    it('re-checks immediately when the window regains focus', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(WED_2359_ET);
        const { maxDate } = await freshToday();

        // A suspended machine: the clock jumps a whole night but no timer fires.
        vi.setSystemTime(new Date('2026-09-17T13:00:00Z'));
        expect(maxDate.value).toBe('2026-09-16');
        window.dispatchEvent(new Event('focus'));
        expect(maxDate.value).toBe('2026-09-17');
    });

    it('keeps a weekend pinned to the previous Friday', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-19T03:59:00Z'));  // Fri 23:59 ET
        const { maxDate } = await freshToday();
        expect(maxDate.value).toBe('2026-09-18');
        vi.advanceTimersByTime(2 * 60_000);                  // Sat 00:01 ET
        expect(maxDate.value).toBe('2026-09-18');
    });
});
