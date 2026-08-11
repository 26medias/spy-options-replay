<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { fetchNews, type NewsArticle } from '../composables/useApi';
import { timeAgo } from '../lib/time';

const props = defineProps<{ open: boolean; symbol: string }>();
const emit = defineEmits<{ close: [] }>();

const articles = ref<NewsArticle[]>([]);
const loading = ref(false);
const errorMsg = ref<string | null>(null);
let seq = 0;

async function load() {
    if (!props.symbol) return;
    const s = ++seq;
    loading.value = true;
    errorMsg.value = null;
    try {
        const data = await fetchNews(props.symbol, 20);
        if (s !== seq) return;
        articles.value = data;
    } catch (e) {
        if (s !== seq) return;
        errorMsg.value = e instanceof Error ? e.message : 'Failed to load news';
    } finally {
        if (s === seq) loading.value = false;
    }
}

// Fetch when the modal opens, and re-fetch if the symbol changes while open.
watch(
    () => [props.open, props.symbol] as const,
    ([open]) => { if (open) void load(); },
);

function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && props.open) emit('close');
}
function hideBrokenImg(e: Event) {
    (e.target as HTMLImageElement).style.display = 'none';
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
    <div v-if="open" class="news-overlay" @click.self="emit('close')">
        <div class="news-modal">
            <header class="news-head">
                <span class="news-title">News · {{ symbol }}</span>
                <button class="news-btn" :disabled="loading" title="Refresh" @click="load">⟳</button>
                <button class="news-btn close" title="Close" @click="emit('close')">×</button>
            </header>

            <div class="news-body">
                <div v-if="loading && !articles.length" class="news-msg">loading…</div>
                <div v-else-if="errorMsg" class="news-msg err">⚠ {{ errorMsg }}</div>
                <div v-else-if="!articles.length" class="news-msg">No recent news for {{ symbol }}.</div>

                <a
                    v-for="a in articles"
                    :key="a.id"
                    class="news-item"
                    :href="a.url"
                    target="_blank"
                    rel="noopener noreferrer"
                >
                    <img
                        v-if="a.imageUrl"
                        class="news-thumb"
                        :src="a.imageUrl"
                        alt=""
                        loading="lazy"
                        @error="hideBrokenImg"
                    />
                    <div class="news-content">
                        <div class="news-item-title">{{ a.title }}</div>
                        <div class="news-meta">
                            <span v-if="a.publisher" class="news-pub">{{ a.publisher }}</span>
                            <span class="news-ago">{{ timeAgo(a.publishedUtc) }}</span>
                            <span v-for="t in a.tickers.slice(0, 4)" :key="t" class="news-tick">{{ t }}</span>
                        </div>
                        <div v-if="a.description" class="news-desc">{{ a.description }}</div>
                    </div>
                </a>
            </div>
        </div>
    </div>
</template>

<style scoped>
.news-overlay {
    position: fixed; inset: 0; z-index: 100;
    background: rgba(0, 0, 0, 0.55);
    display: grid; place-items: center; padding: 24px;
}
.news-modal {
    width: 100%; max-width: 640px; max-height: 82vh;
    display: flex; flex-direction: column;
    background: var(--surface); border: 1px solid var(--border); border-radius: var(--r);
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.4);
    overflow: hidden;
}
.news-head {
    display: flex; align-items: center; gap: 8px;
    padding: 10px 12px; border-bottom: 1px solid var(--border); flex-shrink: 0;
}
.news-title { font-weight: 700; font-size: 14px; color: var(--text); margin-right: auto; }
.news-btn {
    background: var(--bg); border: 1px solid var(--border); border-radius: var(--r);
    color: var(--text-dim); font-size: 14px; line-height: 1; padding: 5px 10px; cursor: pointer;
}
.news-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--text); }
.news-btn:disabled { opacity: 0.4; cursor: default; }
.news-btn.close { font-size: 16px; }

.news-body { overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 2px; }
.news-msg { color: var(--text-dimmer); font-size: 13px; padding: 24px 12px; text-align: center; }
.news-msg.err { color: var(--red, #ef4444); }

.news-item {
    display: flex; gap: 10px; padding: 10px; border-radius: var(--r);
    text-decoration: none; color: inherit;
}
.news-item:hover { background: var(--bg); }
.news-thumb {
    width: 84px; height: 60px; flex-shrink: 0;
    object-fit: cover; border-radius: var(--r); background: var(--bg);
}
.news-content { min-width: 0; }
.news-item-title {
    font-size: 13px; font-weight: 600; color: var(--text); line-height: 1.35;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.news-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 4px 0; }
.news-pub { font-size: 11px; color: var(--text-dim); }
.news-ago { font-size: 11px; color: var(--text-dimmer); font-family: var(--mono); }
.news-tick {
    font-size: 10px; font-family: var(--mono); color: var(--accent);
    border: 1px solid var(--border); border-radius: var(--r); padding: 0 5px;
}
.news-desc {
    font-size: 12px; color: var(--text-dim); line-height: 1.4;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}

@media (max-width: 640px) {
    .news-overlay { padding: 8px; }
    .news-thumb { width: 64px; height: 48px; }
}
</style>
