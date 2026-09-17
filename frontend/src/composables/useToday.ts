import { readonly, ref } from 'vue';
import { createGlobalState, useEventListener } from '@vueuse/core';
import { maxAvailableDate, minAvailableDate } from '../lib/time';

/** How often the date bounds are re-derived from the wall clock. */
export const TODAY_POLL_MS = 60_000;

/**
 * The selectable date range, as REACTIVE state that follows the wall clock.
 *
 * `computed(() => maxAvailableDate())` looks reactive but is not: it reads no
 * ref, so Vue caches the value from component setup forever. An app opened
 * yesterday then refuses today's date until it is restarted.
 *
 * One global timer serves every top bar. Focus and visibility re-check at once,
 * because a timer in a hidden or suspended window can be throttled for hours —
 * the user coming back the next morning must not wait out a poll to pick today.
 */
export const useToday = createGlobalState(() => {
    const maxDate = ref(maxAvailableDate());
    const minDate = ref(minAvailableDate());

    function refresh() {
        // Assigning an unchanged string does not trigger watchers, so the
        // per-minute poll is free for every consumer on all but one tick a day.
        maxDate.value = maxAvailableDate();
        minDate.value = minAvailableDate();
    }

    setInterval(refresh, TODAY_POLL_MS);
    if (typeof window !== 'undefined') {
        useEventListener(window, 'focus', refresh);
        useEventListener(document, 'visibilitychange', refresh);
    }

    return { maxDate: readonly(maxDate), minDate: readonly(minDate), refresh };
});
