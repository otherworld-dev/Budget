/**
 * Income Module - Recurring income tracking and detection
 */
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import { once } from '../../utils/submitGuard.js';
import { keepRowFocus } from '../../utils/rowFocus.js';
import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import { showSuccess, showError, showWarning, showInfo, showUndoNotification } from '../../utils/notifications.js';
import { trackSkipUndo, settleSkipUndos, forgetSkipUndo } from '../../utils/skipUndos.js';
import { confirmDialog } from '../../utils/dialogs.js';
import { setDateValue, clearDateValue } from '../../utils/datepicker.js';
import { isoWeekday } from '../../utils/helpers.js';
import { apiFetch, ApiError } from '../../utils/api.js';
import { pickableAccounts, accountOptionLabel, selectAccountValue, accountCurrency } from '../../utils/accounts.js';
import { showLoadError } from '../../utils/loading.js';
import { incomeRowState } from '../../utils/incomeStatus.js';
import { sendPayment } from '../../utils/paymentRecordedDialog.js';
import { selectPossiblyUnavailable, clearUnavailableOptions, unavailableCategoryLabel } from '../../utils/formSelects.js';
import { makeAmountInput } from '../../utils/amountInput.js';
import { isRepeatClick } from '../../utils/doubleClick.js';

export default class IncomeModule {
    constructor(app) {
        this.app = app;
        this._eventsSetup = false;
        this._detectedIncome = [];
        this._undoTimer = null;
        this._undoData = null;
    }

    // Getters for app state
    get recurringIncome() { return this.app.recurringIncome; }
    set recurringIncome(value) { this.app.recurringIncome = value; }
    get accounts() { return this.app.accounts; }
    get categories() { return this.app.categories; }
    get categoryTree() { return this.app.categoryTree; }
    get settings() { return this.app.settings; }

    async loadIncomeView() {
        // Before any fetch, so a failed first load leaves working buttons.
        if (!this._eventsSetup) {
            this.setupIncomeEventListeners();
            this._eventsSetup = true;
        }

        try {
            // Load summary first
            await this.loadIncomeSummary();

            // Load all recurring income
            this.recurringIncome = await apiFetch('/apps/budget/api/recurring-income');
            this.renderRecurringIncome(this.recurringIncome);

            // Populate dropdowns in income modal
            this.populateIncomeModalDropdowns();
        } catch (error) {
            console.error('Failed to load recurring income:', error);
            showError(t('budget', 'Failed to load recurring income'));
            const emptyIncome = document.getElementById('empty-income');
            if (emptyIncome) emptyIncome.style.display = 'none';
            showLoadError('income-list', t('budget', 'Failed to load recurring income'), () => this.loadIncomeView());
        }
    }

    async loadIncomeSummary() {
        try {
            const summary = await apiFetch('/apps/budget/api/recurring-income/summary');

            // Update summary cards
            document.getElementById('income-expected-count').textContent = summary.expectedThisMonth || 0;
            // Converted to the base currency server-side
            document.getElementById('income-monthly-total').textContent = formatters.formatCurrency(summary.monthlyTotal || 0, summary.baseCurrency || null, this.settings);
            document.getElementById('income-received-count').textContent = summary.receivedThisMonth || 0;
            document.getElementById('income-active-count').textContent = summary.activeCount || 0;
        } catch (error) {
            console.error('Failed to load income summary:', error);
        }
    }

    renderRecurringIncome(incomeItems) {
        const incomeList = document.getElementById('income-list');
        const emptyIncome = document.getElementById('empty-income');

        if (!incomeItems || incomeItems.length === 0) {
            incomeList.innerHTML = '';
            emptyIncome.style.display = 'flex';
            return;
        }

        emptyIncome.style.display = 'none';

        const today = formatters.getTodayDateString();
        incomeList.innerHTML = incomeItems.map(income => {
            // Status, date and actions follow the next expected occurrence,
            // not the calendar month (#399)
            const row = incomeRowState(income, today, this.settings, this.accounts);
            const statusClass = row.status;
            const statusText = row.statusText;

            const frequency = income.frequency || 'monthly';
            const frequencyLabels = {
                'weekly': t('budget', 'Weekly'),
                'biweekly': t('budget', 'Bi-Weekly'),
                'semi-monthly': t('budget', 'Semi-Monthly'),
                'monthly': t('budget', 'Monthly'),
                'quarterly': t('budget', 'Quarterly'),
                'semi-annually': t('budget', 'Semi-Annually'),
                'yearly': t('budget', 'Yearly'),
                'one-time': t('budget', 'One-Time')
            };
            const frequencyLabel = frequencyLabels[frequency] || frequency.charAt(0).toUpperCase() + frequency.slice(1);
            const source = income.source || '';
            const autoCreateEnabled = income.autoCreateEnabled ?? income.auto_create_enabled ?? false;

            return `
                <div class="income-card ${statusClass}" data-income-id="${income.id}" data-status="${statusClass}">
                    <div class="income-header">
                        <div class="income-info">
                            <h4 class="income-name">${dom.escapeHtml(income.name)}</h4>
                            <span class="income-frequency">${frequencyLabel}</span>
                            ${source ? `<span class="income-source">${dom.escapeHtml(source)}</span>` : ''}
                        </div>
                        <div class="income-amount">${formatters.formatCurrency(income.nextAmount ?? income.amount, income.currency || accountCurrency(this.accounts, income.accountId), this.settings)}</div>
                    </div>
                    <div class="income-details">
                        <div class="income-next-date">
                            <span class="icon-calendar-dark" aria-hidden="true"></span>
                            ${dom.escapeHtml(row.dateText)}
                        </div>
                        <div class="income-status ${statusClass}">
                            <span class="status-badge">${statusText}</span>
                            ${autoCreateEnabled ? `<span class="status-badge badge-extra auto-create" title="${t('budget', 'Auto-create enabled')}"><span class="icon-checkmark"></span> ${t('budget', 'Auto-create')}</span>` : ''}
                        </div>
                    </div>
                    ${row.accountHint ? `<p class="bill-account-hint">${dom.escapeHtml(row.accountHint)}</p>` : ''}
                    <div class="income-actions">
                        ${row.canReceive ? `
                            <button class="income-action-btn income-received-btn" data-income-id="${income.id}" title="${t('budget', 'Mark as received')}">
                                <span class="icon-checkmark" aria-hidden="true"></span>
                                ${t('budget', 'Mark Received')}
                            </button>
                        ` : ''}
                        ${row.canSkip ? `
                            <button class="income-action-btn income-skip-btn" data-income-id="${income.id}" title="${t('budget', 'Skip this payment')}">
                                <span aria-hidden="true">&#x23ED;</span>
                                ${t('budget', 'Skip')}
                            </button>
                        ` : ''}
                        ${row.canWrite ? `<button class="income-action-btn income-edit-btn" data-income-id="${income.id}" title="${t('budget', 'Edit income')}" aria-label="${t('budget', 'Edit income')}">
                            <span class="icon-rename" aria-hidden="true"></span>
                        </button>` : ''}
                        ${income._shared && !income._canManage ? '' : `<button class="income-action-btn income-delete-btn" data-income-id="${income.id}" title="${t('budget', 'Delete income')}" aria-label="${t('budget', 'Delete income')}">
                            <span class="icon-delete" aria-hidden="true"></span>
                        </button>`}
                    </div>
                </div>
            `;
        }).join('');

        // The new cards follow the tab that is open
        this.filterIncome(document.querySelector('#income-view .income-tabs .tab-button.active')?.dataset.filter);
    }

    filterIncome(filter) {
        const incomeCards = document.querySelectorAll('.income-card');
        incomeCards.forEach(card => {
            const status = card.dataset.status;
            let show = false;

            switch (filter) {
                case 'all':
                    show = true;
                    break;
                case 'expected':
                    show = status === 'expected-soon';
                    break;
                case 'received':
                    show = status === 'received' || status === 'completed';
                    break;
                default:
                    show = true;
            }

            card.style.display = show ? 'flex' : 'none';
        });
    }

    setupIncomeEventListeners() {
        // Add income button
        const addIncomeBtn = document.getElementById('add-income-btn');
        const emptyIncomeAddBtn = document.getElementById('empty-income-add-btn');

        if (addIncomeBtn) {
            addIncomeBtn.addEventListener('click', () => this.showIncomeModal());
        }
        if (emptyIncomeAddBtn) {
            emptyIncomeAddBtn.addEventListener('click', () => this.showIncomeModal());
        }

        // Detect income button
        const detectIncomeBtn = document.getElementById('detect-income-btn');
        if (detectIncomeBtn) {
            detectIncomeBtn.addEventListener('click', () => this.detectIncome());
        }

        // Close detected income panel
        const closeDetectedIncomePanel = document.getElementById('close-detected-income-panel');
        if (closeDetectedIncomePanel) {
            closeDetectedIncomePanel.addEventListener('click', () => {
                document.getElementById('detected-income-panel').style.display = 'none';
            });
        }

        // Cancel detected income
        const cancelDetectedIncomeBtn = document.getElementById('cancel-detected-income-btn');
        if (cancelDetectedIncomeBtn) {
            cancelDetectedIncomeBtn.addEventListener('click', () => {
                document.getElementById('detected-income-panel').style.display = 'none';
            });
        }

        // Add selected income from detection
        const addSelectedIncomeBtn = document.getElementById('add-selected-income-btn');
        if (addSelectedIncomeBtn) {
            addSelectedIncomeBtn.addEventListener('click', () => this.addSelectedDetectedIncome());
        }

        // Income modal form
        const incomeForm = document.getElementById('income-form');
        if (incomeForm) {
            incomeForm.addEventListener('submit', (e) => {
                e.preventDefault();
                this.saveIncome();
            });
        }

        // Income modal cancel
        const incomeModal = document.getElementById('income-modal');
        if (incomeModal) {
            incomeModal.querySelectorAll('.cancel-btn').forEach(btn => {
                btn.addEventListener('click', () => this.hideIncomeModal());
            });
            incomeModal.addEventListener('click', (e) => {
                if (e.target === incomeModal) this.hideIncomeModal();
            });
        }

        // Account dropdown change (enable/disable auto-create checkbox)
        const incomeAccount = document.getElementById('income-account');
        const autoCreateCheckbox = document.getElementById('income-auto-create');
        if (incomeAccount && autoCreateCheckbox) {
            incomeAccount.addEventListener('change', () => {
                if (!incomeAccount.value || incomeAccount.value === '') {
                    autoCreateCheckbox.checked = false;
                    autoCreateCheckbox.disabled = true;
                } else {
                    autoCreateCheckbox.disabled = false;
                }
            });

            // Set initial state
            if (!incomeAccount.value || incomeAccount.value === '') {
                autoCreateCheckbox.disabled = true;
            }
        }

        // Frequency change (show/hide month selector)
        const frequencySelect = document.getElementById('income-frequency');
        if (frequencySelect) {
            frequencySelect.addEventListener('change', () => this.updateIncomeFormFields());
        }

        // Quarterly and half-yearly income offers the months it falls in (#508)
        document.getElementById('income-expected-month')
            ?.addEventListener('change', () => this.updateMonthAmounts(frequencySelect.value));

        // Choosing a first payment date derives and locks the weekday (#363)
        const incomeStartDate = document.getElementById('income-start-date');
        if (incomeStartDate) {
            incomeStartDate.addEventListener('change', () => this.updateIncomeFormFields());
        }

        // Filter tabs
        const incomeTabs = document.querySelectorAll('.income-tabs .tab-button');
        incomeTabs.forEach(tab => {
            tab.addEventListener('click', () => {
                incomeTabs.forEach(el => el.classList.remove('active'));
                tab.classList.add('active');
                this.filterIncome(tab.dataset.filter);
            });
        });

        // Income list actions (delegated)
        const incomeList = document.getElementById('income-list');
        if (incomeList) {
            incomeList.addEventListener('click', (e) => {
                const editBtn = e.target.closest('.income-edit-btn');
                const deleteBtn = e.target.closest('.income-delete-btn');
                const receivedBtn = e.target.closest('.income-received-btn');
                const skipBtn = e.target.closest('.income-skip-btn');

                if (editBtn) {
                    const incomeId = parseInt(editBtn.dataset.incomeId);
                    const income = this.recurringIncome.find(i => i.id === incomeId);
                    if (income) this.showIncomeModal(income);
                }

                if (deleteBtn) {
                    const incomeId = parseInt(deleteBtn.dataset.incomeId);
                    this.deleteIncome(incomeId);
                }

                // The second click of a double click is not one of its own:
                // the list re-renders once a payment is received, and that
                // click acted on the income whose button had slid under the
                // cursor (#399)
                if ((receivedBtn || skipBtn) && isRepeatClick(e)) {
                    return;
                }

                // Pressed from the keyboard, they give focus back to the row (#399)
                const incomeRow = (incomeId) => `#income-list .income-card[data-income-id="${incomeId}"]`;
                if (receivedBtn) {
                    const incomeId = parseInt(receivedBtn.dataset.incomeId);
                    keepRowFocus(e, incomeRow(incomeId), '.income-received-btn', () => this.markIncomeReceived(incomeId, receivedBtn));
                }

                if (skipBtn) {
                    const incomeId = parseInt(skipBtn.dataset.incomeId);
                    keepRowFocus(e, incomeRow(incomeId), '.income-skip-btn', () => this.skipIncome(incomeId, skipBtn));
                }
            });
        }
    }

    showIncomeModal(income = null) {
        const modal = document.getElementById('income-modal');
        const title = document.getElementById('income-modal-title');
        const form = document.getElementById('income-form');

        form.reset();
        document.getElementById('income-id').value = '';
        clearUnavailableOptions(['income-category', 'income-account']);

        if (income) {
            title.textContent = t('budget', 'Edit Recurring Income');
            document.getElementById('income-id').value = income.id;
            document.getElementById('income-name').value = income.name || '';
            document.getElementById('income-description').value = income.description || '';
            document.getElementById('income-amount').value = income.amount || '';
            document.getElementById('income-source').value = income.source || '';
            document.getElementById('income-frequency').value = income.frequency || 'monthly';
            document.getElementById('income-expected-day').value = income.expectedDay || income.expected_day || '';
            document.getElementById('income-expected-month').value = income.expectedMonth || income.expected_month || '';
            // Both dropdowns only list what this user can see: an income shared
            // without its category or account used to save them as null,
            // stripping them (and with the account, auto-create) off the
            // owner's income. Keep the real id selected instead (#370)
            // A category not shared with you is named, as the income came
            selectPossiblyUnavailable(
                document.getElementById('income-category'),
                income.categoryId ?? income.category_id ?? null,
                income.categoryName ? unavailableCategoryLabel(income.categoryName) : null
            );
            const incomeAccountSelect = document.getElementById('income-account');
            const incomeAccountId = income.accountId ?? income.account_id ?? null;
            if (!selectAccountValue(incomeAccountSelect, this.accounts, incomeAccountId)) {
                selectPossiblyUnavailable(incomeAccountSelect, incomeAccountId);
            }
            document.getElementById('income-auto-pattern').value = income.autoDetectPattern || income.auto_detect_pattern || '';
            document.getElementById('income-notes').value = income.notes || '';
            setDateValue('income-start-date', income.startDate || income.start_date || '');

            // Set auto-create checkbox
            const autoCreateEnabled = income.autoCreateEnabled ?? income.auto_create_enabled ?? false;
            document.getElementById('income-auto-create').checked = autoCreateEnabled;
            const incomeExcludeEl = document.getElementById('income-excluded-from-forecast');
            if (incomeExcludeEl) incomeExcludeEl.checked = income.excludedFromForecast ?? income.excluded_from_forecast ?? false;
        } else {
            title.textContent = t('budget', 'Add Recurring Income');
            document.getElementById('income-auto-create').checked = false;
            const incomeExcludeNewEl = document.getElementById('income-excluded-from-forecast');
            if (incomeExcludeNewEl) incomeExcludeNewEl.checked = false;
            clearDateValue('income-start-date');
        }

        this.renderMonthAmounts(income?.monthAmounts || {});
        this.updateIncomeFormFields();
        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
    }

    hideIncomeModal() {
        const modal = document.getElementById('income-modal');
        modal.style.display = 'none';
        modal.setAttribute('aria-hidden', 'true');
    }

    /** The twelve amount boxes for income that differs by month (#508). */
    renderMonthAmounts(amounts) {
        const grid = document.getElementById('income-month-grid');
        const details = document.getElementById('income-month-amounts');
        if (!grid || !details) {
            return;
        }
        grid.replaceChildren(...Array.from({ length: 12 }, (_, i) => {
            const month = i + 1;
            const label = document.createElement('label');
            label.dataset.month = String(month);
            const name = document.createElement('span');
            name.textContent = formatters.monthName(month);
            const input = document.createElement('input');
            input.type = 'text';
            input.inputMode = 'decimal';
            input.min = '0';
            input.dataset.amount = '';
            input.value = amounts[month] ?? '';
            label.append(name, input);
            return label;
        }));
        grid.querySelectorAll('input').forEach(makeAmountInput);
        details.open = Object.keys(amounts).length > 0;
    }

    /** What the boxes hold, for the months the income falls in. */
    readMonthAmounts() {
        const amounts = {};
        document.querySelectorAll('#income-month-grid label:not([hidden])').forEach(label => {
            const value = parseFloat(label.querySelector('input').value);
            if (value > 0) {
                amounts[label.dataset.month] = value;
            }
        });
        return amounts;
    }

    /** Offer only the months a payment falls in: none for income paid once, or once a year. */
    updateMonthAmounts(frequency) {
        const details = document.getElementById('income-month-amounts');
        if (!details) {
            return;
        }
        const single = frequency === 'one-time' || frequency === 'yearly';
        details.style.display = single ? 'none' : '';
        const apart = { quarterly: 3, 'semi-annually': 6 }[frequency] || 1;
        const first = parseInt(document.getElementById('income-expected-month').value) || 1;
        document.querySelectorAll('#income-month-grid label').forEach(label => {
            label.hidden = single || (parseInt(label.dataset.month) - first + 12) % apart !== 0;
        });
    }

    updateIncomeFormFields() {
        const frequency = document.getElementById('income-frequency').value;
        this.updateMonthAmounts(frequency);
        const expectedDayGroup = document.getElementById('expected-day-group');
        const expectedMonthGroup = document.getElementById('expected-month-group');
        const isOneTime = frequency === 'one-time';

        // Update auto-create checkbox state based on account selection
        const incomeAccount = document.getElementById('income-account');
        const autoCreateCheckbox = document.getElementById('income-auto-create');
        if (incomeAccount && autoCreateCheckbox) {
            if (!incomeAccount.value || incomeAccount.value === '') {
                autoCreateCheckbox.checked = false;
                autoCreateCheckbox.disabled = true;
            } else {
                autoCreateCheckbox.disabled = false;
            }
        }

        // First payment date anchors weekly/biweekly schedules: occurrences
        // repeat from it, fixing the weekday and the week parity (#363). A
        // one-time income's date goes in the same field, and is required:
        // without it the server put the income on 1 January next year (#399)
        const startDateGroup = document.getElementById('income-start-date-group');
        const startDateInput = document.getElementById('income-start-date');
        if (startDateGroup) {
            startDateGroup.style.display =
                (frequency === 'weekly' || frequency === 'biweekly' || isOneTime) ? 'block' : 'none';
            const label = startDateGroup.querySelector('label');
            const help = document.getElementById('income-start-date-help');
            if (label) label.textContent = isOneTime ? t('budget', 'Date') : t('budget', 'First payment date');
            if (help) {
                help.textContent = isOneTime
                    ? t('budget', 'The date this income is expected. It can be in the past.')
                    : t('budget', 'Payments repeat from this date (optional)');
            }
            if (startDateInput) startDateInput.required = isOneTime;
        }

        // Hide day/month fields for one-time income
        if (isOneTime) {
            expectedDayGroup.style.display = 'none';
            expectedMonthGroup.style.display = 'none';
            return;
        }

        expectedDayGroup.style.display = 'block';

        // The month a yearly, half-yearly or quarterly income starts its
        // cycle from: hidden, quarterly income always fell in Jan/Apr/Jul/Oct
        expectedMonthGroup.style.display =
            (frequency === 'yearly' || frequency === 'semi-annually' || frequency === 'quarterly') ? 'block' : 'none';

        // Update expected day label based on frequency
        const expectedDayLabel = expectedDayGroup.querySelector('label');
        const expectedDayHelp = document.getElementById('income-expected-day-help');
        const expectedDayInput = document.getElementById('income-expected-day');

        if (frequency === 'weekly' || frequency === 'biweekly') {
            expectedDayLabel.textContent = t('budget', 'Expected Day (1-7)');
            expectedDayHelp.textContent = t('budget', 'Day of the week (1=Monday, 7=Sunday)');
            expectedDayInput.max = 7;
        } else {
            expectedDayLabel.textContent = t('budget', 'Expected Day');
            expectedDayHelp.textContent = t('budget', 'Day of the month when income is expected');
            expectedDayInput.max = 31;
        }

        // With a first payment date set, the server anchors the schedule to
        // it and ignores the weekday input entirely — mirror that here
        // instead of letting the two contradict each other (#363 review)
        const anchorValue = (frequency === 'weekly' || frequency === 'biweekly')
            ? (document.getElementById('income-start-date')?.value || '')
            : '';
        if (anchorValue) {
            expectedDayInput.value = String(isoWeekday(anchorValue));
            expectedDayInput.disabled = true;
            expectedDayHelp.textContent = t('budget', 'Follows the start date');
        } else {
            expectedDayInput.disabled = false;
        }
    }

    populateIncomeModalDropdowns() {
        // Populate category dropdown (income categories)
        const categorySelect = document.getElementById('income-category');
        if (categorySelect && this.categories) {
            const currentValue = categorySelect.value;
            categorySelect.innerHTML = `<option value="">${t('budget', 'No category')}</option>`;
            dom.populateCategorySelect(categorySelect, this.categoryTree || this.categories, { typeFilter: 'income' });
            if (currentValue) categorySelect.value = currentValue;
        }

        // Populate account dropdown
        const accountSelect = document.getElementById('income-account');
        if (accountSelect && this.accounts) {
            const currentValue = accountSelect.value;
            accountSelect.innerHTML = `<option value="">${t('budget', 'No specific account')}</option>`;
            // Closed accounts take no new income; one already selected stays (#372)
            pickableAccounts(this.accounts, currentValue).forEach(account => {
                // Name the currency, as the bill form does: the income is in it
                const currencyLabel = account.currency ? ` (${dom.escapeHtml(account.currency)})` : '';
                accountSelect.innerHTML += `<option value="${account.id}">${dom.escapeHtml(accountOptionLabel(account))}${currencyLabel}</option>`;
            });
            if (currentValue) accountSelect.value = currentValue;
        }
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveIncome() {
        return once('income-save', document.querySelector('#income-form [type="submit"]'), () => this._saveIncome());
    }

    async _saveIncome() {
        try {
            const id = document.getElementById('income-id').value;
            const isNew = !id;

            const frequency = document.getElementById('income-frequency').value;
            const isAnchored = frequency === 'weekly' || frequency === 'biweekly';
            const isOneTime = frequency === 'one-time';
            const startDateValue = document.getElementById('income-start-date')?.value || null;
            // The input sits in a datepicker that hides the native one, so
            // its required flag is never enforced by the browser
            if (isOneTime && !startDateValue) {
                showError(t('budget', 'Choose the date this income is expected'));
                return;
            }
            const usesMonth = frequency === 'yearly' || frequency === 'semi-annually' || frequency === 'quarterly';

            const data = {
                name: document.getElementById('income-name').value.trim(),
                description: document.getElementById('income-description')?.value.trim() || null,
                amount: parseFloat(document.getElementById('income-amount').value) || 0,
                source: document.getElementById('income-source').value.trim() || null,
                frequency: frequency,
                expectedDay: parseInt(document.getElementById('income-expected-day').value) || null,
                // A month the form doesn't show is a stale value, not a schedule
                expectedMonth: usesMonth ? (parseInt(document.getElementById('income-expected-month').value) || null) : null,
                categoryId: parseInt(document.getElementById('income-category').value) || null,
                accountId: parseInt(document.getElementById('income-account').value) || null,
                autoDetectPattern: document.getElementById('income-auto-pattern').value.trim() || null,
                notes: document.getElementById('income-notes').value.trim() || null,
                autoCreateEnabled: document.getElementById('income-auto-create')?.checked || false,
                excludedFromForecast: document.getElementById('income-excluded-from-forecast')?.checked || false,
                // The anchor means something for weekly/biweekly, and is the
                // date of a one-time income; null clears any stale value when
                // the frequency changed (#363)
                startDate: (isAnchored || isOneTime) ? startDateValue : null,
                monthAmounts: this.readMonthAmounts()
            };

            const url = isNew
                ? '/apps/budget/api/recurring-income'
                : `/apps/budget/api/recurring-income/${id}`;

            await apiFetch(url, {
                method: isNew ? 'POST' : 'PUT',
                body: data,
            });

            this.hideIncomeModal();
            showSuccess(isNew ? t('budget', 'Income source created successfully') : t('budget', 'Income source updated successfully'));
            await this.loadIncomeView();
        } catch (error) {
            console.error('Failed to save income:', error);
            showError(error.message || t('budget', 'Failed to save income'));
        }
    }

    async deleteIncome(incomeId) {
        if (!await confirmDialog(t('budget', 'Are you sure you want to delete this recurring income?'), { destructive: true })) {
            return;
        }

        try {
            await apiFetch(`/apps/budget/api/recurring-income/${incomeId}`, { method: 'DELETE' });

            showSuccess(t('budget', 'Income source deleted successfully'));
            await this.loadIncomeView();
        } catch (error) {
            console.error('Failed to delete income:', error);
            showError(t('budget', 'Failed to delete income'));
        }
    }

    /**
     * Mark Received. One action on an income runs at a time, with its button
     * disabled: three clicks at once booked three credits (#399).
     *
     * @param {number} incomeId
     * @param {HTMLElement|null} [button] the button clicked
     */
    markIncomeReceived(incomeId, button = null) {
        return once(`income-received-${incomeId}`, button, () => this._markIncomeReceived(incomeId));
    }

    async _markIncomeReceived(incomeId) {
        try {
            // Find the income item to store its previous state
            const income = this.recurringIncome.find(i => i.id === incomeId);
            if (!income) {
                throw new Error('Income not found');
            }

            const currentDate = formatters.getTodayDateString();

            // Mark as received on the server. It is told which occurrence the
            // row showed, so a second click or a stale tab is refused rather
            // than booking the money twice. When the ledger has that
            // payment's credit already, the user is asked first (#399).
            const sent = await sendPayment(`/apps/budget/api/recurring-income/${incomeId}/received`, {
                receivedDate: currentDate,
                createTransaction: true,
                expectedDate: income.nextExpectedDate || income.next_expected_date || null,
            }, this.settings, {
                kind: 'income',
                currency: income.currency || accountCurrency(this.accounts, income.accountId),
            });
            if (sent === null) {
                return; // left as it was
            }

            // Store undo data BEFORE reloading; the server keeps what to revert
            const undoData = { incomeId: incomeId, action: 'markReceived' };
            this._undoData = undoData;

            // Update local state immediately
            await this.loadIncomeView();

            // Clear any existing undo timer
            if (this._undoTimer) {
                clearTimeout(this._undoTimer);
            }

            // Show notification with undo option
            let message;
            if (sent.usedPayment) {
                // Nothing booked: the credit was there
                message = t('budget', 'Marked as received with the payment of {date}', { date: formatters.formatDate(sent.usedPayment.date, this.settings) });
            } else {
                message = income.accountId
                    ? t('budget', 'Income marked as received. Transaction created.')
                    : t('budget', 'Income marked as received.');
            }
            // The toast undoes this receipt, whatever was done since
            showUndoNotification(
                message,
                () => this.undoMarkReceived(undoData),
                () => this._dropUndo(undoData)
            );

        } catch (error) {
            console.error('Failed to mark income as received:', error);
            showError(error.message || t('budget', 'Failed to mark income as received'));
            await this._reloadAfterRefusal(error);
        }
    }

    /**
     * The server refused an action on an income. It may have moved on in
     * another tab or by a second request, and its row went on offering what
     * was just refused until the page was reloaded by hand (#399). A request
     * that never reached the server leaves the list alone: reloading it
     * would fail the same way.
     *
     * @param {*} error what the action failed with
     */
    async _reloadAfterRefusal(error) {
        if (error instanceof ApiError) {
            await this.loadIncomeView();
        }
    }

    /**
     * An undo toast ran out: its action can't be undone any more. A later
     * action may have replaced the latest undo data; only drop our own.
     */
    _dropUndo(undoData) {
        undoData.spent = true;
        if (this._undoData === undoData) this._undoData = null;
    }

    /**
     * @param {object} undoData - The receipt to undo; each toast passes its
     *   own, so an older toast never reverts a later action
     */
    async undoMarkReceived(undoData = this._undoData) {
        if (!undoData || undoData.spent || undoData.action !== 'markReceived') {
            return;
        }
        undoData.spent = true;

        try {
            const { incomeId } = undoData;

            // The server puts back the dates and removes the credit it booked
            await apiFetch(`/apps/budget/api/recurring-income/${incomeId}/unreceived`, {
                method: 'POST',
            });

            // Clear undo data
            if (this._undoData === undoData) this._undoData = null;

            // Reload the view
            await this.loadIncomeView();

            showSuccess(t('budget', 'Action undone'));
        } catch (error) {
            console.error('Failed to undo mark received:', error);
            showError(t('budget', 'Failed to undo action: {message}', { message: error.message }));
        }
    }

    /**
     * Skip the next expected payment (#396): the date moves on one cycle with
     * nothing recorded as received, same confirm and short-lived undo as the
     * bills and transfers lists.
     *
     * @param {number} incomeId
     * @param {HTMLElement|null} [button] the button clicked: one action on an
     *   income at a time, as for Mark Received
     */
    skipIncome(incomeId, button = null) {
        return once(`income-received-${incomeId}`, button, () => this._skipIncome(incomeId));
    }

    async _skipIncome(incomeId) {
        const income = this.recurringIncome.find(i => i.id === incomeId);
        if (!income) return;

        if (!await confirmDialog(t('budget', 'Skip this payment and advance to the next expected date?'))) {
            return;
        }

        try {
            const result = await apiFetch(`/apps/budget/api/recurring-income/${incomeId}/skip`, {
                method: 'POST',
                // The payment this row showed: a second click or a stale tab
                // is refused instead of skipping the next one too (#399)
                body: { expectedDate: income.nextExpectedDate || income.next_expected_date || null },
                errorMessage: t('budget', 'Failed to skip income'),
            });
            if (this._undoTimer) {
                clearTimeout(this._undoTimer);
                this._undoTimer = null;
            }
            const undoData = {
                incomeId,
                previousNextExpectedDate: result.previousNextExpectedDate ?? null,
                action: 'skip'
            };
            this._undoData = undoData;

            await this.loadIncomeView();

            const toast = showUndoNotification(
                t('budget', 'Payment skipped. Advanced to next expected date.'),
                () => this.undoSkipIncome(undoData),
                () => {
                    forgetSkipUndo(undoData);
                    this._dropUndo(undoData);
                }
            );
            trackSkipUndo(undoData, `income-${incomeId}`, undoData.previousNextExpectedDate, toast);
        } catch (error) {
            console.error('Failed to skip income:', error);
            showError(error.message || t('budget', 'Failed to skip income'));
            await this._reloadAfterRefusal(error);
        }
    }

    /** @param {object} undoData - The skip to undo (see undoMarkReceived) */
    async undoSkipIncome(undoData = this._undoData) {
        if (!undoData || undoData.spent || undoData.action !== 'skip') {
            return;
        }
        undoData.spent = true;

        try {
            const { incomeId, previousNextExpectedDate } = undoData;

            await apiFetch(`/apps/budget/api/recurring-income/${incomeId}/undo-skip`, {
                method: 'POST',
                body: { previousNextExpectedDate },
            });
            // Back on that date, the later skips of this income are undone too
            settleSkipUndos(undoData);

            if (this._undoData === undoData) this._undoData = null;
            await this.loadIncomeView();

            showSuccess(t('budget', 'Action undone'));
        } catch (error) {
            forgetSkipUndo(undoData);
            console.error('Failed to undo skip:', error);
            showError(t('budget', 'Failed to undo action: {message}', { message: error.message }));
        }
    }

    async detectIncome() {
        const detectBtn = document.getElementById('detect-income-btn');
        detectBtn.disabled = true;
        detectBtn.innerHTML = `<span class="icon-loading-small" aria-hidden="true"></span> ${t('budget', 'Detecting...')}`;

        try {
            const detected = await apiFetch('/apps/budget/api/recurring-income/detect?months=6');

            if (detected.length === 0) {
                showInfo(t('budget', 'No recurring income patterns found in your transactions'));
                return;
            }

            this._detectedIncome = detected;
            this.renderDetectedIncome(detected);
            document.getElementById('detected-income-panel').style.display = 'flex';
        } catch (error) {
            console.error('Failed to detect income:', error);
            showError(t('budget', 'Failed to detect recurring income'));
        } finally {
            detectBtn.disabled = false;
            detectBtn.innerHTML = `<span class="icon-search" aria-hidden="true"></span> ${t('budget', 'Detect Income')}`;
        }
    }

    renderDetectedIncome(detected) {
        const list = document.getElementById('detected-income-list');

        list.innerHTML = detected.map((item, index) => {
            const confidenceClass = item.confidence >= 0.8 ? 'high' : item.confidence >= 0.5 ? 'medium' : 'low';
            const confidencePercent = Math.round(item.confidence * 100);
            const currency = accountCurrency(this.accounts, item.accountId);

            return `
                <div class="detected-bill-item" data-index="${index}">
                    <div class="detected-bill-select">
                        <input type="checkbox" id="detected-income-${index}" ${item.confidence >= 0.7 ? 'checked' : ''}>
                    </div>
                    <div class="detected-bill-info">
                        <div class="detected-bill-name">${dom.escapeHtml(item.suggestedName)}</div>
                        <div class="detected-bill-meta">
                            <span class="detected-bill-amount">${formatters.formatCurrency(item.amount, currency, this.settings)}</span>
                            <span class="detected-bill-frequency">${item.frequency}</span>
                            <span class="detected-bill-occurrences">${n('budget', '%n occurrence', '%n occurrences', item.occurrences)}</span>
                            <span class="detected-bill-source">${t('budget', 'Source: {source}', { source: dom.escapeHtml(item.source) }, undefined, { escape: false })}</span>
                        </div>
                        <div class="detected-bill-confidence">
                            <span class="confidence-badge ${confidenceClass}">${/* xgettext:no-javascript-format */ t('budget', '{percent}% confidence', { percent: confidencePercent })}</span>
                            ${item.amountVariance ? `<span class="variance-info">±${formatters.formatCurrency(item.amountVariance, currency, this.settings)}</span>` : ''}
                        </div>
                    </div>
                </div>
            `;
        }).join('');
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    addSelectedDetectedIncome() {
        return once('income-add-detected', document.getElementById('add-selected-income-btn'), () => this._addSelectedDetectedIncome());
    }

    async _addSelectedDetectedIncome() {
        const checkboxes = document.querySelectorAll('#detected-income-list input[type="checkbox"]:checked');
        const selectedIndices = Array.from(checkboxes).map(cb => parseInt(cb.id.replace('detected-income-', '')));

        if (selectedIndices.length === 0) {
            showWarning(t('budget', 'Please select at least one income source to add'));
            return;
        }

        const incomeToAdd = selectedIndices.map(i => this._detectedIncome[i]);

        try {
            const result = await apiFetch('/apps/budget/api/recurring-income/create-from-detected', {
                method: 'POST',
                body: { incomes: incomeToAdd },
            });

            document.getElementById('detected-income-panel').style.display = 'none';
            showSuccess(n('budget', '%n income source added successfully', '%n income sources added successfully', result.created));
            await this.loadIncomeView();
        } catch (error) {
            console.error('Failed to add income:', error);
            showError(t('budget', 'Failed to add selected income sources'));
        }
    }
}
