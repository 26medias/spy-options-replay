import { describe, it, expect } from 'vitest';
import { timeAgo } from './time';

describe('timeAgo', () => {
    const NOW = Date.parse('2026-07-12T12:00:00Z');
    const at = (iso: string) => timeAgo(iso, NOW);

    it('seconds', () => expect(at('2026-07-12T11:59:30Z')).toBe('30s ago'));
    it('minutes', () => expect(at('2026-07-12T11:45:00Z')).toBe('15m ago'));
    it('hours', () => expect(at('2026-07-12T09:00:00Z')).toBe('3h ago'));
    it('days', () => expect(at('2026-07-09T12:00:00Z')).toBe('3d ago'));
    it('months', () => expect(at('2026-05-12T12:00:00Z')).toBe('2mo ago'));
    it('clamps a future timestamp to 0s', () => expect(at('2026-07-12T12:01:00Z')).toBe('0s ago'));
    it('returns empty string on an invalid date', () => expect(at('not-a-date')).toBe(''));
});
