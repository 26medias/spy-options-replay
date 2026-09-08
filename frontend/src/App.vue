<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import TabBar from './components/TabBar.vue';
import ReplayTab from './components/ReplayTab.vue';
import WatchlistTab from './components/WatchlistTab.vue';
import QuickViewTab from './components/QuickViewTab.vue';
import { useTabs, KNOWN_KINDS } from './composables/useTabs';
import { isDesktop, sidecarError, type TabKind } from './composables/useDesktop';

const tabs = useTabs();
const replayRefs = ref<Record<string, InstanceType<typeof ReplayTab> | null>>({});

function isEditableTarget(el: Element | null): boolean {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return (el as HTMLElement).isContentEditable;
}

// Routed to the active tab only. A Watchlist tab makes Space a no-op rather
// than toggling some hidden replay tab's clock.
function onKeyDown(e: KeyboardEvent) {
    if (isEditableTarget(document.activeElement)) return;
    const tab = tabs.active.value;
    if (!tab || tab.kind !== 'replay') return;
    const inst = replayRefs.value[tab.id];
    if (!inst) return;
    // getSettings() rather than a settings ref — defineExpose unwraps refs.
    const { explorer, getSettings } = inst as unknown as {
        explorer: ReturnType<typeof import('./composables/useExplorer').useExplorer>;
        getSettings: () => { replay: { enabled: boolean } };
    };
    if (e.key === ' ') {
        if (!getSettings().replay.enabled) return;
        e.preventDefault();
        explorer.playing.value = !explorer.playing.value;
    } else if (e.key === 'Escape') {
        if (explorer.activeTradeId.value !== null || !explorer.entry.value) return;
        e.preventDefault();
        explorer.clearEntry();
    }
}

// `×` is zero-friction and has no undo, so closing a tab mid-session must not
// silently discard its trade log.
async function onClose(id: string) {
    const inst = replayRefs.value[id] as unknown as
        { explorer?: { trades: { value: unknown[] } } } | null;
    const n = inst?.explorer?.trades.value.length ?? 0;
    if (n > 0 && !window.confirm(`This tab has ${n} trade${n === 1 ? '' : 's'}. Close it anyway?`)) return;
    delete replayRefs.value[id];
    await tabs.closeTab(id);
}

let unlistenFlush: (() => void) | null = null;

onMounted(async () => {
    window.addEventListener('keydown', onKeyDown);
    // Rust vetoes the close, emits this, and waits for confirm_close. WebKitGTK
    // does not reliably run `beforeunload`, and an async flush has nothing to
    // await there — this is the handshake the spec asks for.
    // Guarded by isDesktop: outside the webview `listen()` reaches for
    // __TAURI_INTERNALS__ and throws, which would abort tabs.init() below and
    // leave `./local.sh --browser` on a blank page.
    if (isDesktop) {
        unlistenFlush = await listen('flush-now', async () => {
            await tabs.flush();
            await invoke('confirm_close');
        });
    }
    await tabs.init();
});
onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeyDown);
    unlistenFlush?.();
});

const onCreate = (kind: TabKind) => void tabs.createTab(kind);
</script>

<template>
    <div class="app">
        <TabBar
            :tabs="tabs.tabs.value"
            :active-id="tabs.activeId.value"
            @select="tabs.setActive"
            @close="onClose"
            @create="onCreate"
        />

        <div v-if="tabs.status.value === 'error'" class="fatal">
            Could not read saved tabs. Your workspace is intact on disk — restart the app.
            Nothing has been created or overwritten.
        </div>

        <!-- Covers both spec-required sidecar banners: "market data unavailable"
             and the MASSIVE_API_KEY message, which names the path to create. -->
        <div v-if="sidecarError" class="warn">{{ sidecarError }}</div>

        <template v-for="t in tabs.tabs.value" :key="t.id">
            <ReplayTab
                v-if="t.kind === 'replay'"
                v-show="t.id === tabs.activeId.value"
                :ref="(el) => (replayRefs[t.id] = el as never)"
                :tab="t"
                :is-active="t.id === tabs.activeId.value"
            />
            <WatchlistTab
                v-if="t.kind === 'watchlist'"
                v-show="t.id === tabs.activeId.value"
                :tab="t"
                :is-active="t.id === tabs.activeId.value"
            />
            <QuickViewTab
                v-if="t.kind === 'quickview'"
                v-show="t.id === tabs.activeId.value"
                :tab="t"
                :is-active="t.id === tabs.activeId.value"
            />
            <!-- No v-else: a kind this build does not know is a tab written by a
                 NEWER binary. hydrate() hands its state back untouched and never
                 rewrites it, so say so rather than rendering it as some other
                 kind against a state blob of the wrong shape. -->
            <div
                v-if="!KNOWN_KINDS.has(t.kind)"
                v-show="t.id === tabs.activeId.value"
                class="unknown-kind"
            >
                This tab was created by a newer version of the app. Update to open it —
                nothing has been changed or lost.
            </div>
        </template>
    </div>
</template>

<style scoped>
.app { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
.fatal { margin: 12px; padding: 12px 14px; border: 1px solid var(--red, #ef4444); border-radius: var(--r); color: var(--red, #ef4444); }
.warn  { margin: 8px 12px 0; padding: 8px 12px; border: 1px solid var(--amber, #f59e0b); border-radius: var(--r); color: var(--amber, #f59e0b); font-size: 13px; }
.unknown-kind { margin: 12px; padding: 12px 14px; border: 1px solid var(--amber, #f59e0b); border-radius: var(--r); color: var(--amber, #f59e0b); font-size: 13px; }
</style>
