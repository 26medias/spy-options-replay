import { describe, it, expect } from 'vitest';
import { gradientColor } from './mcColor';

describe('gradientColor', () => {
    it('clamps the low and high ends', () => {
        expect(gradientColor(0)).toBe('rgb(49,206,83)');
        expect(gradientColor(10)).toBe('rgb(49,206,83)');
        expect(gradientColor(90)).toBe('rgb(235,51,51)');
        expect(gradientColor(100)).toBe('rgb(235,51,51)');
    });
    it('lands on the mid anchor at 50', () => {
        expect(gradientColor(50)).toBe('rgb(38,92,153)');
    });
    it('interpolates on both sides of the mid anchor', () => {
        expect(gradientColor(30)).toBe('rgb(44,149,118)');
        expect(gradientColor(70)).toBe('rgb(137,72,102)');
    });
});
