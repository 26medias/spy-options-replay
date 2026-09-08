<script setup lang="ts">
import { ref, computed, watch, nextTick, onBeforeUnmount, type ComponentPublicInstance } from 'vue';
import type { useWatchlists } from '../composables/useWatchlists';
import { usePositions } from '../composables/usePositions';
import RefreshedAgo from './RefreshedAgo.vue';
import { dayChange, preMarket, afterMarket } from '../lib/watchlistQuote';
import {
    positionValue, groupValue, formatValue, signedDollars, positionDelta, formatQty, parseQty,
} from '../lib/portfolio';
import type { NormalizedQuote } from '../composables/useApi';

const props = withDefaults(defineProps<{
    wl: ReturnType<typeof useWatchlists>;
    currentSymbol: string;
    isActive: boolean;
    /** Owned by the tab. null = all groups, [] = none, else explicit ids. */
    selectedIds: string[] | null;
    /**
     * Whether a row click selects a symbol. Quick View has no single current
     * symbol, so there the row body is inert — and the tooltip, the hand cursor
     * and the hover accent go with the behaviour, because they ARE the
     * affordance: leaving them over a dead click is worse than no click at all.
     * Only the row-level select is gated. The `×` button and the qty chip are
     * `@click.stop` and keep working in every tab.
     */
    selectable?: boolean;
}>(), { selectable: true });
const wl = props.wl;
const positions = usePositions();
const emit = defineEmits<{
    'select-symbol': [sym: string];
    'update:selectedIds': [ids: string[] | null];
}>();

/** The groups THIS tab shows, resolved against the live lists. */
const selectedLists = computed(() => wl.listsFor(props.selectedIds));

/** Gated on `selectable` — see the prop. */
function onRowClick(sym: string) {
    if (props.selectable) emit('select-symbol', sym);
}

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
/** Spelled out for the tooltip: the sub-line itself truncates on a wide move. */
function sessionTitle(symbol: string): string {
    const qq = q(symbol);
    if (!qq) return '';
    const parts: string[] = [];
    if (showPM(symbol)) parts.push(`Pre-market ${preMarket(qq, wl.market.value).display}`);
    if (showAH(symbol)) parts.push(`After-hours ${afterMarket(qq, wl.market.value).display}`);
    return parts.join(' · ');
}

// ---- portfolio ------------------------------------------------------------
// Holdings are joined in by SYMBOL from a store of their own, so the same qty
// shows on every group and every tab containing that symbol.
const showPortfolio = computed(() => wl.ui.value.showPortfolio);
function valueOf(symbol: string): number | null {
    return positionValue(positions.qty(symbol), q(symbol)?.price ?? null);
}
function groupTotal(symbols: string[]): number | null {
    return groupValue(symbols, valueOf);
}
/**
 * Today's move on this holding, in dollars. The per-share figure comes from the
 * SAME metric as the percentage rendered above it, so the pair cannot end up
 * measured against different bases before the opening bell.
 */
function deltaValueOf(symbol: string): number | null {
    const qq = q(symbol);
    if (!qq) return null;
    return positionDelta(dayChange(qq, wl.market.value).delta, positions.qty(symbol));
}
function deltaOf(symbol: string) { return signedDollars(deltaValueOf(symbol)); }
/**
 * The group's move for the day, summed from the very same per-symbol figures the
 * rows below it show — not re-derived from the subtotal, which would let the
 * header disagree with the column under it.
 */
function groupDelta(symbols: string[]) { return signedDollars(groupValue(symbols, deltaValueOf)); }

const editing = ref<string | null>(null);
const editText = ref('');

async function beginEdit(symbol: string) {
    editing.value = symbol;
    editText.value = formatQty(positions.qty(symbol));
    await nextTick();
    qtyEl.value?.focus();
    qtyEl.value?.select();
}
/**
 * Records the element ONLY. The focus and select must not live here: Vue invokes
 * a function ref on every re-render of the vnode, not just on mount, so calling
 * select() from it re-selects the text after each keystroke — you type "1", then
 * "5" replaces it instead of appending. Selecting once from beginEdit is what
 * makes the field type normally.
 *
 * A plain string ref would be wrong for a different reason: inside v-for it has
 * array semantics.
 */
const qtyEl = ref<HTMLInputElement | null>(null);
function setQtyEl(el: Element | ComponentPublicInstance | null) {
    qtyEl.value = el instanceof HTMLInputElement ? el : null;
}
function commitEdit(symbol: string) {
    // Escape clears `editing` first, which unmounts the input and can fire blur;
    // this guard is what stops that blur from re-committing the cancelled value.
    if (editing.value !== symbol) return;
    const n = parseQty(editText.value);
    if (n === undefined) return;          // unparseable: keep the editor open
    if (!positions.setQty(symbol, n)) return;
    editing.value = null;
}
function cancelEdit() { editing.value = null; }
// ---------------------------------------------------------------------------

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
/**
 * Removing a symbol is destructive with no undo — the list is rewritten and the
 * old membership is gone. It used to fire on a bare click, which is how a Mag7
 * list silently lost AMZN. Same confirmation the list delete has always had.
 */
function confirmRemove(id: string, listName: string, sym: string) {
    if (window.confirm(`Remove ${sym} from "${listName}"?`)) wl.removeSymbol(id, sym);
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
    <aside class="watchlist" :class="{ portfolio: showPortfolio }">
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
            <button
                class="wl-btn"
                :class="{ on: showPortfolio }"
                title="Portfolio — shares held and current value"
                @click="wl.setShowPortfolio(!showPortfolio)"
            >$</button>
            <span class="mkt" :class="marketLabel">{{ marketLabel }}</span>
        </div>
        <div class="wl-status">
            <RefreshedAgo :at="wl.lastRefreshAt.value" :active="isActive" />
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
            <!-- Same tracks as the rows: the group's move for the day sits over the
                 column of per-symbol moves, and its total over the column of
                 per-symbol values. That puts the name and its two actions together
                 in the first track, which is where they belong anyway. -->
            <div class="list-head" :class="{ portfolio: showPortfolio }">
                <div class="head-name">
                    <button class="chevron" @click="wl.toggleCollapsed(w.id)">
                        {{ wl.ui.value.collapsed[w.id] ? '▸' : '▾' }}
                    </button>
                    <span class="list-name" @dblclick="renamePrompt(w.id, w.name)">{{ w.name }}</span>
                    <button class="icon" title="Rename" @click="renamePrompt(w.id, w.name)">✎</button>
                    <button class="icon" title="Delete" @click="confirmDelete(w.id, w.name)">🗑</button>
                </div>
                <span
                    v-if="showPortfolio"
                    class="subtotal-delta"
                    :class="{ up: groupDelta(w.symbols).sign > 0, down: groupDelta(w.symbols).sign < 0 }"
                    :title="`Today's change on holdings in ${w.name}`"
                >{{ groupDelta(w.symbols).display }}</span>
                <span
                    v-if="showPortfolio"
                    class="subtotal"
                    :title="`Value of holdings in ${w.name}`"
                >{{ formatValue(groupTotal(w.symbols)) }}</span>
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
                <!-- The whole row is the hit target, sub-line included: the PM/AH line
                     is part of the same symbol, so hovering it must light the row and
                     clicking it must select the chart. -->
                <div
                    v-for="sym in w.symbols"
                    :key="sym"
                    class="row"
                    :class="{ active: selectable && sym === currentSymbol, portfolio: showPortfolio, inert: !selectable }"
                    :title="selectable ? `Show ${sym} chart` : undefined"
                    @click="onRowClick(sym)"
                >
                    <div class="row-main">
                        <span class="sym">{{ sym }}</span>
                        <span class="price">{{ priceText(sym) }}</span>
                        <span
                            class="chg"
                            :class="q(sym) ? { up: dayChange(q(sym)!, wl.market.value).sign > 0, down: dayChange(q(sym)!, wl.market.value).sign < 0 } : {}"
                        >{{ q(sym) ? dayChange(q(sym)!, wl.market.value).display : '—' }}</span>
                        <span
                            v-if="showPortfolio"
                            class="value"
                            :class="{ none: valueOf(sym) === null }"
                        >{{ formatValue(valueOf(sym)) }}</span>
                        <button
                            class="icon rm"
                            :title="`Remove ${sym} from ${w.name}`"
                            @click.stop="confirmRemove(w.id, w.name, sym)"
                        >×</button>
                    </div>
                    <!-- Shares and today's dollar move sit UNDER the price and the
                         percentage they belong to: qty x price = value reading down
                         one column, the same move in two units down the other. The
                         sub-line repeats row-main's tracks exactly so they line up. -->
                    <div
                        v-if="showPortfolio || showPM(sym) || showAH(sym)"
                        class="row-sub"
                        :class="{ portfolio: showPortfolio }"
                    >
                        <span class="session" :title="sessionTitle(sym)">
                            <span v-if="showPM(sym)" :class="{ up: preMarket(q(sym)!, wl.market.value).sign > 0, down: preMarket(q(sym)!, wl.market.value).sign < 0 }">
                                PM {{ preMarket(q(sym)!, wl.market.value).display }}
                            </span>
                            <span v-if="showAH(sym)" :class="{ up: afterMarket(q(sym)!, wl.market.value).sign > 0, down: afterMarket(q(sym)!, wl.market.value).sign < 0 }">
                                {{ showPM(sym) ? '· ' : '' }}AH {{ afterMarket(q(sym)!, wl.market.value).display }}
                            </span>
                        </span>
                        <template v-if="showPortfolio">
                            <input
                                v-if="editing === sym"
                                :ref="setQtyEl"
                                v-model="editText"
                                class="qty-input"
                                type="text"
                                inputmode="decimal"
                                :aria-label="`Shares held of ${sym}`"
                                @click.stop
                                @keydown.enter="commitEdit(sym)"
                                @keydown.esc="cancelEdit"
                                @blur="commitEdit(sym)"
                            />
                            <template v-else>
                                <button
                                    type="button"
                                    class="qty-chip"
                                    :class="{ held: positions.qty(sym) !== null }"
                                    :title="positions.qty(sym) === null ? `Set shares held of ${sym}` : `${formatQty(positions.qty(sym))} shares — click to edit`"
                                    @click.stop="beginEdit(sym)"
                                >{{ positions.qty(sym) === null ? '+ qty' : `x${formatQty(positions.qty(sym))}` }}</button>
                                <span
                                    class="delta"
                                    :class="{ up: deltaOf(sym).sign > 0, down: deltaOf(sym).sign < 0 }"
                                >{{ deltaOf(sym).display }}</span>
                            </template>
                        </template>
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
/* Two more columns need the room. Squeezing them into 280px instead would leave
   the symbol ~30px — under five mono characters, so GOOGL truncates. The chart
   beside it flexes, so this costs nothing that matters. */
.watchlist.portfolio { width: 336px; }
.wl-head { display: flex; align-items: center; gap: 6px; }
.wl-status { display: flex; justify-content: flex-end; margin-top: -6px; }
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
/* Shares the rows' track list — see the row-main comment. The three grids must
   be edited together or the header stops sitting over its own columns. */
.list-head { display: grid; grid-template-columns: 1fr 50px 50px 14px; align-items: center; gap: 5px; }
.list-head.portfolio { grid-template-columns: 1fr 50px 50px 58px 14px; }
.head-name { grid-column: 1; display: flex; align-items: center; gap: 4px; min-width: 0; }
.chevron { background: none; border: none; color: var(--text-dim); cursor: pointer; font-size: 12px; }
/* min-width:0 so a long name ellipsises instead of pushing the two actions past
   the first track — flex items default to a min-content floor. */
.list-name {
    flex: 1; min-width: 0; font-weight: 600; font-size: 13px; color: var(--text); cursor: default;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.subtotal { grid-column: 4; font-family: var(--mono); font-size: 11px; color: var(--text-dim); text-align: right; }
/* Smaller than the total beside it and coloured, the same relationship the $
   move has to the value in each row below — and in the same column as those. */
.subtotal-delta {
    grid-column: 3; font-family: var(--mono); font-size: 10px;
    color: var(--text-dimmer); text-align: right;
}
.subtotal-delta.up { color: var(--green, #22c55e); }
.subtotal-delta.down { color: var(--red, #ef4444); }
.icon { background: none; border: none; color: var(--text-dimmer); cursor: pointer; font-size: 12px; }
.icon:hover { color: var(--text); }
.list-body { display: flex; flex-direction: column; gap: 3px; margin-top: 4px; }
.sym-input { margin-bottom: 4px; }

/* Hover and selection live on .row, not .row-main, so the PM/AH sub-line is part
   of the same target. */
.row { padding: 2px 0; cursor: pointer; border-radius: var(--r); }
.row:hover { background: var(--bg); }
.row:hover .sym { color: var(--accent); }
.row.active { background: var(--bg); }
.row.active .sym { color: var(--accent); font-weight: 600; }
/* Not selectable: the tooltip, the pointer cursor and the hover accent are the
   affordance, so all three are suppressed together — removing only the tooltip
   leaves a row that still looks clickable and does nothing. The qty chip's own
   hover rules further down are untouched: it stays live in every tab. */
.row.inert { cursor: default; }
.row.inert:hover { background: none; }
.row.inert:hover .sym { color: var(--text); }
/* FIXED track widths, not `auto`. Every row is its own grid container, so `auto`
   sizes each row's columns to that row's own content — "55.62" and "478.55" then
   land in different places and the column reads as ragged. Only a fixed track
   aligns down the list (and across groups, which a per-list grid would not).
   Widths are the widest realistic content: 7 chars price, 7 chars change
   ("+100.0%" on line 1, "-$99,999" on line 2), 8 chars value.

   .row-sub repeats the SAME track list and gap in the same-width parent, which
   is the whole mechanism holding the two lines in column lockstep — it must not
   gain padding of its own, and the two lists must be edited together.

   The remove button keeps a column of its own in BOTH modes. It used to share a
   cell with the value and swap in on hover, which put a destructive control
   under the pointer exactly where inert text had been — you aimed at a value and
   deleted a symbol. Nothing may ever occupy the value's cell but the value. */
.row-main, .row-sub { display: grid; grid-template-columns: 1fr 50px 50px 14px; align-items: center; gap: 5px; }
.row.portfolio .row-main, .row-sub.portfolio { grid-template-columns: 1fr 50px 50px 58px 14px; }
/* min-width:0 lets the 1fr track actually shrink; without it the symbol's content
   sets a floor and pushes the fixed columns out of alignment on a long ticker. */
.sym {
    font-family: var(--mono); font-size: 12px; color: var(--text); line-height: 16px;
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.price { font-family: var(--mono); font-size: 11px; color: var(--text-dim); text-align: right; }
.chg { font-family: var(--mono); font-size: 11px; text-align: right; color: var(--text-dim); }
.chg.up { color: var(--green, #22c55e); }
.chg.down { color: var(--red, #ef4444); }
/* Brighter than price and change, and the only cell that is. The row carries two
   colour zones — the change stack (percent over dollars, one hue) and the PM/AH
   session line — so the total earns its emphasis through brightness instead,
   leaving identity bright at one end of the line and money bright at the other. */
.value { font-family: var(--mono); font-size: 11px; color: var(--text); text-align: right; }
.value.none { color: var(--text-dimmer); }
.rm { justify-self: end; }

.row-sub { font-size: 10px; color: var(--text-dimmer); font-family: var(--mono); line-height: 14px; }
.row-sub.portfolio { min-height: 16px; }
/* Columns stated outright rather than left to auto-placement: the sub-line's
   middle cells appear and disappear with the mode and with the editor, and an
   auto-placed delta would shift a track left the moment the chip is replaced. */
.session { grid-column: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row-sub .up { color: var(--green, #22c55e); }
.row-sub .down { color: var(--red, #ef4444); }
/* Text with a dotted rule under it, not a box. Fifteen bordered fields in the
   panel's brightest column read as a data-entry form; this is one edge in the
   dimmest token on the subordinate line, and it only exists in portfolio mode.
   "+ qty" carries a NOUN on purpose — the bare "+" that preceded it was
   invisible, and the panel has already taught this vocabulary twice above every
   list ("+ New watchlist", "+ symbol") by the time the eye reaches a row. */
.qty-chip {
    grid-column: 2; width: 100%; background: none; border: none;
    border-bottom: 1px dotted var(--border);
    font-family: var(--mono); font-size: 10px; text-align: right;
    padding: 0 1px 1px 0; line-height: 13px;
    color: var(--text-dimmer); cursor: text;
    overflow: hidden; white-space: nowrap;
}
.qty-chip.held { color: var(--text-dim); }
.row:hover .qty-chip { border-bottom-color: var(--text-dimmer); }
.row:hover .qty-chip.held { color: var(--text); }
.qty-chip:hover { color: var(--accent); border-bottom-color: var(--accent); }
/* Spans the qty and dollar tracks: 50 + 5 + 50. The dollar figure is unrendered
   while editing rather than merely covered — mid-edit it describes the old
   holding, so leaving it visible beside a half-typed number states a falsehood. */
.qty-input {
    grid-column: 2 / 4; width: 100%; height: 16px;
    font-family: var(--mono); font-size: 11px; text-align: right;
    padding: 0 4px; border-radius: 3px; box-sizing: border-box;
    background: var(--bg); border: 1px solid var(--accent); color: var(--text); outline: none;
}
/* Same hue as the percentage directly above, held back so the pair reads as one
   stacked figure in two units rather than as two competing signals. */
.delta { grid-column: 3; text-align: right; overflow: hidden; white-space: nowrap; }
.delta.up { color: var(--green, #22c55e); opacity: 0.8; }
.delta.down { color: var(--red, #ef4444); opacity: 0.8; }

@media (max-width: 1023px) {
    .watchlist { width: 100%; }
}
</style>
