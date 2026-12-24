/**
 * Moving money between envelope budgets (#495): the dialog on the Budget
 * page and the list of envelope transfers under the budgets.
 *
 * A move is not a transaction: it only changes what the two envelopes hold,
 * so nothing here touches the transactions list or the reports.
 */
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import { apiFetch } from '../../utils/api.js';
import { closeModal, escapeHtml } from '../../utils/dom.js';
import { confirmDialog } from '../../utils/dialogs.js';
import { showError, showSuccess } from '../../utils/notifications.js';
import { once } from '../../utils/submitGuard.js';
import { parseLocalDate, userLocale } from '../../utils/formatters.js';

const monthLabel = (month) => parseLocalDate(month + '-01')
    .toLocaleDateString(userLocale(), { month: 'long', year: 'numeric' });

/** Envelopes money can go to from `fromId`: the others with the same owner. */
export function moveTargets(envelopes, fromId) {
    const from = envelopes.find(e => e.categoryId === fromId);
    return from ? envelopes.filter(e => e.owner === from.owner && e.categoryId !== fromId) : [];
}

/** Whether a move is for more than the envelope has left. */
export function movesTooMuch(available, amount) {
    return amount > 0 && amount - Math.max(available, 0) > 0.000001;
}

export default class EnvelopeMoves {
    /** @param {object} page the CategoriesModule showing the Budget page */
    constructor(page) {
        this.page = page;
        this.envelopes = [];
        this.moves = [];
        this.month = null;
    }

    async load() {
        const month = this.page.budgetMonth;
        try {
            const data = await apiFetch(`/apps/budget/api/envelope-moves?month=${encodeURIComponent(month)}`);
            if (this.page.budgetMonth !== month) return;
            this.envelopes = data?.envelopes || [];
            this.moves = data?.moves || [];
        } catch (error) {
            if (this.page.budgetMonth !== month) return;
            console.error('Failed to load envelope transfers:', error);
            this.envelopes = [];
            this.moves = [];
        }
        this.month = month;
        this.render();
    }

    /** The row button; empty unless the category runs an envelope this month. */
    buttonHtml(category) {
        return `<button type="button" class="budget-move-money" data-category-id="${category.id}"
                title="${t('budget', 'Move money from this envelope to another')}"
                aria-label="${escapeHtml(t('budget', 'Move money from {category}', { category: category.name }))}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M21 9l-4-4v3h-7v2h7v3l4-4zM3 15l4 4v-3h7v-2H7v-3l-4 4z"/></svg></button>`;
    }

    bindRows() {
        document.querySelectorAll('.budget-move-money').forEach(button => {
            button.addEventListener('click', () => this.open(parseInt(button.dataset.categoryId, 10)));
        });
    }

    async open(fromId) {
        const modal = document.getElementById('envelope-move-modal');
        if (!modal) return;
        // Spending may have changed since the page was drawn
        await this.load();
        const from = this.envelopes.find(e => e.categoryId === fromId);
        if (!from) {
            showError(t('budget', 'Failed to load envelope transfers'));
            return;
        }
        if (moveTargets(this.envelopes, fromId).length === 0) {
            showError(t('budget', 'Turn on envelope budgeting for another category first, so there is somewhere to move the money.'));
            return;
        }
        this._bindModal(modal);

        const label = (e) => escapeHtml(e.sharedBy ? `${e.name} (${e.sharedBy})` : e.name);
        const fromSelect = document.getElementById('envelope-move-from');
        fromSelect.innerHTML = this.envelopes
            .filter(e => moveTargets(this.envelopes, e.categoryId).length > 0)
            .map(e => `<option value="${e.categoryId}"${e.categoryId === fromId ? ' selected' : ''}>${label(e)}</option>`)
            .join('');
        document.getElementById('envelope-move-amount').value = '';
        document.getElementById('envelope-move-note').value = '';
        document.getElementById('envelope-move-month').textContent = t('budget',
            'Counts from {month} onwards. No transaction is made, and your budgets and reports stay as they are.',
            { month: monthLabel(this.month) });
        this._fillTargets();
        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
        document.getElementById('envelope-move-to').focus();
    }

    _bindModal(modal) {
        if (modal.dataset.bound) return;
        modal.dataset.bound = '1';
        modal.querySelector('.cancel-btn').addEventListener('click', () => closeModal(modal));
        document.getElementById('envelope-move-from').addEventListener('change', () => this._fillTargets());
        document.getElementById('envelope-move-to').addEventListener('change', () => this._describe());
        document.getElementById('envelope-move-amount').addEventListener('input', () => this._describe());
        const form = document.getElementById('envelope-move-form');
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            once('envelope-move', form.querySelector('button[type="submit"]'), () => this._submit(modal));
        });
    }

    _fillTargets() {
        const toSelect = document.getElementById('envelope-move-to');
        const previous = parseInt(toSelect.value, 10);
        toSelect.innerHTML = moveTargets(this.envelopes, this._selected('from')?.categoryId)
            .map(e => `<option value="${e.categoryId}"${e.categoryId === previous ? ' selected' : ''}>${escapeHtml(e.name)}</option>`)
            .join('');
        this._describe();
    }

    _selected(side) {
        const id = parseInt(document.getElementById(`envelope-move-${side}`).value, 10);
        return this.envelopes.find(e => e.categoryId === id);
    }

    /** What each side has, and has after the move; a warning, not a refusal. */
    _describe() {
        const from = this._selected('from');
        const to = this._selected('to');
        const amount = parseFloat(document.getElementById('envelope-move-amount').value) || 0;
        const money = (value) => this.page.formatCurrency(value);
        const text = (envelope, change) => !envelope ? '' : (amount > 0
            ? t('budget', '{amount} available, {after} after the move', { amount: money(envelope.available), after: money(envelope.available + change) })
            : t('budget', '{amount} available', { amount: money(envelope.available) }));
        document.getElementById('envelope-move-from-available').textContent = text(from, -amount);
        document.getElementById('envelope-move-to-available').textContent = text(to, amount);

        const warning = document.getElementById('envelope-move-warning');
        const tooMuch = !!from && movesTooMuch(from.available, amount);
        warning.hidden = !tooMuch;
        warning.textContent = tooMuch
            ? t('budget', 'This is more than {category} has available. You can still move it, but the envelope will be overdrawn.', { category: from.name })
            : '';
    }

    async _submit(modal) {
        const from = this._selected('from');
        const to = this._selected('to');
        const amount = parseFloat(document.getElementById('envelope-move-amount').value);
        if (!from || !to) return;
        if (!(amount > 0)) {
            showError(t('budget', 'Enter an amount above zero'));
            return;
        }
        try {
            await apiFetch('/apps/budget/api/envelope-moves', {
                method: 'POST',
                body: {
                    fromCategoryId: from.categoryId,
                    toCategoryId: to.categoryId,
                    amount,
                    month: this.month,
                    note: document.getElementById('envelope-move-note').value.trim() || null,
                },
                errorMessage: t('budget', 'Failed to move the money'),
            });
            closeModal(modal);
            await this.page.refreshBudgetFigures();
            showSuccess(t('budget', '{amount} moved from {from} to {to}', {
                amount: this.page.formatCurrency(amount), from: from.name, to: to.name,
            }));
        } catch (error) {
            console.error('Failed to move money between envelopes:', error);
            showError(error.message || t('budget', 'Failed to move the money'));
        }
    }

    async remove(id) {
        const move = this.moves.find(m => m.id === id);
        if (!move) return;
        const confirmed = await confirmDialog(
            t('budget', 'The {amount} goes back to {category}.', {
                amount: this.page.formatCurrency(move.amount), category: this._sideName(move, 'from'),
            }),
            { title: t('budget', 'Delete this envelope transfer?'), confirmLabel: t('budget', 'Delete'), destructive: true }
        );
        if (!confirmed) return;
        try {
            await apiFetch(`/apps/budget/api/envelope-moves/${id}`, {
                method: 'DELETE',
                errorMessage: t('budget', 'Failed to delete the envelope transfer'),
            });
            await this.page.refreshBudgetFigures();
            showSuccess(t('budget', 'Envelope transfer deleted'));
        } catch (error) {
            console.error('Failed to delete envelope transfer:', error);
            showError(error.message || t('budget', 'Failed to delete the envelope transfer'));
        }
    }

    /**
     * Ask before an envelope with money in it is switched off: the category
     * keeps its budget, but what it carried and was given is no longer
     * counted. True to go ahead.
     */
    async confirmSwitchOff(categoryId) {
        // What is left may have changed since the page was drawn
        await this.load();
        const envelope = this.envelopes.find(e => e.categoryId === categoryId);
        if (!envelope || Math.abs(envelope.available) < 0.005) return true;
        const amount = this.page.formatCurrency(envelope.available);
        return confirmDialog(
            envelope.available > 0
                ? t('budget', '{category} has {amount} left in its envelope. With envelope budgeting off it no longer carries over. To keep it, move it to another envelope first.', { category: envelope.name, amount })
                : t('budget', '{category} is overdrawn: {amount}. With envelope budgeting off that no longer carries over.', { category: envelope.name, amount }),
            { title: t('budget', 'Turn off envelope budgeting?'), confirmLabel: t('budget', 'Turn off') }
        );
    }

    _sideName(move, side) {
        if (move[`${side}Hidden`]) return t('budget', 'A category not shared with you');
        return move[`${side}Name`] || t('budget', 'Deleted category');
    }

    render() {
        const section = document.getElementById('envelope-moves-section');
        const list = document.getElementById('envelope-moves-list');
        if (!section || !list) return;
        section.hidden = this.page.budgetType !== 'expense' || this.moves.length === 0;
        if (section.hidden) return;

        document.getElementById('envelope-moves-count').textContent =
            n('budget', '%n transfer', '%n transfers', this.moves.length);

        const side = (move, which) => {
            const name = escapeHtml(this._sideName(move, which));
            return move[`${which}Counts`] ? name
                : `${name} <span class="envelope-move-off" title="${escapeHtml(t('budget', 'This category has no envelope running over that month now, so this side of the transfer is not counted.'))}">${escapeHtml(t('budget', 'not counted'))}</span>`;
        };
        list.innerHTML = this.moves.map(move => `
            <tr>
                <td data-label="${t('budget', 'Date')}">${escapeHtml(parseLocalDate(move.date).toLocaleDateString(userLocale(), { day: 'numeric', month: 'short', year: 'numeric' }))}</td>
                <td data-label="${t('budget', 'Budget month')}">${escapeHtml(monthLabel(move.month))}</td>
                <td data-label="${t('budget', 'From')}">${side(move, 'from')}</td>
                <td data-label="${t('budget', 'To')}">${side(move, 'to')}</td>
                <td data-label="${t('budget', 'Amount')}" class="amount">${this.page.formatCurrency(move.amount)}</td>
                <td data-label="${t('budget', 'Note')}">${escapeHtml(move.note || '')}${move.sharedBy ? ` <span class="envelope-move-off">${escapeHtml(t('budget', 'Shared by {name}', { name: move.sharedBy }))}</span>` : ''}</td>
                <td>${move.canDelete ? `<button type="button" class="budget-move-delete" data-move-id="${move.id}" title="${t('budget', 'Delete')}" aria-label="${escapeHtml(t('budget', 'Delete the transfer from {from} to {to}', { from: this._sideName(move, 'from'), to: this._sideName(move, 'to') }))}"><span class="icon-delete" aria-hidden="true"></span></button>` : ''}</td>
            </tr>`).join('');
        list.querySelectorAll('.budget-move-delete').forEach(button => {
            button.addEventListener('click', () => once(`envelope-move-delete-${button.dataset.moveId}`, button,
                () => this.remove(parseInt(button.dataset.moveId, 10))));
        });
    }
}
