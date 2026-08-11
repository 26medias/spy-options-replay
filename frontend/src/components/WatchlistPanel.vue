<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import type { useWatchlists } from '../composables/useWatchlists';
import { dayChange, preMarket, afterMarket } from '../lib/watchlistQuote';
import type { NormalizedQuote } from '../composables/useApi';

const props = defineProps<{
    wl: ReturnType<typeof useWatchlists>;
    currentSymbol: string;
    isActive: boolean;
    /** Owned by the tab. null = all groups, [] = none, else explicit ids. */
    selectedIds: string[] | null;
}>();
const wl = props.wl;
const emit = defineEmits<{
    'select-symbol': [sym: string];
    'update:selectedIds': [ids: string[] | null];
}>();

/** The groups THIS tab shows, resolved against the live lists. */
const selectedLists = computed(() => wl.listsFor(props.selectedIds));

function toggleSelected(id: string) {
    // `null` means "all", so materialise it before removing one.
    const cur = props.selectedIds ?? wl.watchlists.value.map((w) => w.id);
    const set = new Set(cur);
    set.has(id) ? set.delete(id) : set.add(id);
    emit('update:selectedIds', [...set]);
}

// Register on VISIBILITY, not on mount: under v-show a hidden tab stays mounted
// forever, so an onMounted-only registration would pin the store's poll on and
// defeat suspension entirely. We hand the store a getter, not a snapshot, so the
// polled union tracks this tab's selection as it changes.
let unregister: (() => void) | null = null;
watch(() => props.isActive, (active) => {
    if (active && !unregister) {
        unregister = wl.registerConsumer(() => selectedLists.value.flatMap((w) => w.symbols));
    } else if (!active && unregister) {
        unregister(); unregister = null;
    }
}, { immediate: true });
onBeforeUnmount(() => { unregister?.(); unregister = null; });

const dropdownOpen = ref(false);
const newName = ref('');
const addInputs = ref<Record<string, string>>({});

const marketLabel = computed(() => {
    const m = wl.market.value;
    if (m.earlyHours) return 'pre-market';
    if (m.afterHours) return 'after-hours';
    return m.market; // 'open' | 'closed' | 'extended-hours'
});

function q(symbol: string): NormalizedQuote | undefined { return wl.quotes.value.get(symbol); }
function priceText(symbol: string): string {
    const p = q(symbol)?.price;
    return p == null ? '—' : p.toFixed(2);
}
// The pre-market move is the headline change during pre-market (see dayChange), so the "PM"
// sub-line would only duplicate it — show it only once the regular session is under way, where
// it reads as the opening gap. The after-hours move always stays in the sub-line.
function showPM(symbol: string): boolean {
    const qq = q(symbol);
    return !!qq && !wl.market.value.earlyHours && preMarket(qq, wl.market.value).value !== null;
}
function showAH(symbol: string): boolean {
    const qq = q(symbol);
    return !!qq && afterMarket(qq, wl.market.value).value !== null;
}

async function submitNew() {
    const n = newName.value.trim();
    if (!n) return;
    newName.value = '';
    const id = await wl.createList(n);
    // Selection is per tab now, so the store cannot add it for us. Only extend an
    // explicit set — under `null` ("all") the new list is already included.
    if (id && props.selectedIds !== null) emit('update:selectedIds', [...props.selectedIds, id]);
}
function submitSymbol(id: string) {
    const v = (addInputs.value[id] ?? '').trim();
    if (!v) return;
    wl.addSymbol(id, v);
    addInputs.value = { ...addInputs.value, [id]: '' };
}
function renamePrompt(id: string, current: string) {
    const next = window.prompt('Rename watchlist', current);
    if (next && next.trim()) wl.renameList(id, next.trim());
}
function confirmDelete(id: string, name: string) {
    if (window.confirm(`Delete watchlist "${name}"?`)) wl.removeList(id);
}
</script>

<template>
    <aside class="watchlist">
        <div class="wl-head">
            <div class="dropdown">
                <button class="wl-btn" @click="dropdownOpen = !dropdownOpen">Lists ▾</button>
                <div v-if="dropdownOpen" class="dropdown-menu" @mouseleave="dropdownOpen = false">
                    <label v-for="w in wl.watchlists.value" :key="w.id" class="dd-item">
                        <input
                            type="checkbox"
                            :checked="selectedLists.some((s) => s.id === w.id)"
                            @change="toggleSelected(w.id)"
                        />
                        {{ w.name }}
                    </label>
                    <div v-if="!wl.watchlists.value.length" class="dd-empty">no lists yet</div>
                </div>
            </div>
            <button
                class="wl-btn"
                :class="{ on: wl.ui.value.autoRefresh }"
                title="Auto-refresh"
                @click="wl.setAutoRefresh(!wl.ui.value.autoRefresh)"
            >⟳</button>
            <span class="mkt" :class="marketLabel">{{ marketLabel }}</span>
        </div>

        <div class="new-list">
            <input
                v-model="newName"
                class="wl-input"
                placeholder="+ New watchlist"
                @keydown.enter="submitNew"
            />
        </div>

        <div v-if="!selectedLists.length" class="wl-msg">
            {{ wl.watchlists.value.length ? 'pick a list above' : 'create a watchlist to begin' }}
        </div>

        <div v-for="w in selectedLists" :key="w.id" class="list">
            <div class="list-head">
                <button class="chevron" @click="wl.toggleCollapsed(w.id)">
                    {{ wl.ui.value.collapsed[w.id] ? '▸' : '▾' }}
                </button>
                <span class="list-name" @dblclick="renamePrompt(w.id, w.name)">{{ w.name }}</span>
                <button class="icon" title="Rename" @click="renamePrompt(w.id, w.name)">✎</button>
                <button class="icon" title="Delete" @click="confirmDelete(w.id, w.name)">🗑</button>
            </div>

            <div v-if="!wl.ui.value.collapsed[w.id]" class="list-body">
                <input
                    :value="addInputs[w.id] ?? ''"
                    class="wl-input sym-input"
                    placeholder="+ symbol"
                    @input="addInputs = { ...addInputs, [w.id]: ($event.target as HTMLInputElement).value.toUpperCase() }"
                    @keydown.enter="submitSymbol(w.id)"
                />
                <div v-if="!w.symbols.length" class="wl-msg small">no symbols</div>
                <div v-for="sym in w.symbols" :key="sym" class="row">
                    <div
                        class="row-main"
                        :class="{ active: sym === currentSymbol }"
                        :title="`Show ${sym} chart`"
                        @click="emit('select-symbol', sym)"
                    >
                        <span class="sym">{{ sym }}</span>
                        <span class="price">{{ priceText(sym) }}</span>
                        <span
                            class="chg"
                            :class="q(sym) ? { up: dayChange(q(sym)!, wl.market.value).sign > 0, down: dayChange(q(sym)!, wl.market.value).sign < 0 } : {}"
                        >{{ q(sym) ? dayChange(q(sym)!, wl.market.value).display : '—' }}</span>
                        <button class="icon rm" title="Remove" @click.stop="wl.removeSymbol(w.id, sym)">×</button>
                    </div>
                    <div v-if="showPM(sym) || showAH(sym)" class="row-sub">
                        <span v-if="showPM(sym)" :class="{ up: preMarket(q(sym)!, wl.market.value).sign > 0, down: preMarket(q(sym)!, wl.market.value).sign < 0 }">
                            PM {{ preMarket(q(sym)!, wl.market.value).display }}
                        </span>
                        <span v-if="showAH(sym)" :class="{ up: afterMarket(q(sym)!, wl.market.value).sign > 0, down: afterMarket(q(sym)!, wl.market.value).sign < 0 }">
                            {{ showPM(sym) ? '· ' : '' }}AH {{ afterMarket(q(sym)!, wl.market.value).display }}
                        </span>
                    </div>
                </div>
            </div>
        </div>
    </aside>
</template>

<style scoped>
.watchlist {
    width: 280px; flex-shrink: 0; display: flex; flex-direction: column; gap: 8px;
    background: var(--surface); border: 1px solid var(--border); border-radius: var(--r);
    padding: 10px; overflow-y: auto;
}
.wl-head { display: flex; align-items: center; gap: 6px; }
.dropdown { position: relative; }
.dropdown-menu {
    position: absolute; top: 100%; left: 0; z-index: 10; margin-top: 4px; min-width: 160px;
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    padding: 6px; display: flex; flex-direction: column; gap: 4px;
}
.dd-item { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text); cursor: pointer; }
.dd-empty, .wl-msg { color: var(--text-dimmer); font-size: 12px; padding: 6px 2px; }
.wl-msg.small { padding: 2px; }
.wl-btn {
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text-dim); font-size: 12px; padding: 4px 10px; cursor: pointer;
}
.wl-btn.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.mkt { margin-left: auto; font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--text-dimmer); }
.mkt.open { color: var(--green, #22c55e); }
.wl-input {
    width: 100%; background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text); font-size: 12px; padding: 5px 8px; outline: none;
}
.wl-input:focus { border-color: var(--accent); }
.list { border-top: 1px solid var(--border); padding-top: 6px; }
.list-head { display: flex; align-items: center; gap: 4px; }
.chevron { background: none; border: none; color: var(--text-dim); cursor: pointer; font-size: 12px; }
.list-name { flex: 1; font-weight: 600; font-size: 13px; color: var(--text); cursor: default; }
.icon { background: none; border: none; color: var(--text-dimmer); cursor: pointer; font-size: 12px; }
.icon:hover { color: var(--text); }
.list-body { display: flex; flex-direction: column; gap: 3px; margin-top: 4px; }
.sym-input { margin-bottom: 4px; }
.row { padding: 2px 0; }
.row-main { display: grid; grid-template-columns: 1fr auto auto 18px; align-items: center; gap: 6px; cursor: pointer; border-radius: var(--r); }
.row-main:hover { background: var(--bg); }
.row-main:hover .sym { color: var(--accent); }
.row-main.active { background: var(--bg); }
.row-main.active .sym { color: var(--accent); font-weight: 600; }
.sym { font-family: var(--mono); font-size: 12px; color: var(--text); }
.price { font-family: var(--mono); font-size: 12px; color: var(--text-dim); text-align: right; }
.chg { font-family: var(--mono); font-size: 12px; text-align: right; color: var(--text-dim); }
.chg.up { color: var(--green, #22c55e); }
.chg.down { color: var(--red, #ef4444); }
.rm { justify-self: end; }
.row-sub { font-size: 10px; color: var(--text-dimmer); font-family: var(--mono); padding-left: 2px; }
.row-sub .up { color: var(--green, #22c55e); }
.row-sub .down { color: var(--red, #ef4444); }

@media (max-width: 1023px) {
    .watchlist { width: 100%; }
}
</style>
