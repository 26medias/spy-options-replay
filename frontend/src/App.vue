<script setup lang="ts">
import { onMounted, onBeforeUnmount } from 'vue';
import TopBar from './components/TopBar.vue';
import ChartStack from './components/ChartStack.vue';
import EntryPanel from './components/EntryPanel.vue';
import StatsPanel from './components/StatsPanel.vue';
import { useSettings, type Timeframe, type ContractType } from './composables/useSettings';
import { useExplorer } from './composables/useExplorer';

const settings = useSettings();
const explorer = useExplorer(() => settings.value);

function isEditableTarget(el: Element | null): boolean {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if ((el as HTMLElement).isContentEditable) return true;
    return false;
}

function onKeyDown(e: KeyboardEvent) {
    if (isEditableTarget(document.activeElement)) return;
    if (e.key === ' ') {
        if (!settings.value.replay.enabled) return;
        e.preventDefault();
        explorer.playing.value = !explorer.playing.value;
        return;
    }
    if (e.key === 'Escape') {
        if (!explorer.entry.value) return;
        e.preventDefault();
        explorer.clearEntry();
    }
}

onMounted(() => window.addEventListener('keydown', onKeyDown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown));

function setDate(v: string) {
    settings.value = { ...settings.value, date: v };
}
function setTimeframe(v: Timeframe) {
    explorer.spyBars.value = [];
    explorer.entry.value = null;
    explorer.mc.value = null;
    settings.value = {
        ...settings.value,
        timeframe: v,
        // Replay is minute-only: switching to daily must clear it.
        replay: v === 'daily'
            ? { ...settings.value.replay, enabled: false }
            : settings.value.replay,
    };
}
function setShowSpy(v: boolean) {
    settings.value = { ...settings.value, showSpy: v };
}
function setShowMc(v: boolean) {
    settings.value = { ...settings.value, showMc: v };
}
function setReplayEnabled(v: boolean) {
    settings.value = {
        ...settings.value,
        replay: { ...settings.value.replay, enabled: v },
    };
}
function setReplaySpeed(v: number) {
    settings.value = {
        ...settings.value,
        replay: { ...settings.value.replay, speedSec: v },
    };
}
function toggleReplayPlay() {
    explorer.playing.value = !explorer.playing.value;
}
function onSetType(t: ContractType) {
    explorer.setType(t);
    settings.value = { ...settings.value, ctype: t };
}
</script>

<template>
    <div class="app">
        <TopBar
            :settings="settings"
            :loading="explorer.loading.value"
            :error-msg="explorer.errorMsg.value"
            :playing="explorer.playing.value"
            :at-replay-end="explorer.atReplayEnd.value"
            :can-play="explorer.spyBars.value.length > 0"
            @load="explorer.loadSpy"
            @clear-error="explorer.errorMsg.value = null"
            @update:date="setDate"
            @update:timeframe="setTimeframe"
            @update:show-spy="setShowSpy"
            @update:show-mc="setShowMc"
            @update:replay-enabled="setReplayEnabled"
            @update:replay-speed="setReplaySpeed"
            @replay-toggle-play="toggleReplayPlay"
            @replay-restart="explorer.restart"
        />

        <main class="main">
            <ChartStack
                :spy-bars="explorer.visibleSpyBars.value"
                :entry="explorer.entry.value"
                :strike="explorer.strike.value"
                :opt-bars="explorer.visibleOptBars.value"
                :entry-opt-price="explorer.entryOptPrice.value"
                :mc="explorer.visibleMc.value"
                :timeframe="settings.timeframe"
                :show-spy="settings.showSpy"
                :show-mc="settings.showMc"
                :data-version="explorer.dataVersion.value"
                @select-entry="explorer.selectEntry"
                @hover-price="explorer.setHoverPrice"
            />
            <aside class="sidebar">
                <EntryPanel
                    v-if="explorer.entry.value"
                    :entry="explorer.entry.value"
                    :ctype="explorer.ctype.value"
                    :strikes="explorer.strikes.value"
                    :strike="explorer.strike.value"
                    :timeframe="settings.timeframe"
                    @set-type="onSetType"
                    @select-strike="explorer.selectStrike"
                />
                <StatsPanel
                    v-if="explorer.entryOptPrice.value !== null && explorer.entry.value"
                    :ticker="explorer.ticker.value"
                    :expiry="explorer.expiry.value"
                    :entry-opt-price="explorer.entryOptPrice.value"
                    :entry-ts-sec="explorer.entry.value.tsSec"
                    :opt-bars="explorer.optBars.value"
                    :visible-opt-bars="explorer.visibleOptBars.value"
                    :hover-price="explorer.hoverPrice.value"
                    :n-contracts="explorer.nContracts.value"
                    :capital="explorer.capital.value"
                    :timeframe="settings.timeframe"
                />
                <div v-if="!explorer.entry.value" class="placeholder">
                    click a candle to set entry
                </div>
            </aside>
        </main>
    </div>
</template>

<style scoped>
.app { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
.main { flex: 1; display: flex; min-height: 0; padding: 12px; gap: 10px; }
.sidebar { width: 280px; flex-shrink: 0; display: flex; flex-direction: column; gap: 10px; }
.placeholder {
    flex: 1; background: var(--surface);
    border: 1px dashed var(--border); border-radius: var(--r);
    display: grid; place-items: center; color: var(--text-dimmer); padding: 28px 14px; text-align: center;
}
</style>
