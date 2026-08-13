<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import { timeAgoMs } from '../lib/time';

const props = defineProps<{
    /** Epoch ms of the last successful refresh, or null if there hasn't been one. */
    at: number | null;
    /** Only tick while the owning tab is on screen. */
    active: boolean;
}>();

// The clock lives HERE rather than in WatchlistPanel. A ref that changes every
// second re-renders every component that reads it, and the panel renders up to
// 100 rows per group — so keeping the tick in a one-span component confines the
// churn to the label that actually needs it.
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;
function stop() { if (timer) { clearInterval(timer); timer = null; } }

watch(() => props.active, (on) => {
    stop();
    if (!on) return;
    // Resync on wake: a tab hidden for an hour would otherwise show the stale
    // `now` from when it was last visible until the first tick lands.
    now.value = Date.now();
    timer = setInterval(() => { now.value = Date.now(); }, 1000);
}, { immediate: true });
onBeforeUnmount(stop);

const label = computed(() =>
    props.at === null ? 'not refreshed yet' : `updated ${timeAgoMs(props.at, now.value)}`);
</script>

<template>
    <span class="ago">{{ label }}</span>
</template>

<style scoped>
.ago { font-size: 10px; color: var(--text-dimmer); }
</style>
