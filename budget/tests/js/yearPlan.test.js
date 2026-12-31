/** The Budget page's Year plan tab (#507). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
    getLanguage: () => 'en',
    getLocale: () => 'en',
}));
const apiFetch = vi.fn();
vi.mock('../../src/utils/api.js', () => ({ apiFetch: (...args) => apiFetch(...args), ApiError: class extends Error {} }));

import YearPlan, { heatOf } from '../../src/modules/categories/yearPlan.js';

const twelve = (value, first = value) => [first, ...Array(11).fill(value)];
const plan = {
    year: 2026, currency: 'GBP', months: Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`),
    income: { rows: [{ categoryId: 1, name: 'Pay', due: twelve(100), budget: twelve(0), amounts: twelve(100), total: 1200 }], totals: twelve(100), total: 1200 },
    costs: { rows: [{ categoryId: 2, name: '<b>Car</b>', due: twelve(0, 200), budget: twelve(50), amounts: twelve(50, 250), total: 800 }], totals: twelve(50, 250), total: 800 },
    result: twelve(50, -150), resultTotal: 400,
};
let year;

beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = `<div id="budget-view"><div id="budget-year-plan" hidden>
        <button id="year-plan-prev"></button><select id="year-plan-year"></select><button id="year-plan-next"></button>
        <div id="year-plan-content"></div></div></div>`;
    year = new YearPlan({ _currentBudgetMonth: () => '2026-10', formatCurrency: (v) => (v < 0 ? '-£' : '£') + Math.abs(v).toFixed(2) });
    apiFetch.mockResolvedValue(plan);
});

describe('the year plan', () => {
    it('tints each month by its share of the largest result', () => {
        expect(heatOf([-150, 50, 0])).toEqual([1, 0.333, 0]);
        expect(heatOf([0, 0])).toEqual([0, 0]);
    });

    it('takes the place of the month, and gives it back', async () => {
        await year.toggle(true);
        expect(document.getElementById('budget-view').classList.contains('year-plan-open')).toBe(true);
        expect(document.getElementById('budget-year-plan').hidden).toBe(false);
        year.toggle(false);
        expect(document.getElementById('budget-year-plan').hidden).toBe(true);
    });

    it('draws both sections, the result and the heatmap, escaped', async () => {
        await year.toggle(true);
        const content = document.getElementById('year-plan-content');
        expect(content.innerHTML).toContain('&lt;b&gt;Car&lt;/b&gt;');
        expect(content.querySelector('td[title]').title).toBe('Bills £200.00, rest of the budget £50.00');
        expect(content.querySelectorAll('.heatmap-month.negative')).toHaveLength(1);
        const result = [...content.querySelectorAll('.year-plan-result td')].map(td => td.textContent);
        expect(result).toHaveLength(13);
        expect([result[0], result[12]]).toEqual(['-£150.00', '£400.00']);
    });

    it('moves a year at a time', async () => {
        await year.toggle(true);
        document.getElementById('year-plan-next').click();
        expect(apiFetch).toHaveBeenLastCalledWith('/apps/budget/api/year-plan/2027');
    });
});
