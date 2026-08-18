<script setup lang="ts">
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue';
import {
    isValidISO, monthOf, addMonths, addDays, monthLabel,
    monthGrid, inRange, clampISO, monthOutOfRange,
} from '../lib/calendar';

/**
 * Date input with an in-page calendar.
 *
 * This exists because `<input type="date">` is unusable in the shipped app.
 * WebKitGTK draws its picker as a GTK popup that takes a pointer grab outside
 * the web content: clicks anywhere in the window never reach the page, so no
 * script can dismiss it, and only the whole window losing focus closes it. The
 * popover below is ordinary DOM, so outside-click and Escape work.
 */
const props = defineProps<{
    modelValue: string;
    min?: string;
    max?: string;
    disabled?: boolean;
    title?: string;
}>();
const emit = defineEmits<{ 'update:modelValue': [v: string] }>();

const root = ref<HTMLElement | null>(null);
const open = ref(false);
/**
 * Viewport coordinates for the popover.
 *
 * It is `position: fixed`, not absolute, because TopBar's `.topbar` takes
 * `overflow-y: hidden` below 1023px — an absolutely-positioned popover is a
 * descendant of that box and gets sliced off at the bar's 52px, leaving the
 * bottom rows of the month drawn behind the chart and unclickable. Fixed
 * positioning takes the popover out of every ancestor's clip.
 */
const popPos = ref({ left: 0, top: 0 });
const POP_W = 226;
const POP_H = 203;
/** The month on screen, which the user pages independently of the selection. */
const viewMonth = ref(monthOf(props.modelValue || '2000-01'));
/** The keyboard cursor. Distinct from the selection: moving it selects nothing. */
const cursor = ref(props.modelValue);
const text = ref(props.modelValue);

// The field is not the source of truth — the tab's state is. A date changed by
// the ◀ ▶ buttons beside us, or by restoring a tab, has to land here.
watch(() => props.modelValue, (v) => {
    text.value = v;
    cursor.value = v;
    if (!open.value) viewMonth.value = monthOf(v || '2000-01');
});

const weeks = computed(() => {
    const cells = monthGrid(viewMonth.value);
    return [0, 1, 2, 3, 4, 5].map((w) => cells.slice(w * 7, w * 7 + 7));
});
const canPrevMonth = computed(() => !monthOutOfRange(addMonths(viewMonth.value, -1), props.min, props.max));
const canNextMonth = computed(() => !monthOutOfRange(addMonths(viewMonth.value, 1), props.min, props.max));

function selectable(d: string | null): d is string {
    return d !== null && inRange(d, props.min, props.max);
}

/**
 * Commits what was typed. A real date outside the range is clamped to the bound
 * — the user aimed past the end of the data, and the nearest reachable day is
 * what they meant. Anything unparseable reverts instead of clearing: a
 * half-typed date must not blank the chart behind it.
 *
 * `text` is written back explicitly in both cases. Leaving it alone would let an
 * out-of-range string sit on screen over correct state whenever the clamp landed
 * on the date already selected, since then nothing changes to re-render it.
 */
function commitText() {
    const v = text.value.trim();
    if (!isValidISO(v)) { text.value = props.modelValue; return; }
    const clamped = clampISO(v, props.min, props.max);
    text.value = clamped;
    if (clamped !== props.modelValue) emit('update:modelValue', clamped);
}

function choose(d: string) {
    close();
    if (d !== props.modelValue) emit('update:modelValue', d);
}

function toggle() {
    open.value ? close() : openPop();
}

/** Anchored under the field, flipped or nudged so it always lands on screen. */
function place() {
    const r = root.value?.getBoundingClientRect();
    if (!r) return;
    const below = r.bottom + 6;
    popPos.value = {
        left: Math.max(8, Math.min(r.left, window.innerWidth - POP_W - 8)),
        top: below + POP_H > window.innerHeight - 8 ? Math.max(8, r.top - POP_H - 6) : below,
    };
}

async function openPop() {
    if (props.disabled) return;
    const start = clampISO(props.modelValue || props.max || props.min || '2000-01-01', props.min, props.max);
    cursor.value = start;
    viewMonth.value = monthOf(start);
    place();
    open.value = true;
    // mousedown, not click: a click that begins inside the popover and ends
    // outside it (a drag off a day cell) would otherwise close it mid-press.
    document.addEventListener('mousedown', onDocDown, true);
    // CAPTURE. App.vue listens for Escape on window to clear a replay entry, and
    // bubble order would let it fire first when focus is on a day button — the
    // user would lose their entry instead of closing the calendar.
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    // Fixed coordinates are computed once; anything that moves the field out from
    // under them has to dismiss rather than leave the popover stranded. Capture,
    // so a scrolling container counts and not just the window.
    window.addEventListener('scroll', close, true);
    await nextTick();
    (root.value?.querySelector('.day.cursor') as HTMLElement | null)?.focus();
}

function close() {
    if (!open.value) return;
    open.value = false;
    document.removeEventListener('mousedown', onDocDown, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('scroll', close, true);
}

function onDocDown(e: MouseEvent) {
    if (!root.value?.contains(e.target as Node)) close();
}

async function moveCursor(next: string) {
    cursor.value = clampISO(next, props.min, props.max);
    viewMonth.value = monthOf(cursor.value);
    await nextTick();
    (root.value?.querySelector('.day.cursor') as HTMLElement | null)?.focus();
}

function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
        // Stopped here so it cannot also reach App.vue's replay handler.
        e.preventDefault(); e.stopPropagation();
        close();
        (root.value?.querySelector('input') as HTMLElement | null)?.focus();
        return;
    }
    // Typing in the text field must keep working while the calendar is open.
    if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return;
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) {
        e.preventDefault(); e.stopPropagation();
        void moveCursor(addDays(cursor.value, step[e.key]));
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
        e.preventDefault(); e.stopPropagation();
        const ym = addMonths(viewMonth.value, e.key === 'PageUp' ? -1 : 1);
        void moveCursor(`${ym}-${cursor.value.slice(8)}`);
    } else if (e.key === 'Enter' && selectable(cursor.value)) {
        e.preventDefault(); e.stopPropagation();
        choose(cursor.value);
    }
}

function pageMonth(n: number) {
    viewMonth.value = addMonths(viewMonth.value, n);
}

onBeforeUnmount(close);

const DOW = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const dayNum = (d: string) => String(Number(d.slice(8)));
</script>

<template>
    <div ref="root" class="datefield">
        <input
            class="date"
            type="text"
            inputmode="numeric"
            spellcheck="false"
            :value="text"
            :disabled="disabled"
            :title="title"
            @input="text = ($event.target as HTMLInputElement).value"
            @change="commitText"
            @keydown.enter.prevent="commitText"
        />
        <button
            type="button"
            class="cal-btn"
            :class="{ on: open }"
            :disabled="disabled"
            :title="title || 'Pick a date'"
            aria-label="Pick a date"
            @click="toggle"
        >▾</button>

        <div
            v-if="open"
            class="pop"
            :style="{ left: `${popPos.left}px`, top: `${popPos.top}px` }"
        >
            <div class="pop-head">
                <button type="button" class="mo" :disabled="!canPrevMonth" @click="pageMonth(-1)">◀</button>
                <span class="mo-label">{{ monthLabel(viewMonth) }}</span>
                <button type="button" class="mo" :disabled="!canNextMonth" @click="pageMonth(1)">▶</button>
            </div>
            <div class="dow">
                <span v-for="d in DOW" :key="d">{{ d }}</span>
            </div>
            <div v-for="(week, wi) in weeks" :key="wi" class="week">
                <template v-for="(d, di) in week" :key="di">
                    <span v-if="!d" class="pad"></span>
                    <button
                        v-else
                        type="button"
                        class="day"
                        :class="{
                            sel: d === modelValue,
                            cursor: d === cursor,
                            off: !selectable(d),
                        }"
                        :disabled="!selectable(d)"
                        :title="d"
                        @click="choose(d)"
                    >{{ dayNum(d) }}</button>
                </template>
            </div>
        </div>
    </div>
</template>

<style scoped>
.datefield { position: relative; display: flex; align-items: stretch; gap: 4px; }
.date {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--r);
    color: var(--text);
    font-family: var(--mono);
    font-size: 12px;
    padding: 5px 10px;
    outline: none;
    width: 104px;
}
.date:focus { border-color: var(--accent); }
.date:disabled { opacity: 0.45; cursor: not-allowed; }
.cal-btn {
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text-dim); font-size: 11px; padding: 0 7px; cursor: pointer;
}
.cal-btn:hover:not(:disabled) { color: var(--text); border-color: var(--accent); }
.cal-btn.on { border-color: var(--accent); color: var(--accent); }
.cal-btn:disabled { opacity: 0.45; cursor: not-allowed; }

/* Fixed, and positioned from JS — see popPos. `absolute` would be clipped by
   TopBar's overflow-y:hidden below 1023px. Width and height are pinned because
   the placement maths reads them as constants. */
.pop {
    position: fixed; z-index: 100;
    width: 226px; height: 203px; box-sizing: border-box;
    background: var(--surface); border: 1px solid var(--border); border-radius: var(--r);
    padding: 8px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    user-select: none;
}
.pop-head { display: flex; align-items: center; gap: 4px; margin-bottom: 6px; }
.mo {
    background: none; border: none; color: var(--text-dim); cursor: pointer;
    font-size: 11px; padding: 2px 6px; border-radius: 3px;
}
.mo:hover:not(:disabled) { color: var(--text); background: var(--bg); }
.mo:disabled { opacity: 0.3; cursor: not-allowed; }
.mo-label {
    flex: 1; text-align: center; font-size: 12px; font-weight: 600;
    color: var(--text); white-space: nowrap;
}
/* Fixed 28px cells: the grid must not reflow between months. */
.dow, .week { display: grid; grid-template-columns: repeat(7, 28px); gap: 2px; }
.dow {
    margin-bottom: 2px; font-size: 10px; color: var(--text-dimmer);
    text-align: center; font-family: var(--mono);
}
.day, .pad { height: 24px; }
.day {
    background: none; border: 1px solid transparent; border-radius: 3px;
    color: var(--text-dim); font-family: var(--mono); font-size: 11px; cursor: pointer;
}
.day:hover:not(:disabled) { background: var(--bg); color: var(--text); }
.day.cursor { border-color: var(--border); color: var(--text); }
.day.cursor:focus { border-color: var(--accent); outline: none; }
.day.sel { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
.day.off { opacity: 0.25; cursor: not-allowed; }
</style>
