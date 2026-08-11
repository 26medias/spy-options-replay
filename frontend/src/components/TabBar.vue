<script setup lang="ts">
import { ref } from 'vue';
import { useTabs, type Tab } from '../composables/useTabs';
import type { TabKind } from '../composables/useDesktop';

defineProps<{ tabs: Tab[]; activeId: string | null }>();
const emit = defineEmits<{ select: [string]; close: [string]; create: [TabKind] }>();

const tabsStore = useTabs();
const menuOpen = ref(false);

function pick(kind: TabKind) {
    menuOpen.value = false;
    emit('create', kind);
}
</script>

<template>
    <div class="tabbar">
        <button
            v-for="t in tabs"
            :key="t.id"
            class="tab"
            :class="{ on: t.id === activeId }"
            @click="emit('select', t.id)"
        >
            <span class="label">{{ tabsStore.title(t) }}</span>
            <span class="x" title="Close tab" @click.stop="emit('close', t.id)">×</span>
        </button>

        <div class="plus-wrap">
            <button class="tab plus" title="New tab" @click="menuOpen = !menuOpen">+</button>
            <div v-if="menuOpen" class="menu">
                <button @click="pick('replay')">▶ Replay</button>
                <button @click="pick('watchlist')">☰ Watchlist</button>
            </div>
        </div>
    </div>
</template>

<style scoped>
.tabbar { display: flex; align-items: center; gap: 2px; padding: 4px 6px 0; background: var(--surface); border-bottom: 1px solid var(--border); }
.tab { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border: 1px solid transparent; border-bottom: none; border-radius: var(--r) var(--r) 0 0; background: transparent; color: var(--text-dimmer); cursor: pointer; font-size: 13px; }
.tab.on { background: var(--bg); border-color: var(--border); color: var(--text); }
.x { opacity: 0.5; padding: 0 2px; }
.x:hover { opacity: 1; color: var(--red, #ef4444); }
.plus-wrap { position: relative; }
.menu { position: absolute; top: 100%; left: 0; z-index: 20; display: flex; flex-direction: column; min-width: 140px; background: var(--surface); border: 1px solid var(--border); border-radius: var(--r); }
.menu button { padding: 8px 12px; text-align: left; background: none; border: none; color: var(--text); cursor: pointer; }
.menu button:hover { background: var(--bg); }
</style>
