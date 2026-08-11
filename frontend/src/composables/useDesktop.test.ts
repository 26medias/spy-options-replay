import { describe, it, expect, beforeEach, vi } from 'vitest';

// The module reads window.__TAURI_INTERNALS__ at import time, so each test
// re-imports it with a fresh module registry.
async function load(desktop: boolean) {
    vi.resetModules();
    if (desktop) (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    else delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
    return import('./useDesktop');
}

describe('useDesktop browser fallback', () => {
    beforeEach(() => localStorage.clear());

    it('reports isDesktop false outside Tauri', async () => {
        const m = await load(false);
        expect(m.isDesktop).toBe(false);
    });

    it('round-trips tabs through localStorage', async () => {
        const m = await load(false);
        expect(await m.desktop.tabsList()).toEqual([]);
        const created = await m.desktop.tabsCreate('id-1', 'replay', '{"symbol":"SPY"}');
        expect(created).toMatchObject({ id: 'id-1', kind: 'replay', position: 0 });
        await m.desktop.tabsUpdateState('id-1', '{"symbol":"QQQ"}');
        expect((await m.desktop.tabsList())[0].state).toBe('{"symbol":"QQQ"}');
        await m.desktop.tabsClose('id-1');
        expect(await m.desktop.tabsList()).toEqual([]);
    });

    it('assigns position as max+1, not count', async () => {
        const m = await load(false);
        await m.desktop.tabsCreate('a', 'replay', '{}');
        await m.desktop.tabsCreate('b', 'replay', '{}');
        await m.desktop.tabsClose('a');
        const c = await m.desktop.tabsCreate('c', 'replay', '{}');
        expect(c.position).toBe(2);
    });

    it('does not resurrect a closed tab on a late state write', async () => {
        const m = await load(false);
        await m.desktop.tabsCreate('a', 'replay', '{}');
        await m.desktop.tabsClose('a');
        await m.desktop.tabsUpdateState('a', '{"symbol":"QQQ"}');
        expect(await m.desktop.tabsList()).toEqual([]);
    });
});
