import { computed, ref, watch } from 'vue';
import { createGlobalState, useDocumentVisibility } from '@vueuse/core';

export { LIVE_INTERVALS_MS, LIVE_MS_DEFAULT } from '../lib/liveIntervals';

/**
 * How often the clock wakes up. Every registered tab is checked against its OWN
 * interval on each wake, so one timer serves every cadence.
 *
 * Per-tab timers were considered and rejected: three tabs watching the same
 * symbol drift out of phase, so the "refreshed N ago" readouts disagree over
 * identical data. A single base tick keeps them aligned, and a 5s wakeup that
 * usually finds nothing due costs nothing.
 */
export const CLOCK_BASE_MS = 5_000;

type Entry = {
    tick: () => Promise<void>;
    /** A GETTER, never a captured value — the user can change cadence while live. */
    intervalMs: () => number;
    lastRanAt: number;
    running: boolean;
};

export const useLiveClock = createGlobalState(() => {
    const entries = new Map<string, Entry>();
    const count = ref(0);
    const liveCount = computed(() => count.value);
    const visibility = useDocumentVisibility();

    let timer: ReturnType<typeof setTimeout> | null = null;

    function clearTimer() {
        if (timer) { clearTimeout(timer); timer = null; }
    }

    async function runDue() {
        const now = Date.now();
        const due: Entry[] = [];
        for (const e of entries.values()) {
            // `running` is the clock's own overlap guard. A tab may ALSO refuse a
            // tick for its own reasons (a load in flight, a pending debounce);
            // that guard belongs in the tab, not here.
            if (e.running) continue;
            if (now - e.lastRanAt >= e.intervalMs()) due.push(e);
        }
        // allSettled, and each tick individually caught: an unhandled rejection
        // would escape the timer callback, and since the next timeout is
        // scheduled from completion the clock would never re-arm — every live
        // tab silently freezes while its toggle stays lit.
        await Promise.allSettled(due.map(async (e) => {
            e.running = true;
            try {
                await e.tick();
            } catch {
                // The tab owns surfacing its own failure; the clock only keeps ticking.
            } finally {
                e.running = false;
                e.lastRanAt = Date.now();
            }
        }));
    }

    function schedule() {
        // Guard, not an assumption: register() and the visibility watcher both
        // want to start the clock, and without this a second caller adds a
        // parallel timer chain. That is indistinguishable from correct with one
        // registered tab, and doubles the tick rate per extra tab.
        if (timer || entries.size === 0 || visibility.value !== 'visible') return;
        timer = setTimeout(async () => {
            timer = null;
            try {
                await runDue();
            } finally {
                schedule();   // from COMPLETION, never setInterval: a slow tick
                              // would otherwise queue wakeups unboundedly.
            }
        }, CLOCK_BASE_MS);
    }

    function registerLiveTab(
        id: string,
        tick: () => Promise<void>,
        intervalMs: () => number,
    ): () => void {
        // lastRanAt = now, so registering does not immediately fire: the caller
        // does its own first fetch on toggle-on, which is the visible feedback
        // the user expects from clicking the button.
        entries.set(id, { tick, intervalMs, lastRanAt: Date.now(), running: false });
        count.value = entries.size;
        schedule();

        let done = false;
        return () => {
            if (done) return;   // idempotent: inactive-unregister and scope
            done = true;        // dispose both hold this closure.
            entries.delete(id);
            count.value = entries.size;
            if (entries.size === 0) clearTimer();
        };
    }

    /** Runs every due tab now and restarts the cadence from this instant. */
    async function tickNow() {
        clearTimer();
        for (const e of entries.values()) e.lastRanAt = 0;
        await runDue();
        schedule();
    }

    // Window hidden stops the clock outright — a minimised app must not poll all
    // night. On unhide we fetch immediately rather than waiting out a full
    // cadence, which after an 8-hour minimise would show stale data for minutes.
    watch(visibility, (v) => {
        if (v === 'visible') void tickNow();
        else clearTimer();
    });

    return { registerLiveTab, liveCount, tickNow, visibility };
});
