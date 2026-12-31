/** What a goal's card says about when it will be reached. */

import { describe, it, expect, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) => String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

import { goalForecastText } from '../../src/modules/savings/SavingsModule.js';

const settings = { default_currency: 'GBP', date_format: 'Y-m-d' };
const says = (forecast) => goalForecastText({ forecast: { monthlyRate: 50, projectedDate: '2027-03-01', monthlyNeeded: null, ...forecast } }, settings);

describe('goal forecast', () => {
    it.each([
        [{ status: 'reached' }, ''],
        [{ status: 'no_target' }, 'Reached by 2027-03-01 at £50.00 a month.'],
        [{ status: 'on_track', monthlyNeeded: 45 }, 'On track: 2027-03-01 at £50.00 a month.'],
        [{ status: 'ahead', monthlyNeeded: 20 }, 'Ahead: 2027-03-01 at £50.00 a month.'],
        [{ status: 'behind', monthlyNeeded: 80 }, 'Behind: 2027-03-01 at £50.00 a month, £80.00 a month is needed.'],
        [{ status: 'behind' }, 'Behind: 2027-03-01 at £50.00 a month.'],
        [{ status: 'no_target', projectedDate: null }, 'At £50.00 a month it is a very long way off.'],
        [{ status: 'behind', projectedDate: null, monthlyRate: 0 }, 'Nothing saved lately, so there is no forecast.'],
        [{ status: 'no_pace', projectedDate: null, monthlyRate: 0 }, 'Nothing saved lately, so there is no forecast.'],
        [{ status: 'no_pace', projectedDate: null, monthlyRate: 0, monthlyNeeded: 80 }, 'Nothing saved lately. £80.00 a month is needed to reach it in time.'],
    ])('%o', (forecast, expected) => {
        expect(says(forecast)).toBe(expected);
    });

    it('says nothing for a goal that came without one', () => {
        expect(goalForecastText({}, settings)).toBe('');
    });
});
