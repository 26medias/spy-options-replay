<script setup lang="ts">
import type { Tab } from '../composables/useTabs';
defineProps<{ tab: Tab; isActive: boolean }>();
</script>

<template>
    <div class="watchlist-tab">
        <p>Watchlist workspace — coming in the next phase.</p>
    </div>
</template>

<style scoped>
.watchlist-tab {
    flex: 1; display: grid; place-items: center;
    color: var(--text-dimmer); background: var(--surface);
    border: 1px dashed var(--border); border-radius: var(--r); margin: 12px;
}
</style>
