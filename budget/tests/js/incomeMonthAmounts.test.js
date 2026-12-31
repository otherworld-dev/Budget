/** Income that pays a different amount in some months (#508) */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text) => String(text),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

import IncomeModule from '../../src/modules/income/IncomeModule.js';

const mod = Object.create(IncomeModule.prototype);
const details = () => document.getElementById('income-month-amounts');
const box = (month) => document.querySelector(`#income-month-grid label[data-month="${month}"] input`);
const shown = () => [...document.querySelectorAll('#income-month-grid label:not([hidden])')].map(l => Number(l.dataset.month));

beforeEach(() => {
    document.body.innerHTML = `
        <select id="income-expected-month"><option value=""></option><option value="2">2</option></select>
        <details id="income-month-amounts"><div id="income-month-grid"></div></details>`;
});

afterEach(() => { document.body.innerHTML = ''; });

describe('income amounts by month', () => {
    it('fills a box per month and opens only when one has an amount', () => {
        mod.renderMonthAmounts({});
        expect(shown()).toHaveLength(12);
        expect(details().open).toBe(false);

        mod.renderMonthAmounts({ 3: 120.5 });
        expect(details().open).toBe(true);
        expect(box(3).value).toBe('120.5');
        expect(box(4).value).toBe('');
        expect('amount' in box(3).dataset).toBe(true);
    });

    it('sends only the months with an amount', () => {
        mod.renderMonthAmounts({ 3: 120.5 });
        box(12).value = '800';
        box(5).value = '0';
        expect(mod.readMonthAmounts()).toEqual({ 3: 120.5, 12: 800 });
    });

    it('offers the months a quarterly or half-yearly income falls in', () => {
        mod.renderMonthAmounts({ 1: 5, 2: 7 });
        document.getElementById('income-expected-month').value = '2';

        mod.updateMonthAmounts('quarterly');
        expect(shown()).toEqual([2, 5, 8, 11]);
        // A month it no longer falls in is not saved
        expect(mod.readMonthAmounts()).toEqual({ 2: 7 });

        mod.updateMonthAmounts('semi-annually');
        expect(shown()).toEqual([2, 8]);
    });

    it('is not offered for income paid once or once a year', () => {
        mod.renderMonthAmounts({ 1: 5 });
        for (const frequency of ['one-time', 'yearly']) {
            mod.updateMonthAmounts(frequency);
            expect(details().style.display).toBe('none');
            expect(mod.readMonthAmounts()).toEqual({});
        }
        mod.updateMonthAmounts('monthly');
        expect(details().style.display).toBe('');
    });
});
