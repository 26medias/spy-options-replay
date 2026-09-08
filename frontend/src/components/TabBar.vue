<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onBeforeUnmount, type ComponentPublicInstance } from 'vue';
import { useTabs, MAX_TAB_TITLE, type Tab } from '../composables/useTabs';
import type { TabKind } from '../composables/useDesktop';

const props = defineProps<{ tabs: Tab[]; activeId: string | null }>();
const emit = defineEmits<{ select: [string]; close: [string]; create: [TabKind] }>();

const tabsStore = useTabs();
const menuOpen = ref(false);

/** Right-click menu: which tab it targets, and where to draw it. Positioned in
 *  viewport coordinates, so it is `position: fixed` rather than anchored. */
const ctx = ref<{ id: string; x: number; y: number } | null>(null);
/** Looked up by id, not held by reference: the tab can close while the menu is
 *  open, and the v-if on this computed drops the menu with it. */
const ctxTab = computed(() => props.tabs.find((t) => t.id === ctx.value?.id) ?? null);

const renamingId = ref<string | null>(null);
const draft = ref('');
const inputEl = ref<HTMLInputElement | null>(null);

function pick(kind: TabKind) {
    menuOpen.value = false;
    emit('create', kind);
}

function openCtx(e: MouseEvent, t: Tab) {
    menuOpen.value = false;
    ctx.value = { id: t.id, x: e.clientX, y: e.clientY };
}

function hasCustomName(t: Tab): boolean {
    return !!(t.state as { title?: string }).title?.trim();
}

/** A function ref, not `ref="inputEl"`: inside a v-for Vue collects template refs
 *  into an array, and the v-if already guarantees at most one input exists. */
function bindInput(el: Element | ComponentPublicInstance | null) {
    inputEl.value = el as HTMLInputElement | null;
}

async function startRename(t: Tab) {
    ctx.value = null;
    renamingId.value = t.id;
    // Seeded with the name as shown minus the glyph, so a rename can tweak the
    // derived name instead of starting from an empty box.
    draft.value = tabsStore.nameOf(t);
    await nextTick();
    inputEl.value?.focus();
    inputEl.value?.select();
}

/** Blur also commits, so cancelRename must clear the id BEFORE the input goes
 *  away — otherwise the resulting blur would commit the abandoned draft. */
function commitRename() {
    const id = renamingId.value;
    if (!id) return;
    renamingId.value = null;
    tabsStore.renameTab(id, draft.value);
}

function cancelRename() {
    renamingId.value = null;
}

function resetName(t: Tab) {
    ctx.value = null;
    tabsStore.renameTab(t.id, '');
}

function closeMenus() {
    ctx.value = null;
    menuOpen.value = false;
}

// Any click outside dismisses either menu. The `+` button and the menu items
// stop propagation so their own handler is not undone by this one.
onMounted(() => window.addEventListener('click', closeMenus));
onBeforeUnmount(() => window.removeEventListener('click', closeMenus));
</script>

<template>
    <div class="tabbar">
        <template v-for="t in tabs" :key="t.id">
            <input
                v-if="renamingId === t.id"
                :ref="bindInput"
                v-model="draft"
                class="tab rename"
                :maxlength="MAX_TAB_TITLE"
                @click.stop
                @keydown.enter.prevent="commitRename"
                @keydown.esc.prevent="cancelRename"
                @blur="commitRename"
            />
            <button
                v-else
                class="tab"
                :class="{ on: t.id === activeId }"
                @click="emit('select', t.id)"
                @contextmenu.prevent="openCtx($event, t)"
            >
                <span class="label">{{ tabsStore.title(t) }}</span>
                <span class="x" title="Close tab" @click.stop="emit('close', t.id)">×</span>
            </button>
        </template>

        <div class="plus-wrap">
            <button class="tab plus" title="New tab" @click.stop="menuOpen = !menuOpen">+</button>
            <div v-if="menuOpen" class="menu">
                <button @click="pick('replay')">▶ Replay</button>
                <button @click="pick('watchlist')">☰ Watchlist</button>
                <button @click="pick('quickview')">◫ Quick View</button>
            </div>
        </div>

        <div v-if="ctxTab" class="menu ctx" :style="{ left: `${ctx!.x}px`, top: `${ctx!.y}px` }">
            <button @click="startRename(ctxTab)">Rename</button>
            <button v-if="hasCustomName(ctxTab)" @click="resetName(ctxTab)">Reset name</button>
        </div>
    </div>
</template>

<style scoped>
.tabbar { display: flex; align-items: center; gap: 2px; padding: 4px 6px 0; background: var(--surface); border-bottom: 1px solid var(--border); }
.tab { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border: 1px solid transparent; border-bottom: none; border-radius: var(--r) var(--r) 0 0; background: transparent; color: var(--text-dimmer); cursor: pointer; font-size: 13px; }
.tab.on { background: var(--bg); border-color: var(--border); color: var(--text); }
.rename { width: 14ch; background: var(--bg); border-color: var(--border); color: var(--text); outline: none; }
.x { opacity: 0.5; padding: 0 2px; }
.x:hover { opacity: 1; color: var(--red, #ef4444); }
.plus-wrap { position: relative; }
.menu { position: absolute; top: 100%; left: 0; z-index: 20; display: flex; flex-direction: column; min-width: 140px; background: var(--surface); border: 1px solid var(--border); border-radius: var(--r); }
.menu.ctx { position: fixed; }
.menu button { padding: 8px 12px; text-align: left; background: none; border: none; color: var(--text); cursor: pointer; }
.menu button:hover { background: var(--bg); }
</style>
