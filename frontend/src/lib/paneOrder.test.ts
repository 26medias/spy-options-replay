import { describe, it, expect } from 'vitest';
import { paneOrder } from './paneOrder';

const wl = (id: string, symbols: string[]) => ({ id, name: id, symbols });

describe('paneOrder', () => {
    it('keeps group order, then symbol order within each group', () => {
        expect(paneOrder([wl('a', ['SPY', 'QQQ']), wl('b', ['IWM'])])).toEqual(['SPY', 'QQQ', 'IWM']);
    });
    it('collapses a duplicate to its FIRST occurrence', () => {
        expect(paneOrder([wl('a', ['SPY', 'QQQ']), wl('b', ['QQQ', 'IWM'])])).toEqual(['SPY', 'QQQ', 'IWM']);
    });
    it('is stable when a later group is added', () => {
        const before = paneOrder([wl('a', ['SPY', 'QQQ'])]);
        const after = paneOrder([wl('a', ['SPY', 'QQQ']), wl('b', ['IWM'])]);
        expect(after.slice(0, before.length)).toEqual(before);
    });
    it('returns an empty list for no groups and for empty groups', () => {
        expect(paneOrder([])).toEqual([]);
        expect(paneOrder([wl('a', [])])).toEqual([]);
    });
});
