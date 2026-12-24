/**
 * Combined budgets (#503): one limit over several expense categories, and
 * optionally only some accounts, in a section of its own under the category
 * budgets. They add nothing to the page's totals.
 */
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import { apiFetch } from '../../utils/api.js';
import { closeModal, escapeHtml } from '../../utils/dom.js';
import { confirmDialog } from '../../utils/dialogs.js';
import { showError, showSuccess } from '../../utils/notifications.js';
import { once } from '../../utils/submitGuard.js';
import { expenseProgressStatus, overBudgetText, progressBarAttrs } from '../../utils/budgetProgress.js';

/** Expense categories as a flat list, each with its depth and ancestors. */
export function expenseRows(tree, depth = 0, ancestors = []) {
    return (tree || [])
        .filter(cat => cat.type === 'expense')
        .flatMap(cat => [
            { id: cat.id, name: cat.name, depth, ancestors },
            ...expenseRows(cat.children, depth + 1, [...ancestors, cat.id]),
        ]);
}

/** The chosen ids without any that a chosen parent covers already. */
export function topmostOnly(rows, chosen) {
    return rows.filter(row => chosen.has(row.id) && !row.ancestors.some(id => chosen.has(id))).map(row => row.id);
}

const periodLabel = (period) => ({
    weekly: t('budget', 'Weekly'),
    monthly: t('budget', 'Monthly'),
    quarterly: t('budget', 'Quarterly'),
    yearly: t('budget', 'Yearly'),
}[period] || period);

export default class CombinedBudgets {
    /** @param {object} page the CategoriesModule showing the Budget page */
    constructor(page) {
        this.page = page;
        this.budgets = [];
        this._editing = null;
    }

    async load() {
        const month = this.page.budgetMonth;
        let budgets = [];
        try {
            budgets = await apiFetch(`/apps/budget/api/combined-budgets?month=${encodeURIComponent(month)}`);
        } catch (error) {
            console.error('Failed to load combined budgets:', error);
        }
        if (this.page.budgetMonth !== month) return;
        this.budgets = Array.isArray(budgets) ? budgets : [];
        this.render();
    }

    render() {
        const section = document.getElementById('combined-budgets-section');
        const list = document.getElementById('combined-budgets-list');
        if (!section || !list) return;
        section.hidden = this.page.budgetType !== 'expense';
        if (!section.dataset.bound) {
            section.dataset.bound = '1';
            document.getElementById('combined-budget-add').addEventListener('click', () => this.open(null));
        }

        const count = document.getElementById('combined-budgets-count');
        count.textContent = this.budgets.length ? n('budget', '%n budget', '%n budgets', this.budgets.length) : '';
        if (this.budgets.length && !this._opened) {
            section.open = true; // once; after that it is the user's choice
            this._opened = true;
        }
        document.getElementById('combined-budgets-table').hidden = this.budgets.length === 0;
        document.getElementById('combined-budgets-empty').hidden = this.budgets.length > 0;

        const money = (value) => this.page.formatCurrency(value);
        list.innerHTML = this.budgets.map(budget => {
            const ratio = budget.budgeted > 0 ? (budget.spent / budget.budgeted) * 100 : (budget.spent > 0 ? 100 : 0);
            const percentage = Math.min(Math.max(ratio, 0), 100);
            const over = budget.spent - budget.budgeted > 0.005;
            const toDate = budget.toDate ? `<span class="budget-period-to-date">${escapeHtml(budget.period === 'yearly'
                ? t('budget', '{spent} of {budget} this year', { spent: money(budget.toDate.spent), budget: money(budget.amount) })
                : t('budget', '{spent} of {budget} this quarter', { spent: money(budget.toDate.spent), budget: money(budget.amount) }))}</span>` : '';
            const share = budget.period === 'monthly' ? ''
                : `<span class="combined-budget-covers">${escapeHtml(t('budget', '{amount} a month', { amount: money(budget.budgeted) }))}</span>`;
            return `
            <tr data-combined-id="${budget.id}">
                <td data-label="${t('budget', 'Name')}"><span><strong>${escapeHtml(budget.name)}</strong><span class="combined-budget-covers">${escapeHtml(this._covers(budget))}</span></span></td>
                <td data-label="${t('budget', 'Budget')}" class="amount"><span>${money(budget.amount)}${share}</span></td>
                <td data-label="${t('budget', 'Period')}">${escapeHtml(periodLabel(budget.period))}</td>
                <td data-label="${t('budget', 'Spent')}" class="amount">${money(budget.spent)}</td>
                <td data-label="${t('budget', 'Remaining')}" class="amount budget-remaining ${budget.remaining < 0 ? 'negative' : (budget.remaining > 0 ? 'positive' : 'zero')}">${money(budget.remaining)}</td>
                <td data-label="${t('budget', 'Progress')}">
                    <div class="budget-progress-wrapper">
                        <div class="budget-progress-bar" ${progressBarAttrs(ratio, budget.name)}>
                            <div class="budget-progress-fill ${expenseProgressStatus(percentage)}" style="width: ${percentage}%"></div>
                        </div>
                        <span class="budget-progress-text">${Math.round(percentage)}%</span>
                        ${overBudgetText(over)}
                        ${toDate}
                    </div>
                </td>
                <td class="combined-budget-actions">
                    <button type="button" class="budget-move-delete combined-budget-edit" title="${t('budget', 'Edit')}" aria-label="${escapeHtml(t('budget', 'Edit {name}', { name: budget.name }))}"><span class="icon-rename" aria-hidden="true"></span></button>
                    <button type="button" class="budget-move-delete combined-budget-delete" title="${t('budget', 'Delete')}" aria-label="${escapeHtml(t('budget', 'Delete {name}', { name: budget.name }))}"><span class="icon-delete" aria-hidden="true"></span></button>
                </td>
            </tr>`;
        }).join('');

        list.querySelectorAll('tr').forEach(row => {
            const id = parseInt(row.dataset.combinedId, 10);
            row.querySelector('.combined-budget-edit').addEventListener('click', () => this.open(id));
            const button = row.querySelector('.combined-budget-delete');
            button.addEventListener('click', () => once(`combined-delete-${id}`, button, () => this.remove(id)));
        });
    }

    /** "Food, Fun · Joint": what the budget covers, in words. */
    _covers(budget) {
        const names = expenseRows(this.page.categoryTree)
            .filter(row => budget.categoryIds.includes(row.id)).map(row => row.name);
        const categories = names.length ? names.join(', ') : t('budget', 'None of its categories are left');
        if (budget.accountIds === null) return categories;
        const accounts = this._accounts().filter(a => budget.accountIds.includes(a.id)).map(a => (a.excludedFromReports
            ? t('budget', '{name} (not counted, left out of reports)', { name: a.name }) : a.name));
        return categories + ' \u00B7 ' + (accounts.length ? accounts.join(', ') : t('budget', 'None of its accounts are left'));
    }

    // History counts here, so closed accounts stay in the list
    _accounts() {
        return this.page.accounts || [];
    }

    open(id) {
        const modal = document.getElementById('combined-budget-modal');
        if (!modal) return;
        const budget = id === null ? null : this.budgets.find(b => b.id === id);
        this._editing = budget || null;
        this._bindModal(modal);

        document.getElementById('combined-budget-title').textContent = budget
            ? t('budget', 'Edit combined budget') : t('budget', 'New combined budget');
        document.getElementById('combined-budget-name').value = budget?.name || '';
        document.getElementById('combined-budget-amount').value = budget ? String(budget.amount) : '';
        document.getElementById('combined-budget-period').value = budget?.period || 'monthly';

        this._rows = expenseRows(this.page.filterBudgetCategories(this.page.categoryTree || []));
        const chosen = new Set(budget?.categoryIds || []);
        document.getElementById('combined-budget-categories').innerHTML = this._rows.map(row => `
            <label class="combined-budget-option" style="padding-inline-start: ${8 + row.depth * 20}px">
                <input type="checkbox" value="${row.id}" ${chosen.has(row.id) ? 'checked' : ''}>
                <span>${escapeHtml(row.name)}</span>
            </label>`).join('') || `<p class="form-text">${escapeHtml(t('budget', 'No categories yet'))}</p>`;
        this._syncChildren();
        // Chosen categories the list doesn't show, because they are left out
        // of budgets or reports for now, stay chosen
        const listed = new Set(this._rows.map(row => row.id));
        this._unlisted = (budget?.categoryIds || []).filter(categoryId => !listed.has(categoryId));
        const kept = document.getElementById('combined-budget-kept');
        kept.hidden = this._unlisted.length === 0;
        kept.textContent = this._unlisted.length === 0 ? '' : n('budget',
            '%n more category is chosen but left out of budgets or reports. It is kept and counts nothing for now.',
            '%n more categories are chosen but left out of budgets or reports. They are kept and count nothing for now.',
            this._unlisted.length);

        // Nothing in an account left out of reports counts as spending, so
        // it isn't offered; one chosen before that is shown for what it is
        const accounts = new Set(budget?.accountIds || []);
        document.getElementById('combined-budget-accounts').innerHTML = this._accounts()
            .filter(account => !account.excludedFromReports || accounts.has(account.id))
            .map(account => {
                const note = account.excludedFromReports ? t('budget', 'not counted, left out of reports')
                    : (account.closed ? t('budget', 'Closed') : '');
                return `
            <label class="combined-budget-option">
                <input type="checkbox" value="${account.id}" ${accounts.has(account.id) ? 'checked' : ''}>
                <span>${escapeHtml(account.name)}${note ? ` (${escapeHtml(note)})` : ''}</span>
            </label>`;
            }).join('');
        document.getElementById('combined-budget-some-accounts').checked = !!budget && budget.accountIds !== null;
        this._syncAccounts();

        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
        document.getElementById('combined-budget-name').focus();
    }

    _bindModal(modal) {
        if (modal.dataset.bound) return;
        modal.dataset.bound = '1';
        modal.querySelector('.cancel-btn').addEventListener('click', () => closeModal(modal));
        document.getElementById('combined-budget-categories').addEventListener('change', () => this._syncChildren());
        document.getElementById('combined-budget-some-accounts').addEventListener('change', () => this._syncAccounts());
        const form = document.getElementById('combined-budget-form');
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            once('combined-budget', form.querySelector('button[type="submit"]'), () => this._submit(modal));
        });
    }

    /** A chosen category brings its subcategories: tick them and lock them. */
    _syncChildren() {
        const boxes = new Map([...document.querySelectorAll('#combined-budget-categories input')]
            .map(box => [parseInt(box.value, 10), box]));
        for (const row of this._rows) {
            const box = boxes.get(row.id);
            const covered = row.ancestors.some(id => boxes.get(id)?.checked);
            if (covered) {
                box.checked = true;
            } else if (box.disabled) {
                box.checked = false; // its parent was unticked
            }
            box.disabled = covered;
        }
    }

    _syncAccounts() {
        document.getElementById('combined-budget-accounts').hidden =
            !document.getElementById('combined-budget-some-accounts').checked;
    }

    async _submit(modal) {
        const ticked = (id) => [...document.querySelectorAll(`#${id} input:checked`)].map(box => parseInt(box.value, 10));
        const amount = parseFloat(document.getElementById('combined-budget-amount').value);
        if (!(amount > 0)) {
            showError(t('budget', 'Enter an amount above zero'));
            return;
        }
        const body = {
            name: document.getElementById('combined-budget-name').value.trim(),
            amount,
            period: document.getElementById('combined-budget-period').value,
            categoryIds: [...topmostOnly(this._rows, new Set(ticked('combined-budget-categories'))), ...this._unlisted],
            accountIds: document.getElementById('combined-budget-some-accounts').checked ? ticked('combined-budget-accounts') : null,
        };
        if (body.categoryIds.length === 0) {
            showError(t('budget', 'Choose at least one expense category'));
            return;
        }
        try {
            await apiFetch('/apps/budget/api/combined-budgets' + (this._editing ? `/${this._editing.id}` : ''), {
                method: this._editing ? 'PUT' : 'POST',
                body,
                errorMessage: t('budget', 'Failed to save the combined budget'),
            });
            closeModal(modal);
            await this.load();
            showSuccess(t('budget', 'Combined budget saved'));
        } catch (error) {
            console.error('Failed to save combined budget:', error);
            showError(error.message || t('budget', 'Failed to save the combined budget'));
        }
    }

    async remove(id) {
        const budget = this.budgets.find(b => b.id === id);
        if (!budget) return;
        const confirmed = await confirmDialog(
            t('budget', 'Your category budgets and transactions stay as they are.'),
            { title: t('budget', 'Delete {name}?', { name: budget.name }), confirmLabel: t('budget', 'Delete'), destructive: true }
        );
        if (!confirmed) return;
        try {
            await apiFetch(`/apps/budget/api/combined-budgets/${id}`, {
                method: 'DELETE',
                errorMessage: t('budget', 'Failed to delete the combined budget'),
            });
            await this.load();
            showSuccess(t('budget', 'Combined budget deleted'));
        } catch (error) {
            console.error('Failed to delete combined budget:', error);
            showError(error.message || t('budget', 'Failed to delete the combined budget'));
        }
    }
}
