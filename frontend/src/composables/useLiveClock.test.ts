import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Every timer test here uses advanceTimersByTimeAsync. Naive advanceTimersByTime
// fires exactly ONE tick against a completion-scheduled recursion, because the
// microtask that reschedules never flushes — which makes every test in this file
// pass on every implementation, correct or not.

async function fresh() {
    vi.resetModules();
    return import('./useLiveClock');
}

describe('useLiveClock', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('honours a DIFFERENT interval per tab from one clock', async () => {
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        const fast = vi.fn().mockResolvedValue(undefined);
        const slow = vi.fn().mockResolvedValue(undefined);

        c.registerLiveTab('fast', fast, () => 15_000);
        c.registerLiveTab('slow', slow, () => 60_000);

        await vi.advanceTimersByTimeAsync(150_000);
        expect(fast).toHaveBeenCalledTimes(10);
        expect(slow).toHaveBeenCalledTimes(2);
    });

    it('picks up a cadence change without re-registering', async () => {
        // Red if the implementation captures intervalMs at registration: changing
        // the cadence would then only take effect after a tab reload.
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        const tick = vi.fn().mockResolvedValue(undefined);
        let ms = 60_000;
        c.registerLiveTab('a', tick, () => ms);

        await vi.advanceTimersByTimeAsync(60_000);
        expect(tick).toHaveBeenCalledTimes(1);

        ms = 15_000;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(tick).toHaveBeenCalledTimes(5);   // 1 + 4
    });

    it('ticks each of TWO tabs exactly the right number of times', async () => {
        // TWO tabs, not one, and this is load-bearing. A mutant that drops the
        // `if (timer)` guard in schedule() is IDENTICAL to the reference with one
        // tab ([5] vs [5]) and only separates with two ([5,5] vs [10,10]). In the
        // app that mutant multiplies the tick rate by the number of live tabs.
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        const a = vi.fn().mockResolvedValue(undefined);
        const b = vi.fn().mockResolvedValue(undefined);
        c.registerLiveTab('a', a, () => 30_000);
        c.registerLiveTab('b', b, () => 30_000);

        await vi.advanceTimersByTimeAsync(150_000);
        expect([a.mock.calls.length, b.mock.calls.length]).toEqual([5, 5]);
    });

    it('keeps ticking after a tick REJECTS', async () => {
        // The next timeout is scheduled from completion, so an unhandled
        // rejection means schedule() never re-arms: every live tab silently
        // freezes while its toggle stays lit and the "N ago" counter keeps going.
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        const tick = vi.fn()
            .mockRejectedValueOnce(new Error('upstream 502'))
            .mockResolvedValue(undefined);
        c.registerLiveTab('a', tick, () => 30_000);

        await vi.advanceTimersByTimeAsync(150_000);
        expect(tick).toHaveBeenCalledTimes(5);
    });

    it('does not overlap ticks when one runs longer than the interval', async () => {
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        let concurrent = 0;
        let maxConcurrent = 0;
        const tick = vi.fn().mockImplementation(async () => {
            concurrent += 1;
            maxConcurrent = Math.max(maxConcurrent, concurrent);
            await new Promise((r) => setTimeout(r, 90_000));   // 3× the interval
            concurrent -= 1;
        });
        c.registerLiveTab('a', tick, () => 30_000);

        await vi.advanceTimersByTimeAsync(300_000);
        expect(maxConcurrent).toBe(1);
    });

    it('stops ticking a tab once it unregisters, idempotently', async () => {
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        const tick = vi.fn().mockResolvedValue(undefined);
        const off = c.registerLiveTab('a', tick, () => 30_000);

        await vi.advanceTimersByTimeAsync(60_000);
        expect(tick).toHaveBeenCalledTimes(2);

        off();
        off();   // inactive-unregister and scope dispose both hold this closure
        await vi.advanceTimersByTimeAsync(120_000);
        expect(tick).toHaveBeenCalledTimes(2);
        expect(c.liveCount.value).toBe(0);
    });

    it('counts registered tabs', async () => {
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        const off = c.registerLiveTab('a', vi.fn().mockResolvedValue(undefined), () => 30_000);
        c.registerLiveTab('b', vi.fn().mockResolvedValue(undefined), () => 30_000);
        expect(c.liveCount.value).toBe(2);
        off();
        expect(c.liveCount.value).toBe(1);
    });

    // ---- invariants the obvious tests above CANNOT see -------------------
    // Each of the four below exists because a mutation survived the first draft
    // of this file. The tick COUNT is gated by lastRanAt, so several real
    // defects leave it untouched; these assert the thing that actually breaks.

    it('runs exactly ONE timer chain, and none once every tab unregisters', async () => {
        // A dropped `if (timer)` guard in schedule() spawns a PARALLEL chain.
        // Tick counts stay correct (lastRanAt gates them) but clearTimer() can
        // only cancel one, so the app is left waking forever with nothing to do.
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        const offA = c.registerLiveTab('a', vi.fn().mockResolvedValue(undefined), () => 30_000);
        const offB = c.registerLiveTab('b', vi.fn().mockResolvedValue(undefined), () => 30_000);
        expect(vi.getTimerCount()).toBe(1);
        offA(); offB();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('produces NO unhandled rejection when a tick rejects', async () => {
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        const seen: unknown[] = [];
        const onUnhandled = (r: unknown) => seen.push(r);
        // Reached through globalThis rather than the `process` global: the
        // frontend tsconfig has no node types, and one test is not worth a
        // dependency.
        const { process: proc } = globalThis as unknown as {
            process: {
                on(e: string, f: (r: unknown) => void): void;
                off(e: string, f: (r: unknown) => void): void;
            };
        };
        proc.on('unhandledRejection', onUnhandled);
        try {
            c.registerLiveTab('a', vi.fn().mockRejectedValue(new Error('upstream 502')), () => 30_000);
            await vi.advanceTimersByTimeAsync(90_000);
            await Promise.resolve();
        } finally {
            proc.off('unhandledRejection', onUnhandled);
        }
        expect(seen).toEqual([]);
    });

    it('tickNow does not double-run a tab whose scheduled tick is still in flight', async () => {
        // This is the ONLY path that reaches the overlap guard: the scheduled
        // pass is self-serialising (schedule() runs in the finally, after
        // runDue resolves), so without tickNow the guard is dead code.
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        let concurrent = 0;
        let maxConcurrent = 0;
        const tick = vi.fn().mockImplementation(async () => {
            concurrent += 1;
            maxConcurrent = Math.max(maxConcurrent, concurrent);
            await new Promise((r) => setTimeout(r, 90_000));
            concurrent -= 1;
        });
        c.registerLiveTab('a', tick, () => 30_000);

        await vi.advanceTimersByTimeAsync(30_000);   // scheduled tick starts, pending
        void c.tickNow();                            // races it
        await vi.advanceTimersByTimeAsync(1_000);
        expect(maxConcurrent).toBe(1);
    });

    it('a STALE unregister closure cannot evict a re-registered tab', async () => {
        // Re-registering the same id hands out a NEW closure. The old one must
        // not delete the new entry, or toggling Live off-and-on and then letting
        // the first tab deactivate silently kills the live tab the user is on.
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        const first = vi.fn().mockResolvedValue(undefined);
        const second = vi.fn().mockResolvedValue(undefined);

        const offFirst = c.registerLiveTab('a', first, () => 30_000);
        offFirst();
        c.registerLiveTab('a', second, () => 30_000);

        offFirst();                                  // stale: must be a no-op
        await vi.advanceTimersByTimeAsync(60_000);
        expect(second).toHaveBeenCalledTimes(2);
        expect(c.liveCount.value).toBe(1);
    });

    it('tickNow fires immediately and restarts the cadence from that instant', async () => {
        // D7: toggling Live on, and unhiding after a long minimise, must not wait
        // out a full cadence before showing anything.
        const { useLiveClock } = await fresh();
        const c = useLiveClock();
        const tick = vi.fn().mockResolvedValue(undefined);
        c.registerLiveTab('a', tick, () => 300_000);

        await c.tickNow();
        expect(tick).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(299_000);
        expect(tick).toHaveBeenCalledTimes(1);   // cadence restarted, not resumed
        await vi.advanceTimersByTimeAsync(2_000);
        expect(tick).toHaveBeenCalledTimes(2);
    });
});
