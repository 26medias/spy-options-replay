import { describe, it, expect } from 'vitest';
import {
    isValidISO, daysInMonth, monthOf, addMonths, addDays, monthLabel,
    monthGrid, inRange, clampISO, monthOutOfRange,
} from './calendar';

describe('isValidISO', () => {
    it('accepts real days', () => {
        expect(isValidISO('2026-08-13')).toBe(true);
        expect(isValidISO('2024-02-29')).toBe(true);   // leap year
    });

    it('rejects a day the month does not have', () => {
        // Date.UTC would roll these into the next month, sending the picker
        // somewhere the user never asked to go.
        expect(isValidISO('2026-02-31')).toBe(false);
        expect(isValidISO('2025-02-29')).toBe(false);  // not a leap year
        expect(isValidISO('2026-04-31')).toBe(false);
    });

    it('rejects anything that is not the shape', () => {
        expect(isValidISO('2026-8-13')).toBe(false);
        expect(isValidISO('13/08/2026')).toBe(false);
        expect(isValidISO('')).toBe(false);
        expect(isValidISO('2026-13-01')).toBe(false);
        expect(isValidISO('2026-00-10')).toBe(false);
    });
});

describe('daysInMonth', () => {
    it('knows the short months and leap years', () => {
        expect(daysInMonth(2026, 2)).toBe(28);
        expect(daysInMonth(2024, 2)).toBe(29);
        expect(daysInMonth(2026, 4)).toBe(30);
        expect(daysInMonth(2026, 12)).toBe(31);
    });
});

describe('addMonths', () => {
    it('carries across the year boundary in both directions', () => {
        expect(addMonths('2026-12', 1)).toBe('2027-01');
        expect(addMonths('2026-01', -1)).toBe('2025-12');
        expect(addMonths('2026-08', 0)).toBe('2026-08');
    });
});

describe('addDays', () => {
    it('crosses months, years and a DST boundary without drifting', () => {
        expect(addDays('2026-08-31', 1)).toBe('2026-09-01');
        expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
        // US DST springs forward on 2026-03-08; noon-UTC pinning keeps this exact.
        expect(addDays('2026-03-07', 1)).toBe('2026-03-08');
        expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
        expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    });
});

describe('monthGrid', () => {
    const grid = monthGrid('2026-08');

    it('is always six weeks, so paging months cannot resize the popover', () => {
        expect(grid).toHaveLength(42);
    });

    it('starts the week on Monday', () => {
        // 2026-08-01 is a Saturday: five leading blanks (Mon-Fri), then the 1st.
        expect(grid.slice(0, 5)).toEqual([null, null, null, null, null]);
        expect(grid[5]).toBe('2026-08-01');
        expect(grid[6]).toBe('2026-08-02');   // Sunday closes the row
    });

    it('pads the tail and holds every day exactly once', () => {
        const days = grid.filter(Boolean);
        expect(days).toHaveLength(31);
        expect(days[30]).toBe('2026-08-31');
        expect(new Set(days).size).toBe(31);
        expect(grid[41]).toBeNull();
    });

    it('has no leading blanks when the month opens on a Monday', () => {
        expect(monthGrid('2026-06')[0]).toBe('2026-06-01');
    });

    it('fits a 31-day month starting Sunday, the worst case for overflow', () => {
        // 2026-03-01 is a Sunday: six leading blanks, last day in cell 37.
        const march = monthGrid('2026-03');
        expect(march[5]).toBeNull();
        expect(march[6]).toBe('2026-03-01');
        expect(march[36]).toBe('2026-03-31');
    });
});

describe('inRange / clampISO', () => {
    it('is inclusive of both bounds', () => {
        expect(inRange('2026-08-13', '2026-08-13', '2026-08-20')).toBe(true);
        expect(inRange('2026-08-20', '2026-08-13', '2026-08-20')).toBe(true);
        expect(inRange('2026-08-12', '2026-08-13', '2026-08-20')).toBe(false);
        expect(inRange('2026-08-21', '2026-08-13', '2026-08-20')).toBe(false);
    });

    it('treats an absent bound as unconstrained', () => {
        expect(inRange('1999-01-01', undefined, '2026-08-20')).toBe(true);
        expect(inRange('2999-01-01', '2026-08-13', undefined)).toBe(true);
    });

    it('clamps to the nearest bound', () => {
        expect(clampISO('2020-01-01', '2026-08-13', '2026-08-20')).toBe('2026-08-13');
        expect(clampISO('2030-01-01', '2026-08-13', '2026-08-20')).toBe('2026-08-20');
        expect(clampISO('2026-08-15', '2026-08-13', '2026-08-20')).toBe('2026-08-15');
    });
});

describe('monthOutOfRange', () => {
    it('is true only when NO day of the month is reachable', () => {
        // The bound falls inside August, so August is still partly reachable.
        expect(monthOutOfRange('2026-08', undefined, '2026-08-14')).toBe(false);
        expect(monthOutOfRange('2026-09', undefined, '2026-08-14')).toBe(true);
        expect(monthOutOfRange('2026-07', '2026-08-01', undefined)).toBe(true);
        expect(monthOutOfRange('2026-08', '2026-08-31', undefined)).toBe(false);
    });
});

describe('monthOf', () => {
    it('takes the YYYY-MM the grid renders from', () => {
        expect(monthOf('2026-08-13')).toBe('2026-08');
    });
});

describe('monthLabel', () => {
    it('names the month and year', () => {
        expect(monthLabel('2026-08')).toBe('August 2026');
        expect(monthLabel('2026-01')).toBe('January 2026');
        expect(monthLabel('2026-12')).toBe('December 2026');
    });
});
