<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { EntryPoint } from '../composables/useExplorer';
import type { ContractType } from '../composables/useSettings';
import { formatExpiryLabel, futureExpirations, type ExpiryMode } from '../lib/optionExpiry';
import { etFormat } from '../lib/time';

const props = defineProps<{
    symbol: string;
    entry: EntryPoint | null;
    ctype: ContractType;
    expiryMode: ExpiryMode;
    expirations: string[];
    expiry: string | null;
    strikes: number[];
    strike: number | null;
    entryOptPrice: number | null;
    /**
     * Preformatted by the owning tab: `settings.tf` on the Watchlist tab is a
     * `CompareTf`, so `etFormat(ts, props.timeframe)` cannot typecheck here.
     */
    timeLabel: string;
    replayMode: boolean;
    positionOpen: boolean;
    currentPrice: number | null;
    beforeHistoryStart: boolean;
    historyStart: string;
    expirationsTruncated: boolean;
    strikesTruncated: boolean;
    barsTruncated: boolean;
    loadingChain: boolean;
    chainError: string | null;
}>();

const emit = defineEmits<{
    'begin-trade':    [t: ContractType];
    'set-type':       [t: ContractType];
    'set-expiry-mode': [m: ExpiryMode];
    'select-expiry':  [d: string];
    'select-strike':  [k: number];
    'retry':          [];
    'confirm-trade':  [];
}>();

const displayPrice = computed(() => props.entry?.price ?? props.currentPrice);
const entryDate = computed(() =>
    props.entry ? etFormat(props.entry.tsSec, 'daily') : '');
// Disabled, never hidden: daily expirations are a mega-cap feature, so for most
// names this is the normal state and a control that vanishes reads as a bug.
const has0dte = computed(() => props.expirations.includes(entryDate.value));
/**
 * Only claim there is no same-day contract when a chain actually came back.
 * An empty `expirations` also means "the request failed" — upstream 502s on the
 * options-reference endpoint at ~12% — and asserting "No contract expires on
 * 2026-08-11 for SPY" over a failed load sends the user hunting for a data
 * problem that does not exist.
 */
const zeroDteTitle = computed(() => {
    if (props.loadingChain) return 'loading contracts…';
    if (!props.expirations.length) {
        return props.chainError ?? 'Expirations could not be loaded — click the candle again.';
    }
    if (has0dte.value) return '';
    // Name the nearest date that DOES exist. "No contract expires on X" alone reads
    // as a fault; most symbols simply have no daily expirations, and seeing the
    // next real expiration two days out makes that obvious at a glance.
    const next = props.expirations.find((e) => e > entryDate.value);
    return `${props.symbol} has no contract expiring ${entryDate.value}`
        + (next ? ` — nearest is ${next}. Only a few large caps list daily expirations.` : '.');
});
const futureList = computed(() => futureExpirations(props.expirations, entryDate.value));
// All three together: a short option series is as invisible as a short chain
// when only the chain caveats render.
const caveats = computed(() => [
    props.expirationsTruncated ? 'expiration list truncated' : null,
    props.strikesTruncated ? 'strike list truncated' : null,
    props.barsTruncated ? 'option history truncated' : null,
].filter(Boolean).join(' · '));
const atm = computed(() => {
    if (!props.strikes.length || !props.entry) return null;
    const price = props.entry.price;
    return props.strikes.reduce((a, b) =>
        Math.abs(b - price) < Math.abs(a - price) ? b : a,
    );
});
const aboveStrikes = computed(() => {
    if (!props.entry) return [];
    const price = props.entry.price;
    return props.strikes.filter((k) => k > price).sort((a, b) => b - a);
});
const belowStrikes = computed(() => {
    if (!props.entry) return [];
    const price = props.entry.price;
    return props.strikes.filter((k) => k <= price).sort((a, b) => b - a);
});

// With the +/-6% clamp gone the list holds every listed strike (321 for SPY) in
// a fixed-height box, so the ATM pill has to be scrolled to rather than hunted.
//
// Keyed on the STRIKE LIST alone (spec §4.4). Adding `strike` would re-centre on
// ATM after the user clicks a far strike — the only way `strike` moves without
// the list moving, since every load path replaces `strikes` first.
// Scrolls ONLY this box, by assigning its own scrollTop.
//
// `scrollIntoView({ block: 'center' })` cannot be used here: it walks up and
// scrolls EVERY scrollable ancestor, and `overflow: hidden` does not opt an
// element out — hidden removes the scrollbar, not the scrollability. So it
// scrolled `App.vue`'s `.app` (height:100%, overflow:hidden) far enough to take
// the tab bar off-screen, with no scrollbar left to bring it back. The tabs
// looked permanently lost and only an app restart restored them.
const strikeBox = ref<HTMLElement | null>(null);
watch(() => props.strikes, async () => {
    await nextTick();
    const box = strikeBox.value;
    const el = box?.querySelector('.pill.atm') as HTMLElement | null;
    if (!box || !el) return;
    // Rect-relative, not offsetTop: the replay branch nests pills inside
    // `.strike-col`, so offsetParent is not the scroll box.
    const delta = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop += delta - (box.clientHeight - el.offsetHeight) / 2;
});

function chooseType(t: ContractType) {
    if (props.replayMode) emit('begin-trade', t);
    else emit('set-type', t);
}
</script>

<template>
    <div class="panel">
        <div class="title">{{ replayMode ? 'Trade Ticket' : 'Entry Point' }}</div>

        <div class="grid">
            <div>
                <div class="lbl">Time</div>
                <div class="val">{{ timeLabel }}</div>
            </div>
            <div>
                <div class="lbl">{{ symbol }}</div>
                <div class="val">{{ displayPrice === null ? '—' : `$${displayPrice.toFixed(2)}` }}</div>
            </div>
        </div>

        <!-- Option aggregates are walled two calendar years back while the
             reference chain reaches five, so the gate runs before any request. -->
        <div v-if="beforeHistoryStart" class="notice">
            Options history starts {{ historyStart }}. Pick a later candle to load a contract.
        </div>
        <template v-else>
            <div class="type-row">
                <button
                    class="t-btn call"
                    :class="{ on: ctype === 'call' }"
                    :disabled="loadingChain || (replayMode && (currentPrice === null || positionOpen))"
                    @click="chooseType('call')"
                >CALL</button>
                <button
                    class="t-btn put"
                    :class="{ on: ctype === 'put' }"
                    :disabled="loadingChain || (replayMode && (currentPrice === null || positionOpen))"
                    @click="chooseType('put')"
                >PUT</button>
            </div>

            <template v-if="entry && !positionOpen">
                <div class="lbl exp-lbl">Expiration</div>
                <div class="type-row">
                    <button
                        class="t-btn"
                        :class="{ on: expiryMode === '0dte' }"
                        :disabled="!has0dte"
                        :title="zeroDteTitle"
                        @click="emit('set-expiry-mode', '0dte')"
                    >{{ loadingChain && !expirations.length ? '0DTE…' : '0DTE' }}</button>
                    <button
                        class="t-btn"
                        :class="{ on: expiryMode === 'future' }"
                        @click="emit('set-expiry-mode', 'future')"
                    >Future</button>
                </div>
                <div v-if="expiryMode === 'future'" class="exp-list" :class="{ busy: loadingChain }">
                    <button
                        v-for="e in futureList"
                        :key="e"
                        class="exp-row"
                        :class="{ active: e === expiry }"
                        :disabled="loadingChain"
                        @click="emit('select-expiry', e)"
                    >{{ formatExpiryLabel(e, entryDate) }}</button>
                </div>

                <div class="lbl strike-lbl">
                    <span>Strike</span>
                    <span class="count">{{ strikes.length }} available</span>
                </div>
                <!-- `busy` closes the selectStrike race: selectStrike deliberately
                     does not bump chainSeq, so a click landing while a new chain is
                     in flight picks a strike from the PREVIOUS expiration. -->
                <div v-if="replayMode && strikes.length" ref="strikeBox" class="strike-grid" :class="{ busy: loadingChain }">
                    <div class="strike-col">
                        <div class="col-head">Above</div>
                        <button
                            v-for="k in aboveStrikes"
                            :key="k"
                            class="pill"
                            :class="{ atm: k === atm, active: k === strike }"
                            :disabled="loadingChain"
                            @click="emit('select-strike', k)"
                        >${{ k }}</button>
                    </div>
                    <div class="strike-col">
                        <div class="col-head">Below</div>
                        <button
                            v-for="k in belowStrikes"
                            :key="k"
                            class="pill"
                            :class="{ atm: k === atm, active: k === strike }"
                            :disabled="loadingChain"
                            @click="emit('select-strike', k)"
                        >${{ k }}</button>
                    </div>
                </div>
                <div class="pills" ref="strikeBox" :class="{ busy: loadingChain }" v-else-if="strikes.length">
                    <button
                        v-for="k in strikes"
                        :key="k"
                        class="pill"
                        :class="{ atm: k === atm, active: k === strike }"
                        :disabled="loadingChain"
                        @click="emit('select-strike', k)"
                    >${{ k }}</button>
                </div>
                <div v-else class="empty">{{ loadingChain ? 'loading strikes…' : 'no strikes for this expiration' }}</div>

                <button
                    v-if="replayMode"
                    class="confirm"
                    :disabled="strike === null || entryOptPrice === null"
                    @click="emit('confirm-trade')"
                >{{ entryOptPrice === null ? 'Loading contract…' : 'Confirm $1,000 Buy' }}</button>
            </template>

            <div v-else-if="replayMode && positionOpen" class="empty">close the open position before opening another</div>
            <div v-else-if="replayMode" class="empty">play to a visible bar, then choose CALL or PUT</div>
        </template>

        <!-- The Watchlist tab has no error banner of its own, so this is the only
             place the chain's own messages can surface there. -->
        <div v-if="chainError" class="err-note">
                    <span>{{ chainError }}</span>
                    <button class="retry" :disabled="loadingChain" @click="emit('retry')">Retry</button>
                </div>
        <div v-if="caveats" class="caveat">{{ caveats }}</div>
    </div>
</template>

<style scoped>
.panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r);
    padding: 14px;
}

.title {
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--accent);
    margin-bottom: 12px;
}

.grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-bottom: 12px;
}

.lbl {
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    color: var(--text-dimmer);
    margin-bottom: 3px;
}
.val {
    font-size: 15px;
    font-weight: 600;
    font-family: var(--mono);
}

.type-row {
    display: flex;
    gap: 4px;
    margin-bottom: 12px;
}
.t-btn {
    flex: 1;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--r);
    color: var(--text-dim);
    font-size: 11px;
    font-weight: 600;
    padding: 6px;
    cursor: pointer;
    transition: all 0.15s;
}
.t-btn.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.t-btn:disabled { opacity: 0.35; cursor: default; }
.t-btn.call.on { background: var(--green); border-color: var(--green); color: #07110b; }
.t-btn.put.on { background: var(--red); border-color: var(--red); color: #fff; }

.exp-lbl { margin-bottom: 6px; }

.exp-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
    max-height: 150px;
    overflow: auto;
    margin-bottom: 12px;
}
.exp-row {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    color: var(--text-dim);
    font-family: var(--mono);
    font-size: 11px;
    padding: 5px 8px;
    text-align: left;
    cursor: pointer;
    transition: all 0.15s;
}
.exp-row:hover { border-color: var(--accent); color: var(--text); }
.exp-row.active { background: var(--accent); border-color: var(--accent); color: #fff; }

.strike-lbl {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
}
.count { font-family: var(--mono); text-transform: none; letter-spacing: 0; }

/* A disabled control still reads as clickable at full opacity; the chain is only
   busy for the length of one fetch. */
.busy { opacity: 0.5; pointer-events: none; }

.notice {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 8px 10px;
    font-size: 11px;
    line-height: 1.4;
    color: var(--text-dim);
}

.err-note {
    margin-top: 10px;
    background: rgba(239, 68, 68, 0.1);
    border: 1px solid rgba(239, 68, 68, 0.4);
    border-radius: 4px;
    padding: 6px 10px;
    font-size: 11px;
    line-height: 1.4;
    color: var(--red);
    display: flex;
    align-items: center;
    gap: 8px;
    justify-content: space-between;
}
.retry {
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text); font-size: 11px; padding: 3px 10px; cursor: pointer; flex: none;
}
.retry:hover:not(:disabled) { border-color: var(--accent); }
.retry:disabled { opacity: 0.4; cursor: default; }

.caveat {
    margin-top: 8px;
    font-size: 10px;
    color: var(--amber);
}

.pills {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    /* Fixed height + overflow (spec §4.4): /strikes no longer bands around spot,
       so this list is every listed strike — 321 of them for SPY. */
    max-height: 260px;
    overflow: auto;
}
.pill {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    color: var(--text-dim);
    font-family: var(--mono);
    font-size: 11px;
    padding: 4px 8px;
    cursor: pointer;
    transition: all 0.15s;
}
.pill:hover { border-color: var(--accent); color: var(--text); }
.pill.atm { border-color: var(--amber); color: var(--amber); }
.pill.active { background: var(--accent); border-color: var(--accent); color: #fff; }

.strike-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    max-height: 260px;
    overflow: auto;
}
.strike-col {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}
.col-head {
    position: sticky;
    top: 0;
    background: var(--surface);
    color: var(--text-dimmer);
    font-size: 9px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    padding-bottom: 2px;
}

.confirm {
    width: 100%;
    margin-top: 12px;
    background: var(--accent);
    border: 1px solid var(--accent);
    border-radius: var(--r);
    color: #fff;
    font-size: 12px;
    font-weight: 700;
    padding: 8px 10px;
    cursor: pointer;
    transition: all 0.15s;
}
.confirm:hover:not(:disabled) { opacity: 0.85; }
.confirm:disabled {
    opacity: 0.4;
    cursor: default;
}

.empty { color: var(--text-dimmer); font-size: 11px; }

@media (max-width: 1023px) {
    .pill { padding: 8px 12px; font-size: 12px; }
    .t-btn { padding: 10px; font-size: 13px; }
    .confirm { padding: 12px; font-size: 13px; }
    .val { font-size: 16px; }
    .strike-grid { max-height: 320px; }
    .pills { max-height: 320px; }
    .exp-row { padding: 8px 10px; font-size: 12px; }
    .exp-list { max-height: 190px; }
}
</style>
