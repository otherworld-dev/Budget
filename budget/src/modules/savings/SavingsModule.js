/**
 * Savings Module - Savings goals tracking and management
 */
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import { semanticColour } from '../../utils/amountColours.js';
import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import { showSuccess, showError, showWarning, showInfo } from '../../utils/notifications.js';
import { once } from '../../utils/submitGuard.js';
import { confirmDialog } from '../../utils/dialogs.js';
import { setDateValue, clearDateValue } from '../../utils/datepicker.js';
import { offerableTags } from '../../utils/tags.js';
import { pickableAccounts, accountOptionLabel, selectAccountValue } from '../../utils/accounts.js';
import { showLoading, showLoadError } from '../../utils/loading.js';
import { apiFetch, ApiError } from '../../utils/api.js';

/**
 * What a goal's card says about when it will be reached (GoalsService::
 * forecastFor()), as plain text; '' for one already reached.
 *
 * @param {object} goal
 * @param {object} settings
 * @returns {string}
 */
export function goalForecastText(goal, settings) {
    const forecast = goal.forecast;
    if (!forecast || forecast.status === 'reached') {
        return '';
    }
    const plain = [undefined, { escape: false, sanitize: false }];
    const money = (amount) => formatters.formatCurrency(amount, null, settings);
    const needed = forecast.monthlyNeeded;

    // One whose target date has passed is behind, whatever was saved
    if (!(forecast.monthlyRate > 0)) {
        return needed
            ? t('budget', 'Nothing saved lately. {amount} a month is needed to reach it in time.', { amount: money(needed) }, ...plain)
            : t('budget', 'Nothing saved lately, so there is no forecast.');
    }

    const params = {
        amount: money(forecast.monthlyRate),
        date: forecast.projectedDate ? formatters.formatDate(forecast.projectedDate, settings) : '',
        needed: needed ? money(needed) : '',
    };
    if (!forecast.projectedDate) {
        return t('budget', 'At {amount} a month it is a very long way off.', params, ...plain);
    }
    switch (forecast.status) {
    case 'ahead':
        return t('budget', 'Ahead: {date} at {amount} a month.', params, ...plain);
    case 'on_track':
        return t('budget', 'On track: {date} at {amount} a month.', params, ...plain);
    case 'behind':
        return needed
            ? t('budget', 'Behind: {date} at {amount} a month, {needed} a month is needed.', params, ...plain)
            : t('budget', 'Behind: {date} at {amount} a month.', params, ...plain);
    default:
        return t('budget', 'Reached by {date} at {amount} a month.', params, ...plain);
    }
}

export default class SavingsModule {
    constructor(app) {
        this.app = app;
        this._eventsSetup = false;
        this._allTagSets = [];
    }

    // Getters for app state
    get savingsGoals() { return this.app.savingsGoals; }
    set savingsGoals(value) { this.app.savingsGoals = value; }
    get accounts() { return this.app.accounts; }
    get settings() { return this.app.settings; }

    async loadSavingsGoalsView() {
        // Before any fetch, so a failed first load leaves working buttons.
        if (!this._eventsSetup) {
            this.setupGoalsEventListeners();
            this._eventsSetup = true;
        }

        showLoading('goals-list');
        try {
            this.savingsGoals = await apiFetch('/apps/budget/api/savings-goals');
            this.updateGoalsSummary();
            this.renderGoals(this.savingsGoals);

            // Populate dropdowns in modal
            this.populateGoalAccountDropdown();
            this.populateGoalTagDropdown();
        } catch (error) {
            console.error('Failed to load savings goals:', error);
            showError(t('budget', 'Failed to load savings goals'));
            const emptyGoals = document.getElementById('empty-goals');
            if (emptyGoals) emptyGoals.style.display = 'none';
            showLoadError('goals-list', t('budget', 'Failed to load savings goals'), () => this.loadSavingsGoalsView());
        }
    }

    updateGoalsSummary() {
        const goals = this.savingsGoals || [];
        const activeGoals = goals.filter(g => !g.completed);
        const completedGoals = goals.filter(g => g.completed);

        const totalSaved = goals.reduce((sum, g) => sum + (parseFloat(g.currentAmount || g.current_amount) || 0), 0);
        const totalTarget = goals.reduce((sum, g) => sum + (parseFloat(g.targetAmount || g.target_amount) || 0), 0);

        document.getElementById('goals-total-count').textContent = activeGoals.length;
        document.getElementById('goals-total-saved').textContent = formatters.formatCurrency(totalSaved, null, this.settings);
        document.getElementById('goals-total-target').textContent = formatters.formatCurrency(totalTarget, null, this.settings);
        document.getElementById('goals-completed-count').textContent = completedGoals.length;
    }

    renderGoals(goals) {
        const goalsList = document.getElementById('goals-list');
        const emptyGoals = document.getElementById('empty-goals');

        if (!goals || goals.length === 0) {
            goalsList.innerHTML = '';
            emptyGoals.style.display = 'block';
            return;
        }

        emptyGoals.style.display = 'none';

        goalsList.innerHTML = goals.map(goal => {
            const current = parseFloat(goal.currentAmount || goal.current_amount) || 0;
            const target = parseFloat(goal.targetAmount || goal.target_amount) || 0;
            // current can go negative (withdrawals exceeding deposits on a
            // tag-linked goal); a negative width is invalid CSS and the fill
            // paints full, so clamp at zero like the dashboard tiles do
            const percentage = target > 0 ? Math.min(Math.max((current / target) * 100, 0), 100) : 0;
            const isCompleted = current >= target;
            const isTagLinked = goal.tagId != null;
            const color = goal.color || '#0082c9';
            const targetDate = goal.targetDate || goal.target_date;

            // Sharing: own goals are always editable; shared goals depend on
            // the permission flag from the API. Deleting a shared goal needs
            // Full control from its owner.
            const isShared = goal._shared === true;
            const canWrite = !isShared || goal._canWrite === true;
            const canDelete = !isShared || goal._canManage === true;
            const owner = goal.userId || goal.user_id || '';

            let targetDateText = '';
            if (targetDate) {
                const date = formatters.parseLocalDate(targetDate);
                const today = new Date();
                const daysLeft = Math.ceil((date - today) / (1000 * 60 * 60 * 24));

                if (daysLeft < 0) {
                    targetDateText = t('budget', 'Target date passed');
                } else if (daysLeft === 0) {
                    targetDateText = t('budget', 'Target date: Today');
                } else if (daysLeft <= 30) {
                    targetDateText = n('budget', '%n day left', '%n days left', daysLeft);
                } else {
                    targetDateText = t('budget', 'Target: {date}', { date: formatters.formatDate(targetDate, this.settings) });
                }
            }

            let footerAction;
            if (isCompleted) {
                footerAction = `<span class="goal-completed-badge"><span class="icon-checkmark"></span> ${t('budget', 'Goal reached!')}</span>`;
            } else if (isTagLinked) {
                footerAction = `<span class="goal-auto-tracked"><span class="icon-tag"></span> ${t('budget', 'Auto-tracked')}</span>`;
            } else if (canWrite) {
                footerAction = `<button class="goal-add-money-btn" data-goal-id="${goal.id}">${t('budget', '+ Add money')}</button>`;
            } else {
                footerAction = '<span></span>';
            }

            // The title is escaped as a whole, so t() neither escapes nor
            // sanitises the name ("&" showed as "&amp;")
            const sharedBadge = isShared
                ? `<span class="goal-shared-badge" title="${dom.escapeHtml(t('budget', 'Shared by {owner}', { owner }, undefined, { escape: false, sanitize: false }))}"><span class="icon-shared"></span> ${t('budget', 'Shared')}</span>`
                : '';

            const forecastText = isCompleted ? '' : goalForecastText(goal, this.settings);

            return `
                <div class="goal-card ${isCompleted ? 'completed' : ''}" data-goal-id="${goal.id}">
                    <div class="goal-card-header">
                        <div class="goal-card-title">
                            <span class="goal-color-indicator" style="background: ${color}"></span>
                            <h3 class="goal-name">${dom.escapeHtml(goal.name)}</h3>
                            ${sharedBadge}
                        </div>
                        <div class="goal-card-actions">
                            ${canWrite ? `<button class="edit-goal-btn" title="${t('budget', 'Edit')}" aria-label="${t('budget', 'Edit')}" data-goal-id="${goal.id}">
                                <span class="icon-rename"></span>
                            </button>` : ''}
                            ${canDelete ? `<button class="delete-goal-btn delete-btn" title="${t('budget', 'Delete')}" aria-label="${t('budget', 'Delete')}" data-goal-id="${goal.id}">
                                <span class="icon-delete"></span>
                            </button>` : ''}
                        </div>
                    </div>

                    <div class="goal-progress-section">
                        <div class="goal-progress-bar">
                            <div class="goal-progress-fill" style="width: ${percentage}%; background: ${isCompleted ? `linear-gradient(90deg, ${semanticColour('positive', '#2e7d32')}, ${semanticColour('positive', '#43a047')})` : `linear-gradient(90deg, ${color}, ${color}dd)`}"></div>
                        </div>
                        <div class="goal-amounts">
                            <span class="goal-current-amount">${formatters.formatCurrency(current, null, this.settings)}</span>
                            <span class="goal-percentage">${percentage.toFixed(0)}%</span>
                            <span class="goal-target-amount">${t('budget', 'of {amount}', { amount: formatters.formatCurrency(target, null, this.settings) })}</span>
                        </div>
                    </div>

                    ${forecastText ? `<p class="goal-forecast ${goal.forecast.status}" title="${dom.escapeHtml(t('budget', 'From what was saved in the last three months'))}">${dom.escapeHtml(forecastText)}</p>` : ''}

                    <div class="goal-footer">
                        ${targetDateText ? `<span class="goal-target-date"><span class="icon-calendar-dark"></span> ${targetDateText}</span>` : '<span></span>'}
                        ${footerAction}
                    </div>
                </div>
            `;
        }).join('');
    }

    setupGoalsEventListeners() {
        // Add goal button
        document.getElementById('add-goal-btn')?.addEventListener('click', () => {
            this.showGoalModal();
        });

        // Empty state add button
        document.getElementById('empty-goals-add-btn')?.addEventListener('click', () => {
            this.showGoalModal();
        });

        // Goal form submission
        document.getElementById('goal-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            await this.saveGoal();
        });

        // Add money form
        document.getElementById('add-to-goal-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            await this.addMoneyToGoal();
        });

        // Event delegation for goal cards
        document.getElementById('goals-list')?.addEventListener('click', (e) => {
            const editBtn = e.target.closest('.edit-goal-btn');
            const deleteBtn = e.target.closest('.delete-goal-btn');
            const addMoneyBtn = e.target.closest('.goal-add-money-btn');

            if (editBtn) {
                const goalId = parseInt(editBtn.dataset.goalId);
                this.editGoal(goalId);
            } else if (deleteBtn) {
                const goalId = parseInt(deleteBtn.dataset.goalId);
                this.deleteGoal(goalId);
            } else if (addMoneyBtn) {
                const goalId = parseInt(addMoneyBtn.dataset.goalId);
                this.showAddMoneyModal(goalId);
            }
        });

        // Goal modal cancel buttons
        const goalModal = document.getElementById('goal-modal');
        if (goalModal) {
            goalModal.querySelectorAll('.cancel-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    goalModal.style.display = 'none';
                });
            });
        }

        // Add money modal cancel buttons
        const addToGoalModal = document.getElementById('add-to-goal-modal');
        if (addToGoalModal) {
            addToGoalModal.querySelectorAll('.cancel-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    addToGoalModal.style.display = 'none';
                });
            });
        }

        // Tag dropdown change - toggle current amount field
        document.getElementById('goal-tag')?.addEventListener('change', (e) => {
            this.updateCurrentAmountFieldState(e.target.value !== '');
        });

        // Color preview
        document.getElementById('goal-color')?.addEventListener('input', (e) => {
            const preview = document.getElementById('goal-color-preview');
            if (preview) {
                preview.style.backgroundColor = e.target.value;
            }
        });
    }

    updateCurrentAmountFieldState(tagLinked) {
        const currentAmountInput = document.getElementById('goal-current');
        const hint = document.getElementById('goal-tag-hint');

        if (currentAmountInput) {
            currentAmountInput.disabled = tagLinked;
            if (tagLinked) {
                currentAmountInput.value = '';
                currentAmountInput.placeholder = t('budget', 'Auto-calculated from tag');
            } else {
                currentAmountInput.placeholder = '0.00';
            }
        }
        if (hint) {
            hint.style.display = tagLinked ? 'block' : 'none';
        }
    }

    populateGoalAccountDropdown() {
        const dropdown = document.getElementById('goal-account');
        if (!dropdown) return;

        // A goal tracks a balance rather than posting into the account, so a
        // closed one is not offered anew but stays if already linked (#372).
        dropdown.innerHTML = `<option value="">${t('budget', 'No linked account')}</option>` +
            pickableAccounts(this.accounts, dropdown.value, { readOnlyShares: true }).map(a =>
                `<option value="${a.id}">${dom.escapeHtml(accountOptionLabel(a))}</option>`
            ).join('');
    }

    async populateGoalTagDropdown() {
        const dropdown = document.getElementById('goal-tag');
        if (!dropdown) return;

        try {
            const [tagSets, globalTags] = await Promise.all([
                apiFetch('/apps/budget/api/tag-sets'),
                apiFetch('/apps/budget/api/tags/global').catch(() => null)
            ]);

            this._allTagSets = tagSets;

            // Every tag by id, hidden ones included, so ensureGoalTagOption()
            // can put back the one a goal is already linked to (#373).
            this._goalTagsById = new Map();

            let html = `<option value="">${t('budget', 'No linked tag')}</option>`;

            // Global tags first — hidden ones are not offered for a new link
            if (globalTags) {
                globalTags.forEach(tag => this._goalTagsById.set(tag.id, tag));
                const offered = offerableTags(globalTags);
                if (offered.length > 0) {
                    html += `<optgroup label="${t('budget', 'Tags')}">`;
                    for (const tag of offered) {
                        html += `<option value="${tag.id}">${dom.escapeHtml(tag.name)}</option>`;
                    }
                    html += '</optgroup>';
                }
            }

            // Category tag sets
            for (const tagSet of this._allTagSets) {
                (tagSet.tags || []).forEach(tag => this._goalTagsById.set(tag.id, tag));
                const offered = offerableTags(tagSet.tags);
                if (offered.length > 0) {
                    html += `<optgroup label="${dom.escapeHtml(tagSet.name)}">`;
                    for (const tag of offered) {
                        html += `<option value="${tag.id}">${dom.escapeHtml(tag.name)}</option>`;
                    }
                    html += '</optgroup>';
                }
            }
            dropdown.innerHTML = html;
        } catch (error) {
            console.error('Failed to load tags for goal dropdown:', error);
        }
    }

    /**
     * Make sure the tag a goal is linked to can be selected, even when it
     * is hidden and so was left out of the dropdown (#373). Without this
     * the select silently falls back to "" and saving unlinks the goal.
     */
    ensureGoalTagOption(tagId) {
        const dropdown = document.getElementById('goal-tag');
        if (!dropdown || !tagId) return;
        if (dropdown.querySelector(`option[value="${tagId}"]`)) return;

        const tag = this._goalTagsById?.get(tagId);
        if (!tag) return;

        const option = document.createElement('option');
        option.value = String(tag.id);
        option.textContent = tag.name;
        dropdown.appendChild(option);
    }

    showGoalModal(goal = null) {
        const modal = document.getElementById('goal-modal');
        const title = document.getElementById('goal-modal-title');
        const form = document.getElementById('goal-form');

        if (!modal || !form) return;

        title.textContent = goal ? t('budget', 'Edit Savings Goal') : t('budget', 'Add Savings Goal');

        // Reset form
        form.reset();
        document.getElementById('goal-id').value = '';
        document.getElementById('goal-color').value = '#0082c9';
        clearDateValue('goal-target-date');

        // Reset tag dropdown and current amount field state
        const tagDropdown = document.getElementById('goal-tag');
        if (tagDropdown) {
            tagDropdown.value = '';
        }
        this.updateCurrentAmountFieldState(false);

        // Populate if editing
        if (goal) {
            document.getElementById('goal-id').value = goal.id;
            document.getElementById('goal-name').value = goal.name;
            document.getElementById('goal-target').value = goal.targetAmount || goal.target_amount || '';
            document.getElementById('goal-current').value = goal.currentAmount || goal.current_amount || 0;
            setDateValue('goal-target-date', goal.targetDate || goal.target_date || '');
            document.getElementById('goal-notes').value = goal.description || '';

            // Set tag dropdown (a hidden linked tag is put back first, #373)
            if (tagDropdown && goal.tagId) {
                this.ensureGoalTagOption(goal.tagId);
                tagDropdown.value = goal.tagId;
                this.updateCurrentAmountFieldState(true);
            }

            // Set account dropdown
            const accountDropdown = document.getElementById('goal-account');
            if (accountDropdown && goal.accountId) {
                selectAccountValue(accountDropdown, this.accounts, goal.accountId);
            }

            // Set color
            if (goal.color) {
                document.getElementById('goal-color').value = goal.color;
            }
        }

        modal.style.display = 'flex';
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveGoal() {
        return once('goal-save', document.querySelector('#goal-form [type="submit"]'), () => this._saveGoal());
    }

    async _saveGoal() {
        const goalId = document.getElementById('goal-id').value;
        const tagValue = document.getElementById('goal-tag')?.value;

        const targetDateValue = document.getElementById('goal-target-date').value;
        const descriptionValue = document.getElementById('goal-notes').value;

        const accountValue = document.getElementById('goal-account')?.value;
        const colorValue = document.getElementById('goal-color')?.value;

        const data = {
            name: document.getElementById('goal-name').value,
            targetAmount: parseFloat(document.getElementById('goal-target').value) || 0,
            currentAmount: parseFloat(document.getElementById('goal-current').value) || 0,
            targetDate: targetDateValue || null,
            description: descriptionValue || null,
            tagId: tagValue ? parseInt(tagValue) : null,
            accountId: accountValue ? parseInt(accountValue) : null,
            color: colorValue || null
        };

        try {
            const path = goalId
                ? `/apps/budget/api/savings-goals/${goalId}`
                : '/apps/budget/api/savings-goals';

            try {
                await apiFetch(path, {
                    method: goalId ? 'PUT' : 'POST',
                    body: data,
                    errorMessage: t('budget', 'Failed to save goal'),
                });
            } catch (error) {
                if (!(error instanceof ApiError)) throw error;
                console.error('Save goal error response:', error.status, error.data);
                showError(error.message);
                return;
            }

            document.getElementById('goal-modal').style.display = 'none';
            showSuccess(goalId ? t('budget', 'Goal updated') : t('budget', 'Goal created'));
            await this.loadSavingsGoalsView();
        } catch (error) {
            console.error('Failed to save goal:', error);
            showError(t('budget', 'Failed to save goal'));
        }
    }

    editGoal(goalId) {
        const goal = this.savingsGoals?.find(g => g.id === goalId);
        if (goal) {
            this.showGoalModal(goal);
        }
    }

    async deleteGoal(goalId) {
        if (!await confirmDialog(t('budget', 'Are you sure you want to delete this savings goal?'), { destructive: true })) {
            return;
        }

        try {
            await apiFetch(`/apps/budget/api/savings-goals/${goalId}`, { method: 'DELETE' });

            showSuccess(t('budget', 'Goal deleted'));
            await this.loadSavingsGoalsView();
        } catch (error) {
            console.error('Failed to delete goal:', error);
            showError(t('budget', 'Failed to delete goal'));
        }
    }

    showAddMoneyModal(goalId) {
        const goal = this.savingsGoals?.find(g => g.id === goalId);
        if (!goal) return;

        // Guard against tag-linked goals
        if (goal.tagId) {
            showInfo(t('budget', 'This goal is auto-tracked via a tag'));
            return;
        }

        const modal = document.getElementById('add-to-goal-modal');
        document.getElementById('add-to-goal-name').textContent = goal.name;
        document.getElementById('add-to-goal-id').value = goalId;
        document.getElementById('add-amount').value = '';

        modal.style.display = 'flex';
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    addMoneyToGoal() {
        return once('goal-add-money', document.querySelector('#add-to-goal-form [type="submit"]'), () => this._addMoneyToGoal());
    }

    async _addMoneyToGoal() {
        const goalId = document.getElementById('add-to-goal-id').value;
        const amount = parseFloat(document.getElementById('add-amount').value) || 0;

        if (amount <= 0) {
            showWarning(t('budget', 'Please enter a valid amount'));
            return;
        }

        const goal = this.savingsGoals?.find(g => g.id === parseInt(goalId));
        if (!goal) return;

        // Guard against tag-linked goals
        if (goal.tagId) {
            showInfo(t('budget', 'This goal is auto-tracked via a tag'));
            return;
        }

        const currentAmount = parseFloat(goal.currentAmount || goal.current_amount) || 0;
        const newAmount = currentAmount + amount;

        try {
            await apiFetch(`/apps/budget/api/savings-goals/${goalId}`, {
                method: 'PUT',
                body: { currentAmount: newAmount }
            });

            document.getElementById('add-to-goal-modal').style.display = 'none';
            showSuccess(t('budget', 'Added {amount} to goal', { amount: formatters.formatCurrency(amount, null, this.settings) }));
            await this.loadSavingsGoalsView();
        } catch (error) {
            console.error('Failed to add money to goal:', error);
            showError(t('budget', 'Failed to add money to goal'));
        }
    }
}
