/** A payoff month counted on from the 31st skipped the shorter month after it. */

import { describe, it, expect, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({ translate: (_app, text) => text, translatePlural: (_app, singular) => singular }));

import { shiftMonthsClamped } from '../../src/utils/formatters.js';

const shifted = (date, months) => { shiftMonthsClamped(date, months); return [date.getFullYear(), date.getMonth() + 1, date.getDate()]; };

describe('shiftMonthsClamped', () => {
    it('stays in the month it counts to', () => {
        expect(shifted(new Date(2027, 0, 31), 1)).toEqual([2027, 2, 28]);
        expect(shifted(new Date(2026, 9, 31), 13)).toEqual([2027, 11, 30]);
        expect(shifted(new Date(2027, 4, 15), -6)).toEqual([2026, 11, 15]);
    });
});
