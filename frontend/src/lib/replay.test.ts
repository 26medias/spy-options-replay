import { describe, it, expect } from 'vitest';
import { nextBarAfter } from './replay';
import { tickReducer, type ReplayState } from './replay';

describe('nextBarAfter', () => {
    const bars = [
        { t: 100 }, { t: 200 }, { t: 300 }, { t: 400 },
    ];

    it('returns the first bar when cursor is null', () => {
        expect(nextBarAfter(null, bars)).toBe(100);
    });

    it('returns the first bar strictly after the cursor', () => {
        expect(nextBarAfter(150, bars)).toBe(200);
        expect(nextBarAfter(200, bars)).toBe(300);
        expect(nextBarAfter(399, bars)).toBe(400);
    });

    it('returns null when no bar is strictly after the cursor', () => {
        expect(nextBarAfter(400, bars)).toBeNull();
        expect(nextBarAfter(500, bars)).toBeNull();
    });

    it('returns null on an empty bar list', () => {
        expect(nextBarAfter(null, [])).toBeNull();
        expect(nextBarAfter(100, [])).toBeNull();
    });
});

describe('tickReducer', () => {
    const bars = [{ t: 100 }, { t: 200 }, { t: 300 }];

    it('advances cursor to the next bar', () => {
        const state: ReplayState = { cursorTs: 100, playing: true };
        expect(tickReducer(state, bars)).toEqual({ cursorTs: 200, playing: true });
    });

    it('starts at the first bar when cursor is null', () => {
        const state: ReplayState = { cursorTs: null, playing: true };
        expect(tickReducer(state, bars)).toEqual({ cursorTs: 100, playing: true });
    });

    it('stops playing and pins cursor when no next bar exists', () => {
        const state: ReplayState = { cursorTs: 300, playing: true };
        expect(tickReducer(state, bars)).toEqual({ cursorTs: 300, playing: false });
    });

    it('walks the full list step by step', () => {
        let s: ReplayState = { cursorTs: null, playing: true };
        const seen: (number | null)[] = [];
        // Advance until playing flips off.
        for (let i = 0; i < 10 && s.playing; i++) {
            s = tickReducer(s, bars);
            seen.push(s.cursorTs);
        }
        expect(seen).toEqual([100, 200, 300, 300]);
        expect(s.playing).toBe(false);
    });
});
