/**
 * The Budget page's Year plan tab (#507): income, costs and what is left for
 * every budget month of a year. The server works the figures out
 * (YearPlanService); this only draws them.
 */
import { translate as t } from '@nextcloud/l10n';
import { apiFetch } from '../../utils/api.js';
import { escapeHtml } from '../../utils/dom.js';
import * as formatters from '../../utils/formatters.js';
import { showLoadError } from '../../utils/loading.js';

/** How deep each month's tint is, 0 to 1, by its share of the largest result. */
export function heatOf(result) {
    const largest = Math.max(...result.map(Math.abs));
    return result.map(value => (largest > 0 ? Number((Math.abs(value) / largest).toFixed(3)) : 0));
}

export default class YearPlan {
    /** @param {object} page the CategoriesModule showing the Budget page */
    constructor(page) {
        this.page = page;
        this.visible = false;
    }

    /** Show the plan in place of the month's budgets, or the other way round. */
    toggle(show) {
        this.visible = show;
        document.getElementById('budget-view')?.classList.toggle('year-plan-open', show);
        const section = document.getElementById('budget-year-plan');
        if (section) section.hidden = !show;
        return show ? this.load() : undefined;
    }

    async load() {
        this._bind();
        const year = this._select().value;
        const content = document.getElementById('year-plan-content');
        try {
            const plan = await apiFetch(`/apps/budget/api/year-plan/${year}`);
            if (this._select().value === year) this.render(plan);
        } catch (error) {
            console.error('Failed to load the year plan:', error);
            showLoadError(content, t('budget', 'Failed to load the year plan'), () => this.load());
        }
    }

    _select() {
        return document.getElementById('year-plan-year');
    }

    _bind() {
        const select = this._select();
        if (select.dataset.bound) return;
        select.dataset.bound = '1';
        const current = parseInt(this.page._currentBudgetMonth().slice(0, 4), 10);
        for (let year = current - 2; year <= current + 2; year++) {
            select.add(new Option(String(year), String(year), year === current, year === current));
        }
        select.addEventListener('change', () => this.load());
        const step = (by) => () => {
            const index = select.selectedIndex + by;
            if (index < 0 || index >= select.options.length) return;
            select.selectedIndex = index;
            this.load();
        };
        document.getElementById('year-plan-prev').addEventListener('click', step(-1));
        document.getElementById('year-plan-next').addEventListener('click', step(1));
    }

    render(plan) {
        const content = document.getElementById('year-plan-content');
        const money = (value) => this.page.formatCurrency(value, plan.currency);
        const names = plan.months.map(month => formatters.monthName(parseInt(month.slice(5), 10)));
        const short = plan.months.map(month => formatters.parseLocalDate(month + '-01')
            .toLocaleDateString(formatters.userLocale(), { month: 'short' }));

        if (plan.income.rows.length === 0 && plan.costs.rows.length === 0) {
            content.innerHTML = `<p class="budget-section-hint">${escapeHtml(t('budget', 'Nothing planned for this year. Add bills, recurring income or budgets and they show here.'))}</p>`;
            return;
        }

        const heat = heatOf(plan.result);
        const sign = (value) => (value < 0 ? 'negative' : (value > 0 ? 'positive' : 'zero'));
        const tiles = plan.result.map((result, i) => `
            <div class="heatmap-month ${sign(result)}" style="--heat: ${heat[i]};">
                <div class="heatmap-month-name">${escapeHtml(names[i])}</div>
                <div class="heatmap-month-total">${money(result)}</div>
                <div class="heatmap-month-budget">${escapeHtml(t('budget', '{income} in, {costs} out', { income: money(plan.income.totals[i]), costs: money(plan.costs.totals[i]) }))}</div>
            </div>`).join('');

        const cell = (value, title = '') => `<td class="amount ${value === 0 ? 'zero' : ''}"${title ? ` title="${escapeHtml(title)}"` : ''}>${value === 0 ? '\u2014' : money(value)}</td>`;
        const row = (item, madeOf) => `
            <tr>
                <th scope="row">${escapeHtml(item.name)}</th>
                ${item.amounts.map((amount, i) => cell(amount, item.due[i] && item.budget[i] ? madeOf(money(item.due[i]), money(item.budget[i])) : '')).join('')}
                ${cell(item.total)}
            </tr>`;
        const section = (heading, data, totalLabel, madeOf) => `
            <tbody>
                <tr class="year-plan-heading"><th scope="rowgroup">${escapeHtml(heading)}</th><td colspan="13"></td></tr>
                ${data.rows.map(item => row(item, madeOf)).join('')}
                <tr class="year-plan-total"><th scope="row">${escapeHtml(totalLabel)}</th>${data.totals.map(value => cell(value)).join('')}${cell(data.total)}</tr>
            </tbody>`;

        content.innerHTML = `
            <div class="heatmap-grid year-plan-heatmap">${tiles}</div>
            <div class="year-plan-table-wrapper" tabindex="0" role="region" aria-label="${escapeHtml(t('budget', 'Year plan'))}">
                <table class="year-plan-table">
                    <thead><tr>
                        <th scope="col">${escapeHtml(t('budget', 'Category'))}</th>
                        ${short.map(name => `<th scope="col" class="amount">${escapeHtml(name)}</th>`).join('')}
                        <th scope="col" class="amount">${escapeHtml(t('budget', 'Year'))}</th>
                    </tr></thead>
                    ${section(t('budget', 'Income'), plan.income, t('budget', 'Total income'),
                        (due, budget) => t('budget', 'Recurring income {due}, rest of the budget {budget}', { due, budget }))}
                    ${section(t('budget', 'Costs'), plan.costs, t('budget', 'Total costs'),
                        (due, budget) => t('budget', 'Bills {due}, rest of the budget {budget}', { due, budget }))}
                    <tfoot><tr class="year-plan-result">
                        <th scope="row">${escapeHtml(t('budget', 'Result'))}</th>
                        ${[...plan.result, plan.resultTotal].map(value => `<td class="amount ${sign(value)}">${money(value)}</td>`).join('')}
                    </tr></tfoot>
                </table>
            </div>`;
    }
}
