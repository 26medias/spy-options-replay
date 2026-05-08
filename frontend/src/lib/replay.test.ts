import { describe, it, expect } from 'vitest';
import { nextBarAfter } from './replay';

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
