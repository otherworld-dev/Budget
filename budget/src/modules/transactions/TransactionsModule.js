/**
 * TransactionsModule - Handles all transaction-related functionality
 *
 * This module manages:
 * - Transaction filtering, sorting, and pagination
 * - Bulk operations (edit, delete, reconcile)
 * - Inline editing of transactions
 * - Transaction matching and linking (transfers)
 * - Transaction splits
 * - Reconciliation mode
 */

import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import { showSuccess, showError, showWarning } from '../../utils/notifications.js';
import { confirmDialog, alertDialog, promptDialog } from '../../utils/dialogs.js';
import { setDateValue } from '../../utils/datepicker.js';
import { downloadTransactionsCsv } from '../../utils/helpers.js';
import { apiFetch, ApiError } from '../../utils/api.js';
import { roundMoney } from '../../utils/money.js';
import { semanticColour } from '../../utils/amountColours.js';
import { once } from '../../utils/submitGuard.js';
import { selectPossiblyUnavailable, unavailableCategoryLabel, categoryTypeFor } from '../../utils/formSelects.js';
import { openAccounts, pickableAccounts, accountOptionLabel, selectAccountValue, usableCategories, categoryTreeOf, sharedAccountOwner, isReadOnlyShare } from '../../utils/accounts.js';
import { offerableTags } from '../../utils/tags.js';
import SplitTagField from './splitTagField.js';
import { chooseBill, linkableBills } from '../../utils/billLinkDialog.js';
import { floatCellPopup } from '../../utils/cellPopup.js';
import { rememberedRulePayload, findRememberedRule } from '../../utils/receiptItemRules.js';
import flatpickr from 'flatpickr';
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import { makeAmountInput } from '../../utils/amountInput.js';
import {
    SAVED_FILTERS_SETTING, MAX_SAVED_FILTERS, MAX_NAME_LENGTH, activeFilters, parseSavedFilters,
    findSavedFilter, withSavedFilter, withoutSavedFilter, matchingSavedFilter, usableFilters,
} from '../../utils/savedFilters.js';

/** Width at which the transactions table turns into cards (shared with the account register). */
const PHONE_CARD_QUERY = dom.PHONE_CARD_QUERY;

/** Rows sent per bulk transfer request; the server takes at most 100. */
const BULK_TRANSFER_CHUNK = 50;

export default class TransactionsModule {
    constructor(app) {
        this.app = app;

        // Receipts chosen before a new transaction exists. Initialised here
        // because the save path flushes it for edits too, where the dialog's
        // new-transaction branch never runs.
        this._pendingAttachments = [];
        this._scannedReceiptFile = null;
        // Set only while a receipt-driven split carries a negative part (a
        // savings line); see recomputeRemainderRow().
        this._allowNegativeRemainder = false;

        // Transaction state - store on app for shared access
        this.app.transactionFilters = {};
        this.app.currentSort = { field: 'date', direction: 'desc' };
        this.app.currentPage = 1;
        this.app.rowsPerPage = 25;
        this.selectedTransactions = new Set();
        // Non-null while the selection covers every transaction matching the
        // current filter (cross-page "select all matching"): { total, billCount }
        this.allMatchingSelection = null;
        this.selectedFilterTags = new Set();
        this.allFilterTagSets = null;
        this.reconcileMode = false;
        this.reconcileData = null;

        // Inline editing state
        this.currentEditingCell = null;
        this.originalValue = null;

        // Filter timeout for debouncing
        this.filterTimeout = null;
    }

    // State proxies
    get accounts() { return this.app.accounts; }
    get categories() { return this.app.categories; }
    get transactions() { return this.app.transactions; }
    get settings() { return this.app.settings; }
    get categoryTree() { return this.app.categoryTree; }
    get allCategories() { return this.app.allCategories; }

    // Helper proxies
    formatCurrency(amount, currency) {
        return formatters.formatCurrency(amount, currency, this.settings);
    }

    formatDate(dateStr) {
        return formatters.formatDate(dateStr, this.settings);
    }


    getPrimaryCurrency() {
        return this.app.getPrimaryCurrency();
    }

    // ===========================
    // Event Listeners Setup
    // ===========================

    setupTransactionEventListeners() {
        // Initialize transaction state only if enhanced UI is present
        const hasEnhancedUI = document.getElementById('transactions-filters');

        if (hasEnhancedUI) {
            this.app.transactionFilters = {};
            this.app.currentSort = { field: 'date', direction: 'desc' };
            this.app.currentPage = 1;
            this.app.rowsPerPage = 25;
            this.selectedTransactions = new Set();
            this.reconcileMode = false;
        }

        // Toggle filters panel
        const toggleFiltersBtn = document.getElementById('toggle-filters-btn');
        if (toggleFiltersBtn) {
            toggleFiltersBtn.addEventListener('click', () => {
                this.toggleFiltersPanel();
            });
        }

        // Filter controls
        const filterControls = [
            'filter-account', 'filter-category', 'filter-type', 'filter-status', 'filter-reconciled',
            'filter-date-from', 'filter-date-to',
            'filter-created-from', 'filter-created-to',
            'filter-amount-min', 'filter-amount-max', 'filter-search'
        ];

        filterControls.forEach(controlId => {
            const control = document.getElementById(controlId);
            if (control) {
                // Typed controls filter as you type, debounced. The search box
                // is type="search", and left out of this it only applied on
                // Enter or blur (#399).
                const typed = ['text', 'number', 'search'].includes(control.type);
                const eventType = typed ? 'input' : 'change';
                control.addEventListener(eventType, () => {
                    if (typed) {
                        // Debounce text/number inputs
                        clearTimeout(this.filterTimeout);
                        this.filterTimeout = setTimeout(() => {
                            this.updateFilters();
                        }, 300);
                    } else {
                        this.updateFilters();
                    }
                });
            }
        });

        // Filter action buttons
        const applyFiltersBtn = document.getElementById('apply-filters-btn');
        if (applyFiltersBtn) {
            applyFiltersBtn.addEventListener('click', () => {
                // Read the boxes now: what was typed a moment ago is still
                // waiting out its delay, and loading without it cleared it
                clearTimeout(this.filterTimeout);
                this.updateFilters();
            });
        }

        const clearFiltersBtn = document.getElementById('clear-filters-btn');
        if (clearFiltersBtn) {
            clearFiltersBtn.addEventListener('click', () => {
                this.clearFilters();
            });
        }

        document.getElementById('save-filters-btn')?.addEventListener('click', () => this.saveFilters());
        document.getElementById('saved-filters-select')
            ?.addEventListener('change', (e) => this.applySavedFilter(e.target.value));
        document.getElementById('delete-saved-filter-btn')
            ?.addEventListener('click', () => this.deleteSavedFilter());

        // Bulk actions
        const bulkActionsBtn = document.getElementById('bulk-actions-btn');
        if (bulkActionsBtn) {
            bulkActionsBtn.addEventListener('click', () => {
                this.toggleBulkMode();
            });
        }

        const cancelBulkBtn = document.getElementById('cancel-bulk-btn');
        if (cancelBulkBtn) {
            cancelBulkBtn.addEventListener('click', () => {
                this.cancelBulkMode();
            });
        }

        const bulkDeleteBtn = document.getElementById('bulk-delete-btn');
        if (bulkDeleteBtn) {
            bulkDeleteBtn.addEventListener('click', () => {
                this.bulkDeleteTransactions();
            });
        }

        // Cross-page selection banner: extends a full-page selection to every
        // match, or clears the every-match selection once one is active
        const selectAllMatchingBtn = document.getElementById('select-all-matching-btn');
        if (selectAllMatchingBtn) {
            selectAllMatchingBtn.addEventListener('click', () => {
                if (this.allMatchingSelection) {
                    this.cancelBulkMode();
                } else {
                    this.selectAllMatchingTransactions();
                }
            });
        }

        const bulkReconcileBtn = document.getElementById('bulk-reconcile-btn');
        if (bulkReconcileBtn) {
            bulkReconcileBtn.addEventListener('click', () => {
                this.bulkReconcileTransactions();
            });
        }

        const bulkUnreconcileBtn = document.getElementById('bulk-unreconcile-btn');
        if (bulkUnreconcileBtn) {
            bulkUnreconcileBtn.addEventListener('click', () => {
                this.bulkUnreconcileTransactions();
            });
        }

        const bulkEditBtn = document.getElementById('bulk-edit-btn');
        if (bulkEditBtn) {
            bulkEditBtn.addEventListener('click', () => {
                this.showBulkEditModal();
            });
        }

        const bulkEditSubmitBtn = document.getElementById('bulk-edit-submit-btn');
        if (bulkEditSubmitBtn) {
            bulkEditSubmitBtn.addEventListener('click', () => {
                this.submitBulkEdit();
            });
        }

        const cancelBulkEditBtns = document.querySelectorAll('.cancel-bulk-edit-btn');
        cancelBulkEditBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                document.getElementById('bulk-edit-modal').style.display = 'none';
            });
        });

        const bulkTagsBtn = document.getElementById('bulk-tags-btn');
        if (bulkTagsBtn) {
            bulkTagsBtn.addEventListener('click', () => {
                this.showBulkTagsModal();
            });
        }

        const bulkTagsSubmitBtn = document.getElementById('bulk-tags-submit-btn');
        if (bulkTagsSubmitBtn) {
            bulkTagsSubmitBtn.addEventListener('click', () => {
                this.submitBulkTags();
            });
        }

        document.getElementById('bulk-transfer-btn')?.addEventListener('click', () => this.showBulkTransferModal());
        document.getElementById('bulk-transfer-form')?.addEventListener('submit', (e) => {
            e.preventDefault();
            once('bulk-transfer', document.getElementById('bulk-transfer-submit-btn'), () => this.submitBulkTransfer());
        });
        document.getElementById('bulk-transfer-close-btn')?.addEventListener('click', () => {
            document.getElementById('bulk-transfer-modal').style.display = 'none';
        });

        const cancelBulkTagsBtns = document.querySelectorAll('.cancel-bulk-tags-btn');
        cancelBulkTagsBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                document.getElementById('bulk-tags-modal').style.display = 'none';
            });
        });

        // Reconciliation
        const reconcileModeBtn = document.getElementById('reconcile-mode-btn');
        if (reconcileModeBtn) {
            reconcileModeBtn.addEventListener('click', () => {
                this.toggleReconcileMode();
            });
        }

        // Find Duplicates
        const findDuplicatesBtn = document.getElementById('find-duplicates-btn');
        if (findDuplicatesBtn) {
            findDuplicatesBtn.addEventListener('click', () => {
                this.showDuplicatesModal();
            });
        }

        // Bulk Match All
        const bulkMatchBtn = document.getElementById('bulk-match-btn');
        if (bulkMatchBtn) {
            bulkMatchBtn.addEventListener('click', () => {
                this.showBulkMatchModal();
            });
        }

        // Export everything the current filter matches, not just this page (#344)
        const exportBtn = document.getElementById('transactions-export-btn');
        if (exportBtn) {
            exportBtn.addEventListener('click', () => this.exportTransactions());
        }

        const startReconcileBtn = document.getElementById('start-reconcile-btn');
        if (startReconcileBtn) {
            startReconcileBtn.addEventListener('click', () => {
                this.startReconciliation();
            });
        }

        const cancelReconcileBtn = document.getElementById('cancel-reconcile-btn');
        if (cancelReconcileBtn) {
            cancelReconcileBtn.addEventListener('click', () => {
                this.cancelReconciliation();
            });
        }

        // Pagination
        const rowsPerPageSelect = document.getElementById('rows-per-page');
        if (rowsPerPageSelect) {
            rowsPerPageSelect.addEventListener('change', (e) => {
                this.app.rowsPerPage = parseInt(e.target.value);
                this.app.currentPage = 1;
                this.app.loadTransactions();
            });
        }

        const prevPageBtn = document.getElementById('prev-page-btn');
        if (prevPageBtn) {
            prevPageBtn.addEventListener('click', () => {
                if (this.app.currentPage > 1) {
                    this.app.currentPage--;
                    this.app.loadTransactions();
                }
            });
        }

        const nextPageBtn = document.getElementById('next-page-btn');
        if (nextPageBtn) {
            nextPageBtn.addEventListener('click', () => {
                this.app.currentPage++;
                this.app.loadTransactions();
            });
        }

        // Bottom pagination buttons
        const prevPageBtnBottom = document.getElementById('prev-page-btn-bottom');
        if (prevPageBtnBottom) {
            prevPageBtnBottom.addEventListener('click', () => {
                if (this.app.currentPage > 1) {
                    this.app.currentPage--;
                    this.app.loadTransactions();
                }
            });
        }

        const nextPageBtnBottom = document.getElementById('next-page-btn-bottom');
        if (nextPageBtnBottom) {
            nextPageBtnBottom.addEventListener('click', () => {
                this.app.currentPage++;
                this.app.loadTransactions();
            });
        }

        // Table sorting and selection
        document.addEventListener('click', (e) => {
            // Column sorting, this list's own headings only: the account
            // register and the rules table have sortable headings too, and
            // a click on one of them re-sorted and reloaded this list
            const header = e.target.closest('#transactions-table th.sortable');
            if (header) {
                this.sortTransactions(header.getAttribute('data-sort'));
            }

            // Select all checkbox
            if (e.target.id === 'select-all-transactions') {
                this.toggleAllTransactionSelection(e.target.checked);
            }

            // Individual transaction checkboxes
            if (e.target.classList.contains('transaction-checkbox')) {
                this.handleTransactionCheckbox(e.target);
            }
        });
    }

    /**
     * One row's checkbox. In a reconciliation session it is the statement
     * tick, and a scheduled row can't be ticked: it is on no statement yet
     * (a bill due today, before it is paid), the server refuses it, and a
     * tick that moved nothing used to be balanced with an adjustment.
     */
    handleTransactionCheckbox(checkbox) {
        const transactionId = parseInt(checkbox.getAttribute('data-transaction-id'));
        const inSession = this.reconcileMode && this.reconcileSession;
        if (inSession && checkbox.checked && !this.isReconcileTickable(transactionId)) {
            checkbox.checked = false;
            showWarning(t('budget', 'This transaction is scheduled, so it is not on a statement yet and cannot be ticked.'));
            return;
        }
        this.toggleTransactionSelection(transactionId, checkbox.checked);
        if (inSession) {
            this.queueReconcileTick(transactionId, checkbox.checked);
        }
    }

    /** Whether a row can be ticked into a reconciliation session. */
    isReconcileTickable(transactionId) {
        const tx = this.app.transactions?.find(row => row.id === transactionId);
        return (tx?.status ?? 'cleared') !== 'scheduled';
    }

    // Transaction filtering and display methods
    toggleFiltersPanel() {
        const filtersPanel = document.getElementById('transactions-filters');
        const toggleBtn = document.getElementById('toggle-filters-btn');

        if (filtersPanel.style.display === 'none') {
            filtersPanel.style.display = 'block';
            toggleBtn.classList.add('active');
            // Populate filter dropdowns
            this.populateFilterDropdowns();
        } else {
            filtersPanel.style.display = 'none';
            toggleBtn.classList.remove('active');
        }
    }

    refreshFilterTags() {
        const filtersPanel = document.getElementById('transactions-filters');
        if (filtersPanel && filtersPanel.style.display !== 'none') {
            this.loadFilterTags().then(() => this.populateFilterTagsDropdown());
        }
    }

    /**
     * Write the applied filters (app.transactionFilters) into the panel's
     * controls. Every control is cleared-or-set, never set-if-truthy:
     * updateFilters() reads the whole panel back from the DOM on any change,
     * so a stale control left showing an old value would both mislead and
     * silently re-enter the applied filters the moment any other control is
     * touched. Runs on the panel toggle and on every loadTransactions(), so
     * programmatic navigations that replace the filters (category/chart
     * drill-downs, linked-transaction jumps) are all covered (#361).
     */
    syncFilterControlsFromState() {
        const filters = this.app.transactionFilters || {};

        // Tag state lives on the module, not in a control — keep it in step
        // even while the panel is hidden, or updateFilters() would re-post
        // the previous navigation's tags. The dropdown itself re-renders via
        // the async tag loader (refreshFilterTags / populateFilterDropdowns'
        // tail), never here: a render here would draw from stale tag data
        // and stack up another document-level click listener per call.
        this.selectedFilterTags = new Set(filters.tagIds || []);

        // Hidden controls re-sync on the next panel open (toggleFiltersPanel
        // -> populateFilterDropdowns); touching them now is wasted work and,
        // before the first open, the selects have no options to accept it.
        const panel = document.getElementById('transactions-filters');
        if (!panel || panel.style.display === 'none') return;

        // Not utils/datepicker's setDateValue: that fires flatpickr's change
        // event, and the date filters' change listeners run updateFilters(),
        // which would read a half-synced panel back into the applied filters
        // mid-write. Both branches here suppress the event.
        const setValue = (id, value) => {
            const input = document.getElementById(id);
            if (!input) return;
            if (input._flatpickr) {
                if (value) {
                    input._flatpickr.setDate(value, false);
                } else {
                    input._flatpickr.clear(false);
                }
            } else {
                input.value = value || '';
            }
        };

        setValue('filter-account', filters.account);
        // A comma id-list (a parent-category drill-down — chart slice,
        // Category Details "View All Transactions", #317, #361) shows a
        // synthetic combined option, so the panel honestly represents the
        // full applied scope instead of silently narrowing to the parent.
        this.syncCategoryFilterControl(filters.category);
        setValue('filter-type', filters.type);
        setValue('filter-status', filters.status);
        setValue('filter-reconciled', filters.reconciled);
        setValue('filter-date-from', filters.dateFrom);
        setValue('filter-date-to', filters.dateTo);
        setValue('filter-created-from', filters.createdAtFrom);
        setValue('filter-created-to', filters.createdAtTo);
        setValue('filter-amount-min', filters.amountMin);
        setValue('filter-amount-max', filters.amountMax);
        setValue('filter-search', filters.search);
        this.renderSavedFilters();
    }

    get savedFilters() {
        return parseSavedFilters(this.app.settings?.[SAVED_FILTERS_SETTING]);
    }

    /** The picker beside Save Filters, on the one the list shows now. */
    renderSavedFilters() {
        const select = document.getElementById('saved-filters-select');
        if (!select) return;
        const saved = this.savedFilters;
        select.replaceChildren(
            new Option(t('budget', 'Saved filters'), ''),
            ...saved.map(({ name }) => new Option(name, name)),
        );
        select.value = matchingSavedFilter(saved, this.app.transactionFilters);
        document.getElementById('saved-filters-pick').style.display = saved.length > 0 ? '' : 'none';
        document.getElementById('delete-saved-filter-btn').disabled = select.value === '';
    }

    async _storeSavedFilters(saved) {
        const value = JSON.stringify(saved);
        await apiFetch('/apps/budget/api/settings', {
            method: 'PUT',
            body: { [SAVED_FILTERS_SETTING]: value },
            errorMessage: t('budget', 'Failed to save the filters'),
        });
        this.app.settings[SAVED_FILTERS_SETTING] = value;
        this.renderSavedFilters();
    }

    async saveFilters() {
        // What the panel shows is what is saved, a box typed in a moment ago too
        clearTimeout(this.filterTimeout);
        this.updateFilters();
        const filters = { ...this.app.transactionFilters };
        if (Object.keys(activeFilters(filters)).length === 0) {
            showWarning(t('budget', 'Set at least one filter first'));
            return;
        }

        const answer = await promptDialog(t('budget', 'Name for these filters'), {
            title: t('budget', 'Save Filters'),
            defaultValue: matchingSavedFilter(this.savedFilters, filters),
            confirmLabel: t('budget', 'Save'),
        });
        const name = (answer || '').trim().slice(0, MAX_NAME_LENGTH);
        if (!name) return;

        const saved = this.savedFilters;
        const existing = findSavedFilter(saved, name);
        if (existing && !await confirmDialog(
            t('budget', 'Replace the saved filter "{name}"?', { name: existing.name }, undefined, { escape: false, sanitize: false }),
            { confirmLabel: t('budget', 'Replace') }
        )) {
            return;
        }
        if (!existing && saved.length >= MAX_SAVED_FILTERS) {
            showWarning(t('budget', 'You can save up to {count} filters. Delete one first.', { count: MAX_SAVED_FILTERS }));
            return;
        }

        try {
            await this._storeSavedFilters(withSavedFilter(saved, name, filters));
            showSuccess(t('budget', 'Filters saved'));
        } catch (error) {
            showError(error.message);
        }
    }

    async applySavedFilter(name) {
        const entry = findSavedFilter(this.savedFilters, name);
        if (!entry) {
            this.renderSavedFilters();
            return;
        }
        clearTimeout(this.filterTimeout);

        if (entry.filters.tagIds) {
            await this.loadFilterTags();
        }
        const filters = usableFilters(entry.filters, {
            accounts: this.accounts || [],
            categories: this.categories || [],
            tags: (this.allFilterTagSets || []).flatMap(set => set.tags || []),
        });
        if (!filters) {
            showWarning(t('budget', 'The account, category or tag of this filter no longer exists'));
            // Left picked, so its delete button takes it away
            document.getElementById('delete-saved-filter-btn').disabled = false;
            return;
        }

        this.resetSelectionOnFilterChange();
        this.app.transactionFilters = filters;
        this.syncFilterControlsFromState();
        this.refreshFilterTags();
        this.app.currentPage = 1;
        this.app.loadTransactions();
        this._maybeCheckReconcileSession(filters.account || '');
    }

    async deleteSavedFilter() {
        const name = document.getElementById('saved-filters-select').value;
        if (!name || !await confirmDialog(
            t('budget', 'Delete the saved filter "{name}"?', { name }, undefined, { escape: false, sanitize: false }),
            { confirmLabel: t('budget', 'Delete'), destructive: true }
        )) {
            return;
        }
        try {
            await this._storeSavedFilters(withoutSavedFilter(this.savedFilters, name));
            showSuccess(t('budget', 'Saved filter deleted'));
        } catch (error) {
            showError(error.message);
        }
    }

    /**
     * The applied category filter can be a single id, 'uncategorized', empty,
     * or a comma id-list from a parent-category drill-down (parent id first,
     * then its subcategories — chart slice, Category Details "View All
     * Transactions", #317). The single-value #filter-category select cannot
     * display a list, so a multi-list gets a synthetic <option> inserted
     * whose value IS the full list and whose label names the parent and the
     * subcategory count; the select's displayed value becomes that option,
     * so the panel shows what is actually applied instead of quietly
     * narrowing it to the parent (#361). Any leftover synthetic option from a
     * previous drill-down is removed first so they never stack up, and a
     * plain single value gets no synthetic option at all.
     */
    syncCategoryFilterControl(categoryFilter) {
        const select = document.getElementById('filter-category');
        if (!select) return;

        const stale = select.querySelector('option[data-synthetic-category]');
        if (stale) stale.remove();

        const ids = categoryFilter ? String(categoryFilter).split(',') : [];
        if (ids.length <= 1) {
            select.value = categoryFilter || '';
            return;
        }

        const [parentId, ...childIds] = ids;
        const categories = this.app.categories || [];
        const parent = categories.find(c => String(c.id) === String(parentId));
        const parentName = parent ? parent.name : parentId;

        const option = document.createElement('option');
        option.value = String(categoryFilter);
        option.dataset.syntheticCategory = 'true';
        option.textContent = n(
            'budget',
            '{category} + {count} subcategory',
            '{category} + {count} subcategories',
            childIds.length,
            { category: parentName, count: childIds.length }
        );

        // Keep it next to the real parent option for a coherent list; fall
        // back to the top if that option isn't present in the select.
        const parentOption = Array.from(select.options).find(opt => opt.value === String(parentId));
        if (parentOption) {
            parentOption.after(option);
        } else {
            select.insertBefore(option, select.firstChild);
        }

        select.value = String(categoryFilter);
    }

    populateFilterDropdowns() {
        // Populate account filter (one innerHTML write — += re-parses the
        // whole growing select per account)
        const accountFilter = document.getElementById('filter-account');
        if (accountFilter && this.accounts) {
            accountFilter.innerHTML = `<option value="">${t('budget', 'All Accounts')}</option>`
                + this.accounts.map(account => `<option value="${account.id}">${dom.escapeHtml(account.name)}</option>`).join('');
        }

        // Populate category filter
        const categoryFilter = document.getElementById('filter-category');
        if (categoryFilter && this.categories) {
            categoryFilter.innerHTML = `<option value="">${t('budget', 'All Categories')}</option><option value="uncategorized">${t('budget', 'Uncategorized')}</option>`;
            dom.populateCategorySelect(categoryFilter, this.categoryTree || this.categories);
        }

        // Make the panel show what is actually applied (#317, #361)
        this.syncFilterControlsFromState();

        // Populate reconcile account select
        const reconcileAccount = document.getElementById('reconcile-account');
        if (reconcileAccount && this.accounts) {
            reconcileAccount.innerHTML = `<option value="">${t('budget', 'Select account to reconcile')}</option>`;
            openAccounts(this.accounts).forEach(account => {
                reconcileAccount.innerHTML += `<option value="${account.id}">${dom.escapeHtml(account.name)}</option>`;
            });
        }

        // Populate tag filter dropdown
        this.loadFilterTags().then(() => this.populateFilterTagsDropdown());
    }

    async loadFilterTags() {
        // Always refetch to pick up newly created tag sets and global tags
        try {
            const [tagSets, globalTags] = await Promise.all([
                apiFetch('/apps/budget/api/tag-sets').catch(() => null),
                apiFetch('/apps/budget/api/tags/global').catch(() => null)
            ]);

            if (tagSets) {
                this.allFilterTagSets = tagSets;
            }

            // Wrap global tags as a virtual tag set for the filter dropdown
            if (globalTags) {
                if (globalTags.length > 0) {
                    this.allFilterTagSets = this.allFilterTagSets || [];
                    this.allFilterTagSets.unshift({
                        id: 'global',
                        name: t('budget', 'Tags'),
                        tags: globalTags
                    });
                }
            }
        } catch (error) {
            console.error('Failed to load tags for filter:', error);
        }
    }

    populateFilterTagsDropdown() {
        const container = document.getElementById('filter-tags');
        if (!container) return;

        container.innerHTML = '';

        if (!this.allFilterTagSets || this.allFilterTagSets.length === 0) {
            container.innerHTML = `<div style="padding: 8px; color: var(--color-text-lighter); font-style: italic;">${t('budget', 'No tags available')}</div>`;
            return;
        }

        const chipsArea = document.createElement('div');
        chipsArea.className = 'filter-tags-chips';

        const input = document.createElement('input');
        input.type = 'text';
        input.id = 'filter-tags-input';
        input.className = 'tags-autocomplete-input';
        input.placeholder = t('budget', 'Type to filter tags...');

        const dropdown = document.createElement('div');
        dropdown.className = 'tags-autocomplete-dropdown';
        dropdown.style.display = 'none';

        container.appendChild(chipsArea);
        container.appendChild(input);
        container.appendChild(dropdown);

        const renderSelectedChips = () => {
            chipsArea.innerHTML = '';
            if (this.selectedFilterTags.size === 0) {
                chipsArea.style.display = 'none';
                return;
            }
            chipsArea.style.display = 'flex';
            this.selectedFilterTags.forEach(tagId => {
                const tag = allTags.find(tg => tg.id === tagId);
                if (!tag) return;
                const chip = document.createElement('span');
                chip.className = 'filter-tag-chip';
                chip.style.cssText = `display: inline-flex; align-items: center; gap: 4px; background-color: ${dom.escapeHtml(tag.color || '#888')}; color: white; padding: 2px 8px; border-radius: 10px; font-size: 11px; cursor: pointer;`;
                chip.innerHTML = `${dom.escapeHtml(tag.name)} <span style="font-weight: bold; margin-left: 2px;">×</span>`;
                chip.addEventListener('click', () => {
                    this.selectedFilterTags.delete(tagId);
                    renderSelectedChips();
                    renderDropdown(input.value);
                    this.updateFilters();
                });
                chipsArea.appendChild(chip);
            });
        };

        const allTags = [];
        this.allFilterTagSets.forEach(tagSet => {
            if (tagSet.tags && tagSet.tags.length > 0) {
                tagSet.tags.forEach(tag => {
                    allTags.push({
                        id: tag.id,
                        name: tag.name,
                        color: tag.color,
                        tagSetName: tagSet.name,
                        tagSetId: tagSet.id
                    });
                });
            }
        });

        const renderDropdown = (filter = '') => {
            const filtered = filter
                ? allTags.filter(tg =>
                    tg.name.toLowerCase().includes(filter.toLowerCase()) ||
                    tg.tagSetName.toLowerCase().includes(filter.toLowerCase())
                )
                : allTags;

            const grouped = {};
            filtered.forEach(tag => {
                if (!grouped[tag.tagSetId]) {
                    grouped[tag.tagSetId] = { name: tag.tagSetName, tags: [] };
                }
                grouped[tag.tagSetId].tags.push(tag);
            });

            let html = '';
            Object.values(grouped).forEach(group => {
                html += `<div class="tags-group-header">${dom.escapeHtml(group.name)}</div>`;
                group.tags.forEach(tag => {
                    const isSelected = this.selectedFilterTags.has(tag.id);
                    html += `
                        <div class="tags-autocomplete-item ${isSelected ? 'selected' : ''}"
                             data-tag-id="${tag.id}">
                            <span class="tag-chip"
                                  style="display: inline-flex; align-items: center; background-color: ${dom.escapeHtml(tag.color || '#888')}; color: white;
                                         padding: 2px 6px; border-radius: 10px; font-size: 10px; line-height: 14px; margin-right: 4px;">
                                ${dom.escapeHtml(tag.name)}
                            </span>
                            <span class="tag-check">${isSelected ? '✓' : ''}</span>
                        </div>
                    `;
                });
            });

            dropdown.innerHTML = html || `<div class="tags-autocomplete-empty">${t('budget', 'No tags found')}</div>`;
            dropdown.style.display = 'block';
        };

        input.addEventListener('focus', () => renderDropdown(input.value));
        input.addEventListener('input', () => renderDropdown(input.value));

        // Handle tag selection on mousedown for Safari/WebKit compatibility
        dropdown.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();

            const item = e.target.closest('.tags-autocomplete-item');
            if (item) {
                const tagId = parseInt(item.dataset.tagId);
                const clickedTag = allTags.find(tg => tg.id === tagId);
                if (!clickedTag) return;

                // Single selection per tag set
                const tagsFromSameSet = allTags.filter(tg => tg.tagSetId === clickedTag.tagSetId);
                tagsFromSameSet.forEach(tg => {
                    if (tg.id !== tagId) {
                        this.selectedFilterTags.delete(tg.id);
                    }
                });

                if (this.selectedFilterTags.has(tagId)) {
                    this.selectedFilterTags.delete(tagId);
                } else {
                    this.selectedFilterTags.add(tagId);
                }

                renderSelectedChips();
                renderDropdown(input.value);
                this.updateFilters();
            }
        });

        // Prevent clicks inside dropdown from closing it via document handler
        dropdown.addEventListener('click', (e) => {
            e.stopPropagation();
        });

        renderSelectedChips();

        document.addEventListener('click', (e) => {
            if (!container.contains(e.target)) {
                dropdown.style.display = 'none';
            }
        });
    }

    _maybeCheckReconcileSession(accountId) {
        if (accountId && String(accountId) !== this._lastReconCheckedAccount) {
            this._lastReconCheckedAccount = String(accountId);
            this.checkActiveReconcileSession(parseInt(accountId));
        }
    }

    /**
     * A selection belongs to the filter it was made under: once the filter
     * changes it would silently keep rows the user no longer sees, so drop it
     * rather than risk a surprise bulk op. In a reconciliation session the
     * selection is the statement's ticks, which stay.
     */
    resetSelectionOnFilterChange() {
        if (this.allMatchingSelection || (!this.reconcileMode && this.selectedTransactions?.size > 0)) {
            this.clearSelection();
        }
    }

    /** Untick every row, and show it in the header box and the bulk toolbar. */
    clearSelection() {
        this.selectedTransactions.clear();
        this.allMatchingSelection = null;
        // Uncheck any selected rows in place. The select column is always
        // visible, so a full reload is unnecessary — and a reload here used
        // to desync the persistent header cell from regenerated rows,
        // misaligning the table until the page was refreshed (#279).
        document.querySelectorAll('.transaction-checkbox:checked').forEach(cb => { cb.checked = false; });
        const selectAll = document.getElementById('select-all-transactions');
        if (selectAll) { selectAll.checked = false; selectAll.indeterminate = false; }
        this.updateBulkActionsState();
        this.refreshSelectAllBanner();
    }

    updateFilters() {
        this.resetSelectionOnFilterChange();
        // A multi-id drill-down ('7,8,9' — a parent plus its subcategories,
        // #317) is now displayed honestly: syncFilterControlsFromState()
        // selects a synthetic option whose value IS the full list (#361), so
        // reading the select back is enough — no first-id special-casing.
        this.app.transactionFilters = {
            account: document.getElementById('filter-account')?.value || '',
            category: document.getElementById('filter-category')?.value || '',
            type: document.getElementById('filter-type')?.value || '',
            status: document.getElementById('filter-status')?.value || '',
            reconciled: document.getElementById('filter-reconciled')?.value || '',
            dateFrom: document.getElementById('filter-date-from')?.value || '',
            dateTo: document.getElementById('filter-date-to')?.value || '',
            createdAtFrom: document.getElementById('filter-created-from')?.value || '',
            createdAtTo: document.getElementById('filter-created-to')?.value || '',
            amountMin: document.getElementById('filter-amount-min')?.value || '',
            amountMax: document.getElementById('filter-amount-max')?.value || '',
            search: document.getElementById('filter-search')?.value || '',
            tagIds: Array.from(this.selectedFilterTags)
        };

        // Always auto-apply filters (including when clearing them)
        this.app.currentPage = 1;
        this.app.loadTransactions();

        // Offer to resume an in-progress reconciliation for the filtered account
        this._maybeCheckReconcileSession(this.app.transactionFilters.account);
    }

    /**
     * Arrive with a search applied, as a result picked in Nextcloud's
     * unified search does (#/transactions?search=...): the list is filtered
     * by it, and the Filters panel opens to show why. Typing the term into
     * the closed panel's search box alone filtered nothing.
     *
     * @param {string} search
     */
    applySearchLink(search) {
        this.app.transactionFilters = { ...(this.app.transactionFilters || {}), search };
        this.app.currentPage = 1;
        const panel = document.getElementById('transactions-filters');
        if (panel?.style.display === 'none') {
            this.toggleFiltersPanel();
        } else {
            this.syncFilterControlsFromState();
        }
    }

    clearFilters() {
        this.resetSelectionOnFilterChange();
        // Clearing is just syncing to an empty filter set — one enumeration
        // of the controls, and the flatpickr clears no longer fire a change
        // (and with it a fetch) per date field.
        this.app.transactionFilters = {};
        this.syncFilterControlsFromState();
        this.app.currentPage = 1;
        this.app.loadTransactions();
    }

    sortTransactions(field) {
        if (this.app.currentSort.field === field) {
            this.app.currentSort.direction = this.app.currentSort.direction === 'asc' ? 'desc' : 'asc';
        } else {
            this.app.currentSort.field = field;
            this.app.currentSort.direction = 'asc';
        }

        // Update sort indicators
        document.querySelectorAll('#transactions-table .sort-indicator').forEach(indicator => {
            indicator.className = 'sort-indicator';
        });

        const currentHeader = document.querySelector(`#transactions-table [data-sort="${field}"] .sort-indicator`);
        if (currentHeader) {
            currentHeader.className = `sort-indicator ${this.app.currentSort.direction}`;
        }

        // Tell assistive tech which column is sorted, and which way.
        document.querySelectorAll('#transactions-table th[data-sort]').forEach(th => {
            th.setAttribute('aria-sort', th.dataset.sort === field
                ? (this.app.currentSort.direction === 'asc' ? 'ascending' : 'descending')
                : 'none');
        });

        this.app.loadTransactions();
    }

    // Bulk operations
    toggleBulkMode() {
        const bulkPanel = document.getElementById('bulk-actions-panel');
        const bulkBtn = document.getElementById('bulk-actions-btn');

        if (bulkPanel.style.display === 'none') {
            bulkPanel.style.display = 'block';
            bulkBtn.classList.add('active');
        } else {
            this.cancelBulkMode();
        }
    }

    cancelBulkMode() {
        const bulkPanel = document.getElementById('bulk-actions-panel');
        const bulkBtn = document.getElementById('bulk-actions-btn');

        bulkPanel.style.display = 'none';
        bulkBtn.classList.remove('active');
        this.clearSelection();
    }

    toggleAllTransactionSelection(checked) {
        this.allMatchingSelection = null;

        // In a reconciliation session the checkboxes are the statement ticks:
        // register each row whose state actually changes with the session,
        // exactly like a manual tick (#337). Per-row delta so already-ticked
        // rows aren't double-counted, and rows ticked on other pages are left
        // alone — clearing them would desync the boxes from the server state.
        if (this.reconcileMode && this.reconcileSession) {
            document.querySelectorAll('.transaction-checkbox').forEach(checkbox => {
                const transactionId = parseInt(checkbox.getAttribute('data-transaction-id'));
                // Scheduled rows are on no statement yet, see handleTransactionCheckbox()
                if (checked && !this.isReconcileTickable(transactionId)) {
                    return;
                }
                if (checkbox.checked !== checked) {
                    checkbox.checked = checked;
                    this.queueReconcileTick(transactionId, checked);
                }
                if (checked) {
                    this.selectedTransactions.add(transactionId);
                } else {
                    this.selectedTransactions.delete(transactionId);
                }
            });
            this.updateBulkActionsState();
            this.refreshSelectAllBanner();
            return;
        }

        this.selectedTransactions.clear();

        if (checked) {
            // Select all visible transactions
            document.querySelectorAll('.transaction-checkbox').forEach(checkbox => {
                checkbox.checked = true;
                const transactionId = parseInt(checkbox.getAttribute('data-transaction-id'));
                this.selectedTransactions.add(transactionId);
            });
        } else {
            document.querySelectorAll('.transaction-checkbox').forEach(checkbox => {
                checkbox.checked = false;
            });
        }

        this.updateBulkActionsState();
        this.refreshSelectAllBanner();
    }

    toggleTransactionSelection(transactionId, checked) {
        // Any manual change means the selection no longer covers every match
        this.allMatchingSelection = null;

        if (checked) {
            this.selectedTransactions.add(transactionId);
        } else {
            this.selectedTransactions.delete(transactionId);
        }

        // Update select all checkbox
        const selectAllCheckbox = document.getElementById('select-all-transactions');
        const allCheckboxes = document.querySelectorAll('.transaction-checkbox');
        const checkedCheckboxes = document.querySelectorAll('.transaction-checkbox:checked');

        if (selectAllCheckbox) {
            selectAllCheckbox.checked = allCheckboxes.length === checkedCheckboxes.length && allCheckboxes.length > 0;
            selectAllCheckbox.indeterminate = checkedCheckboxes.length > 0 && checkedCheckboxes.length < allCheckboxes.length;
        }

        this.updateBulkActionsState();
        this.refreshSelectAllBanner();
    }

    /**
     * Select every transaction matching the current filter, across all pages —
     * offered when the header checkbox has selected a full page but more rows
     * match (#336: bulk-deleting a bad import was capped at one page per pass).
     */
    async selectAllMatchingTransactions() {
        const btn = document.getElementById('select-all-matching-btn');
        if (btn) { btn.disabled = true; }

        try {
            const params = this.app.buildTransactionFilterParams();
            const url = '/apps/budget/api/transactions/ids'
                + (params.toString() ? '?' + params.toString() : '');
            const result = await apiFetch(url);

            // The filter may have changed while the fetch was in flight —
            // installing the stale id set would select rows the user is no
            // longer looking at, so drop the response instead
            if (params.toString() !== this.app.buildTransactionFilterParams().toString()) {
                return;
            }

            this.selectedTransactions = new Set(result.ids);
            this.allMatchingSelection = { total: result.total, billCount: result.billCount };

            document.querySelectorAll('.transaction-checkbox').forEach(cb => { cb.checked = true; });
            const selectAll = document.getElementById('select-all-transactions');
            if (selectAll) { selectAll.checked = true; selectAll.indeterminate = false; }

            this.updateBulkActionsState();
            this.refreshSelectAllBanner();
        } catch (error) {
            console.error('Select all matching failed:', error);
            showError(t('budget', 'Failed to select all matching transactions'));
        } finally {
            if (btn) { btn.disabled = false; }
        }
    }

    /**
     * Download every transaction matching the current filters as CSV — the
     * whole result set, not the page on screen (#344). With no filters set
     * that is the complete ledger across every account, which is what a
     * year-end export needs.
     */
    async exportTransactions() {
        const btn = document.getElementById('transactions-export-btn');
        if (btn) { btn.disabled = true; }

        try {
            await downloadTransactionsCsv(this.app.buildTransactionFilterParams(), 'transactions');
        } catch (error) {
            console.error('Failed to export transactions:', error);
            showError(t('budget', 'Failed to export transactions'));
        } finally {
            if (btn) { btn.disabled = false; }
        }
    }

    /**
     * Show, update or hide the cross-page selection banner. Two states:
     * an offer to extend a full-page selection to every match, and a status
     * line (with an undo) while the every-match selection is active.
     */
    refreshSelectAllBanner() {
        const banner = document.getElementById('select-all-matching-banner');
        const textEl = document.getElementById('select-all-matching-text');
        const btn = document.getElementById('select-all-matching-btn');
        if (!banner || !textEl || !btn) {
            return;
        }

        // Never offer cross-page selection during a reconciliation session —
        // off-page rows can't be registered as statement ticks (#337)
        if (this.reconcileMode && this.reconcileSession) {
            banner.style.display = 'none';
            return;
        }

        if (this.allMatchingSelection) {
            textEl.textContent = t('budget', 'All {total} transactions matching the current filter are selected.', { total: this.allMatchingSelection.total });
            btn.textContent = t('budget', 'Clear selection');
            banner.style.display = 'flex';
            return;
        }

        const selectAll = document.getElementById('select-all-transactions');
        const visibleCount = document.querySelectorAll('.transaction-checkbox').length;
        // Count checked boxes in the DOM, not the selection Set — after a page
        // change the Set can still hold the previous page's ids while the new
        // page renders unchecked, and the offer must not appear then
        const checkedCount = document.querySelectorAll('.transaction-checkbox:checked').length;
        const total = this.app.totalTransactions || 0;

        if (selectAll?.checked && visibleCount > 0 && total > visibleCount
            && checkedCount === visibleCount) {
            textEl.textContent = n('budget', 'All %n transaction on this page is selected.', 'All %n transactions on this page are selected.', visibleCount);
            btn.textContent = t('budget', 'Select all {total} matching transactions', { total });
            banner.style.display = 'flex';
            return;
        }

        banner.style.display = 'none';
    }

    updateBulkActionsState() {
        const selectedCount = this.selectedTransactions.size;
        const selectedCountElement = document.getElementById('selected-count');
        const bulkActionsBtn = document.getElementById('bulk-actions-btn');
        const bulkDeleteBtn = document.getElementById('bulk-delete-btn');
        const bulkReconcileBtn = document.getElementById('bulk-reconcile-btn');
        const bulkUnreconcileBtn = document.getElementById('bulk-unreconcile-btn');
        const bulkEditBtn = document.getElementById('bulk-edit-btn');
        const bulkTagsBtn = document.getElementById('bulk-tags-btn');
        const bulkTransferBtn = document.getElementById('bulk-transfer-btn');

        if (selectedCountElement) {
            selectedCountElement.textContent = selectedCount;
        }

        const disabled = selectedCount === 0;

        if (bulkActionsBtn) {
            bulkActionsBtn.disabled = disabled;
        }

        if (bulkDeleteBtn) {
            bulkDeleteBtn.disabled = disabled;
        }

        if (bulkReconcileBtn) {
            bulkReconcileBtn.disabled = disabled;
        }

        if (bulkUnreconcileBtn) {
            bulkUnreconcileBtn.disabled = disabled;
        }

        if (bulkEditBtn) {
            bulkEditBtn.disabled = disabled;
        }

        if (bulkTagsBtn) {
            bulkTagsBtn.disabled = disabled;
        }

        if (bulkTransferBtn) {
            bulkTransferBtn.disabled = disabled;
        }
    }

    async bulkDeleteTransactions() {
        if (this.selectedTransactions.size === 0) {
            return;
        }

        // For an every-match selection the ids endpoint counted bill-generated
        // rows across all pages; the visible-rows count only covers this page
        const selected = this.transactions.filter(tx => this.selectedTransactions.has(tx.id));
        const billCount = this.allMatchingSelection
            ? this.allMatchingSelection.billCount
            : selected.filter(tx => tx.billId).length;
        let message = n('budget', 'Are you sure you want to delete %n transaction? This action cannot be undone.', 'Are you sure you want to delete %n transactions? This action cannot be undone.', this.selectedTransactions.size);

        if (billCount > 0) {
            message += '\n\n' + n('budget', '%n of these was auto-generated from bill payments. Deleting real payments will cause your balance to diverge from your bank statement.', '%n of these were auto-generated from bill payments. Deleting real payments will cause your balance to diverge from your bank statement.', billCount);
        }

        if (!await confirmDialog(message, { destructive: true })) {
            return;
        }

        try {
            const result = await apiFetch('/apps/budget/api/transactions/bulk-delete', {
                method: 'POST',
                body: {
                    ids: Array.from(this.selectedTransactions)
                }
            });

            if (result.success > 0) {
                showSuccess(n('budget', 'Successfully deleted %n transaction', 'Successfully deleted %n transactions', result.success));
                this.clearSelection();
                this.app.currentPage = 1;
                this.app.loadTransactions();
            }

            if (result.failed > 0) {
                showError(n('budget', 'Failed to delete %n transaction', 'Failed to delete %n transactions', result.failed));
            }
        } catch (error) {
            console.error('Bulk deletion failed:', error);
            showError(t('budget', 'Failed to delete transactions'));
        }
    }

    async bulkReconcileTransactions() {
        if (this.selectedTransactions.size === 0) {
            return;
        }

        if (!await confirmDialog(n('budget', 'Are you sure you want to mark %n transaction as reconciled?', 'Are you sure you want to mark %n transactions as reconciled?', this.selectedTransactions.size))) {
            return;
        }

        try {
            const result = await apiFetch('/apps/budget/api/transactions/bulk-reconcile', {
                method: 'POST',
                body: {
                    ids: Array.from(this.selectedTransactions),
                    reconciled: true
                }
            });

            if (result.success > 0) {
                showSuccess(n('budget', 'Successfully reconciled %n transaction', 'Successfully reconciled %n transactions', result.success));
                this.clearSelection();
                this.app.currentPage = 1;
                this.app.loadTransactions();
            }

            if (result.failed > 0) {
                showError(n('budget', 'Failed to reconcile %n transaction', 'Failed to reconcile %n transactions', result.failed));
            }
        } catch (error) {
            console.error('Bulk reconcile failed:', error);
            showError(t('budget', 'Failed to reconcile transactions'));
        }
    }

    async bulkUnreconcileTransactions() {
        if (this.selectedTransactions.size === 0) {
            return;
        }

        if (!await confirmDialog(n('budget', 'Are you sure you want to mark %n transaction as unreconciled?', 'Are you sure you want to mark %n transactions as unreconciled?', this.selectedTransactions.size))) {
            return;
        }

        try {
            const result = await apiFetch('/apps/budget/api/transactions/bulk-reconcile', {
                method: 'POST',
                body: {
                    ids: Array.from(this.selectedTransactions),
                    reconciled: false
                }
            });

            if (result.success > 0) {
                showSuccess(n('budget', 'Successfully unreconciled %n transaction', 'Successfully unreconciled %n transactions', result.success));
                this.clearSelection();
                this.app.currentPage = 1;
                this.app.loadTransactions();
            }

            if (result.failed > 0) {
                showError(n('budget', 'Failed to unreconcile %n transaction', 'Failed to unreconcile %n transactions', result.failed));
            }
        } catch (error) {
            console.error('Bulk unreconcile failed:', error);
            showError(t('budget', 'Failed to unreconcile transactions'));
        }
    }

    showBulkEditModal() {
        if (this.selectedTransactions.size === 0) {
            return;
        }

        const modal = document.getElementById('bulk-edit-modal');
        const countElement = document.getElementById('bulk-edit-count');
        const categorySelect = document.getElementById('bulk-edit-category');

        // Update count
        if (countElement) {
            countElement.textContent = this.selectedTransactions.size;
        }

        // Populate category dropdown: only categories every selected row's
        // ledger takes (a row in an account shared with you is filed in its
        // owner's ledger), as far as the loaded page shows their accounts
        if (categorySelect && this.categories) {
            categorySelect.innerHTML = `<option value="">${t('budget', 'Don\'t change')}</option>`
                + `<option value="none">${t('budget', 'Uncategorized')}</option>`;
            const selectedAccounts = (this.transactions || [])
                .filter(tx => this.selectedTransactions.has(tx.id))
                .map(tx => (this.accounts || []).find(a => a.id === tx.accountId));
            const scoped = usableCategories(this.categories, selectedAccounts);
            dom.populateCategorySelect(categorySelect, scoped ? categoryTreeOf(scoped) : (this.categoryTree || this.categories));
        }

        // Reset form
        document.getElementById('bulk-edit-vendor').value = '';
        document.getElementById('bulk-edit-reference').value = '';
        document.getElementById('bulk-edit-notes').value = '';
        const forecastSelect = document.getElementById('bulk-edit-excluded-from-forecast');
        if (forecastSelect) forecastSelect.value = '';

        modal.style.display = 'flex';
    }

    async submitBulkEdit() {
        const categoryId = document.getElementById('bulk-edit-category').value;
        const vendor = document.getElementById('bulk-edit-vendor').value.trim();
        const reference = document.getElementById('bulk-edit-reference').value.trim();
        const notes = document.getElementById('bulk-edit-notes').value.trim();

        // Build updates object with only non-empty fields.
        // '' = leave the category unchanged; 'none' = clear it to No Category (#332).
        const updates = {};
        if (categoryId === 'none') {
            updates.categoryId = null;
        } else if (categoryId) {
            updates.categoryId = parseInt(categoryId);
        }
        if (vendor) updates.vendor = vendor;
        if (reference) updates.reference = reference;
        if (notes) updates.notes = notes;
        // '' = leave each row's own setting alone (#491)
        const forecast = document.getElementById('bulk-edit-excluded-from-forecast')?.value || '';
        if (forecast === 'true' || forecast === 'false') {
            updates.excludedFromForecast = forecast === 'true';
        }

        if (Object.keys(updates).length === 0) {
            showWarning(t('budget', 'Please fill in at least one field to update'));
            return;
        }

        if (!await confirmDialog(n('budget', 'Are you sure you want to update %n transaction?', 'Are you sure you want to update %n transactions?', this.selectedTransactions.size))) {
            return;
        }

        try {
            const result = await apiFetch('/apps/budget/api/transactions/bulk-edit', {
                method: 'POST',
                body: {
                    ids: Array.from(this.selectedTransactions),
                    updates: updates
                }
            });

            if (result.success > 0) {
                showSuccess(n('budget', 'Successfully updated %n transaction', 'Successfully updated %n transactions', result.success));
                this.clearSelection();
                this.app.currentPage = 1;
                this.app.loadTransactions();

                // Close modal
                document.getElementById('bulk-edit-modal').style.display = 'none';
            }

            if (result.failed > 0) {
                showError(n('budget', 'Failed to update %n transaction', 'Failed to update %n transactions', result.failed));
            }
        } catch (error) {
            console.error('Bulk edit failed:', error);
            showError(t('budget', 'Failed to update transactions'));
        }
    }

    /**
     * Link as Transfer for the selection (#510): each row is linked to its
     * other side in one account, or gets one created there.
     */
    showBulkTransferModal() {
        const modal = document.getElementById('bulk-transfer-modal');
        const select = document.getElementById('bulk-transfer-account');
        if (this.selectedTransactions.size === 0 || !modal || !select) {
            return;
        }

        document.getElementById('bulk-transfer-description').textContent = n(
            'budget',
            'Link %n selected transaction with its other side in another account, so it counts as a transfer and not as income or spending.',
            'Link %n selected transactions with their other side in another account, so they count as transfers and not as income or spending.',
            this.selectedTransactions.size
        );
        // Not the account the selected rows on this page are all in
        const inAccounts = new Set((this.transactions || [])
            .filter(tx => this.selectedTransactions.has(tx.id))
            .map(tx => tx.accountId));
        const candidates = openAccounts(this.accounts).filter(a => !(inAccounts.size === 1 && inAccounts.has(a.id)));
        select.innerHTML = `<option value="">${t('budget', 'Choose an account')}</option>`
            + candidates.map(a => `<option value="${a.id}">${dom.escapeHtml(a.name)}</option>`).join('');

        const result = document.getElementById('bulk-transfer-result');
        result.hidden = true;
        result.replaceChildren();
        document.getElementById('bulk-transfer-submit-btn').style.display = '';
        document.getElementById('bulk-transfer-close-btn').textContent = t('budget', 'Cancel');
        modal.style.display = 'flex';
    }

    async submitBulkTransfer() {
        const targetAccountId = parseInt(document.getElementById('bulk-transfer-account').value);
        if (!targetAccountId) {
            showWarning(t('budget', 'Please choose the other account'));
            return;
        }
        const window = parseInt(document.getElementById('bulk-transfer-window').value);
        const createMissing = document.getElementById('bulk-transfer-mode').value === 'create';
        const ids = Array.from(this.selectedTransactions);

        const outcome = { linked: 0, created: 0, skipped: [] };
        let failure = null;
        for (let i = 0; i < ids.length; i += BULK_TRANSFER_CHUNK) {
            try {
                const part = await apiFetch('/apps/budget/api/transactions/bulk-transfer', {
                    method: 'POST',
                    body: {
                        ids: ids.slice(i, i + BULK_TRANSFER_CHUNK),
                        targetAccountId,
                        createMissing,
                        dateWindow: Number.isNaN(window) ? 3 : window,
                    },
                    errorMessage: t('budget', 'Failed to link the transactions'),
                });
                outcome.linked += part.linked;
                outcome.created += part.created;
                outcome.skipped.push(...part.skipped);
            } catch (error) {
                failure = error.message;
                break;
            }
        }

        if (outcome.linked + outcome.created > 0) {
            this.clearSelection();
            this.app.loadTransactions();
        } else if (failure !== null) {
            showError(failure);
            return;
        }
        this.showBulkTransferResult(outcome, failure);
    }

    /** What happened, in the dialog: the counts, and the skipped rows by reason. */
    showBulkTransferResult({ linked, created, skipped }, failure) {
        const result = document.getElementById('bulk-transfer-result');
        const line = (text) => {
            const p = document.createElement('p');
            p.textContent = text;
            return p;
        };
        const reasons = new Map();
        skipped.forEach(({ reason }) => reasons.set(reason, (reasons.get(reason) || 0) + 1));

        result.replaceChildren(
            line(n('budget', '%n linked to a transaction already there', '%n linked to transactions already there', linked)),
            line(n('budget', '%n other side created', '%n other sides created', created)),
            line(n('budget', '%n skipped', '%n skipped', skipped.length)),
        );
        if (reasons.size > 0) {
            const list = document.createElement('ul');
            reasons.forEach((count, reason) => {
                const item = document.createElement('li');
                item.textContent = `${reason}: ${count}`;
                list.append(item);
            });
            result.append(list);
        }
        if (failure !== null) {
            result.append(line(t('budget', 'It stopped before the end: {message}', { message: failure })));
        }
        result.hidden = false;
        document.getElementById('bulk-transfer-submit-btn').style.display = 'none';
        document.getElementById('bulk-transfer-close-btn').textContent = t('budget', 'Close');
    }

    /**
     * Bulk tag editor (#379).
     *
     * Global tags apply to every selected row. A category tag belongs to
     * exactly one category, so it reaches only the rows in that category —
     * which the picker states outright ("applies to 12 of 50") rather than
     * leaving the user to discover afterwards. Which tag sets are even
     * relevant can only be answered server-side: a cross-page "select all
     * matching" selection exists here as a list of ids and nothing more.
     *
     * The two lists are add/remove deltas rather than a replace, so an
     * unchecked tag means "leave alone" and hidden tags can simply stay
     * hidden — unlike the single-transaction picker, which saves the full set
     * of checked boxes and so must keep showing a hidden tag already carried.
     */
    async showBulkTagsModal() {
        if (this.selectedTransactions.size === 0) {
            return;
        }

        const modal = document.getElementById('bulk-tags-modal');
        const description = document.getElementById('bulk-tags-description');
        const addContainer = document.getElementById('bulk-tags-add');
        const removeContainer = document.getElementById('bulk-tags-remove');
        const unaffected = document.getElementById('bulk-tags-unaffected');
        if (!modal || !addContainer || !removeContainer) {
            return;
        }

        if (description) {
            description.textContent = n(
                'budget',
                'Add or remove tags on %n selected transaction. Tags you leave unchecked are not touched.',
                'Add or remove tags on %n selected transactions. Tags you leave unchecked are not touched.',
                this.selectedTransactions.size
            );
        }

        const loading = `<span class="tag-picker-note">${t('budget', 'Loading...')}</span>`;
        addContainer.innerHTML = loading;
        removeContainer.innerHTML = loading;
        if (unaffected) unaffected.textContent = '';
        modal.style.display = 'flex';

        let options = { totalSelected: 0, globalTags: [], tagSets: [], unaffectedCount: 0 };
        try {
            const loaded = await apiFetch('/apps/budget/api/transactions/bulk-tag-options', {
                method: 'POST',
                body: { ids: Array.from(this.selectedTransactions) }
            }).catch(() => null);
            if (loaded) {
                options = loaded;
            }
        } catch (error) {
            console.error('Failed to load bulk tag options:', error);
        }

        const globalTags = offerableTags(options.globalTags || []);
        const tagSets = (options.tagSets || [])
            .map(set => ({ ...set, tags: offerableTags(set.tags || []) }))
            .filter(set => set.tags.length > 0);

        // Names for the "applied to 12 of 50" report after submitting.
        this._bulkTagNames = new Map();
        [globalTags, ...tagSets.map(s => s.tags)].forEach(tags => {
            tags.forEach(tag => this._bulkTagNames.set(tag.id, tag.name));
        });

        if (globalTags.length === 0 && tagSets.length === 0) {
            const empty = `<span class="tag-picker-note">${t('budget', 'No tags available')}</span>`;
            addContainer.innerHTML = empty;
            removeContainer.innerHTML = empty;
            return;
        }

        const group = (label, note, tags, name) => `
            <div class="tag-set-selector">
                <label class="tag-set-label">${dom.escapeHtml(label)}${note ? ` <span class="tag-group-count">${dom.escapeHtml(note)}</span>` : ''}</label>
                <div class="tag-options">
                    ${tags.map(tag => `
                        <label class="tag-option">
                            <input type="checkbox" name="${name}" value="${tag.id}">
                            <span class="tag-badge" style="background-color: ${dom.escapeHtml(tag.color || '#666')}">
                                ${dom.escapeHtml(tag.name)}
                            </span>
                        </label>
                    `).join('')}
                </div>
            </div>
        `;

        const renderList = (name) => {
            let html = '';
            if (globalTags.length > 0) {
                html += group(t('budget', 'Tags'), '', globalTags, name);
            }
            tagSets.forEach(set => {
                const label = `${set.categoryName} → ${set.name}`;
                const note = t('budget', 'applies to {count} of {total}', {
                    count: set.matchingCount,
                    total: options.totalSelected
                });
                html += group(label, note, set.tags, name);
            });
            return html;
        };

        addContainer.innerHTML = renderList('bulk-tag-add');
        removeContainer.innerHTML = renderList('bulk-tag-remove');

        if (unaffected) {
            // Only tag sets belong to a category; global tags go on any row
            unaffected.textContent = tagSets.length > 0 && options.unaffectedCount > 0
                ? n(
                    'budget',
                    '%n selected transaction is in a category these tags do not cover.',
                    '%n selected transactions are in categories these tags do not cover.',
                    options.unaffectedCount
                )
                : '';
        }

        // Adding and removing the same tag in one pass is refused server-side,
        // so checking one side clears the other rather than letting the user
        // build a request that can only fail.
        const clearOpposite = (source, target) => {
            source.querySelectorAll('input[type="checkbox"]').forEach(checkbox => {
                checkbox.addEventListener('change', () => {
                    if (!checkbox.checked) return;
                    const opposite = target.querySelector(`input[value="${checkbox.value}"]`);
                    if (opposite) opposite.checked = false;
                });
            });
        };
        clearOpposite(addContainer, removeContainer);
        clearOpposite(removeContainer, addContainer);
    }

    async submitBulkTags() {
        const checkedValues = (containerId) => Array.from(
            document.querySelectorAll(`#${containerId} input[type="checkbox"]:checked`)
        ).map(cb => parseInt(cb.value));

        const addTagIds = checkedValues('bulk-tags-add');
        const removeTagIds = checkedValues('bulk-tags-remove');

        if (addTagIds.length === 0 && removeTagIds.length === 0) {
            showWarning(t('budget', 'Please select at least one tag to add or remove'));
            return;
        }

        try {
            let result;
            try {
                result = await apiFetch('/apps/budget/api/transactions/bulk-tags', {
                    method: 'POST',
                    body: {
                        ids: Array.from(this.selectedTransactions),
                        addTagIds,
                        removeTagIds
                    },
                    errorMessage: t('budget', 'Failed to update tags'),
                });
            } catch (error) {
                // A refusal carries the server's reason; anything else takes
                // the generic toast below
                if (!(error instanceof ApiError)) throw error;
                showError(error.message);
                return;
            }

            if (result.success > 0) {
                showSuccess(this.bulkTagSummary(result));
                this.clearSelection();
                this.app.currentPage = 1;
                this.app.loadTransactions();
                document.getElementById('bulk-tags-modal').style.display = 'none';
            }

            if (result.failed > 0) {
                showError(n('budget', 'Failed to update tags on %n transaction', 'Failed to update tags on %n transactions', result.failed));
            }
        } catch (error) {
            console.error('Bulk tag update failed:', error);
            showError(t('budget', 'Failed to update tags'));
        }
    }

    /**
     * What to tell the user a bulk tag change actually did.
     *
     * A category tag only reaches the rows in its own category, so naming any
     * tag that fell short keeps the message honest — saying "updated 50" when
     * a tag reached 12 of them is a claim the user cannot check.
     */
    bulkTagSummary(result) {
        const base = n(
            'budget',
            'Updated tags on %n transaction',
            'Updated tags on %n transactions',
            result.success
        );

        const names = this._bulkTagNames || new Map();
        const partial = Object.entries(result.applied || {})
            .filter(([tagId, count]) => count < result.success && names.has(parseInt(tagId)))
            .map(([tagId, count]) => t('budget', '{tag} applied to {count} of them', {
                tag: names.get(parseInt(tagId)),
                count
            }));

        return partial.length > 0 ? `${base}. ${partial.join(' ')}` : base;
    }

    // Reconciliation
    toggleReconcileMode() {
        const reconcilePanel = document.getElementById('reconcile-panel');
        const reconcileBtn = document.getElementById('reconcile-mode-btn');

        if (reconcilePanel.style.display === 'none') {
            reconcilePanel.style.display = 'block';
            reconcileBtn.classList.add('active');
            this.populateFilterDropdowns();
        } else {
            reconcilePanel.style.display = 'none';
            reconcileBtn.classList.remove('active');
            this.reconcileMode = false;
            this.app.loadTransactions();
        }
    }

    /**
     * The message for a failed reconciliation step. apiFetch already prefers
     * the server's `error` over the caller's fallback; a failure with no JSON
     * body at all is Nextcloud's HTML error page (a 500), where pointing at the
     * logs says more than the fallback would (#287).
     */
    reconcileErrorMessage(error) {
        if (error instanceof ApiError && error.data === null) {
            return t('budget', 'Server error ({status}) — check the Nextcloud logs', { status: error.status });
        }
        return error.message;
    }

    async startReconciliation() {
        const accountId = document.getElementById('reconcile-account').value;
        const statementBalance = document.getElementById('reconcile-statement-balance').value;
        const statementDate = document.getElementById('reconcile-statement-date').value;

        if (!accountId || !statementBalance || !statementDate) {
            showWarning(t('budget', 'Please fill in all reconciliation fields'));
            return;
        }

        try {
            let state;
            try {
                state = await apiFetch(`/apps/budget/api/accounts/${accountId}/reconciliation/session`, {
                    method: 'POST',
                    body: {
                        statementBalance: parseFloat(statementBalance),
                        statementDate: statementDate
                    },
                    errorMessage: t('budget', 'Failed to start reconciliation'),
                });
            } catch (error) {
                if (!(error instanceof ApiError) || error.status !== 409) throw error;
                if (await confirmDialog(t('budget', 'A reconciliation is already in progress for this account. Resume it?'))) {
                    await this.enterReconcileSession(error.data.existing);
                }
                return;
            }

            await this.enterReconcileSession(state);
        } catch (error) {
            console.error('Reconciliation failed:', error);
            showError(t('budget', 'Failed to start reconciliation: {message}', { message: this.reconcileErrorMessage(error) }));
        }
    }

    /**
     * Enter session mode: filter to the account, restore ticked checkboxes,
     * show the live session bar.
     */
    async enterReconcileSession(state) {
        this.reconcileMode = true;
        this.reconcileSession = state;
        this._reconTickQueue = new Set();
        this._reconUntickQueue = new Set();

        // A leftover every-match selection must not survive into the session:
        // the updateFilters() below would see it and wipe the restored ticks
        this.allMatchingSelection = null;

        // Ticked transactions drive the select checkboxes (survives re-render)
        this.selectedTransactions = new Set(state.tickedIds || []);

        // Scope the table to what the statement actually covers: this
        // account, nothing dated after the statement, and nothing already
        // reconciled - those are inside the starting balance already, so
        // ticking one would count it twice. Without this the list is the
        // whole ledger, scheduled rows years out included (#374).
        const filterAccount = document.getElementById('filter-account');
        if (filterAccount) {
            // Started from an account's page, the filter has no options yet,
            // and a value with no option to match is dropped: the list then
            // showed every account's transactions
            const accountId = String(state.session.accountId);
            if (![...filterAccount.options].some(option => option.value === accountId)) {
                this.populateFilterDropdowns();
            }
            filterAccount.value = accountId;
            // Through the helper: these inputs are flatpickr-managed, and a
            // bare .value assignment leaves the picker's own state behind.
            setDateValue('filter-date-to', state.session.statementDate || '');
            const filterReconciled = document.getElementById('filter-reconciled');
            if (filterReconciled) {
                filterReconciled.value = 'no';
            }
            this.updateFilters();
        }

        document.getElementById('reconcile-panel').style.display = 'none';
        this.renderReconcileBar();
        showSuccess(t('budget', 'Reconciliation started — tick the transactions on your statement'));
    }

    /**
     * Fixed bottom bar with the live difference. Re-rendered from
     * authoritative server state after every tick flush.
     */
    renderReconcileBar() {
        const state = this.reconcileSession;
        if (!state) return;

        const existing = document.getElementById('reconcile-session-bar');
        if (existing) existing.remove();

        const bar = document.createElement('div');
        bar.id = 'reconcile-session-bar';
        bar.className = 'reconcile-session-bar';
        const diff = state.difference || 0;
        const balanced = state.isBalanced;
        // In the account's currency: a BTC statement is 0.07500000 BTC, not
        // £0.08 (#511)
        const money = (amount) => this.formatCurrency(amount, state.currency);
        const adjustmentType = diff > 0 ? 'credit' : 'debit';
        // Before anything is ticked the "difference" is the whole account
        // history, so an adjustment for it would be nonsense - the button is
        // only offered once the ticking has started (#374). With nothing
        // left to tick, though, it is the only way to a zero difference:
        // otherwise Finish stayed disabled for good (#473).
        const untickedCount = state.untickedCount || 0;
        const offerAdjustment = !balanced && ((state.tickedCount || 0) > 0 || untickedCount === 0);

        bar.innerHTML = `
            <div class="reconcile-bar-stats">
                <div class="stat">
                    <label>${t('budget', 'Statement balance')}</label>
                    <span>${money(state.session.statementBalance)}</span>
                </div>
                <div class="stat">
                    <label>${t('budget', 'Starting balance')}</label>
                    <span title="${t('budget', 'Where the account stood before this statement: the balance at your last reconciliation, or — the first time — the account\u2019s opening balance plus anything already marked reconciled. Check it against your statement\u2019s opening balance.')}">${money(state.session.startingBalance)}</span>
                </div>
                <div class="stat">
                    <label>${t('budget', 'Ticked ({count})', { count: state.tickedCount || 0 })}</label>
                    <span>${money(state.tickedSum || 0)}</span>
                </div>
                <div class="stat ${balanced ? 'balanced' : 'unbalanced'}">
                    <label>${t('budget', 'Difference')}</label>
                    <span class="reconcile-difference">${money(diff)}</span>
                </div>
            </div>
            <div class="reconcile-bar-actions">
                <button id="finish-reconcile-btn" class="primary" ${!balanced ? 'disabled' : ''}>${t('budget', 'Finish')}</button>
                ${untickedCount > 0 ? `<button id="tick-all-reconcile-btn" class="secondary">${n('budget', 'Tick %n transaction up to {date}', 'Tick all %n transactions up to {date}', untickedCount, { date: this.formatDate(state.session.statementDate) })}</button>` : ''}
                ${offerAdjustment ? `<button id="adjust-reconcile-btn" class="secondary">${t('budget', 'Create {amount} adjustment', { amount: money(Math.abs(diff)) })}</button>` : ''}
                <button id="leave-reconcile-btn" class="secondary" title="${t('budget', 'Keep the session and come back later')}">${t('budget', 'Leave')}</button>
                <button id="cancel-reconcile-session-btn" class="secondary">${t('budget', 'Cancel session')}</button>
            </div>
        `;
        document.body.appendChild(bar);
        this.reserveReconcileBarRoom();
        if (!this._reconBarResize) {
            this._reconBarResize = () => this.reserveReconcileBarRoom();
            window.addEventListener('resize', this._reconBarResize);
        }

        document.getElementById('finish-reconcile-btn').addEventListener('click', () => this.finishReconciliation());
        document.getElementById('adjust-reconcile-btn')?.addEventListener('click', () =>
            this.createReconciliationAdjustment(adjustmentType, Math.abs(diff)));
        document.getElementById('tick-all-reconcile-btn')?.addEventListener('click', () => this.tickAllUpToStatementDate());
        document.getElementById('leave-reconcile-btn').addEventListener('click', () => this.leaveReconcileSession());
        document.getElementById('cancel-reconcile-session-btn').addEventListener('click', () => this.cancelReconcileSession());
    }

    /**
     * The bar is fixed over the foot of the window and wraps onto a second
     * line in a narrower one, so keep that much room under the list
     * (#app-content-wrapper's padding in style.css): without it the last
     * rows stayed under the bar and could not be ticked (#516).
     */
    reserveReconcileBarRoom() {
        const bar = document.getElementById('reconcile-session-bar');
        if (bar) document.body.style.setProperty('--reconcile-bar-height', `${bar.offsetHeight}px`);
    }

    /**
     * Tick every transaction up to the statement date in one go.
     *
     * A first reconciliation anchors on the account's opening balance, which
     * makes "everything so far" the honest starting point - and doing it by
     * hand was 35 pages of clicking on the ledger that prompted this (#374).
     * Ticking is reversible: nothing is written to the transactions until
     * Finish, so this is a starting point to correct from.
     */
    async tickAllUpToStatementDate() {
        if (!this.reconcileSession) return;
        const accountId = this.reconcileSession.session.accountId;

        try {
            const state = await apiFetch(`/apps/budget/api/accounts/${accountId}/reconciliation/tick-all`, {
                method: 'POST',
                errorMessage: t('budget', 'Failed to tick transactions'),
            });
            this.reconcileSession = state;
            this.selectedTransactions = new Set(state.tickedIds || []);
            this._reconTickQueue.clear();
            this._reconUntickQueue.clear();
            this.renderReconcileBar();
            await this.app.loadTransactions();
        } catch (error) {
            console.error('Tick all failed:', error);
            showError(t('budget', 'Failed to tick transactions: {message}', { message: this.reconcileErrorMessage(error) }));
        }
    }

    /**
     * Optimistic local difference update + debounced batch flush to the
     * server; the response overwrites the local numbers (no float drift).
     */
    queueReconcileTick(transactionId, ticked) {
        if (!this.reconcileSession) return;

        if (ticked) {
            this._reconUntickQueue.delete(transactionId);
            this._reconTickQueue.add(transactionId);
        } else {
            this._reconTickQueue.delete(transactionId);
            this._reconUntickQueue.add(transactionId);
        }

        // Optimistic update for instant feedback
        const tx = this.app.transactions?.find(t => t.id === transactionId);
        if (tx) {
            const signed = (tx.type === 'credit' ? 1 : -1) * parseFloat(tx.amount) * (ticked ? 1 : -1);
            this.reconcileSession.tickedSum = (this.reconcileSession.tickedSum || 0) + signed;
            this.reconcileSession.tickedCount = (this.reconcileSession.tickedCount || 0) + (ticked ? 1 : -1);
            this.reconcileSession.difference = this.reconcileSession.session.statementBalance
                - (this.reconcileSession.session.startingBalance + this.reconcileSession.tickedSum);
            this.reconcileSession.isBalanced = formatters.isReconcileBalanced(this.reconcileSession.difference, this.reconcileSession.currency);
            this.renderReconcileBar();
        }

        clearTimeout(this._reconFlushTimer);
        this._reconFlushTimer = setTimeout(() => this.flushReconcileTicks(), 400);
    }

    async flushReconcileTicks() {
        if (!this.reconcileSession) return;
        const accountId = this.reconcileSession.session.accountId;
        const ticks = Array.from(this._reconTickQueue);
        const unticks = Array.from(this._reconUntickQueue);
        this._reconTickQueue.clear();
        this._reconUntickQueue.clear();
        if (ticks.length === 0 && unticks.length === 0) return;

        try {
            let state = null;
            for (const [ids, ticked] of [[ticks, true], [unticks, false]]) {
                if (ids.length === 0) continue;
                state = await apiFetch(`/apps/budget/api/accounts/${accountId}/reconciliation/tick`, {
                    method: 'POST',
                    body: { transactionIds: ids, ticked },
                    errorMessage: t('budget', 'Failed to update reconciliation'),
                });
            }
            if (state && this.reconcileSession) {
                // Server state is authoritative
                this.reconcileSession = state;
                this.selectedTransactions = new Set(state.tickedIds || []);
                this.renderReconcileBar();
            }
        } catch (error) {
            console.error('Reconcile tick failed:', error);
            showError(t('budget', 'Failed to update reconciliation: {message}', { message: this.reconcileErrorMessage(error) }));
            await this.refreshReconcileSession();
        }
    }

    /** Re-fetch authoritative session state (error recovery / resume). */
    async refreshReconcileSession() {
        if (!this.reconcileSession) return;
        const accountId = this.reconcileSession.session.accountId;
        try {
            const state = await apiFetch(`/apps/budget/api/accounts/${accountId}/reconciliation/session`).catch(() => null);
            if (state?.session) {
                this.reconcileSession = state;
                this.selectedTransactions = new Set(state.tickedIds || []);
                this.renderReconcileBar();
                this.app.loadTransactions();
            }
        } catch (error) {
            console.error('Failed to refresh reconcile session:', error);
        }
    }

    /**
     * Check for an in-progress session on an account and offer to resume.
     */
    async checkActiveReconcileSession(accountId) {
        if (!accountId || this.reconcileMode) return;
        // Reconciling needs write access: an account shared with you
        // read-only has no session for you, and asking is a 403
        const account = (this.accounts || []).find(a => String(a.id) === String(accountId));
        if (isReadOnlyShare(account)) return;
        try {
            const state = await apiFetch(`/apps/budget/api/accounts/${accountId}/reconciliation/session`).catch(() => null);
            if (!state) return;
            if (state.session) {
                this.showReconcileResumeBanner(state);
            }
        } catch (error) {
            // Non-fatal — banner just doesn't show
        }
    }

    showReconcileResumeBanner(state) {
        const existing = document.getElementById('reconcile-resume-banner');
        if (existing) existing.remove();

        const banner = document.createElement('div');
        banner.id = 'reconcile-resume-banner';
        banner.className = 'reconcile-resume-banner';
        banner.innerHTML = `
            <span>${t('budget', 'A reconciliation is in progress for this account (statement of {date})', { date: this.formatDate(state.session.statementDate) })}</span>
            <button id="resume-reconcile-btn" class="primary">${t('budget', 'Resume')}</button>
            <button id="dismiss-resume-banner-btn" class="secondary">${t('budget', 'Dismiss')}</button>
        `;
        const tableContainer = document.querySelector('#transactions-view .table-container');
        if (tableContainer) {
            tableContainer.parentNode.insertBefore(banner, tableContainer);
        } else {
            return;
        }
        document.getElementById('resume-reconcile-btn').addEventListener('click', async () => {
            banner.remove();
            await this.enterReconcileSession(state);
        });
        document.getElementById('dismiss-resume-banner-btn').addEventListener('click', () => banner.remove());
    }

    /** The Leave button: a tick made just before it is still to be saved. */
    async leaveReconcileSession() {
        await this.flushReconcileTicks();
        this.exitReconcileMode();
    }

    /** Leave session mode without touching the session (resumable later). */
    exitReconcileMode() {
        this.reconcileMode = false;
        this.reconcileSession = null;
        this.selectedTransactions = new Set();
        clearTimeout(this._reconFlushTimer);

        document.getElementById('reconcile-session-bar')?.remove();
        window.removeEventListener('resize', this._reconBarResize);
        this._reconBarResize = null;
        document.body.style.removeProperty('--reconcile-bar-height');
        document.getElementById('reconcile-panel').style.display = 'none';
        document.getElementById('reconcile-mode-btn')?.classList.remove('active');

        // Hand the list back the way it was found: entering the session
        // narrows it to the statement (#374), and leaving those filters
        // applied afterwards looks like transactions have gone missing.
        const filterDateTo = document.getElementById('filter-date-to');
        const filterReconciled = document.getElementById('filter-reconciled');
        if (filterDateTo || filterReconciled) {
            setDateValue('filter-date-to', '');
            if (filterReconciled) {
                filterReconciled.value = '';
            }
            this.updateFilters();
            return;
        }

        this.app.loadTransactions();
    }

    async cancelReconcileSession() {
        if (!this.reconcileSession) return;
        if (!await confirmDialog(t('budget', 'Cancel this reconciliation? Ticked transactions will be released (nothing is marked reconciled).'))) {
            return;
        }
        const accountId = this.reconcileSession.session.accountId;
        try {
            await this.flushReconcileTicks();
            await apiFetch(`/apps/budget/api/accounts/${accountId}/reconciliation/session`, {
                method: 'DELETE',
                errorMessage: t('budget', 'Failed to cancel'),
            });
            this.exitReconcileMode();
            showSuccess(t('budget', 'Reconciliation cancelled'));
        } catch (error) {
            showError(t('budget', 'Failed to cancel reconciliation: {message}', { message: this.reconcileErrorMessage(error) }));
        }
    }

    cancelReconciliation() {
        // Backwards-compatible alias used by older code paths
        this.exitReconcileMode();
    }

    async finishReconciliation() {
        if (!this.reconcileSession) return;
        const accountId = this.reconcileSession.session.accountId;

        try {
            await this.flushReconcileTicks();
            const result = await apiFetch(`/apps/budget/api/accounts/${accountId}/reconciliation/complete`, {
                method: 'POST',
                errorMessage: t('budget', 'Failed to complete reconciliation'),
            });
            this.exitReconcileMode();
            this.app.loadAccounts();
            this.app.loadTransactions();
            showSuccess(t('budget', 'Reconciliation completed — {count} transactions marked as reconciled', { count: result.reconciledCount }));
            if (result.untickedBeforeStatementDate > 0) {
                showWarning(n('budget',
                    '%n older uncleared transaction was not ticked and remains unreconciled',
                    '%n older uncleared transactions were not ticked and remain unreconciled',
                    result.untickedBeforeStatementDate));
            }
        } catch (error) {
            showError(t('budget', 'Failed to complete reconciliation: {error}', { error: this.reconcileErrorMessage(error) }));
        }
    }

    async createReconciliationAdjustment(type, amount) {
        if (!this.reconcileSession) return;
        const accountId = this.reconcileSession.session.accountId;
        // The user's local date: toISOString()'s UTC one is tomorrow every
        // evening west of UTC, which stored the adjustment scheduled
        const today = formatters.getTodayDateString();

        try {
            const created = await apiFetch('/apps/budget/api/transactions', {
                method: 'POST',
                body: {
                    date: today,
                    accountId: accountId,
                    type: type,
                    amount: amount,
                    description: t('budget', 'Reconciliation Adjustment'),
                    notes: t('budget', 'Adjustment to match statement balance of {amount}', { amount: this.formatCurrency(this.reconcileSession.session.statementBalance, this.reconcileSession.currency) })
                },
                errorMessage: t('budget', 'Failed to create adjustment'),
            });

            // Tick the adjustment straight into the session — zeroes the difference
            const ticked = await apiFetch(`/apps/budget/api/accounts/${accountId}/reconciliation/tick`, {
                method: 'POST',
                body: { transactionIds: [created.id], ticked: true }
            }).catch(() => null);
            if (ticked) {
                this.reconcileSession = ticked;
                this.selectedTransactions = new Set(this.reconcileSession.tickedIds || []);
            }

            showSuccess(t('budget', 'Adjustment transaction created'));
            await this.app.loadTransactions();
            this.renderReconcileBar();
        } catch (error) {
            console.error('Failed to create adjustment:', error);
            showError(t('budget', 'Failed to create adjustment: {message}', { message: this.reconcileErrorMessage(error) }));
        }
    }

    // Rendering
    renderTransactionsList(transactions) {
        return transactions.map(tx => `
            <div class="transaction-item">
                <span class="transaction-date">${this.formatDate(tx.date)}</span>
                <span class="transaction-description">${dom.escapeHtml(tx.description)}</span>
                <span class="amount ${tx.type}">${this.formatCurrency(tx.amount, tx.accountCurrency)}</span>
            </div>
        `).join('');
    }

    populateTransactionModalDropdowns() {
        // Populate account dropdown
        const accountSelect = document.getElementById('transaction-account');
        if (accountSelect && this.accounts) {
            // Save current value
            const currentValue = accountSelect.value;

            // Clear and rebuild options. Closed accounts take no new activity,
            // but the one a transaction being edited sits in must stay (#372).
            accountSelect.innerHTML = `<option value="">${t('budget', 'Choose an account')}</option>`;
            pickableAccounts(this.accounts, currentValue).forEach(account => {
                const option = document.createElement('option');
                option.value = account.id;
                option.textContent = accountOptionLabel(account);
                accountSelect.appendChild(option);
            });

            // Restore previous value if it exists
            if (currentValue) {
                accountSelect.value = currentValue;
            }
        }

        // Populate "To Account" dropdown for transfers
        const toAccountSelect = document.getElementById('transfer-to-account');
        if (toAccountSelect && this.accounts) {
            // Save current value
            const currentValue = toAccountSelect.value;

            // Clear and rebuild options
            toAccountSelect.innerHTML = `<option value="">${t('budget', 'Select account...')}</option>`;
            pickableAccounts(this.accounts, currentValue).forEach(account => {
                const option = document.createElement('option');
                option.value = account.id;
                option.textContent = accountOptionLabel(account);
                toAccountSelect.appendChild(option);
            });

            // Restore previous value if it exists
            if (currentValue) {
                toAccountSelect.value = currentValue;
            }
        }

        // Populate category dropdown
        const categorySelect = document.getElementById('transaction-category');
        if (categorySelect && this.categories) {
            // Save current value
            const currentValue = categorySelect.value;

            // Clear and rebuild options
            categorySelect.innerHTML = `<option value="">${t('budget', 'No category')}</option>`;
            dom.populateCategorySelect(categorySelect, this.categoryTree || this.categories);

            // Restore previous value if it exists
            if (currentValue) {
                categorySelect.value = currentValue;
            }
        }
    }

    showTransactionModal(transaction = null, preSelectedAccountId = null) {
        const modal = document.getElementById('transaction-modal');
        if (modal) {
            // The saved transaction being edited, wherever it was opened from
            // (an account's register, a link): the list's page may not hold it.
            this._formTransaction = transaction?.id ? transaction : null;
            // The one a new transaction is copied from: what the form has no
            // box for is taken from it on save
            this._duplicateOf = transaction && !transaction.id ? transaction : null;

            const titleEl = document.getElementById('transaction-modal-title');
            if (titleEl) {
                titleEl.textContent = transaction?.id
                    ? t('budget', 'Edit transaction')
                    : t('budget', 'New transaction');
            }

            // Populate account and category dropdowns first
            this.populateTransactionModalDropdowns();

            // Hide Transfer option when editing (transfers are created, not converted to/from)
            const typeEl = document.getElementById('transaction-type');
            if (typeEl) {
                const existingTransferOpt = typeEl.querySelector('option[value="transfer"]');
                if (transaction && existingTransferOpt) {
                    existingTransferOpt.remove();
                } else if (!transaction && !existingTransferOpt) {
                    typeEl.appendChild(new Option(t('budget', 'Transfer'), 'transfer'));
                }
            }

            if (transaction) {
                // Populate form with transaction data (editing or duplicating mode)
                document.getElementById('transaction-id').value = transaction.id || '';
                setDateValue('transaction-date', transaction.date);
                // Editing history in a closed account keeps that account selected (#372)
                selectAccountValue(document.getElementById('transaction-account'), this.accounts, transaction.accountId);
                document.getElementById('transaction-type').value = transaction.type;
                document.getElementById('transaction-amount').value = transaction.amount;
                document.getElementById('transaction-description').value = transaction.description;
                document.getElementById('transaction-vendor').value = transaction.vendor || '';
                document.getElementById('transaction-category').value = transaction.categoryId || '';
                document.getElementById('transaction-notes').value = transaction.notes || '';
                const excludeForecastEl = document.getElementById('transaction-excluded-from-forecast');
                if (excludeForecastEl) excludeForecastEl.checked = !!transaction.excludedFromForecast;

                // Receipt attachments (only on saved transactions)
                this.setupAttachmentsSection(transaction.id, (this.accounts || []).find(a => a.id === transaction.accountId) || null);

                // Scanning can still fill gaps on an existing transaction —
                // it only writes into fields that are empty.
                this.setupReceiptScan(false);

                // Load tag selectors for this transaction; a copy has the
                // original's tags ticked, to be saved with it
                const tagsShown = this._renderFormTags({ categoryId: transaction.categoryId });
                if (this._duplicateOf?.tagIds?.length) {
                    Promise.resolve(tagsShown).then(() => {
                        if (this._duplicateOf !== transaction) return;
                        document.querySelectorAll('#transaction-tags-container input[type="checkbox"]').forEach(box => {
                            box.checked = transaction.tagIds.includes(parseInt(box.value, 10));
                        });
                    });
                }
            } else {
                // Clear form (new transaction mode)
                document.getElementById('transaction-form').reset();
                document.getElementById('transaction-id').value = '';
                setDateValue('transaction-date', formatters.getTodayDateString());
                // Most entries are spending; start there rather than on an
                // empty "choose a type" the user must always fill in.
                document.getElementById('transaction-type').value = 'debit';

                // Receipts can be chosen before saving: they are held and
                // attached as soon as the transaction has an id.
                this._pendingAttachments = [];
                this.setupAttachmentsSection(null);

                // Scanning IS available before saving: it fills the form, and
                // the photo is attached after the transaction is created.
                this.setupReceiptScan(true);

                // Reset cross-currency transfer fields
                const destWrapper = document.getElementById('transfer-dest-amount-wrapper');
                if (destWrapper) destWrapper.style.display = 'none';
                const destInput = document.getElementById('transfer-dest-amount');
                if (destInput) { destInput.value = ''; destInput.dataset.userEdited = ''; }
                const amtLabel = document.getElementById('transaction-amount-label');
                if (amtLabel) amtLabel.textContent = t('budget', 'Amount');

                // Pre-select an account: the one asked for, else the one the
                // list is filtered to, else the last one used, else the only
                // open one.
                const accountSelect = document.getElementById('transaction-account');
                const defaultAccountId = preSelectedAccountId || this._defaultTransactionAccountId();
                if (defaultAccountId && accountSelect.querySelector(`option[value="${defaultAccountId}"]`)) {
                    accountSelect.value = String(defaultAccountId);
                }

                // Clear tag selectors
                this._renderFormTags({ categoryId: null });
            }

            // Set up category change listener to update tag selectors
            const categorySelect = document.getElementById('transaction-category');
            if (categorySelect) {
                categorySelect.onchange = () => this._renderFormTags({ keepTicked: true });
            }

            // Set up transaction type change listener to show/hide transfer fields
            const typeSelect = document.getElementById('transaction-type');
            const toAccountWrapper = document.getElementById('transfer-to-account-wrapper');
            const destAmountWrapper = document.getElementById('transfer-dest-amount-wrapper');
            if (typeSelect && toAccountWrapper) {
                const handleTypeChange = () => {
                    const isTransfer = typeSelect.value === 'transfer';
                    toAccountWrapper.style.display = isTransfer ? 'block' : 'none';
                    if (!isTransfer && destAmountWrapper) {
                        destAmountWrapper.style.display = 'none';
                    }
                    if (isTransfer) this._checkCrossCurrencyTransfer();
                };

                // A new type lists that type's categories (#497); not on the
                // first call, as the saved row's own category is restored below
                typeSelect.onchange = () => {
                    handleTypeChange();
                    this._refreshFormCategoryOptions();
                    this._renderFormTags({ keepTicked: true });
                };
                handleTypeChange();
            }

            // Source/destination account and amount listeners (bound once).
            this._bindTransferAmountFields();

            // Match the amount inputs' step to the account currency's precision so
            // crypto accounts accept up to 8 decimals instead of just 2 (#331).
            this._updateAmountStep();

            // Only the categories the chosen account can take, now and
            // whenever the account changes; a saved row keeps its own
            this._refreshFormCategoryOptions(transaction?.id ? (transaction.categoryId ?? '') : undefined);
            const accountPicker = document.getElementById('transaction-account');
            if (accountPicker && !this._categoryScopeBound) {
                this._categoryScopeBound = true;
                accountPicker.addEventListener('change', () => {
                    this._refreshFormCategoryOptions();
                    this._renderFormTags({ keepTicked: true });
                });
                document.getElementById('transfer-to-account')
                    ?.addEventListener('change', () => this._renderFormTags({ keepTicked: true }));
            }

            // Set up inline split toggle
            this.setupInlineSplitToggle();

            // Description is needed only while no vendor names the transaction
            this._bindDescriptionRule();

            // "More options" starts open when this transaction already uses
            // something in it; receipt scanning opens it too (setupReceiptScan).
            const extras = document.getElementById('transaction-extras');
            if (extras) {
                extras.open = !!(transaction && (transaction.notes || transaction.excludedFromForecast
                    || this.app.attachmentCounts?.[transaction.id]));
            }

            this._setupTypeToggle();
            this._syncTypeToggle();

            modal.style.display = 'flex';
            this._keepKeyboardDownWhenViewing(transaction);
        }
    }

    /**
     * Keep the form's Description required only while its Vendor is empty
     * (#399). Mark Paid and Mark Received book their rows with the bill's
     * or income's name as the vendor and no description, and the edit form
     * wouldn't save one of them, not even a new date, until a description
     * was made up for it. The server takes either (TransactionController).
     * Bound to the vendor field once; 'change' too, which a receipt scan
     * fires when it fills the field in.
     */
    _bindDescriptionRule() {
        const vendor = document.getElementById('transaction-vendor');
        if (vendor && !vendor.dataset.descriptionRule) {
            vendor.dataset.descriptionRule = '1';
            vendor.addEventListener('input', () => this._syncDescriptionRequired());
            vendor.addEventListener('change', () => this._syncDescriptionRequired());
        }
        this._syncDescriptionRequired();
    }

    /** Description's required flag and its asterisk, from the vendor as it stands */
    _syncDescriptionRequired() {
        const description = document.getElementById('transaction-description');
        if (!description) return;
        const required = (document.getElementById('transaction-vendor')?.value ?? '').trim() === '';
        description.required = required;
        const marker = document.querySelector('label[for="transaction-description"] .required');
        if (marker) marker.hidden = !required;
    }

    /** The decimal places of the form's account: 8 for bitcoin, 0 for yen. */
    _formDecimals() {
        return formatters.currencyDecimals(this._formAccount()?.currency, this.settings || {});
    }

    /** The account picked in the transaction form, if any. */
    _formAccount() {
        const id = document.getElementById('transaction-account')?.value;
        return id ? (this.accounts || []).find(a => String(a.id) === String(id)) || null : null;
    }

    /**
     * Offer the tags the form's transaction can take. Your own can't go on a
     * row in an account someone shared with you. A saved row's boxes save at
     * once, so the account it is stored in counts, not the one picked; a new
     * transfer tags both its sides, so either account counts.
     *
     * @param {object} [options]
     * @param {number|string|null} [options.categoryId] - The one picked, if omitted
     * @param {boolean} [options.keepTicked] - See renderTransactionTagSelectors()
     */
    _renderFormTags({ categoryId = document.getElementById('transaction-category')?.value, keepTicked = false } = {}) {
        const id = document.getElementById('transaction-id')?.value || null;
        const accountIds = id
            ? [this._formTransaction?.accountId]
            : [document.getElementById('transaction-account')?.value];
        if (!id && document.getElementById('transaction-type')?.value === 'transfer') {
            accountIds.push(document.getElementById('transfer-to-account')?.value);
        }
        const shared = (this.accounts || []).some(a => a._shared && accountIds.some(accountId => String(accountId) === String(a.id)));
        return this.app.renderTransactionTagSelectors(categoryId || null, id, { shared, keepTicked });
    }

    /**
     * Rebuild the form's category choices, and its split rows', for the
     * account and type picked. An expense lists only expense categories and
     * income only income ones (#497); a transfer lists them all, as before.
     * A category of the other type is cleared when the type changes, but a
     * saved row being opened keeps its own, whatever its type, so opening
     * and saving it never drops it. A row in an account someone shared with you is filed
     * in their ledger, which only takes their categories: your own were
     * offered and then refused on save ("Category not found"). The category
     * the transaction already has is always kept, even one its owner didn't
     * share with you: the server lets a row keep its category, and an empty
     * select would have cleared it on save. Such a category is named, as
     * the row came with its name, but not offered as a choice.
     *
     * @param {number|string|null} [recordCategoryId] The category of the
     *   saved transaction being opened; omitted when the account changes
     */
    _refreshFormCategoryOptions(recordCategoryId = undefined) {
        const select = document.getElementById('transaction-category');
        if (!select || !this.categories) return;
        const account = this._formAccount();
        const keepUnlisted = recordCategoryId !== undefined
            || select.selectedOptions?.[0]?.dataset.unavailable === '1';
        const current = recordCategoryId !== undefined ? String(recordCategoryId ?? '') : select.value;
        const scoped = usableCategories(this.categories, [account], [current]);
        const type = document.getElementById('transaction-type')?.value;
        // The saved row's own category stays listed while it keeps its type
        const record = this._formTransaction;
        const keepId = record && record.type === type ? record.categoryId : undefined;
        select.innerHTML = `<option value="">${t('budget', 'No category')}</option>`;
        dom.populateCategorySelect(select, scoped ? categoryTreeOf(scoped) : (this.categoryTree || this.categories), {
            typeFilter: categoryTypeFor(type) || undefined,
            keepId,
        });
        if (keepUnlisted) {
            // Only the saved row's own category can be kept unlisted
            const name = record && String(record.categoryId ?? '') === current ? record.categoryName : null;
            selectPossiblyUnavailable(select, current, name ? unavailableCategoryLabel(name) : null);
        } else {
            select.value = current;
            // Not offered for this type: cleared rather than left blank-but-set
            if (select.value !== current) select.value = '';
        }

        document.querySelectorAll('#inline-splits-container .inline-split-category').forEach(splitSelect => {
            const value = splitSelect.value;
            const name = splitSelect.selectedOptions?.[0]?.dataset.categoryName || null;
            splitSelect.innerHTML = `<option value="">${t('budget', 'Uncategorized')}</option>`
                + this.app.getCategoryOptions(value ? parseInt(value, 10) : null, type, account, name);
            splitSelect.value = value;
        });
        this._refreshSplitTags();
    }

    /**
     * On a phone an existing transaction is often opened just to look at it
     * (a tap on its card, or the Android app's link), and the dialog putting
     * the cursor in Amount popped the keyboard up over half the form. Focus
     * goes to the title instead, which the dialog handler takes as focus
     * already placed. Adding a transaction still starts in Amount.
     *
     * @param {object|null} transaction - The transaction being opened
     */
    _keepKeyboardDownWhenViewing(transaction) {
        if (!transaction?.id || !window.matchMedia?.(PHONE_CARD_QUERY).matches) return;
        const title = document.getElementById('transaction-modal-title');
        if (!title) return;
        title.setAttribute('tabindex', '-1');
        title.focus({ preventScroll: true });
    }

    /**
     * Account for a new transaction when none was asked for: the account the
     * list is filtered to, then the last one a transaction was saved to, then
     * the only open account. Null when none of those applies.
     */
    _defaultTransactionAccountId() {
        const open = openAccounts(this.accounts);
        const isOpen = (id) => open.some(a => String(a.id) === String(id));

        const filtered = document.getElementById('filter-account')?.value;
        if (filtered && isOpen(filtered)) return filtered;

        let last = null;
        try {
            last = window.localStorage.getItem('budget.lastTransactionAccountId');
        } catch (e) {
            // Storage blocked (private mode, policy): no remembered account.
        }
        if (last && isOpen(last)) return last;

        return open.length === 1 ? open[0].id : null;
    }

    /** Wire the Expense / Income / Transfer buttons to the hidden type select. */
    _setupTypeToggle() {
        if (this._typeToggleBound) return;
        const toggle = document.getElementById('transaction-type-toggle');
        const select = document.getElementById('transaction-type');
        if (!toggle || !select) return;
        this._typeToggleBound = true;

        const choose = (btn) => {
            if (!btn || btn.hidden || select.value === btn.dataset.value) return;
            select.value = btn.dataset.value;
            // The select's own change handler shows or hides the transfer fields.
            select.dispatchEvent(new Event('change'));
            this._syncTypeToggle();
        };

        toggle.addEventListener('click', (e) => choose(e.target.closest('button[data-value]')));

        // Arrow keys move between the options, as in any radio group.
        toggle.addEventListener('keydown', (e) => {
            if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
            e.preventDefault();
            const buttons = [...toggle.querySelectorAll('button[data-value]')].filter(b => !b.hidden);
            const i = buttons.findIndex(b => b.dataset.value === select.value);
            const step = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
            const next = buttons[(i + step + buttons.length) % buttons.length];
            choose(next);
            next?.focus();
        });
    }

    /**
     * Mirror the select onto the buttons: which one is chosen, and whether
     * Transfer is offered at all (it is removed from the select when editing).
     */
    _syncTypeToggle() {
        const toggle = document.getElementById('transaction-type-toggle');
        const select = document.getElementById('transaction-type');
        if (!toggle || !select) return;
        toggle.querySelectorAll('button[data-value]').forEach(btn => {
            const offered = !!select.querySelector(`option[value="${btn.dataset.value}"]`);
            const chosen = offered && select.value === btn.dataset.value;
            btn.hidden = !offered;
            btn.classList.toggle('active', chosen);
            btn.setAttribute('aria-checked', chosen ? 'true' : 'false');
            // Only the chosen option is in the tab order (roving tabindex).
            btn.tabIndex = chosen || (!select.value && btn.dataset.value === 'debit') ? 0 : -1;
        });
    }

    async editTransaction(id) {
        // First check TransactionsModule's list
        let transaction = this.transactions.find(tx => tx.id === id);

        // If not found, check AccountsModule's accountTransactions (for account detail view)
        if (!transaction && this.app.accountsModule?.accountTransactions) {
            transaction = this.app.accountsModule.accountTransactions.find(tx => tx.id === id);
        }

        // If still not found, fetch from API
        if (!transaction) {
            try {
                transaction = await apiFetch(`/apps/budget/api/transactions/${id}`);
            } catch (error) {
                console.error('Failed to fetch transaction for editing:', error);
                showError(t('budget', 'Failed to load transaction'));
                return;
            }
        }

        if (transaction) {
            this.showTransactionModal(transaction);
        }
    }

    async duplicateTransaction(id) {
        let transaction = this.transactions.find(tx => tx.id === id);

        if (!transaction && this.app.accountsModule?.accountTransactions) {
            transaction = this.app.accountsModule.accountTransactions.find(tx => tx.id === id);
        }

        if (!transaction) {
            try {
                transaction = await apiFetch(`/apps/budget/api/transactions/${id}`);
            } catch (error) {
                console.error('Failed to fetch transaction for duplicating:', error);
                showError(t('budget', 'Failed to load transaction'));
                return;
            }
        }

        if (transaction) {
            // Open modal with all data pre-filled but no ID, so save creates a new transaction
            const tags = await this.app.tagSetsModule.loadTransactionTags(id);
            const duplicate = { ...transaction, id: null, tagIds: (tags || []).map(tag => tag.id) };
            this.showTransactionModal(duplicate);
        }
    }

    // ===========================
    // Receipt scanning (#535)
    // ===========================

    /**
     * Show the scan box when the server can actually scan, and wire it once.
     *
     * Whether OCR works is a server-wide choice an admin makes, so the UI has
     * to ask rather than assume. The answer is cached for the session: it
     * cannot change without an admin editing settings.
     *
     * @param {boolean} isNewTransaction blank form, so prefill may fill everything
     */
    async setupReceiptScan(isNewTransaction) {
        const group = document.getElementById('transaction-scan-group');
        if (!group) return;

        this._scannedReceiptFile = null;
        this._allowNegativeRemainder = false;
        this.clearScanResult();

        if (this._ocrAvailable === undefined) {
            try {
                this._ocrAvailable = !!(await apiFetch('/apps/budget/api/receipts/ocr-status'))?.available;
            } catch (e) {
                this._ocrAvailable = false;
            }
        }

        group.style.display = this._ocrAvailable ? '' : 'none';
        if (!this._ocrAvailable) return;

        // Scanning is a way to fill the whole form, so don't fold it away.
        if (isNewTransaction) {
            const extras = document.getElementById('transaction-extras');
            if (extras) extras.open = true;
        }

        this._scanIsNewTransaction = isNewTransaction;

        if (this._scanBound) return;
        this._scanBound = true;

        const drop = document.getElementById('transaction-scan-drop');
        const input = document.getElementById('transaction-scan-input');

        drop.addEventListener('click', () => input.click());
        drop.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
        });
        input.addEventListener('change', () => {
            if (input.files[0]) this.scanReceipt(input.files[0]);
            input.value = '';
        });

        ['dragenter', 'dragover'].forEach((evt) =>
            drop.addEventListener(evt, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
        ['dragleave', 'drop'].forEach((evt) =>
            drop.addEventListener(evt, (e) => { e.preventDefault(); drop.classList.remove('is-over'); }));
        drop.addEventListener('drop', (e) => {
            const file = e.dataTransfer?.files?.[0];
            if (file) this.scanReceipt(file);
        });
    }

    clearScanResult() {
        const result = document.getElementById('transaction-scan-result');
        if (result) { result.hidden = true; result.textContent = ''; }
        const drop = document.getElementById('transaction-scan-drop');
        if (drop) drop.classList.remove('has-file');
    }

    /** Toggle the box between "drop a photo" and "reading…". */
    setScanBusy(busy) {
        const drop = document.getElementById('transaction-scan-drop');
        if (!drop) return;
        drop.classList.toggle('is-busy', busy);
        drop.querySelector('.receipt-scan-idle').hidden = busy;
        drop.querySelector('.receipt-scan-busy').hidden = !busy;
    }

    async scanReceipt(file) {
        this.clearScanResult();
        this.setScanBusy(true);

        try {
            const body = new FormData();
            body.append('image', file);

            const draft = await apiFetch('/apps/budget/api/receipts/extract', {
                method: 'POST',
                body,
                errorMessage: t('budget', 'The receipt could not be read'),
            });
            const filled = this.applyReceiptDraft(draft);

            // Keep the photo so saving attaches it — the attachment endpoint
            // needs a transaction id, which a new transaction does not have yet.
            this._scannedReceiptFile = file;
            document.getElementById('transaction-scan-drop')?.classList.add('has-file');

            this.showScanResult(draft, filled);
        } catch (error) {
            showError(error.message || t('budget', 'The receipt could not be read'));
        } finally {
            this.setScanBusy(false);
        }
    }

    /**
     * Put the draft into the form.
     *
     * On a blank form everything read is filled in. When editing, only empty
     * fields are touched: the user already has values there and a scan is a
     * suggestion, not an authority.
     *
     * @returns {string[]} labels of the fields actually filled
     */
    applyReceiptDraft(draft) {
        const filled = [];
        const isNew = this._scanIsNewTransaction;
        const setIfAllowed = (el, value, label) => {
            if (!el || value === null || value === undefined || value === '') return;
            if (!isNew && el.value !== '') return;
            el.value = value;
            el.dispatchEvent(new Event('change', { bubbles: true }));
            filled.push(label);
        };

        if (draft.date) {
            const dateEl = document.getElementById('transaction-date');
            if (dateEl && (isNew || dateEl.value === '')) {
                setDateValue('transaction-date', draft.date);
                filled.push(t('budget', 'date'));
            }
        }
        if (draft.total) {
            setIfAllowed(document.getElementById('transaction-amount'), draft.total, t('budget', 'amount'));
        }
        if (draft.merchant) {
            setIfAllowed(document.getElementById('transaction-description'), draft.merchant, t('budget', 'description'));
            setIfAllowed(document.getElementById('transaction-vendor'), draft.merchant, t('budget', 'vendor'));
        }
        if (draft.suggestedCategoryId) {
            const categoryEl = document.getElementById('transaction-category');
            // Only if that category is actually in this user's list.
            if (categoryEl && [...categoryEl.options].some((o) => o.value === String(draft.suggestedCategoryId))) {
                setIfAllowed(categoryEl, String(draft.suggestedCategoryId), t('budget', 'category'));
            }
        }

        return filled;
    }

    /**
     * Can the receipt's items become splits?
     *
     * Splits must sum exactly to the transaction amount and there must be at
     * least two, so this only offers when the arithmetic actually works out.
     * Four shapes do, which between them cover most real receipts:
     *
     *   items                     === total   tax-inclusive lines
     *   items + tax               === total   tax printed separately
     *   items − discount          === total   loyalty savings, coupons
     *   items − discount + tax    === total   both
     *
     * The discount case matters more than it sounds: a supermarket receipt
     * with a Clubcard or coupon line has items that legitimately sum HIGHER
     * than what was paid, and without accounting for that every such receipt
     * was refused.
     *
     * Anything else (an unreadable item, a partial refund) is declined rather
     * than forced — a set that doesn't reconcile is rejected on save anyway.
     *
     * @returns {?{rows: Array, tax: ?number, discount: ?number}} null when not viable
     */
    receiptSplitPlan(draft) {
        const total = Number(draft.total);
        const items = (draft.lineItems || [])
            .map((item) => ({
                description: String(item.description ?? '').slice(0, 255),
                amount: Number(item.amount),
                // From the user's own rules, server-side (#444); null = no match.
                suggestedCategoryId: item.suggestedCategoryId ?? null,
            }))
            .filter((item) => Number.isFinite(item.amount) && item.amount > 0);

        if (items.length < 2 || !Number.isFinite(total) || total <= 0) return null;

        // Compare in pence: 3.40 + 0.40 in floating point is not 3.80.
        const pence = (n) => Math.round(n * 100);
        const itemsPence = items.reduce((sum, item) => sum + pence(item.amount), 0);
        const totalPence = pence(total);
        const taxPence = pence(Number(draft.tax) || 0);
        // Reported positive, as printed. Taken off the items.
        const discountPence = pence(Math.abs(Number(draft.discount) || 0));

        const discount = discountPence > 0 ? Math.abs(Number(draft.discount)) : null;
        const tax = taxPence > 0 ? Number(draft.tax) : null;

        // Try each shape, cheapest explanation first.
        if (itemsPence === totalPence) {
            return { rows: items, tax: null, discount: null };
        }
        if (taxPence > 0 && itemsPence + taxPence === totalPence) {
            return { rows: items, tax, discount: null };
        }
        if (discountPence > 0 && itemsPence - discountPence === totalPence) {
            return { rows: items, tax: null, discount };
        }
        if (discountPence > 0 && taxPence > 0 && itemsPence - discountPence + taxPence === totalPence) {
            return { rows: items, tax, discount };
        }
        return null;
    }

    /**
     * Turn the receipt's items into inline splits.
     *
     * Reuses the dialog's existing split rows rather than inventing a parallel
     * mechanism, which means the usual validation, remainder handling and save
     * path all apply unchanged. The LAST row is the read-only remainder, so
     * when tax is separate it is appended last and the remainder arithmetic
     * lands on it naturally.
     */
    applyReceiptSplits(plan) {
        const toggle = document.getElementById('transaction-split-toggle');
        const splitsSection = document.getElementById('inline-splits-section');
        const container = document.getElementById('inline-splits-container');
        const categoryGroup = document.getElementById('transaction-category-group');
        if (!toggle || !splitsSection || !container) return;

        toggle.checked = true;
        splitsSection.style.display = '';
        if (categoryGroup) categoryGroup.style.display = 'none';

        // A savings line is a negative part, so the remainder row must be
        // allowed below zero for this set.
        this._allowNegativeRemainder = plan.discount !== null;

        container.innerHTML = '';
        const rows = [...plan.rows];
        if (plan.discount !== null) {
            // Money off, as its own NEGATIVE line — the receipt says
            // "Savings 3.50", so the split says -3.50. Spreading it across the
            // items would give tidier category totals but amounts that match
            // nothing printed, which makes checking a receipt impossible.
            rows.push({ description: t('budget', 'Savings / discount'), amount: -plan.discount });
        }
        if (plan.tax !== null) {
            // Its own line, at the amount the receipt printed. Left
            // uncategorised: where tax belongs is the user's call.
            rows.push({ description: t('budget', 'VAT / tax'), amount: plan.tax });
        }

        // Create the rows before filling any amounts. Adding a row recomputes
        // the remainder, which rewrites whichever row is currently last — so
        // passing amounts in row-by-row makes each new row clobber the one
        // before it, and only the first survives.
        rows.forEach((row, index) => {
            this.addInlineSplitRow(index === 0, {
                amount: '',
                categoryId: null,
                description: row.description,
            });
        });

        // Now the amounts, skipping the final row: that one is the read-only
        // remainder and derives itself from the transaction total. When tax is
        // separate it is the last row, so the remainder lands on the tax; when
        // the items already sum to the total it is the last item, and the
        // remainder equals that item's own amount either way.
        const rowEls = [...container.querySelectorAll('.split-row')];
        rowEls.forEach((el, index) => {
            if (index >= rowEls.length - 1) return;
            const input = el.querySelector('.inline-split-amount');
            if (!input) return;
            input.value = rows[index].amount.toFixed(2);
            // A savings line is negative, and the row template carries
            // min="0.01" — which silently blocks the form from submitting at
            // all. A read-only remainder row is exempt from validation, but a
            // discount row is not the last row whenever tax follows it, so the
            // constraint has to be lifted here rather than left to row order.
            if (rows[index].amount < 0) {
                input.removeAttribute('min');
            }
        });

        // Each item's suggested category (#444), and a way to keep a
        // correction. Only the receipt's own items: the savings and tax
        // lines are ours, not the till's, so there's nothing to remember.
        let suggested = 0;
        rowEls.forEach((el, index) => {
            if (index >= plan.rows.length) return;
            const select = el.querySelector('.inline-split-category');
            if (!select) return;
            if (this.preselectSuggestedCategory(select, plan.rows[index].suggestedCategoryId)) {
                suggested++;
            }
            this.offerRememberItemCategory(el, select, plan.rows[index]);
        });
        this._refreshSplitTags();

        this.refreshInlineSplitRows();
        this.recomputeRemainderRow();
        showSuccess(suggested
            ? t('budget', 'Split into {count} lines from the receipt. Your rules set a category on {suggested} of them; check them and set the rest.', { count: rows.length, suggested })
            : t('budget', 'Split into {count} lines from the receipt. Set a category on each.', { count: rows.length }),
        );
    }

    /**
     * Select a rule's suggested category, but only if it is a live option in
     * this row's list. A suggestion for a category this account can't use
     * (or one gone since the scan) leaves the row uncategorised rather than
     * adding an "unavailable" placeholder the save would carry.
     *
     * @returns {boolean} whether it was selected
     */
    preselectSuggestedCategory(select, categoryId) {
        if (categoryId === null || categoryId === undefined) return false;
        const option = [...select.options].find((o) => o.value === String(categoryId) && !o.disabled);
        if (!option) return false;
        select.value = option.value;
        return true;
    }

    /**
     * "Remember" beside a receipt item's category once the user picks one the
     * rules didn't suggest (#444). It saves a rule matching this item's text,
     * so the next receipt with it comes back categorised. The rule is an
     * ordinary one, listed on the Rules page, but never runs on imports —
     * see receiptItemRules.js.
     */
    offerRememberItemCategory(rowEl, select, item) {
        const field = rowEl.querySelector('.split-category-field');
        if (!field || !item.description) return;

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'receipt-remember-btn';
        button.textContent = t('budget', 'Remember');
        button.title = t('budget', 'Use this category for "{item}" on future receipts', { item: item.description });
        button.hidden = true;
        field.appendChild(button);

        let remembered = item.suggestedCategoryId !== null ? String(item.suggestedCategoryId) : '';
        select.addEventListener('change', () => {
            button.hidden = select.value === '' || select.value === remembered;
            button.disabled = false;
            button.textContent = t('budget', 'Remember');
        });

        button.addEventListener('click', async () => {
            const categoryId = select.value;
            if (categoryId === '') return;
            button.disabled = true;
            try {
                const rules = await apiFetch('/apps/budget/api/import-rules');
                const existing = findRememberedRule(rules, item.description);
                const body = rememberedRulePayload(item.description, categoryId, t('budget', 'Receipt items'));
                await apiFetch(existing ? `/apps/budget/api/import-rules/${existing.id}` : '/apps/budget/api/import-rules', {
                    method: existing ? 'PUT' : 'POST',
                    body,
                    errorMessage: t('budget', 'Could not save the rule'),
                });
                remembered = categoryId;
                button.textContent = t('budget', 'Remembered');
            } catch (error) {
                button.disabled = false;
                showError(error?.message || t('budget', 'Could not save the rule'));
            }
        });
    }

    /** Say what was filled, and pass on anything the reader was unsure about. */
    showScanResult(draft, filled) {
        const result = document.getElementById('transaction-scan-result');
        if (!result) return;

        const lines = [];
        lines.push(filled.length
            ? t('budget', 'Filled in: {fields}. Check them before saving.', { fields: filled.join(', ') })
            : t('budget', 'Nothing was filled in — the fields already had values. Clear one and scan again to use the receipt.'));

        const items = draft.lineItems?.length || 0;
        if (items) {
            lines.push(t('budget', 'Read {count} items from the receipt.', { count: items }));
        }
        if (draft.warnings?.includes('line-items-sum-mismatch')) {
            lines.push(t('budget', 'The items do not add up to the total — worth a look.'));
        }
        if (draft.currency && draft.currency !== '') {
            lines.push(t('budget', 'Receipt currency: {currency}.', { currency: draft.currency }));
        }
        lines.push(t('budget', 'The photo will be attached when you save.'));

        // textContent, not innerHTML: every string above contains model output
        // (merchant names, currency codes) and a receipt is attacker-supplied
        // as far as this app is concerned.
        result.textContent = lines.join(' ');

        // Offer splits only when the items actually reconcile to the total —
        // opt-in, because most receipts want one category, not eight.
        const plan = this.receiptSplitPlan(draft);

        // When there are items but they don't add up, say so. Silently
        // showing no button leaves the user unable to tell "this receipt
        // can't be split" from "the feature is broken" — which is exactly
        // how it reads the first time it happens.
        if (!plan && items >= 2) {
            result.textContent += ' ' + t(
                'budget',
                'These items cannot be split individually: they do not add up to the total, so the parts would not balance.',
            );
        }

        if (plan) {
            const count = plan.rows.length + (plan.tax !== null ? 1 : 0) + (plan.discount !== null ? 1 : 0);
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'secondary receipt-scan-split-btn';
            button.textContent = t('budget', 'Split into {count} lines', { count });
            const extras = [];
            if (plan.discount !== null) extras.push(t('budget', 'the savings as a negative line'));
            if (plan.tax !== null) extras.push(t('budget', 'the tax as its own line'));
            button.title = extras.length
                ? t('budget', 'One line per item, plus {extras}', { extras: extras.join(t('budget', ' and ')) })
                : t('budget', 'One line per item on the receipt');
            button.addEventListener('click', () => {
                this.applyReceiptSplits(plan);
                button.disabled = true;
            });
            result.appendChild(document.createElement('br'));
            result.appendChild(button);
        }

        result.hidden = false;
    }

    // ===========================
    // Receipt attachments
    // ===========================

    /**
     * Show the receipts section and wire its buttons (once).
     *
     * @param {?number} transactionId null while adding — the transaction does
     *   not exist yet, so chosen receipts are held and attached after save.
     */
    /**
     * @param {number|null} transactionId The saved transaction, or null when adding
     * @param {object|null} [account] Its account. Receipts belong to the
     *   account's owner, so on a row in an account shared with you the
     *   section stays hidden instead of asking for them (a 404 every time).
     */
    setupAttachmentsSection(transactionId, account = null) {
        const group = document.getElementById('transaction-attachments-group');
        if (!group) return;
        if (transactionId && sharedAccountOwner(account)) {
            group.style.display = 'none';
            this._attachmentTxId = null;
            return;
        }
        group.style.display = '';
        this._attachmentTxId = transactionId;

        if (!this._attachmentsBound) {
            this._attachmentsBound = true;
            const fileInput = document.getElementById('attachment-file-input');
            document.getElementById('attachment-upload-btn')?.addEventListener('click', () => fileInput?.click());
            fileInput?.addEventListener('change', async () => {
                if (!this._attachmentTxId) {
                    // Adding: hold them until the transaction has an id.
                    for (const file of fileInput.files) {
                        this._pendingAttachments.push({ kind: 'file', file, name: file.name });
                    }
                    fileInput.value = '';
                    this.renderPendingAttachments();
                    return;
                }
                for (const file of fileInput.files) {
                    await this.uploadAttachment(this._attachmentTxId, file);
                }
                fileInput.value = '';
                await this.loadAttachments(this._attachmentTxId);
            });
            document.getElementById('attachment-pick-btn')?.addEventListener('click', () => {
                OC.dialogs.filepicker(
                    t('budget', 'Select receipt'),
                    async (path) => {
                        if (!this._attachmentTxId) {
                            this._pendingAttachments.push({
                                kind: 'path', path, name: path.split('/').pop() || path,
                            });
                            this.renderPendingAttachments();
                            return;
                        }
                        await this.attachExistingFile(this._attachmentTxId, path);
                        await this.loadAttachments(this._attachmentTxId);
                    },
                    false,
                    ['image/*', 'application/pdf'],
                    true
                );
            });
        }

        if (transactionId) {
            this.loadAttachments(transactionId);
        } else {
            this.renderPendingAttachments();
        }
    }

    /**
     * The receipts chosen before the transaction exists.
     *
     * They cannot be uploaded yet — the attach endpoints key off a
     * transaction id — so they are listed here and flushed by
     * flushPendingAttachments() once the save returns one.
     */
    renderPendingAttachments() {
        const list = document.getElementById('transaction-attachments-list');
        if (!list) return;

        if (!this._pendingAttachments.length) {
            list.innerHTML = `<span class="form-text">${t('budget', 'No receipts yet — they are attached when you save.')}</span>`;
            return;
        }

        list.innerHTML = this._pendingAttachments.map((p, i) => `
            <div class="attachment-item attachment-pending" data-pending-index="${i}">
                <span class="attachment-thumb">${p.kind === 'path' ? '🗂️' : '📄'}</span>
                <span>${dom.escapeHtml(p.name)}</span>
                <span class="attachment-pending-tag">${t('budget', 'on save')}</span>
                <button type="button" class="attachment-remove" title="${t('budget', 'Remove attachment')}" aria-label="${t('budget', 'Remove attachment')}" data-pending-index="${i}">✕</button>
            </div>`).join('');

        list.querySelectorAll('.attachment-remove').forEach((btn) => {
            btn.addEventListener('click', () => {
                this._pendingAttachments.splice(parseInt(btn.dataset.pendingIndex), 1);
                this.renderPendingAttachments();
            });
        });
    }

    /**
     * Attach everything that was chosen before the transaction existed.
     *
     * Never throws: the transaction is already saved by this point, and
     * failing the save over a receipt would be the wrong trade — the user
     * would re-submit and duplicate it.
     *
     * @returns {number} how many failed
     */
    async flushPendingAttachments(transactionId) {
        let failed = 0;

        for (const pending of this._pendingAttachments) {
            try {
                const ok = pending.kind === 'path'
                    ? await this.attachExistingFile(transactionId, pending.path)
                    : await this.uploadAttachment(transactionId, pending.file);
                if (!ok) failed++;
            } catch (e) {
                failed++;
            }
        }

        this._pendingAttachments = [];
        return failed;
    }

    async loadAttachments(transactionId) {
        const list = document.getElementById('transaction-attachments-list');
        if (!list) return;
        try {
            const attachments = await apiFetch(`/apps/budget/api/transactions/${transactionId}/attachments`);

            list.innerHTML = attachments.map(a => {
                const thumb = a.isImage && !a.missing
                    ? `<img src="${OC.generateUrl(`/core/preview?fileId=${a.fileId}&x=64&y=64&a=1`)}" alt="" onerror="this.replaceWith(document.createTextNode('📄'))">`
                    : '📄';
                const name = dom.escapeHtml(a.fileName || t('budget', 'Receipt'));
                const openLink = a.missing
                    ? `<span class="attachment-missing" title="${t('budget', 'The file no longer exists in your Files')}">${name}</span>`
                    : `<a href="${OC.generateUrl('/f/' + a.fileId)}" target="_blank" rel="noopener">${name}</a>`;
                return `
                    <div class="attachment-item ${a.missing ? 'attachment-missing' : ''}" data-attachment-id="${a.id}">
                        <span class="attachment-thumb">${thumb}</span>
                        ${openLink}
                        <button type="button" class="attachment-remove" title="${t('budget', 'Remove attachment')}" aria-label="${t('budget', 'Remove attachment')}" data-attachment-id="${a.id}">✕</button>
                    </div>`;
            }).join('') || `<span class="form-text">${t('budget', 'No receipts attached')}</span>`;

            list.querySelectorAll('.attachment-remove').forEach(btn => {
                btn.addEventListener('click', async () => {
                    await this.detachAttachment(transactionId, parseInt(btn.dataset.attachmentId));
                    await this.loadAttachments(transactionId);
                });
            });
        } catch (error) {
            console.error('Failed to load attachments:', error);
            list.innerHTML = `<span class="form-text">${t('budget', 'Failed to load attachments')}</span>`;
        }
    }

    async uploadAttachment(transactionId, file) {
        try {
            const formData = new FormData();
            formData.append('file', file);
            await apiFetch(`/apps/budget/api/transactions/${transactionId}/attachments/upload`, {
                method: 'POST',
                body: formData,
                errorMessage: t('budget', 'Failed to upload receipt'),
            });
            this.app.attachmentCounts = null; // invalidate badge cache
            return true;
        } catch (error) {
            showError(error.message || t('budget', 'Failed to upload receipt'));
            return false;
        }
    }

    async attachExistingFile(transactionId, path) {
        try {
            await apiFetch(`/apps/budget/api/transactions/${transactionId}/attachments`, {
                method: 'POST',
                body: { path },
                errorMessage: t('budget', 'Failed to attach file'),
            });
            this.app.attachmentCounts = null;
            return true;
        } catch (error) {
            showError(error.message || t('budget', 'Failed to attach file'));
            return false;
        }
    }

    async detachAttachment(transactionId, attachmentId) {
        try {
            await apiFetch(`/apps/budget/api/transactions/${transactionId}/attachments/${attachmentId}`, { method: 'DELETE' });
            this.app.attachmentCounts = null;
        } catch (error) {
            showError(t('budget', 'Failed to remove attachment'));
        }
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveTransaction() {
        return once('transaction-save', document.querySelector('#transaction-form [type="submit"]'), () => this._saveTransaction());
    }

    async _saveTransaction() {
        // Get form values
        const id = document.getElementById('transaction-id').value;
        const date = document.getElementById('transaction-date').value;
        const accountId = parseInt(document.getElementById('transaction-account').value);
        if (!id && accountId) {
            try {
                window.localStorage.setItem('budget.lastTransactionAccountId', String(accountId));
            } catch (e) {
                // Storage blocked: the next form just won't pre-select it.
            }
        }
        const type = document.getElementById('transaction-type').value;
        const amount = parseFloat(document.getElementById('transaction-amount').value);

        // Editing a reconciled transaction in a balance-affecting way breaks
        // past statement reconciliations — warn before proceeding
        if (id) {
            const existing = this._editedTransaction(id);
            if (existing?.reconciled) {
                const balanceChanged = parseFloat(existing.amount) !== amount
                    || existing.type !== type
                    || existing.accountId !== accountId
                    || existing.date !== date;
                if (balanceChanged && !await confirmDialog(t('budget', 'This transaction was reconciled against a bank statement. Changing its amount, type, account or date will make past reconciliations no longer match. Continue?'))) {
                    return;
                }
            }
        }
        const description = document.getElementById('transaction-description').value;
        const vendor = document.getElementById('transaction-vendor').value;
        const categoryId = document.getElementById('transaction-category').value;
        const notes = document.getElementById('transaction-notes').value;
        const excludedFromForecast = document.getElementById('transaction-excluded-from-forecast')?.checked || false;

        // Collect selected tags before the modal is closed
        const selectedTagIds = Array.from(
            document.querySelectorAll('#transaction-tags-container input[type="checkbox"]:checked')
        ).map(cb => parseInt(cb.value));

        // Handle transfer creation (new transfers only, not editing)
        if (type === 'transfer' && !id) {
            const toAccountId = parseInt(document.getElementById('transfer-to-account').value);

            // Validation
            if (!toAccountId) {
                showWarning(t('budget', 'Please select destination account'));
                return;
            }
            if (toAccountId === accountId) {
                showWarning(t('budget', 'Cannot transfer to same account'));
                return;
            }

            try {
                // Step 1: Create debit transaction in FROM account
                const debitData = await apiFetch('/apps/budget/api/transactions', {
                    method: 'POST',
                    body: {
                        date,
                        accountId: accountId,
                        type: 'debit',
                        amount,
                        description,
                        vendor: vendor || null,
                        categoryId: categoryId ? parseInt(categoryId) : null,
                        notes: notes || null,
                        excludedFromForecast
                    },
                    errorMessage: 'Failed to create transfer debit transaction',
                });
                const debitTransactionId = debitData.id;

                // Step 2: Create credit transaction in TO account
                // For cross-currency transfers, use the destination amount
                const destAmountWrapper = document.getElementById('transfer-dest-amount-wrapper');
                const destAmountInput = document.getElementById('transfer-dest-amount');
                const creditAmount = (destAmountWrapper?.style.display !== 'none' && destAmountInput?.value)
                    ? parseFloat(destAmountInput.value)
                    : amount;

                const creditData = await apiFetch('/apps/budget/api/transactions', {
                    method: 'POST',
                    body: {
                        date,
                        accountId: toAccountId,
                        type: 'credit',
                        amount: creditAmount,
                        description,
                        vendor: vendor || null,
                        categoryId: categoryId ? parseInt(categoryId) : null,
                        notes: notes || null,
                        excludedFromForecast
                    },
                    errorMessage: 'Failed to create transfer credit transaction',
                });
                const creditTransactionId = creditData.id;

                // Step 3: Link the two transactions using existing matching API
                await apiFetch(`/apps/budget/api/transactions/${debitTransactionId}/link/${creditTransactionId}`, {
                    method: 'POST',
                    errorMessage: 'Failed to link transfer transactions',
                });

                // Tag both sides: a savings goal counts the side in savings,
                // and counts a transfer tagged on both sides once (#438)
                if (selectedTagIds.length > 0) {
                    await this.app.tagSetsModule.saveTransactionTags(debitTransactionId, selectedTagIds);
                    await this.app.tagSetsModule.saveTransactionTags(creditTransactionId, selectedTagIds);
                }

                // The receipt goes with the money going out
                await this._attachChosenReceipts(debitTransactionId);

                // Success
                showSuccess(t('budget', 'Transfer created successfully'));
                this.app.hideModals();
                await this.app.loadTransactions();
                await this.app.loadAccounts();

                // Refresh account details view if currently viewing an account
                await this.app.refreshCurrentAccountView();

                // Refresh dashboard if currently viewing it
                if (window.location.hash === '' || window.location.hash === '#/dashboard') {
                    await this.app.loadDashboard();
                }
                return;
            } catch (error) {
                console.error('Transfer creation failed:', error);
                showError(error.message || t('budget', 'Failed to create transfer'));
                return;
            }
        }

        // Build request data for regular expense/income transactions
        const data = {
            date,
            accountId,
            type,
            amount,
            description,
            vendor: vendor || null,
            categoryId: categoryId ? parseInt(categoryId) : null,
            notes: notes || null,
            excludedFromForecast
        };
        if (!id && this._duplicateOf?.reference) {
            data.reference = this._duplicateOf.reference;
        }

        // If splitting is on, validate the parts before we create/update anything
        // (otherwise the server rejects the splits and we'd be left with an
        // unsplit transaction).
        const splitToggleEl = document.getElementById('transaction-split-toggle');
        if (splitToggleEl?.checked) {
            const splitCheck = this.validateInlineSplits();
            if (!splitCheck.ok) {
                showError(splitCheck.message);
                return;
            }
        }

        // Split unticked on a split transaction: unsplit it into the category
        // picked. The update alone can't, as the server keeps a split
        // transaction's category empty while its parts exist.
        const edited = this._editedTransaction(id);
        const unsplitting = !!(edited && (edited.isSplit || edited.is_split) && !splitToggleEl?.checked);

        try {
            let created = null;
            if (id) {
                if (unsplitting) {
                    await apiFetch(`/apps/budget/api/transactions/${id}/splits`, {
                        method: 'DELETE',
                        body: { categoryId: data.categoryId },
                        errorMessage: t('budget', 'Failed to unsplit transaction'),
                    });
                }
                // Update existing transaction
                await apiFetch(`/apps/budget/api/transactions/${id}`, {
                    method: 'PUT',
                    body: data,
                    errorMessage: t('budget', 'Failed to save transaction'),
                });
            } else {
                // Create new transaction
                created = await apiFetch('/apps/budget/api/transactions', {
                    method: 'POST',
                    body: data,
                    errorMessage: t('budget', 'Failed to save transaction'),
                });
            }

            const txId = created?.id || parseInt(id);

            // Save tags for newly created transactions
            if (!id && selectedTagIds.length > 0 && txId) {
                await this.app.tagSetsModule.saveTransactionTags(txId, selectedTagIds);
            }

            // Save inline splits if enabled
            const splitToggle = document.getElementById('transaction-split-toggle');
            if (splitToggle?.checked && txId) {
                await this.saveInlineSplits(txId);
            }

            if (txId) {
                await this._attachChosenReceipts(txId);
            }

            showSuccess(id ? t('budget', 'Transaction updated') : t('budget', 'Transaction created'));
            this.app.hideModals();
            await this.app.loadTransactions();
            await this.app.loadAccounts(); // Refresh account balances

            // Refresh account details view if currently viewing an account
            await this.app.refreshCurrentAccountView();

            // Refresh dashboard if currently viewing it
            if (window.location.hash === '' || window.location.hash === '#/dashboard') {
                await this.app.loadDashboard();
            }
        } catch (error) {
            console.error('Failed to save transaction:', error);
            showError(error.message || t('budget', 'Failed to save transaction'));
        }
    }

    /**
     * Receipts chosen before the transaction existed — a scanned photo, or
     * ones picked by hand — are attached now that it has an id. Failing here
     * must not fail the save: the transaction is already recorded, and a
     * re-submit would duplicate it.
     */
    async _attachChosenReceipts(txId) {
        if (this._scannedReceiptFile) {
            this._pendingAttachments.push({
                kind: 'file',
                file: this._scannedReceiptFile,
                name: this._scannedReceiptFile.name,
            });
            this._scannedReceiptFile = null;
        }
        const failed = await this.flushPendingAttachments(txId);
        if (failed > 0) {
            showWarning(t('budget', 'The transaction was saved, but {count} receipt(s) could not be attached', { count: failed }));
        }
    }

    /**
     * The saved transaction the form is editing: the one it was opened with,
     * else the list's copy. Null for a new transaction.
     *
     * @param {string|number} id - The form's transaction id
     */
    _editedTransaction(id) {
        const txId = parseInt(id);
        if (!txId) return null;
        if (this._formTransaction?.id === txId) return this._formTransaction;
        return this.transactions?.find(tx => tx.id === txId) || null;
    }

    // ===========================
    // Inline Split UI
    // ===========================

    setupInlineSplitToggle() {
        const toggle = document.getElementById('transaction-split-toggle');
        const splitsSection = document.getElementById('inline-splits-section');
        const categoryGroup = document.getElementById('transaction-category-group');
        const splitToggleGroup = document.getElementById('split-toggle-group');

        if (!toggle || !splitsSection) return;

        // Check if editing an existing split transaction
        const txId = document.getElementById('transaction-id')?.value;
        const isEdit = !!txId;
        const typeSelect = document.getElementById('transaction-type');
        const isTransfer = typeSelect?.value === 'transfer';
        const transaction = this._editedTransaction(txId);
        const isSplit = transaction?.isSplit || transaction?.is_split;

        // Reset state
        toggle.checked = false;
        this._splitTagLists = null;
        this.hideInlineSplits();

        if (splitToggleGroup) {
            splitToggleGroup.style.display = isTransfer ? 'none' : '';
        }

        // If editing a split transaction, auto-enable split UI and load existing splits
        if (isEdit && isSplit) {
            toggle.checked = true;
            splitsSection.style.display = '';
            if (categoryGroup) categoryGroup.style.display = 'none';
            this.loadExistingSplits(parseInt(txId));
        }

        // Update visibility when type changes
        if (typeSelect) {
            const origHandler = typeSelect.onchange;
            typeSelect.onchange = () => {
                if (origHandler) origHandler();
                if (splitToggleGroup) {
                    splitToggleGroup.style.display = typeSelect.value === 'transfer' ? 'none' : '';
                }
                if (typeSelect.value === 'transfer' && toggle.checked) {
                    toggle.checked = false;
                    toggle.dispatchEvent(new Event('change'));
                }
            };
        }

        toggle.onchange = () => {
            if (toggle.checked) {
                splitsSection.style.display = '';
                if (categoryGroup) categoryGroup.style.display = 'none';
                this.initInlineSplitRows();
            } else {
                this.hideInlineSplits();
            }
        };

        // When the main amount changes, recompute the remainder (last) split row
        // so the parts keep summing to it; a no-op when not splitting.
        const amountInput = document.getElementById('transaction-amount');
        if (amountInput) {
            amountInput.addEventListener('input', () => this.recomputeRemainderRow());
        }

        // Add row button
        const addBtn = document.getElementById('inline-add-split-btn');
        if (addBtn) {
            addBtn.onclick = () => this.addInlineSplitRow();
        }
    }

    /**
     * Put the split editor away — and EMPTY it (#380).
     *
     * The rows live inside #transaction-form, so hiding the section is not
     * enough: a display:none control is still validated, and the browser will
     * not submit a form holding an invalid one. It cannot show a message
     * either, because it cannot focus what it cannot render — Chrome logs
     * "An invalid form control is not focusable" and Safari says nothing at
     * all. The user just sees Save stop working, permanently, until a reload.
     * Nothing in a hidden editor is ever read back, so clearing it costs
     * nothing and takes the whole failure mode away.
     */
    hideInlineSplits() {
        const splitsSection = document.getElementById('inline-splits-section');
        const categoryGroup = document.getElementById('transaction-category-group');
        const container = document.getElementById('inline-splits-container');

        if (splitsSection) splitsSection.style.display = 'none';
        if (categoryGroup) categoryGroup.style.display = '';
        if (container) container.innerHTML = '';
        this.updateInlineSplitRemaining();
    }

    initInlineSplitRows() {
        const container = document.getElementById('inline-splits-container');
        if (!container) return;
        // Hand-built splits have no negative part; restore the clamp so an
        // over-allocation still shows as a problem.
        this._allowNegativeRemainder = false;
        container.innerHTML = '';
        this.addInlineSplitRow(true);
        this.addInlineSplitRow(false);
        this.refreshInlineSplitRows();
    }

    /**
     * @param {boolean} isFirst   The first row cannot be removed.
     * @param {object|null} existingSplit  A stored split to render into the row.
     * @param {{defer?: boolean}} options
     *        defer skips the trailing refresh. Callers that append several rows
     *        in a row MUST use it and refresh once at the end: the refresh
     *        recomputes the remainder against whatever rows exist so far, and
     *        the row just appended is always the last one, so appending
     *        one-at-a-time overwrites each amount as the next row arrives
     *        (#358).
     */
    addInlineSplitRow(isFirst = false, existingSplit = null, { defer = false } = {}) {
        const container = document.getElementById('inline-splits-container');
        if (!container) return;

        const typeSelect = document.getElementById('transaction-type');
        const transactionType = typeSelect?.value || 'debit';

        const row = document.createElement('div');
        row.className = 'split-row';

        // A stored part may legitimately be negative (a receipt's savings or
        // coupon line). min="0.01" would make the form silently unsubmittable
        // for it — the browser blocks submit and nothing explains why — so the
        // constraint is lifted for exactly those rows, as applyReceiptSplits
        // already does for the rows it fills in.
        const storedAmount = existingSplit ? Number(existingSplit.amount) : null;
        const minAttr = (storedAmount !== null && storedAmount < 0) ? '' : 'min="0.01"';

        // Deliberately NOT `required` (#380): these rows sit inside
        // #transaction-form, so a browser constraint on one is a constraint on
        // the whole form, enforced with a message the user cannot see whenever
        // the row is off screen. validateInlineSplits() guards the save instead
        // and says what is wrong in a way that reaches them.

        row.innerHTML = `
            <div class="split-field split-amount-field">
                <label>${t('budget', 'Amount')}</label>
                <input aria-label="${t('budget', 'Amount')}" type="text" inputmode="decimal" data-amount class="inline-split-amount" ${minAttr} placeholder="0.00"
                       value="${existingSplit ? existingSplit.amount : ''}">
            </div>
            <div class="split-field split-category-field">
                <label>${t('budget', 'Category')}</label>
                <select aria-label="${t('budget', 'Category')}" class="inline-split-category">
                    <option value="">${t('budget', 'Uncategorized')}</option>
                    ${this.app.getCategoryOptions(existingSplit?.categoryId || null, transactionType, this._formAccount(), existingSplit?.categoryName || null)}
                </select>
            </div>
            <div class="split-field split-description-field">
                <label>${t('budget', 'Description')}</label>
                <input aria-label="${t('budget', 'Description')}" type="text" class="inline-split-description" maxlength="255" placeholder="${t('budget', 'Optional note')}"
                       value="${dom.escapeHtml(existingSplit?.description || '')}">
            </div>
            <div class="split-actions">
                <button type="button" class="split-remove-btn ${isFirst ? 'disabled' : ''}"
                        ${isFirst ? 'disabled' : ''} title="${t('budget', 'Remove')}" aria-label="${t('budget', 'Remove')}">
                    &times;
                </button>
            </div>
        `;

        const amountInput = row.querySelector('.inline-split-amount');
        // Editing an (editable, non-remainder) row recomputes the remainder row.
        // The remainder row is read-only, so it never fires this itself.
        amountInput.addEventListener('input', () => {
            this.recomputeRemainderRow();
        });

        row.querySelector('.split-remove-btn').addEventListener('click', (e) => {
            if (!e.currentTarget.classList.contains('disabled')) {
                row.remove();
                this.refreshInlineSplitRows();
            }
        });

        container.appendChild(row);
        this._addSplitTagField(row, existingSplit);
        if (!defer) {
            this.refreshInlineSplitRows();
        }
    }

    /**
     * The part's own tags, under its row (#515).
     *
     * @param {HTMLElement} row
     * @param {object|null} part - The stored part, if the row shows one
     */
    _addSplitTagField(row, part) {
        // Every row offers much the same tags: asked for once per form
        const lists = this._splitTagLists ??= new Map();
        const load = (url) => {
            if (!lists.has(url)) {
                lists.set(url, apiFetch(url).then(list => (Array.isArray(list) ? list : null)).catch((error) => {
                    console.error('Failed to load tags:', error);
                    lists.delete(url);
                    return null;
                }));
            }
            return lists.get(url);
        };
        const select = row.querySelector('.inline-split-category');

        row.dataset.splitId = part?.id ?? '';
        row.splitTags = new SplitTagField(row, {
            part,
            context: () => ({
                categoryId: parseInt(select.value, 10) || null,
                shared: !!this._formAccount()?._shared,
            }),
            globalTags: () => load('/apps/budget/api/tags/global'),
            // The tag sets of a category its owner didn't share are refused
            tagSets: (categoryId) => (!this.categories?.length || this.categories.some(c => c.id === categoryId)
                ? load(`/apps/budget/api/tag-sets?categoryId=${categoryId}`)
                : Promise.resolve([])),
        });
        select.addEventListener('change', () => row.splitTags.refresh());
    }

    /** Offer every split row the tags its category and account take now. */
    _refreshSplitTags() {
        document.querySelectorAll('#inline-splits-container .split-row').forEach(row => row.splitTags?.refresh());
    }

    updateInlineSplitRemaining() {
        const totalAmount = parseFloat(document.getElementById('transaction-amount')?.value) || 0;
        const rows = document.querySelectorAll('#inline-splits-container .split-row');
        let allocated = 0;
        rows.forEach(row => {
            allocated += parseFloat(row.querySelector('.inline-split-amount')?.value) || 0;
        });
        const remaining = totalAmount - allocated;
        const el = document.getElementById('inline-split-remaining');
        if (el) {
            const decimals = this._formDecimals();
            const balanced = roundMoney(remaining, decimals) === 0;
            el.textContent = balanced
                ? t('budget', 'Fully allocated')
                : t('budget', 'Remaining: {amount}', { amount: remaining.toFixed(decimals) });
            // A readable green when balanced (the theme's success green was too
            // dark on the dark background), and the app's standard negative-amount
            // red while there's still an amount left to allocate.
            el.style.color = balanced ? semanticColour('positive', '#4caf50') : 'var(--budget-color-negative)';
        }
    }

    /**
     * Designate the last split row as the read-only "remainder" row and make all
     * the others editable. Every other row is entered by hand; the remainder row
     * always holds total − (sum of the others), so editing any editable row (or
     * adding/removing rows) never clobbers a value the user typed (#303). Call
     * this after any structural change (add/remove/load); editing a value only
     * needs recomputeRemainderRow().
     */
    refreshInlineSplitRows() {
        const rows = Array.from(document.querySelectorAll('#inline-splits-container .split-row'));
        rows.forEach((row, i) => {
            const input = row.querySelector('.inline-split-amount');
            const label = row.querySelector('.split-amount-field label');
            const isRemainder = rows.length >= 2 && i === rows.length - 1;
            input.readOnly = isRemainder;
            input.classList.toggle('inline-split-remainder', isRemainder);
            input.title = isRemainder
                ? t('budget', 'Auto-calculated from the transaction total minus the other splits')
                : '';
            if (label) {
                label.textContent = isRemainder ? t('budget', 'Amount (remaining)') : t('budget', 'Amount');
            }
        });
        this.recomputeRemainderRow();
    }

    /**
     * Set the remainder (last) row to total − (sum of the editable rows above it),
     * then refresh the running "Remaining" indicator. Over-allocation shows as a
     * 0.00 remainder and a negative "Remaining", which the save guard rejects.
     */
    recomputeRemainderRow() {
        const rows = Array.from(document.querySelectorAll('#inline-splits-container .split-row'));
        if (rows.length >= 2) {
            const totalAmount = parseFloat(document.getElementById('transaction-amount')?.value) || 0;
            const lastInput = rows[rows.length - 1].querySelector('.inline-split-amount');
            let sumOthers = 0;
            rows.slice(0, -1).forEach(r => {
                sumOthers += parseFloat(r.querySelector('.inline-split-amount')?.value) || 0;
            });
            const decimals = this._formDecimals();
            const remainder = roundMoney(totalAmount - sumOthers, decimals);
            // Normally a negative remainder means the user has over-allocated
            // by hand, and clamping to 0.00 keeps "Remaining: -5.00" as the
            // signal that something is wrong. But a receipt with a savings
            // line has a legitimately negative part — the items sum higher
            // than what was paid — so the clamp is lifted only for that case,
            // rather than changing what manual over-allocation looks like.
            lastInput.value = (remainder > 0 || this._allowNegativeRemainder)
                ? remainder.toFixed(decimals)
                : (0).toFixed(decimals);
        }
        this.updateInlineSplitRemaining();
    }

    /**
     * Pre-submit guard for inline splits: at least two parts with an amount, and
     * they must add up to the transaction total (mirrors the server-side check so
     * the user gets a friendly message instead of a silently-unsplit transaction).
     * @return {{ok: boolean, message?: string}}
     */
    validateInlineSplits() {
        const decimals = this._formDecimals();
        const total = parseFloat(document.getElementById('transaction-amount')?.value) || 0;
        // Keep every part that carries a figure, including negative ones: a
        // receipt's savings line is a real part of the split, and dropping it
        // made the remaining items sum higher than the total, so a perfectly
        // valid set was refused before it was ever sent. Only blank and zero
        // rows are ignored — those are just unfilled rows.
        const amounts = Array.from(
            document.querySelectorAll('#inline-splits-container .split-row .inline-split-amount')
        )
            .map(i => parseFloat(i.value))
            .filter(a => roundMoney(a, decimals) !== 0);

        if (amounts.length < 2) {
            return { ok: false, message: t('budget', 'A split needs at least two parts with an amount.') };
        }
        const sum = amounts.reduce((a, b) => a + b, 0);
        if (roundMoney(sum - total, decimals) !== 0) {
            return {
                ok: false,
                message: t('budget', 'Split amounts must add up to the transaction total ({total}).', { total: total.toFixed(decimals) }),
            };
        }
        return { ok: true };
    }

    async loadExistingSplits(transactionId) {
        const container = document.getElementById('inline-splits-container');
        if (!container) return;
        container.innerHTML = '';

        try {
            const splits = await apiFetch(`/apps/budget/api/transactions/${transactionId}/splits`).catch(() => null);
            if (!splits) return;

            if (splits.length > 0) {
                // A stored set may contain a negative part (a receipt savings
                // line). Say so before the rows land, or the single refresh
                // below clamps the remainder row to 0.00 instead of restoring
                // it.
                this._allowNegativeRemainder = splits.some(s => Number(s.amount) < 0);
                // defer: true is load-bearing. Refreshing after each append
                // recomputes the remainder against a partial set, so every
                // stored amount was overwritten as the next row arrived — a
                // 1/3/6 split of 10 rendered as 1/9.00/0.00, and saving from
                // that view dropped the third part (#358). Build all the rows
                // first, settle the amounts once.
                splits.forEach((split, index) => {
                    this.addInlineSplitRow(index === 0, split, { defer: true });
                });
            } else {
                this.addInlineSplitRow(true);
                this.addInlineSplitRow(false);
            }
        } catch (error) {
            console.error('Failed to load splits:', error);
            this.addInlineSplitRow(true);
            this.addInlineSplitRow(false);
        }

        this.refreshInlineSplitRows();
    }

    async saveInlineSplits(transactionId) {
        const rows = Array.from(document.querySelectorAll('#inline-splits-container .split-row'));
        // A category picked just before saving may still drop tags
        await Promise.all(rows.map(row => row.splitTags?.ready));
        const splits = rows.map(row => ({
            // Which stored part this is, so the server can tell what changed
            ...(row.dataset.splitId ? { id: parseInt(row.dataset.splitId, 10) } : {}),
            amount: parseFloat(row.querySelector('.inline-split-amount')?.value),
            categoryId: parseInt(row.querySelector('.inline-split-category')?.value) || null,
            description: row.querySelector('.inline-split-description')?.value?.trim() || null,
            tagIds: row.splitTags?.tagIds ?? [],
        }))
            // Negative parts count: a receipt's savings line is one. Dropping
            // it left the rest summing higher than the total, so the server
            // refused the whole set. Blank and zero rows are still ignored.
            .filter(s => roundMoney(s.amount, this._formDecimals()) !== 0);

        if (splits.length < 2) return;

        try {
            await apiFetch(`/apps/budget/api/transactions/${transactionId}/splits`, {
                method: 'POST',
                body: { splits }
            });
        } catch (error) {
            // The result was previously ignored entirely, so a rejected set
            // left the transaction silently unsplit after telling the user it
            // had saved — the failure was invisible in the UI and in the
            // console alike. The transaction itself is fine, so this warns
            // rather than throwing.
            console.error('Failed to save inline splits:', error);
            const reason = error instanceof ApiError ? (error.data?.error || '') : '';
            showWarning(reason
                ? t('budget', 'The transaction was saved, but not split: {reason}', { reason })
                : t('budget', 'The transaction was saved, but its splits could not be stored'));
        }
    }

    async deleteTransaction(id) {
        // An account's own page may show a row the list's page doesn't hold
        const transaction = this.transactions.find(tx => tx.id === id)
            || this.app.accountsModule?.accountTransactions?.find(tx => tx.id === id);
        let message = t('budget', 'Are you sure you want to delete this transaction?');

        if (transaction) {
            const amount = formatters.formatCurrency(
                transaction.amount,
                this.accounts.find(a => a.id === transaction.accountId)?.currency,
                this.settings
            );
            const balanceEffect = transaction.type === 'credit'
                ? t('budget', 'This will decrease the account balance by {amount}.', { amount })
                : t('budget', 'This will increase the account balance by {amount}.', { amount });

            // A scheduled row is in no balance yet, and a bill's one is the
            // payment it hasn't made: neither the balance line nor the "real
            // payment" warning is true of it
            if (transaction.status === 'scheduled') {
                message = transaction.billId
                    ? t('budget', 'This is the upcoming payment of a bill, not money that has moved. Deleting it removes the scheduled entry until the bill is next paid; the bill itself stays, and the account balance does not change. Are you sure?')
                    : t('budget', 'This transaction is scheduled and not in the account balance yet, so the balance does not change. Are you sure you want to delete it?');
            } else if (transaction.billId) {
                message = t('budget', 'This transaction was auto-generated from a bill payment.') + `\n\n${balanceEffect}\n\n` + t('budget', 'If this is a real payment, deleting it will cause your balance to diverge from your bank statement. Are you sure?');
            } else {
                message = t('budget', 'Are you sure you want to delete this transaction?') + `\n\n${balanceEffect}`;
            }
        }

        if (transaction?.reconciled) {
            message += '\n\n' + t('budget', 'This transaction was reconciled against a bank statement. Deleting it will make past reconciliations no longer match.');
        }

        if (transaction?.pensionContribId) {
            message += '\n\n' + t('budget', 'This transaction funds a pension contribution. Deleting it will unlink it from that contribution (the contribution itself is kept).');
        }

        if (transaction?.investTxId) {
            message += '\n\n' + t('budget', 'This transaction belongs to an investment. Deleting it leaves the investment as it is, without its cash side.');
        }

        if (!await confirmDialog(message, { destructive: true })) {
            return;
        }

        try {
            try {
                await apiFetch(`/apps/budget/api/transactions/${id}`, {
                    method: 'DELETE',
                    errorMessage: t('budget', 'Failed to delete transaction'),
                });
            } catch (error) {
                // A refusal carries the server's reason; anything else takes
                // the generic toast below
                if (!(error instanceof ApiError)) throw error;
                showError(error.message);
                return;
            }

            showSuccess(t('budget', 'Transaction deleted'));
            await this.app.loadTransactions();
            await this.app.loadAccounts(); // Refresh account balances

            // Refresh account details view if currently viewing an account
            await this.app.refreshCurrentAccountView();

            // Refresh dashboard if currently viewing it
            if (window.location.hash === '' || window.location.hash === '#/dashboard') {
                await this.app.loadDashboard();
            }
        } catch (error) {
            console.error('Failed to delete transaction:', error);
            showError(t('budget', 'Failed to delete transaction'));
        }
    }

    // Transaction matching and linking
    async findTransactionMatches(transactionId) {
        try {
            return await apiFetch(`/apps/budget/api/transactions/${transactionId}/matches`);
        } catch (error) {
            console.error('Failed to find matches:', error);
            throw error;
        }
    }

    async linkTransactions(transactionId, targetId) {
        try {
            return await apiFetch(`/apps/budget/api/transactions/${transactionId}/link/${targetId}`, { method: 'POST' });
        } catch (error) {
            console.error('Failed to link transactions:', error);
            throw error;
        }
    }

    async unlinkTransaction(transactionId) {
        try {
            return await apiFetch(`/apps/budget/api/transactions/${transactionId}/link`, { method: 'DELETE' });
        } catch (error) {
            console.error('Failed to unlink transaction:', error);
            throw error;
        }
    }

    /**
     * Check if source and destination accounts have different currencies.
     * Shows/hides the destination amount field and auto-fills via exchange rate.
     */
    /**
     * Set the amount inputs' `step` to match the selected account's currency
     * precision, so crypto accounts accept up to 8 decimals (#331).
     */
    _updateAmountStep() {
        const apply = (inputId, accountSelectId) => {
            const input = document.getElementById(inputId);
            if (!input) return;
            const accId = parseInt(document.getElementById(accountSelectId)?.value);
            const account = (this.accounts || []).find(a => a.id === accId);
            const currency = account?.currency || 'USD';
            input.step = formatters.currencyStep(currency, this.settings || {});
        };
        apply('transaction-amount', 'transaction-account');
        apply('transfer-dest-amount', 'transfer-to-account');
    }

    /**
     * The account and amount fields of the transaction form are permanent DOM,
     * and the form opens many times per page load. Bind their listeners once:
     * binding on every open stacked a handler per open, so after N opens each
     * keystroke in a cross-currency transfer sent N conversion requests.
     */
    _bindTransferAmountFields() {
        const bind = (id, event, handler) => {
            const el = document.getElementById(id);
            if (!el || el.dataset.transferFieldsBound) return;
            el.dataset.transferFieldsBound = '1';
            el.addEventListener(event, handler);
        };

        // Source or destination account change — check for cross-currency
        const onAccountChange = () => {
            this._checkCrossCurrencyTransfer();
            this._updateAmountStep();
        };
        bind('transaction-account', 'change', onAccountChange);
        bind('transfer-to-account', 'change', onAccountChange);

        // Source amount change — update destination amount if cross-currency
        bind('transaction-amount', 'input', () => {
            // Reset user-edited flag when source amount changes
            const destInput = document.getElementById('transfer-dest-amount');
            if (destInput) destInput.dataset.userEdited = '';
            this._updateDestAmountFromRate();
        });

        // Track manual edits to destination amount
        bind('transfer-dest-amount', 'input', (e) => {
            e.target.dataset.userEdited = 'true';
        });
    }

    _checkCrossCurrencyTransfer() {
        const destAmountWrapper = document.getElementById('transfer-dest-amount-wrapper');
        if (!destAmountWrapper) return;

        const sourceAccountId = parseInt(document.getElementById('transaction-account')?.value);
        const destAccountId = parseInt(document.getElementById('transfer-to-account')?.value);

        if (!sourceAccountId || !destAccountId) {
            destAmountWrapper.style.display = 'none';
            return;
        }

        const sourceAccount = this.accounts?.find(a => a.id === sourceAccountId);
        const destAccount = this.accounts?.find(a => a.id === destAccountId);

        if (!sourceAccount || !destAccount) {
            destAmountWrapper.style.display = 'none';
            return;
        }

        const sourceCurrency = sourceAccount.currency || '';
        const destCurrency = destAccount.currency || '';

        if (sourceCurrency && destCurrency && sourceCurrency !== destCurrency) {
            destAmountWrapper.style.display = 'block';
            // Update labels with currency codes
            const amountLabel = document.getElementById('transaction-amount-label');
            const destLabel = document.getElementById('transfer-dest-amount-label');
            if (amountLabel) amountLabel.textContent = t('budget', 'Amount ({currency})', { currency: sourceCurrency });
            if (destLabel) destLabel.textContent = t('budget', 'Destination Amount ({currency})', { currency: destCurrency });
            // Auto-fill destination amount
            this._updateDestAmountFromRate();
        } else {
            destAmountWrapper.style.display = 'none';
            // Reset label
            const amountLabel = document.getElementById('transaction-amount-label');
            if (amountLabel) amountLabel.textContent = t('budget', 'Amount');
        }
    }

    /**
     * Fetch exchange rate and update destination amount field.
     */
    async _updateDestAmountFromRate() {
        // Only the latest request may fill the field: a slow earlier reply
        // must not overwrite a newer conversion. Bumped before any early
        // return so a reply for a form that has since changed is dropped too.
        const seq = this._destRateSeq = (this._destRateSeq || 0) + 1;

        const destAmountWrapper = document.getElementById('transfer-dest-amount-wrapper');
        if (!destAmountWrapper || destAmountWrapper.style.display === 'none') return;

        const sourceAmount = parseFloat(document.getElementById('transaction-amount')?.value);
        if (!sourceAmount || sourceAmount <= 0) return;

        const sourceAccountId = parseInt(document.getElementById('transaction-account')?.value);
        const destAccountId = parseInt(document.getElementById('transfer-to-account')?.value);
        const sourceAccount = this.accounts?.find(a => a.id === sourceAccountId);
        const destAccount = this.accounts?.find(a => a.id === destAccountId);

        if (!sourceAccount?.currency || !destAccount?.currency) return;

        try {
            const data = await apiFetch(`/apps/budget/api/exchange-rates/convert?from=${sourceAccount.currency}&to=${destAccount.currency}&amount=${sourceAmount}`).catch(() => null);
            if (seq !== this._destRateSeq) return;
            if (data) {
                const destInput = document.getElementById('transfer-dest-amount');
                // Only auto-fill if user hasn't manually edited it
                if (destInput && !destInput.dataset.userEdited) {
                    destInput.value = data.convertedAmount ?? '';
                }
            }
        } catch (e) {
            // Silently fail — user can enter amount manually
        }
    }

    async showMatchingModal(transactionId) {
        const transaction = this.transactions?.find(tx => tx.id === transactionId);
        if (!transaction) {
            showWarning(t('budget', 'Transaction not found'));
            return;
        }

        const modal = document.getElementById('matching-modal');
        const sourceDetails = modal.querySelector('.source-details');
        const loadingEl = document.getElementById('matching-loading');
        const emptyEl = document.getElementById('matching-empty');
        const listEl = document.getElementById('matching-list');

        // Populate source transaction info
        const account = this.accounts?.find(a => a.id === transaction.accountId);
        const currency = transaction.accountCurrency || account?.currency || this.getPrimaryCurrency();
        const typeClass = transaction.type === 'credit' ? 'positive' : 'negative';

        sourceDetails.querySelector('.source-date').textContent = this.formatDate(transaction.date);
        sourceDetails.querySelector('.source-description').textContent = transaction.description;
        sourceDetails.querySelector('.source-amount').textContent = this.formatCurrency(transaction.amount, currency);
        sourceDetails.querySelector('.source-amount').className = `source-amount ${typeClass}`;
        sourceDetails.querySelector('.source-account').textContent = account?.name || t('budget', 'Unknown Account');

        // Offer creating the missing opposite leg in another same-currency
        // account — for accounts with nothing to import there is never an
        // existing transaction to match (#313)
        modal.dataset.transactionId = transactionId;
        const convertSelect = document.getElementById('matching-convert-account');
        const convertSection = document.getElementById('matching-convert');
        if (convertSelect && convertSection) {
            // Only an open account you can write to can take the new leg (#372)
            const candidates = openAccounts(this.accounts).filter(a =>
                a.id !== transaction.accountId && (a.currency || this.getPrimaryCurrency()) === currency);
            convertSelect.innerHTML = candidates.map(a =>
                `<option value="${a.id}">${dom.escapeHtml(a.name)}</option>`).join('');
            convertSection.style.display = candidates.length ? '' : 'none';
        }

        // Show modal and loading state
        modal.style.display = 'flex';
        loadingEl.style.display = 'flex';
        emptyEl.style.display = 'none';
        listEl.innerHTML = '';

        try {
            const result = await this.findTransactionMatches(transactionId);
            loadingEl.style.display = 'none';

            if (!result.matches || result.matches.length === 0) {
                emptyEl.style.display = 'flex';
                return;
            }

            // Render matches
            listEl.innerHTML = result.matches.map(match => {
                const matchAccount = this.accounts?.find(a => a.id === match.accountId);
                const matchCurrency = match.accountCurrency || matchAccount?.currency || this.getPrimaryCurrency();
                const matchTypeClass = match.type === 'credit' ? 'positive' : 'negative';

                return `
                    <div class="match-item" data-match-id="${match.id}">
                        <span class="match-date">${this.formatDate(match.date)}</span>
                        <span class="match-description">${dom.escapeHtml(match.description)}</span>
                        <span class="match-amount ${matchTypeClass}">${this.formatCurrency(match.amount, matchCurrency)}</span>
                        <span class="match-account">${dom.escapeHtml(matchAccount?.name) || t('budget', 'Unknown')}</span>
                        <button class="link-match-btn" data-source-id="${transactionId}" data-target-id="${match.id}">
                            ${t('budget', 'Link as Transfer')}
                        </button>
                    </div>
                `;
            }).join('');

        } catch (error) {
            loadingEl.style.display = 'none';
            emptyEl.style.display = 'flex';
            emptyEl.querySelector('p').textContent = t('budget', 'Failed to search for matches. Please try again.');
        }
    }

    async handleLinkMatch(sourceId, targetId) {
        try {
            await this.linkTransactions(sourceId, targetId);
            showSuccess(t('budget', 'Transactions linked as transfer'));

            // Close modal and refresh transactions
            document.getElementById('matching-modal').style.display = 'none';
            await this.app.loadTransactions();
        } catch (error) {
            showError(error.message || t('budget', 'Failed to link transactions'));
        }
    }

    async handleUnlinkTransaction(transactionId) {
        if (!await confirmDialog(t('budget', 'Are you sure you want to unlink this transaction from its transfer pair?'))) {
            return;
        }

        try {
            await this.unlinkTransaction(transactionId);
            showSuccess(t('budget', 'Transaction unlinked'));
            await this.app.loadTransactions();
        } catch (error) {
            showError(error.message || t('budget', 'Failed to unlink transaction'));
        }
    }

    /**
     * Link to bill (#399): file the row under a bill paid from its account,
     * as one of the bill's payments. Only the row changes; the bill keeps
     * its due date (TransactionService::attachToBill()).
     */
    async linkTransactionToBill(transactionId) {
        const transaction = this.transactions?.find(tx => tx.id === transactionId);
        if (!transaction) {
            showWarning(t('budget', 'Transaction not found'));
            return;
        }

        await once(`transaction-bill-${transactionId}`, null, async () => {
            let bills;
            try {
                bills = await apiFetch('/apps/budget/api/bills', { errorMessage: t('budget', 'Failed to load bills') });
            } catch (error) {
                showError(error.message);
                return;
            }

            const billId = await chooseBill(linkableBills(bills, transaction), this.settings, transaction);
            if (billId === null) {
                return;
            }

            try {
                await apiFetch(`/apps/budget/api/transactions/${transactionId}/bill`, {
                    method: 'POST',
                    body: { billId },
                    errorMessage: t('budget', 'Failed to link the transaction to the bill'),
                });
            } catch (error) {
                // A refusal says why: another bill's payment, another account
                showError(error.message);
                return;
            }

            const bill = (bills || []).find(b => b.id === billId);
            showSuccess(t('budget', 'Transaction linked to {bill}', { bill: bill?.name ?? '' }));
            await this.app.loadTransactions();
        });
    }

    /**
     * Unlink from bill (#399): take the row out of the bill it is filed
     * under. It stays in its account; the bill stops counting it.
     */
    async unlinkTransactionFromBill(transactionId) {
        // The bill's latest payment is Mark Unpaid's to undo, and the server
        // refuses it: say so rather than ask for a confirmation it ignores.
        // The list says which rows those are; the refusal below covers a
        // list loaded before the payment.
        const row = (this.transactions || []).find(tx => tx.id === transactionId);
        if (row?.billLatestPayment) {
            await alertDialog(
                t('budget', 'This is the bill\'s latest payment. Use Mark Unpaid on the bill to undo it.'),
                { title: t('budget', 'Unlink from bill') }
            );
            return;
        }

        if (!await confirmDialog(
            t('budget', 'Unlink this transaction from its bill? It stays in the account, but the bill no longer counts it as a payment.'),
            { confirmLabel: t('budget', 'Unlink from bill') }
        )) {
            return;
        }

        await once(`transaction-bill-${transactionId}`, null, async () => {
            try {
                await apiFetch(`/apps/budget/api/transactions/${transactionId}/bill`, {
                    method: 'DELETE',
                    errorMessage: t('budget', 'Failed to unlink the transaction from the bill'),
                });
            } catch (error) {
                // The bill's latest payment is Mark Unpaid's to undo, and the
                // server says so
                showError(error.message);
                return;
            }

            showSuccess(t('budget', 'Transaction unlinked from its bill'));
            await this.app.loadTransactions();
        });
    }

    // Transaction splits
    async showSplitModal(transactionId) {
        const transaction = this.transactions?.find(tx => tx.id === transactionId);
        if (!transaction) {
            showWarning(t('budget', 'Transaction not found'));
            return;
        }

        const modal = document.getElementById('split-modal');
        if (!modal) {
            console.error('Split modal not found');
            return;
        }

        const isSplit = transaction.isSplit || transaction.is_split;
        const titleEl = document.getElementById('split-modal-title');
        const transactionInfoEl = document.getElementById('split-transaction-info');
        const splitsContainer = document.getElementById('splits-container');

        // Set title and store transaction id
        titleEl.textContent = isSplit ? t('budget', 'Edit Transaction Splits') : t('budget', 'Split Transaction');
        modal.dataset.transactionId = transactionId;

        // Display transaction info
        const account = this.accounts?.find(a => a.id === transaction.accountId);
        const currency = transaction.accountCurrency || account?.currency || this.getPrimaryCurrency();
        transactionInfoEl.innerHTML = `
            <div class="split-info-row">
                <span class="split-info-label">${t('budget', 'Date:')}</span>
                <span>${this.formatDate(transaction.date)}</span>
            </div>
            <div class="split-info-row">
                <span class="split-info-label">${t('budget', 'Description:')}</span>
                <span>${dom.escapeHtml(transaction.description)}</span>
            </div>
            <div class="split-info-row">
                <span class="split-info-label">${t('budget', 'Total Amount:')}</span>
                <span class="split-total-amount">${this.formatCurrency(transaction.amount, currency)}</span>
            </div>
        `;

        // Store transaction data for later
        modal.dataset.totalAmount = transaction.amount;
        modal.dataset.currency = currency;

        // Clear and set up splits container
        splitsContainer.innerHTML = '';

        if (isSplit) {
            // Load existing splits
            try {
                const splits = await this.getTransactionSplits(transactionId);
                splits.forEach((split, index) => {
                    this.addSplitRow(splitsContainer, split, index === 0);
                });
            } catch (error) {
                console.error('Failed to load splits:', error);
                // Add two empty rows as fallback
                this.addSplitRow(splitsContainer, null, true);
                this.addSplitRow(splitsContainer, null, false);
            }
        } else {
            // Start with two empty split rows
            this.addSplitRow(splitsContainer, null, true);
            this.addSplitRow(splitsContainer, null, false);
        }

        // Show/hide unsplit button and wire up handler
        const unsplitBtn = document.getElementById('split-unsplit-btn');
        if (unsplitBtn) {
            unsplitBtn.style.display = isSplit ? '' : 'none';
            unsplitBtn.onclick = () => this.unsplitTransaction();
        }

        this.updateSplitRemaining();
        modal.style.display = 'flex';
    }

    addSplitRow(container, split = null, isFirst = false) {
        const modal = document.getElementById('split-modal');
        const rowIndex = container.children.length;

        // Get the transaction to determine its type
        const transactionId = parseInt(modal?.dataset.transactionId);
        const transaction = this.transactions?.find(tx => tx.id === transactionId);
        const transactionType = transaction?.type || 'debit';

        const row = document.createElement('div');
        row.className = 'split-row';
        row.dataset.index = rowIndex;

        row.innerHTML = `
            <div class="split-field split-amount-field">
                <label>${t('budget', 'Amount')}</label>
                <input aria-label="${t('budget', 'Amount')}" type="text" inputmode="decimal" data-amount class="split-amount" min="0.01"
                       value="${split ? split.amount : ''}" placeholder="0.00" required>
            </div>
            <div class="split-field split-category-field">
                <label>${t('budget', 'Category')}</label>
                <select aria-label="${t('budget', 'Category')}" class="split-category">
                    <option value="">${t('budget', 'Uncategorized')}</option>
                    ${this.getCategoryOptions(split?.categoryId, transactionType)}
                </select>
            </div>
            <div class="split-field split-description-field">
                <label>${t('budget', 'Description')}</label>
                <input aria-label="${t('budget', 'Description')}" type="text" class="split-description" maxlength="255"
                       value="${dom.escapeHtml(split?.description || '')}" placeholder="${t('budget', 'Optional note')}">
            </div>
            <div class="split-actions">
                <button type="button" class="split-remove-btn ${isFirst ? 'disabled' : ''}"
                        ${isFirst ? 'disabled' : ''} title="${t('budget', 'Remove split')}" aria-label="${t('budget', 'Remove split')}">
                    <span class="icon-delete"></span>
                </button>
            </div>
        `;

        // Add event listeners
        row.querySelector('.split-amount').addEventListener('input', () => this.updateSplitRemaining());
        row.querySelector('.split-remove-btn').addEventListener('click', (e) => {
            if (!e.currentTarget.classList.contains('disabled')) {
                row.remove();
                this.updateSplitRemaining();
            }
        });

        container.appendChild(row);
    }

    getCategoryOptions(selectedId = null, transactionType = null) {
        if (!this.categories) return '';

        // Determine category type based on transaction type
        // credit = income categories, debit = expense categories
        const categoryType = transactionType === 'credit' ? 'income' : 'expense';

        return this.categories
            .filter(c => c.type === categoryType)
            .map(c => `<option value="${c.id}" ${c.id === selectedId ? 'selected' : ''}>${dom.escapeHtml(c.name)}</option>`)
            .join('');
    }

    updateSplitRemaining() {
        const modal = document.getElementById('split-modal');
        const totalAmount = parseFloat(modal?.dataset.totalAmount || 0);
        const currency = modal?.dataset.currency || this.getPrimaryCurrency();
        const remainingEl = document.getElementById('split-remaining');
        const remainingAmountEl = document.getElementById('split-remaining-amount');

        const allocatedAmount = Array.from(document.querySelectorAll('.split-amount'))
            .reduce((sum, input) => sum + (parseFloat(input.value) || 0), 0);

        const remaining = totalAmount - allocatedAmount;

        if (remainingEl && remainingAmountEl) {
            remainingAmountEl.textContent = this.formatCurrency(Math.abs(remaining), currency);
            remainingEl.classList.toggle('over', remaining < -0.01);
            remainingEl.classList.toggle('balanced', Math.abs(remaining) < 0.01);
        }
    }

    async getTransactionSplits(transactionId) {
        return await apiFetch(`/apps/budget/api/transactions/${transactionId}/splits`);
    }

    async saveSplits() {
        const modal = document.getElementById('split-modal');
        const transactionId = parseInt(modal?.dataset.transactionId);
        const totalAmount = parseFloat(modal?.dataset.totalAmount || 0);

        // Collect splits data
        const splits = Array.from(document.querySelectorAll('.split-row')).map(row => ({
            amount: parseFloat(row.querySelector('.split-amount').value) || 0,
            categoryId: parseInt(row.querySelector('.split-category').value) || null,
            description: row.querySelector('.split-description').value.trim() || null
        })).filter(split => split.amount > 0);

        // Validate
        if (splits.length < 2) {
            showWarning(t('budget', 'A split transaction must have at least 2 parts'));
            return;
        }

        const splitTotal = splits.reduce((sum, s) => sum + s.amount, 0);
        if (Math.abs(splitTotal - totalAmount) > 0.01) {
            showWarning(t('budget', 'Split amounts ({splitTotal}) must equal transaction amount ({totalAmount})', { splitTotal: splitTotal.toFixed(2), totalAmount: totalAmount.toFixed(2) }));
            return;
        }

        try {
            await apiFetch(`/apps/budget/api/transactions/${transactionId}/splits`, {
                method: 'POST',
                body: { splits }
            });

            this.hideSplitModal();
            showSuccess(t('budget', 'Transaction split successfully'));
            await this.app.loadTransactions();
        } catch (error) {
            console.error('Failed to save splits:', error);
            showError(error.message || t('budget', 'Failed to save splits'));
        }
    }

    async unsplitTransaction() {
        const modal = document.getElementById('split-modal');
        const transactionId = parseInt(modal?.dataset.transactionId);

        if (!await confirmDialog(t('budget', 'Are you sure you want to remove the split and revert to a single transaction?'))) {
            return;
        }

        try {
            await apiFetch(`/apps/budget/api/transactions/${transactionId}/splits`, { method: 'DELETE' });

            this.hideSplitModal();
            showSuccess(t('budget', 'Transaction unsplit successfully'));
            await this.app.loadTransactions();
        } catch (error) {
            console.error('Failed to unsplit transaction:', error);
            showError(error.message || t('budget', 'Failed to unsplit transaction'));
        }
    }

    hideSplitModal() {
        const modal = document.getElementById('split-modal');
        if (modal) {
            modal.style.display = 'none';
        }
    }

    // ===== Bulk Transfer Matching =====

    async scanForMatches(dateWindow = 3) {
        return await apiFetch(`/apps/budget/api/transactions/scan-matches?dateWindow=${dateWindow}`);
    }

    async bulkLinkPairs(pairs) {
        return await apiFetch('/apps/budget/api/transactions/bulk-link', {
            method: 'POST',
            body: { pairs }
        });
    }

    showBulkMatchModal() {
        const modal = document.getElementById('bulk-match-modal');
        const configEl = document.getElementById('bulk-match-config');
        const loadingEl = document.getElementById('bulk-match-loading');
        const resultsEl = document.getElementById('bulk-match-results');
        const emptyEl = document.getElementById('bulk-match-empty');
        const confirmBtn = document.getElementById('confirm-selected-btn');

        // Reset state - show config, hide everything else
        configEl.style.display = 'block';
        loadingEl.style.display = 'none';
        resultsEl.style.display = 'none';
        emptyEl.style.display = 'none';
        if (confirmBtn) confirmBtn.style.display = 'none';
        // The last scan put its button away
        const scanBtn = document.getElementById('start-scan-btn');
        if (scanBtn) scanBtn.style.display = '';
        document.getElementById('auto-matched-section').style.display = 'none';
        document.getElementById('needs-review-section').style.display = 'none';
        document.getElementById('auto-matched-list').innerHTML = '';
        document.getElementById('needs-review-list').innerHTML = '';

        // Render config dialog
        configEl.innerHTML = `
            <div class="config-field">
                <label for="match-date-window">${t('budget', 'Date window (days):')}</label>
                <div class="date-window-control">
                    <input type="range" id="match-date-window" min="0" max="14" value="3" step="1">
                    <span id="match-date-window-value" class="date-window-value">3</span>
                </div>
                <p class="hint">${t('budget', 'Matches must be within this many days of each other. Use 0 for exact date match.')}</p>
            </div>
            <div class="config-field">
                <label>${t('budget', 'Matching mode:')}</label>
                <div class="mode-options">
                    <label class="mode-option">
                        <input type="radio" name="match-mode" value="auto" checked>
                        <div class="mode-option-content">
                            <span class="mode-option-title">${t('budget', 'Auto-link exact matches')}</span>
                            <span class="mode-option-desc">${t('budget', 'Single-match pairs linked automatically. Multi-match shown for review.')}</span>
                        </div>
                    </label>
                    <label class="mode-option">
                        <input type="radio" name="match-mode" value="review">
                        <div class="mode-option-content">
                            <span class="mode-option-title">${t('budget', 'Review all matches')}</span>
                            <span class="mode-option-desc">${t('budget', 'All candidates shown for your confirmation before linking.')}</span>
                        </div>
                    </label>
                </div>
            </div>
        `;

        // Wire up date window slider
        const slider = document.getElementById('match-date-window');
        const valueDisplay = document.getElementById('match-date-window-value');
        slider.addEventListener('input', () => {
            valueDisplay.textContent = slider.value;
        });

        // Track dirty state for refresh on close
        this._bulkMatchDirty = false;

        modal.style.display = 'flex';
    }

    async startScan() {
        const configEl = document.getElementById('bulk-match-config');
        const loadingEl = document.getElementById('bulk-match-loading');

        const dateWindow = parseInt(document.getElementById('match-date-window').value, 10);
        const mode = document.querySelector('input[name="match-mode"]:checked')?.value || 'auto';

        // Hide config and scan button, show loading
        configEl.style.display = 'none';
        const scanBtn = document.getElementById('start-scan-btn');
        if (scanBtn) scanBtn.style.display = 'none';
        loadingEl.style.display = 'flex';
        loadingEl.querySelector('p').textContent = t('budget', 'Scanning for matching transactions...');

        try {
            const result = await this.scanForMatches(dateWindow);
            loadingEl.style.display = 'none';

            if (result.stats.totalCandidates === 0) {
                const resultsEl = document.getElementById('bulk-match-results');
                const emptyEl = document.getElementById('bulk-match-empty');
                resultsEl.style.display = 'block';
                emptyEl.style.display = 'flex';
                emptyEl.querySelector('p').textContent = t('budget', 'No matching transactions found.');
                return;
            }

            if (mode === 'auto') {
                await this.handleAutoMode(result);
            } else {
                this.handleReviewMode(result);
            }
        } catch (error) {
            loadingEl.style.display = 'none';
            const resultsEl = document.getElementById('bulk-match-results');
            const emptyEl = document.getElementById('bulk-match-empty');
            resultsEl.style.display = 'block';
            emptyEl.style.display = 'flex';
            emptyEl.querySelector('p').textContent = error.message || t('budget', 'Failed to scan for matches. Please try again.');
        }
    }

    async handleAutoMode(scanResult) {
        const loadingEl = document.getElementById('bulk-match-loading');
        const resultsEl = document.getElementById('bulk-match-results');
        const autoMatchedSection = document.getElementById('auto-matched-section');
        const needsReviewSection = document.getElementById('needs-review-section');
        const autoMatchedList = document.getElementById('auto-matched-list');
        const needsReviewList = document.getElementById('needs-review-list');

        const singleMatches = scanResult.candidates.filter(c => c.matchCount === 1);
        const multiMatches = scanResult.candidates.filter(c => c.matchCount > 1);

        let autoLinkedCount = 0;

        // Auto-link single-match pairs
        if (singleMatches.length > 0) {
            loadingEl.style.display = 'flex';
            loadingEl.querySelector('p').textContent = n('budget', 'Linking %n exact match pair...', 'Linking %n exact match pairs...', singleMatches.length);

            const pairs = singleMatches.map(c => ({
                sourceId: parseInt(c.transaction.id),
                targetId: parseInt(c.matches[0].id)
            }));

            try {
                const linkResult = await this.bulkLinkPairs(pairs);
                autoLinkedCount = linkResult.stats.linkedCount;
                this._bulkMatchDirty = true;
            } catch (error) {
                // If bulk link fails entirely, show all as review instead
                loadingEl.style.display = 'none';
                this.handleReviewMode(scanResult);
                return;
            }

            loadingEl.style.display = 'none';
        }

        // Show results and cancel button
        resultsEl.style.display = 'block';
        document.getElementById('auto-matched-count').textContent = autoLinkedCount;
        document.getElementById('needs-review-count').textContent = multiMatches.length;

        // Render auto-linked pairs (with undo buttons)
        if (autoLinkedCount > 0) {
            autoMatchedSection.style.display = 'block';
            // "Review all matches" words these its own way
            autoMatchedSection.querySelector('h4').textContent = t('budget', 'Auto-Matched Pairs');
            autoMatchedSection.querySelector('.section-hint').textContent = t('budget', 'These transactions were automatically linked. Click Undo to unlink a pair.');
            autoMatchedList.innerHTML = singleMatches.map(c => this.renderAutoMatchedPair({
                transaction: c.transaction,
                linkedTo: c.matches[0]
            })).join('');
        }

        // Render multi-match items for review
        if (multiMatches.length > 0) {
            needsReviewSection.style.display = 'block';
            needsReviewList.innerHTML = multiMatches.map((item, index) =>
                this.renderNeedsReviewItem(item, index)
            ).join('');
        }

        if (autoLinkedCount === 0 && multiMatches.length === 0) {
            document.getElementById('bulk-match-empty').style.display = 'flex';
        }
    }

    handleReviewMode(scanResult) {
        const resultsEl = document.getElementById('bulk-match-results');
        const autoMatchedSection = document.getElementById('auto-matched-section');
        const needsReviewSection = document.getElementById('needs-review-section');
        const autoMatchedList = document.getElementById('auto-matched-list');
        const needsReviewList = document.getElementById('needs-review-list');
        const confirmBtn = document.getElementById('confirm-selected-btn');

        resultsEl.style.display = 'block';

        const singleMatches = scanResult.candidates.filter(c => c.matchCount === 1);
        const multiMatches = scanResult.candidates.filter(c => c.matchCount > 1);

        // Update summary for review mode
        document.getElementById('auto-matched-count').textContent = singleMatches.length;
        document.getElementById('needs-review-count').textContent = multiMatches.length;

        // Render single-match items with checkboxes (pre-checked)
        if (singleMatches.length > 0) {
            autoMatchedSection.style.display = 'block';
            autoMatchedSection.querySelector('h4').textContent = t('budget', 'Exact Matches');
            autoMatchedSection.querySelector('.section-hint').textContent = t('budget', 'These transactions have exactly one match. Uncheck any you don\'t want to link.');
            autoMatchedList.innerHTML = singleMatches.map((c, index) =>
                this.renderReviewSingleMatch(c, index)
            ).join('');
        }

        // Render multi-match items with radio buttons
        if (multiMatches.length > 0) {
            needsReviewSection.style.display = 'block';
            needsReviewList.innerHTML = multiMatches.map((item, index) =>
                this.renderNeedsReviewItem(item, index)
            ).join('');
        }

        // Show confirm button
        if (confirmBtn) {
            confirmBtn.style.display = 'inline-block';
        }
    }

    renderAutoMatchedPair(pair) {
        const tx = pair.transaction;
        const linked = pair.linkedTo;

        const txCurrency = tx.account_currency || this.getPrimaryCurrency();
        const linkedCurrency = linked.accountCurrency || this.getPrimaryCurrency();

        const txTypeClass = tx.type === 'credit' ? 'positive' : 'negative';
        const linkedTypeClass = linked.type === 'credit' ? 'positive' : 'negative';

        return `
            <div class="bulk-match-pair" data-tx-id="${tx.id}" data-linked-id="${linked.id}">
                <div class="pair-transaction">
                    <span class="pair-date">${this.formatDate(tx.date)}</span>
                    <span class="pair-description">${dom.escapeHtml(tx.description)}</span>
                    <div class="pair-details">
                        <span class="pair-amount ${txTypeClass}">${this.formatCurrency(tx.amount, txCurrency)}</span>
                        <span class="pair-account">${dom.escapeHtml(tx.account_name)}</span>
                    </div>
                </div>
                <span class="pair-arrow">\u2194</span>
                <div class="pair-transaction">
                    <span class="pair-date">${this.formatDate(linked.date)}</span>
                    <span class="pair-description">${dom.escapeHtml(linked.description)}</span>
                    <div class="pair-details">
                        <span class="pair-amount ${linkedTypeClass}">${this.formatCurrency(linked.amount, linkedCurrency)}</span>
                        <span class="pair-account">${dom.escapeHtml(linked.accountName)}</span>
                    </div>
                </div>
                <button class="undo-match-btn" data-tx-id="${tx.id}">${t('budget', 'Undo')}</button>
            </div>
        `;
    }

    renderReviewSingleMatch(candidate, _index) {
        const tx = candidate.transaction;
        const match = candidate.matches[0];

        const txCurrency = tx.account_currency || this.getPrimaryCurrency();
        const matchCurrency = match.accountCurrency || this.getPrimaryCurrency();

        const txTypeClass = tx.type === 'credit' ? 'positive' : 'negative';
        const matchTypeClass = match.type === 'credit' ? 'positive' : 'negative';

        return `
            <div class="review-single-match" data-source-id="${tx.id}" data-target-id="${match.id}">
                <input type="checkbox" class="review-single-check" data-source-id="${tx.id}" data-target-id="${match.id}" checked>
                <div class="pair-content">
                    <div class="pair-transaction">
                        <span class="pair-date">${this.formatDate(tx.date)}</span>
                        <span class="pair-description">${dom.escapeHtml(tx.description)}</span>
                        <div class="pair-details">
                            <span class="pair-amount ${txTypeClass}">${this.formatCurrency(tx.amount, txCurrency)}</span>
                            <span class="pair-account">${dom.escapeHtml(tx.account_name)}</span>
                        </div>
                    </div>
                    <span class="pair-arrow">\u2194</span>
                    <div class="pair-transaction">
                        <span class="pair-date">${this.formatDate(match.date)}</span>
                        <span class="pair-description">${dom.escapeHtml(match.description)}</span>
                        <div class="pair-details">
                            <span class="pair-amount ${matchTypeClass}">${this.formatCurrency(match.amount, matchCurrency)}</span>
                            <span class="pair-account">${dom.escapeHtml(match.accountName)}</span>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    renderNeedsReviewItem(item, index) {
        const tx = item.transaction;
        const txCurrency = tx.account_currency || this.getPrimaryCurrency();
        const txTypeClass = tx.type === 'credit' ? 'positive' : 'negative';

        const matchesHtml = item.matches.map((match) => {
            const matchCurrency = match.accountCurrency || this.getPrimaryCurrency();
            const matchTypeClass = match.type === 'credit' ? 'positive' : 'negative';

            return `
                <label class="review-match-option">
                    <input type="radio" name="review-match-${index}" value="${match.id}">
                    <div class="match-info">
                        <div class="match-info-main">
                            <span class="match-date">${this.formatDate(match.date)}</span>
                            <span class="match-description">${dom.escapeHtml(match.description)}</span>
                        </div>
                        <span class="pair-amount ${matchTypeClass}">${this.formatCurrency(match.amount, matchCurrency)}</span>
                        <span class="pair-account">${dom.escapeHtml(match.accountName)}</span>
                    </div>
                </label>
            `;
        }).join('');

        return `
            <div class="bulk-review-item" data-tx-id="${tx.id}" data-index="${index}">
                <div class="review-source">
                    <div class="review-source-info">
                        <span class="review-source-date">${this.formatDate(tx.date)}</span>
                        <span class="review-source-description">${dom.escapeHtml(tx.description)}</span>
                        <div class="review-source-details">
                            <span class="pair-amount ${txTypeClass}">${this.formatCurrency(tx.amount, txCurrency)}</span>
                            <span class="pair-account">${dom.escapeHtml(tx.account_name)}</span>
                        </div>
                    </div>
                </div>
                <div class="review-matches-label">${n('budget', 'Select a match (%n option):', 'Select a match (%n options):', item.matchCount)}</div>
                <div class="review-matches">
                    ${matchesHtml}
                </div>
                <button class="link-selected-btn" data-tx-id="${tx.id}" data-index="${index}" disabled>${t('budget', 'Link Selected')}</button>
            </div>
        `;
    }

    async handleConfirmSelected() {
        const pairs = [];

        // Collect checked single-match pairs
        document.querySelectorAll('.review-single-check:checked').forEach(cb => {
            pairs.push({
                sourceId: parseInt(cb.dataset.sourceId),
                targetId: parseInt(cb.dataset.targetId)
            });
        });

        // Collect selected multi-match pairs (radio buttons)
        document.querySelectorAll('.bulk-review-item').forEach(item => {
            const selected = item.querySelector('input[type="radio"]:checked');
            if (selected) {
                pairs.push({
                    sourceId: parseInt(item.dataset.txId),
                    targetId: parseInt(selected.value)
                });
            }
        });

        if (pairs.length === 0) {
            showWarning(t('budget', 'No matches selected'));
            return;
        }

        const confirmBtn = document.getElementById('confirm-selected-btn');
        if (confirmBtn) {
            confirmBtn.disabled = true;
            confirmBtn.textContent = t('budget', 'Linking...');
        }

        try {
            const result = await this.bulkLinkPairs(pairs);
            this._bulkMatchDirty = true;

            let message = n('budget', 'Linked %n pair', 'Linked %n pairs', result.stats.linkedCount);
            if (result.stats.failedCount > 0) {
                message += ', ' + n('budget', '%n failed', '%n failed', result.stats.failedCount);
            }
            showSuccess(message);

            // Update UI to show results
            const autoMatchedSection = document.getElementById('auto-matched-section');
            const autoMatchedList = document.getElementById('auto-matched-list');
            const needsReviewSection = document.getElementById('needs-review-section');

            // Convert review to auto-matched view with undo buttons
            if (result.stats.linkedCount > 0) {
                autoMatchedSection.style.display = 'block';
                autoMatchedSection.querySelector('h4').textContent = t('budget', 'Linked Pairs');
                autoMatchedSection.querySelector('.section-hint').textContent = t('budget', 'These transactions have been linked. Click Undo to unlink a pair.');

                // Build auto-matched HTML from the successfully linked pairs
                const linkedHtml = [];
                document.querySelectorAll('.review-single-match').forEach(el => {
                    const sourceId = el.dataset.sourceId;
                    const targetId = el.dataset.targetId;
                    const wasLinked = result.linked.some(l =>
                        l.sourceId == sourceId && l.targetId == targetId
                    );
                    if (wasLinked) {
                        // Convert to auto-matched pair display with undo
                        const pairContent = el.querySelector('.pair-content');
                        if (pairContent) {
                            linkedHtml.push(`
                                <div class="bulk-match-pair" data-tx-id="${sourceId}" data-linked-id="${targetId}">
                                    ${pairContent.innerHTML}
                                    <button class="undo-match-btn" data-tx-id="${sourceId}">${t('budget', 'Undo')}</button>
                                </div>
                            `);
                        }
                    }
                });
                autoMatchedList.innerHTML = linkedHtml.join('');
                document.getElementById('auto-matched-count').textContent = result.stats.linkedCount;
            }

            // Hide review section and confirm button
            needsReviewSection.style.display = 'none';
            if (confirmBtn) confirmBtn.style.display = 'none';
            document.getElementById('needs-review-count').textContent = '0';

        } catch (error) {
            showError(error.message || t('budget', 'Failed to link transactions'));
        } finally {
            if (confirmBtn) {
                confirmBtn.disabled = false;
                confirmBtn.textContent = t('budget', 'Confirm Selected');
            }
        }
    }

    async handleBulkMatchUndo(transactionId) {
        try {
            await this.unlinkTransaction(transactionId);
            this._bulkMatchDirty = true;

            // Remove the pair from the UI
            const pairEl = document.querySelector(`.bulk-match-pair[data-tx-id="${transactionId}"]`);
            if (pairEl) {
                pairEl.remove();
            }

            // Update count
            const countEl = document.getElementById('auto-matched-count');
            const currentCount = parseInt(countEl.textContent);
            countEl.textContent = currentCount - 1;

            // Check if section is now empty
            const autoMatchedList = document.getElementById('auto-matched-list');
            if (autoMatchedList.children.length === 0) {
                document.getElementById('auto-matched-section').style.display = 'none';
            }

            showSuccess(t('budget', 'Match undone'));
        } catch (error) {
            showError(error.message || t('budget', 'Failed to undo match'));
        }
    }

    async handleBulkMatchLink(transactionId, index) {
        const reviewItem = document.querySelector(`.bulk-review-item[data-index="${index}"]`);
        const selectedRadio = reviewItem.querySelector(`input[name="review-match-${index}"]:checked`);

        if (!selectedRadio) {
            showWarning(t('budget', 'Please select a match first'));
            return;
        }

        const targetId = parseInt(selectedRadio.value);

        try {
            await this.linkTransactions(transactionId, targetId);
            this._bulkMatchDirty = true;

            // Remove the review item from the UI
            reviewItem.remove();

            // Update counts
            const reviewCountEl = document.getElementById('needs-review-count');
            const autoCountEl = document.getElementById('auto-matched-count');
            const currentReviewCount = parseInt(reviewCountEl.textContent);
            const currentAutoCount = parseInt(autoCountEl.textContent);

            reviewCountEl.textContent = currentReviewCount - 1;
            autoCountEl.textContent = currentAutoCount + 1;

            // Check if review section is now empty
            const needsReviewList = document.getElementById('needs-review-list');
            if (needsReviewList.children.length === 0) {
                document.getElementById('needs-review-section').style.display = 'none';
            }

            showSuccess(t('budget', 'Transactions linked'));
        } catch (error) {
            showError(error.message || t('budget', 'Failed to link transactions'));
        }
    }

    // Inline editing (placeholder - full implementation would be extensive)
    setupInlineEditingListeners() {
        const transactionsTable = document.getElementById('transactions-table');
        if (!transactionsTable) {
            return;
        }

        // On a phone the rows are cards (see the 640px layout in style.css),
        // and editing one small cell in place is fiddly: a tap anywhere on the
        // card opens the full edit form instead. Runs in the capture phase so
        // it gets there before the inline editor below. Checkboxes, buttons
        // and links inside the card keep their own behaviour.
        transactionsTable.addEventListener('click', (e) => {
            if (!window.matchMedia(PHONE_CARD_QUERY).matches) return;
            const row = e.target.closest('tr.transaction-row');
            if (!row || e.target.closest('input, button, a, select, .linked-indicator, .cell-editing, .editing')) return;
            e.preventDefault();
            e.stopPropagation();
            // A row in an account shared read-only can't be changed
            if (row.dataset.readOnly) return;
            this.editTransaction(parseInt(row.dataset.transactionId, 10));
        }, true);

        // Handle click on editable cells
        transactionsTable.addEventListener('click', (e) => {
            const cell = e.target.closest('.editable-cell');
            if (cell && !cell.classList.contains('editing')) {
                // Don't trigger if clicking on checkbox
                if (e.target.type === 'checkbox') return;
                // The transfer badge is a button of its own (it opens the
                // linked transaction), not a way into the description editor.
                if (e.target.closest('.linked-indicator')) return;
                this.startInlineEdit(cell);
            }
        });

        // Close any open inline editors when clicking outside
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.editable-cell') && !e.target.closest('.category-autocomplete-dropdown')) {
                this.closeAllInlineEditors();
            }
        });
    }

    startInlineEdit(cell) {
        // Close any other open editors first
        this.closeAllInlineEditors();

        const field = cell.dataset.field;
        const value = cell.dataset.value;
        const transactionId = parseInt(cell.dataset.transactionId);
        const transaction = this.transactions.find(tx => tx.id === transactionId);

        if (!transaction) {
            return;
        }

        cell.classList.add('editing');
        // The cell's full-text tooltip would sit over the editor; the table
        // is drawn again when the edit ends, with the new text
        cell.removeAttribute('title');
        this.currentEditingCell = cell;
        this.originalValue = value;

        switch (field) {
            case 'date':
                this.createDateEditor(cell, value);
                break;
            case 'description':
                this.createTextEditor(cell, value, 'description');
                break;
            case 'categoryId':
                this.createCategoryEditor(cell, value, transaction);
                break;
            case 'amount':
                this.createAmountEditor(cell, transaction);
                break;
            case 'accountId':
                this.createAccountEditor(cell, value);
                break;
            case 'tags':
                this.createTagsEditor(cell, transaction);
                break;
            default:
                this.createTextEditor(cell, value, field);
        }
    }

    createDateEditor(cell, value) {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'inline-edit-input';

        cell.innerHTML = '';
        cell.appendChild(input);

        const dateFormat = this.app.settings?.date_format || 'Y-m-d';
        const fp = flatpickr(input, {
            dateFormat: dateFormat,
            defaultDate: value,
            allowInput: true,
            disableMobile: true,
        });

        const getIsoDate = () => {
            if (fp.selectedDates.length > 0) {
                return fp.formatDate(fp.selectedDates[0], 'Y-m-d');
            }
            return value;
        };

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                fp.destroy();
                this.cancelInlineEdit(cell);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                const isoDate = getIsoDate();
                fp.destroy();
                this.saveInlineEdit(cell, 'date', isoDate);
            }
        });

        input.addEventListener('blur', () => {
            setTimeout(() => {
                if (cell.classList.contains('editing') && !fp.isOpen) {
                    const isoDate = getIsoDate();
                    fp.destroy();
                    this.saveInlineEdit(cell, 'date', isoDate);
                }
            }, 200);
        });

        input.focus();
    }

    createTextEditor(cell, value, field) {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'inline-edit-input';
        input.value = value || '';
        input.placeholder = field === 'description' ? t('budget', 'Enter description...') : '';

        this.setupEditorEvents(input, cell, field);
        cell.innerHTML = '';
        cell.appendChild(input);
        input.focus();
        input.select();
    }

    createAmountEditor(cell, transaction) {
        const input = makeAmountInput(document.createElement('input'));
        input.className = 'inline-edit-input';
        input.value = transaction.type === 'debit' ? -Math.abs(transaction.amount) : Math.abs(transaction.amount);
        input.dataset.type = transaction.type;

        this.setupEditorEvents(input, cell, 'amount');

        cell.innerHTML = '';
        cell.appendChild(input);
        input.focus();
        input.select();
    }

    createCategoryEditor(cell, currentCategoryId, transaction = null) {
        const container = document.createElement('div');
        container.className = 'category-autocomplete';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'category-autocomplete-input';
        input.placeholder = t('budget', 'Type to search...');

        // A row in an account someone shared with you takes only their
        // categories (see _refreshFormCategoryOptions)
        const account = transaction ? (this.accounts || []).find(a => a.id === transaction.accountId) : null;
        const scoped = usableCategories(this.categories, [account], [currentCategoryId]);

        // Try hierarchical first (for categories page), then flat (for transactions page)
        let categoryData = null;
        if (scoped) {
            categoryData = categoryTreeOf(scoped);
        } else if (this.categoryTree && this.categoryTree.length > 0) {
            categoryData = this.categoryTree;
        } else if (this.allCategories && this.allCategories.length > 0) {
            categoryData = this.allCategories;
        } else if (this.categories && this.categories.length > 0) {
            categoryData = this.categories;
        }

        // Build flat list of categories for search: those of the row's type
        // (#497), plus the row's own whatever its type. A linked transfer
        // keeps them all, as before (both sides carry one category, #494).
        const categoryType = transaction && transaction.linkedTransactionId == null
            ? categoryTypeFor(transaction.type)
            : null;
        const flatCategories = (categoryData ? this.getFlatCategoryList(categoryData) : [])
            .filter(c => !categoryType || !c.type || c.type === categoryType
                || String(c.id) === String(currentCategoryId ?? ''));

        // Set current category name as value (one not shared with you is
        // kept as it is, named as the row came, as the cell shows it; only a
        // change is saved)
        const currentCategory = flatCategories.find(c => c.id === parseInt(currentCategoryId));
        input.value = currentCategory
            ? currentCategory.name
            : (currentCategoryId ? (transaction?.categoryName || unavailableCategoryLabel(null)) : '');
        input.dataset.categoryId = currentCategoryId || '';

        const dropdown = document.createElement('div');
        dropdown.className = 'category-autocomplete-dropdown';
        dropdown.style.display = 'none';

        container.appendChild(input);
        container.appendChild(dropdown);
        // Fixed to the window, so the table's scrolling box can't cut it off,
        // and closed as Escape closes it once the rows scroll the cell out of
        // the box (#399)
        const placeDropdown = floatCellPopup(dropdown, container, {
            onHidden: () => finish(() => this.cancelInlineEdit(cell)),
        });

        const showDropdown = (filter = '') => {
            const filtered = filter
                ? flatCategories.filter(c => c.name.toLowerCase().includes(filter.toLowerCase()))
                : flatCategories;

            if (filtered.length === 0) {
                dropdown.innerHTML = `<div class="category-autocomplete-empty">${t('budget', 'No categories found')}</div>`;
            } else {
                dropdown.innerHTML = filtered.map(c => `
                    <div class="category-autocomplete-item ${c.id === parseInt(input.dataset.categoryId) ? 'selected' : ''}"
                         data-category-id="${c.id}"
                         data-category-name="${dom.escapeHtml(c.name)}">
                        ${dom.escapeHtml(c.prefix)}${dom.escapeHtml(c.name)}
                    </div>
                `).join('');
            }

            // Add "Uncategorized" option
            dropdown.innerHTML = `
                <div class="category-autocomplete-item ${!input.dataset.categoryId ? 'selected' : ''}"
                     data-category-id=""
                     data-category-name="">
                    ${t('budget', 'Uncategorized')}
                </div>
            ` + dropdown.innerHTML;

            dropdown.style.display = 'block';
            placeDropdown();
        };

        input.addEventListener('focus', () => showDropdown(input.value));
        input.addEventListener('input', () => showDropdown(input.value));

        // One way out per edit, whichever comes first: a pick, Enter, Escape,
        // or the blur that follows a click outside. Escape drew the table
        // again but left the old cell marked as editing, so the blur 200 ms
        // later saved a category the arrow keys had moved to (#399).
        let finished = false;
        const finish = (action) => {
            if (finished) return;
            finished = true;
            dropdown.style.display = 'none';
            action();
        };

        // Handle category selection on mousedown for Safari/WebKit compatibility
        dropdown.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();

            const item = e.target.closest('.category-autocomplete-item');
            if (item) {
                input.dataset.categoryId = item.dataset.categoryId;
                input.value = item.dataset.categoryName;
                finish(() => this.saveInlineEdit(cell, 'categoryId', item.dataset.categoryId));
            }
        });

        // Prevent clicks inside dropdown from bubbling
        dropdown.addEventListener('click', (e) => {
            e.stopPropagation();
        });

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                finish(() => this.cancelInlineEdit(cell));
            } else if (e.key === 'Enter') {
                e.preventDefault();
                finish(() => this.saveInlineEdit(cell, 'categoryId', input.dataset.categoryId));
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                this.navigateCategoryDropdown(dropdown, e.key === 'ArrowDown' ? 1 : -1, input);
            }
        });

        // A click outside keeps what was picked, as the other inline editors do
        input.addEventListener('blur', () => {
            setTimeout(() => {
                if (!container.contains(document.activeElement)) {
                    finish(() => {
                        if (input.dataset.categoryId !== (currentCategoryId || '')) {
                            this.saveInlineEdit(cell, 'categoryId', input.dataset.categoryId);
                        } else {
                            this.cancelInlineEdit(cell);
                        }
                    });
                }
            }, 200);
        });

        cell.innerHTML = '';
        cell.appendChild(container);
        input.focus();
        input.select();
        showDropdown();
    }

    navigateCategoryDropdown(dropdown, direction, input) {
        const items = dropdown.querySelectorAll('.category-autocomplete-item');
        if (items.length === 0) return;

        const currentHighlighted = dropdown.querySelector('.category-autocomplete-item.highlighted');
        let nextIndex = 0;

        if (currentHighlighted) {
            currentHighlighted.classList.remove('highlighted');
            const currentIndex = Array.from(items).indexOf(currentHighlighted);
            nextIndex = currentIndex + direction;
            if (nextIndex < 0) nextIndex = items.length - 1;
            if (nextIndex >= items.length) nextIndex = 0;
        } else {
            nextIndex = direction === 1 ? 0 : items.length - 1;
        }

        items[nextIndex].classList.add('highlighted');
        items[nextIndex].scrollIntoView({ block: 'nearest' });
        input.dataset.categoryId = items[nextIndex].dataset.categoryId;
    }

    createAccountEditor(cell, currentAccountId) {
        const select = document.createElement('select');
        select.className = 'inline-edit-select';

        // Open accounts, plus the row's own account if that one is closed (#372)
        pickableAccounts(this.accounts, currentAccountId).forEach(account => {
            const option = document.createElement('option');
            option.value = account.id;
            option.textContent = accountOptionLabel(account);
            option.selected = account.id === parseInt(currentAccountId);
            select.appendChild(option);
        });

        select.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                this.cancelInlineEdit(cell);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                this.saveInlineEdit(cell, 'accountId', select.value);
            }
        });

        select.addEventListener('change', () => {
            this.saveInlineEdit(cell, 'accountId', select.value);
        });

        select.addEventListener('blur', () => {
            setTimeout(() => {
                if (cell.classList.contains('editing')) {
                    this.cancelInlineEdit(cell);
                }
            }, 100);
        });

        cell.innerHTML = '';
        cell.appendChild(select);
        select.focus();
    }

    async createTagsEditor(cell, transaction) {
        const categoryId = transaction.categoryId;

        cell.innerHTML = `<span style="color: var(--color-text-maxcontrast); font-size: 11px;">${t('budget', 'Loading...')}</span>`;

        try {
            // A row in an account someone shared with you is tagged as its
            // owner, who can't see your own tags (the server refuses them):
            // only the tags of the row's category can go on it.
            const account = this.accounts?.find(a => a.id === transaction.accountId);
            const ownersRow = !!account?._shared;

            // Load both global tags and category tag sets
            const [globalTagsResponse, tagSets] = await Promise.all([
                ownersRow ? Promise.resolve([]) : apiFetch('/apps/budget/api/tags/global').catch(() => []),
                categoryId ? this.loadTagSetsForCategory(categoryId) : Promise.resolve([])
            ]);

            const globalTags = globalTagsResponse || [];

            if (globalTags.length === 0 && tagSets.length === 0) {
                cell.innerHTML = `<span style="color: var(--color-text-maxcontrast); font-size: 11px; font-style: italic;">${t('budget', 'No tags')}</span>`;
                setTimeout(() => this.cancelInlineEdit(cell), 1500);
                return;
            }

            const currentTagIds = this.app.getTransactionTagIds(transaction.id);
            const selectedTags = new Set(currentTagIds);
            const initialTags = new Set(currentTagIds);
            // The tag the arrow keys are on, and whether it has been ticked
            // or unticked since they got there
            let highlightedTagId = null;
            let highlightTouched = false;

            const container = document.createElement('div');
            container.className = 'tags-autocomplete';

            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'tags-autocomplete-input';
            input.placeholder = t('budget', 'Type to filter tags...');

            const dropdown = document.createElement('div');
            dropdown.className = 'tags-autocomplete-dropdown';
            dropdown.style.display = 'none';

            container.appendChild(input);
            container.appendChild(dropdown);
            // Fixed to the window, so the table's scrolling box can't cut it
            // off, and closed as Escape closes it once the rows scroll the
            // cell out of the box (#399)
            const placeDropdown = floatCellPopup(dropdown, container, {
                onHidden: () => finish(false),
            });

            const allTags = [];

            // Add global tags (grouped under "Tags" label)
            if (globalTags.length > 0) {
                globalTags.forEach(tag => {
                    allTags.push({
                        id: tag.id,
                        name: tag.name,
                        color: tag.color,
                        tagSetName: t('budget', 'Tags'),
                        tagSetId: 'global'
                    });
                });
            }

            // Add category tag sets
            tagSets.forEach(tagSet => {
                tagSet.tags.forEach(tag => {
                    allTags.push({
                        id: tag.id,
                        name: tag.name,
                        color: tag.color,
                        tagSetName: tagSet.name,
                        tagSetId: tagSet.id
                    });
                });
            });

            const renderDropdown = (filter = '') => {
                const filtered = filter
                    ? allTags.filter(tg =>
                        tg.name.toLowerCase().includes(filter.toLowerCase()) ||
                        tg.tagSetName.toLowerCase().includes(filter.toLowerCase())
                    )
                    : allTags;

                const grouped = {};
                filtered.forEach(tag => {
                    if (!grouped[tag.tagSetId]) {
                        grouped[tag.tagSetId] = {
                            name: tag.tagSetName,
                            tags: []
                        };
                    }
                    grouped[tag.tagSetId].tags.push(tag);
                });

                let html = '';
                Object.values(grouped).forEach(group => {
                    html += `<div class="tags-group-header">${dom.escapeHtml(group.name)}</div>`;
                    group.tags.forEach(tag => {
                        const isSelected = selectedTags.has(tag.id);
                        const isHighlighted = tag.id === highlightedTagId;
                        html += `
                            <div class="tags-autocomplete-item ${isSelected ? 'selected' : ''} ${isHighlighted ? 'highlighted' : ''}"
                                 data-tag-id="${tag.id}">
                                <span class="tag-chip"
                                      style="display: inline-flex; align-items: center; background-color: ${dom.escapeHtml(tag.color)}; color: white;
                                             padding: 2px 6px; border-radius: 10px; font-size: 10px; line-height: 14px; margin-right: 4px;">
                                    ${dom.escapeHtml(tag.name)}
                                </span>
                                <span class="tag-check">${isSelected ? '✓' : ''}</span>
                            </div>
                        `;
                    });
                });

                dropdown.innerHTML = html || `<div class="tags-autocomplete-empty">${t('budget', 'No tags found')}</div>`;
                dropdown.style.display = 'block';
                placeDropdown();
            };

            input.addEventListener('focus', () => renderDropdown(input.value));
            input.addEventListener('input', () => renderDropdown(input.value));

            // Tick or untick a tag; a category's tag set takes one tag at most
            const toggleTag = (tagId) => {
                const clickedTag = allTags.find(tg => tg.id === tagId);
                if (!clickedTag) return;

                // Single-selection per category tag set (not for global tags)
                if (clickedTag.tagSetId !== 'global') {
                    const tagsFromSameSet = allTags.filter(tg => tg.tagSetId === clickedTag.tagSetId);
                    tagsFromSameSet.forEach(tg => {
                        if (tg.id !== tagId) {
                            selectedTags.delete(tg.id);
                        }
                    });
                }

                if (selectedTags.has(tagId)) {
                    selectedTags.delete(tagId);
                } else {
                    selectedTags.add(tagId);
                }
                if (tagId === highlightedTagId) highlightTouched = true;
            };

            /** The highlighted tag's row, if the filter still shows it */
            const highlightedItem = () => (highlightedTagId === null
                ? null
                : dropdown.querySelector(`.tags-autocomplete-item[data-tag-id="${highlightedTagId}"]`));

            const moveHighlight = (direction) => {
                const items = [...dropdown.querySelectorAll('.tags-autocomplete-item')];
                if (items.length === 0) return;
                const at = items.indexOf(highlightedItem());
                const next = at < 0
                    ? (direction === 1 ? 0 : items.length - 1)
                    : (at + direction + items.length) % items.length;
                items.forEach(el => el.classList.remove('highlighted'));
                items[next].classList.add('highlighted');
                items[next].scrollIntoView({ block: 'nearest' });
                highlightedTagId = parseInt(items[next].dataset.tagId, 10);
                highlightTouched = false;
            };

            // One way out per edit, whichever comes first: Enter, Escape, or
            // the blur that follows a click outside, and at most one save.
            // Escape drew the table again but left the old cell marked as
            // editing, so the blur 200 ms later saved the ticked tags anyway,
            // and Enter or a click outside sent them twice (#399).
            const unchanged = () => selectedTags.size === initialTags.size
                && [...selectedTags].every(id => initialTags.has(id));
            let finished = false;
            const finish = (save) => {
                if (finished) return;
                finished = true;
                dropdown.style.display = 'none';
                if (save && !unchanged()) {
                    this.saveTagsFromEditor(cell, selectedTags, transaction.id);
                } else {
                    this.cancelInlineEdit(cell);
                }
            };

            // Handle tag selection on mousedown for Safari/WebKit compatibility
            dropdown.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();

                const item = e.target.closest('.tags-autocomplete-item');
                if (item) {
                    toggleTag(parseInt(item.dataset.tagId, 10));
                    renderDropdown(input.value);
                }
            });

            // Prevent clicks inside dropdown from bubbling
            dropdown.addEventListener('click', (e) => {
                e.stopPropagation();
            });

            // The arrow keys move through the tags; Space ticks or unticks the
            // highlighted one and stays open; Enter ticks a highlighted tag
            // that Space hasn't touched, as the category picker takes its
            // highlighted category, and saves.
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    finish(false);
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    if (highlightedItem() && !highlightTouched && !selectedTags.has(highlightedTagId)) {
                        toggleTag(highlightedTagId);
                    }
                    finish(true);
                } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    moveHighlight(e.key === 'ArrowDown' ? 1 : -1);
                } else if (e.key === ' ' && highlightedItem()) {
                    e.preventDefault();
                    toggleTag(highlightedTagId);
                    renderDropdown(input.value);
                }
            });

            // A click outside keeps what was ticked, as the other inline editors do
            input.addEventListener('blur', () => {
                setTimeout(() => finish(true), 200);
            });

            cell.innerHTML = '';
            cell.appendChild(container);
            input.focus();
            renderDropdown();

        } catch (error) {
            console.error('Failed to load tag sets:', error);
            cell.innerHTML = `<span style="color: var(--color-error); font-size: 11px;">${t('budget', 'Error loading tags')}</span>`;
            setTimeout(() => this.cancelInlineEdit(cell), 1500);
        }
    }

    async saveTagsFromEditor(cell, selectedTags, transactionId) {
        const tagIds = Array.from(selectedTags);

        try {
            await apiFetch(`/apps/budget/api/transactions/${transactionId}/tags`, {
                method: 'PUT',
                body: { tagIds },
                errorMessage: t('budget', 'Failed to update tags'),
            });

            await this.app.loadTransactionTags(transactionId);
            this.cancelInlineEdit(cell);

            const cellDisplay = cell.querySelector('.cell-display');
            if (cellDisplay) {
                cellDisplay.innerHTML = this.app.renderTransactionTags(transactionId);
            }
        } catch (error) {
            console.error('Failed to save tags:', error);
            // The server says why, e.g. a tag the account's owner can't see
            showError(error.message || t('budget', 'Failed to update tags'));
            this.cancelInlineEdit(cell);
        }
    }

    async loadTagSetsForCategory(categoryId) {
        try {
            return await apiFetch(`/apps/budget/api/tag-sets?categoryId=${categoryId}`);
        } catch (error) {
            console.error('Failed to load tag sets:', error);
            return [];
        }
    }

    setupEditorEvents(input, cell, field) {
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                this.cancelInlineEdit(cell);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                if (field === 'amount') {
                    const raw = parseFloat(input.value) || 0;
                    const type = raw < 0 ? 'debit' : 'credit';
                    this.saveInlineEdit(cell, field, Math.abs(raw).toString(), { type });
                } else {
                    this.saveInlineEdit(cell, field, input.value);
                }
            }
        });

        input.addEventListener('blur', (_e) => {
            setTimeout(() => {
                // isConnected, not just the class: closing the reconciled-edit
                // dialog hands focus back to this input and the table then
                // re-renders, detaching it. The blur that teardown fires would
                // otherwise re-enter saveInlineEdit against a cell from a
                // render that no longer exists — and raise the same dialog a
                // second time, after the user had already answered it (#381).
                if (cell.isConnected && cell.classList.contains('editing')) {
                    if (field === 'amount') {
                        const raw = parseFloat(input.value) || 0;
                        const type = raw < 0 ? 'debit' : 'credit';
                        this.saveInlineEdit(cell, field, Math.abs(raw).toString(), { type });
                    } else {
                        this.saveInlineEdit(cell, field, input.value);
                    }
                }
            }, 100);
        });
    }

    /**
     * Guard against being entered twice for the same cell (#381).
     *
     * The reconciled-edit warning is an in-app dialog now, and opening one
     * moves focus off the editor — which fires the editor's own blur handler,
     * which calls straight back in here 100ms later while the first call is
     * still awaiting an answer. The user would be asked the same question
     * twice and the edit saved twice. window.confirm() blocked the whole task,
     * so the ordering used to work out by accident.
     */
    async saveInlineEdit(cell, field, value, extra = {}) {
        if (cell.dataset.inlineSaving === 'true') return;
        cell.dataset.inlineSaving = 'true';
        try {
            return await this._saveInlineEdit(cell, field, value, extra);
        } finally {
            delete cell.dataset.inlineSaving;
        }
    }

    async _saveInlineEdit(cell, field, value, extra = {}) {
        const transactionId = parseInt(cell.dataset.transactionId);
        const transaction = this.transactions.find(tx => tx.id === transactionId);

        if (!transaction) {
            this.cancelInlineEdit(cell);
            return;
        }

        if (transaction.reconciled && ['amount', 'date', 'accountId'].includes(field)) {
            if (!await confirmDialog(t('budget', 'This transaction was reconciled against a bank statement. Changing its amount, type, account or date will make past reconciliations no longer match. Continue?'))) {
                this.cancelInlineEdit(cell);
                return;
            }
        }

        // Check if value actually changed
        let hasChanged = false;
        if (field === 'amount') {
            const newAmount = parseFloat(value);
            const newType = extra.type || transaction.type;
            hasChanged = newAmount !== transaction.amount || newType !== transaction.type;
        } else if (field === 'categoryId') {
            const newCatId = value === '' ? null : parseInt(value);
            hasChanged = newCatId !== transaction.categoryId;
        } else if (field === 'accountId') {
            hasChanged = parseInt(value) !== transaction.accountId;
        } else {
            hasChanged = value !== (transaction[field] || '');
        }

        if (!hasChanged) {
            this.cancelInlineEdit(cell);
            return;
        }

        cell.classList.add('cell-saving');

        const updateData = {};
        if (field === 'amount') {
            updateData.amount = parseFloat(value);
            if (extra.type) {
                updateData.type = extra.type;
            }
        } else if (field === 'categoryId') {
            updateData.categoryId = value === '' ? null : parseInt(value);
        } else if (field === 'accountId') {
            updateData.accountId = parseInt(value);
        } else {
            updateData[field] = value;
        }

        try {
            const result = await apiFetch(`/apps/budget/api/transactions/${transactionId}`, {
                method: 'PUT',
                body: updateData,
                errorMessage: t('budget', 'Failed to update transaction')
            });
            Object.assign(transaction, result);

            if (['amount', 'date', 'accountId'].includes(field)) {
                // The balances down the list and its total change with it
                await this.app.loadAccounts();
                await this.app.loadTransactions();
            } else {
                this.app.renderEnhancedTransactionsTable();
                this.app.applyColumnVisibility();
            }
            showSuccess(t('budget', 'Transaction updated'));
        } catch (error) {
            console.error('Failed to save inline edit:', error);
            // The server says why, e.g. a vendor cleared off a row with no description
            showError(error.message || t('budget', 'Failed to update transaction'));
            this.cancelInlineEdit(cell);
        }
    }

    cancelInlineEdit(cell) {
        if (!cell || !cell.classList.contains('editing')) return;

        // Re-render the table to restore original display
        this.app.renderEnhancedTransactionsTable();
        this.app.applyColumnVisibility();
        this.currentEditingCell = null;
        this.originalValue = null;
    }

    closeAllInlineEditors() {
        const editingCells = document.querySelectorAll('.editable-cell.editing');
        editingCells.forEach(cell => {
            this.cancelInlineEdit(cell);
        });
    }

    // Helper methods for categories
    getFlatCategoryList(categories = null, prefix = '') {
        const cats = categories || this.categories || [];
        let result = [];

        for (const cat of cats) {
            result.push({ id: cat.id, name: cat.name, type: cat.type, prefix });
            if (cat.children && cat.children.length > 0) {
                result = result.concat(this.getFlatCategoryList(cat.children, prefix + '  '));
            }
        }

        return result;
    }

    // ===== Duplicate Detection =====

    async showDuplicatesModal() {
        // Remove any existing modal
        const existing = document.getElementById('duplicates-modal');
        if (existing) existing.remove();

        const modal = document.createElement('div');
        modal.id = 'duplicates-modal';
        modal.className = 'budget-modal-overlay';
        modal.innerHTML = `
            <div class="budget-modal">
                <div class="budget-modal-header">
                    <h2>${t('budget', 'Find Duplicate Transactions')}</h2>
                    <button class="close-btn" title="${t('budget', 'Close')}" aria-label="${t('budget', 'Close')}">&times;</button>
                </div>
                <div class="budget-modal-body">
                    <div id="duplicates-loading" class="loading-indicator">
                        <span class="icon-loading"></span>
                        <p>${t('budget', 'Scanning for duplicates...')}</p>
                    </div>
                    <div id="duplicates-content" style="display: none;"></div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        // Close handlers
        modal.querySelector('.close-btn').addEventListener('click', () => {
            modal.remove();
            if (this._duplicatesDirty) {
                this.app.loadTransactions();
                this.app.loadAccounts();
            }
        });
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                modal.remove();
                if (this._duplicatesDirty) {
                    this.app.loadTransactions();
                    this.app.loadAccounts();
                }
            }
        });

        this._duplicatesDirty = false;

        try {
            // A bill's booked payment beside the bank's own row of it has a
            // different date and text, so the plain finder never sees it.
            // Best-effort: the finder works without it.
            const [data, pairData] = await Promise.all([
                apiFetch('/apps/budget/api/transactions/duplicates'),
                apiFetch('/apps/budget/api/bills/payment-pairs').catch(() => ({ pairs: [] })),
            ]);

            document.getElementById('duplicates-loading').style.display = 'none';
            const content = document.getElementById('duplicates-content');
            content.style.display = 'block';
            content.innerHTML = '<div id="duplicates-bill-pairs"></div><div id="duplicates-groups-section"></div>';

            const pairs = pairData?.pairs || [];
            this.renderBillPairs(document.getElementById('duplicates-bill-pairs'), pairs);

            const groupsSection = document.getElementById('duplicates-groups-section');
            if (!data.groups || data.groups.length === 0) {
                groupsSection.innerHTML = pairs.length === 0
                    ? `<p class="empty-message">${t('budget', 'No duplicate transactions found.')}</p>`
                    : '';
                return;
            }

            this.renderDuplicateGroups(groupsSection, data.groups);
        } catch (error) {
            console.error('Failed to find duplicates:', error);
            document.getElementById('duplicates-loading').style.display = 'none';
            const content = document.getElementById('duplicates-content');
            content.style.display = 'block';
            content.innerHTML = `<p class="error-message">${t('budget', 'Failed to scan for duplicates. Please try again.')}</p>`;
        }
    }

    /**
     * Payments the app booked for a bill beside the bank's own row of the
     * same payment, which Merge turns into the one bank row with the bill.
     */
    renderBillPairs(container, pairs) {
        if (!container) {
            return;
        }
        if (!pairs.length) {
            container.innerHTML = '';
            return;
        }
        const row = (tx, label) => {
            const status = tx.status === 'scheduled'
                ? `<span class="scheduled-badge">${t('budget', 'scheduled')}</span>`
                : (tx.status === 'pending' ? `<span class="pending-badge">${t('budget', 'pending')}</span>` : '');
            return `
                <div class="duplicate-item bill-pair-row">
                    <span class="duplicate-item-details">
                        <span class="duplicate-date">${dom.escapeHtml(tx.date)}</span>
                        <span class="duplicate-vendor">${dom.escapeHtml(tx.description || tx.vendor || '') || '-'}</span>
                        <span class="duplicate-amount">${formatters.formatCurrency(tx.amount, tx.currency, this.settings)}</span>
                        <span class="bill-badge">${dom.escapeHtml(label)}</span>${status}
                    </span>
                </div>`;
        };
        let html = `
            <div class="duplicates-summary">
                <h3>${t('budget', 'Bill payments with a bank row beside them')}</h3>
                <p>${t('budget', 'Each bill payment below has a bank row of the same amount a few days away, so the money may be counted twice. Merge keeps the bank row, with its date and text, and gives it the bill, its category and tags. The booked payment is deleted.')}</p>
            </div>`;
        pairs.forEach((pair) => {
            html += `
                <div class="duplicate-group bill-pair">
                    <div class="duplicate-group-header">
                        <strong>${dom.escapeHtml(pair.billName)}</strong>
                        &mdash; ${formatters.formatCurrency(pair.bank.amount, pair.bank.currency, this.settings)}
                        &mdash; ${dom.escapeHtml(pair.bank.accountName || '')}
                    </div>
                    <div class="duplicate-group-items">
                        ${row(pair.booked, pair.booked.status === 'scheduled' ? t('budget', 'bill, not yet paid') : t('budget', 'booked by the bill'))}
                        ${row(pair.bank, t('budget', 'from the bank'))}
                    </div>
                    <div class="bill-pair-actions">
                        <button type="button" class="budget-btn primary bill-pair-merge"
                            data-bill-id="${pair.billId}" data-booked-id="${pair.booked.id}" data-bank-id="${pair.bank.id}">
                            ${t('budget', 'Merge')}
                        </button>
                    </div>
                </div>`;
        });
        container.innerHTML = html;

        container.querySelectorAll('.bill-pair-merge').forEach((button) => {
            button.addEventListener('click', () => this.mergeBillPair(button));
        });
    }

    async mergeBillPair(button) {
        const { billId, bookedId, bankId } = button.dataset;
        button.disabled = true;
        try {
            await apiFetch(`/apps/budget/api/bills/${encodeURIComponent(billId)}/merge-payment`, {
                method: 'POST',
                body: { bookedId: parseInt(bookedId, 10), bankId: parseInt(bankId, 10) },
            });
            showSuccess(t('budget', 'Payment merged into the bank row'));
            this._duplicatesDirty = true;
            // The booked row is gone, and with it any group it was in
            document.querySelectorAll(`#duplicates-groups-section .duplicate-checkbox[data-tx-id="${CSS.escape(bookedId)}"]`)
                .forEach(cb => cb.closest('.duplicate-item')?.remove());
            document.querySelectorAll('#duplicates-groups-section .duplicate-group').forEach(group => {
                if (group.querySelectorAll('.duplicate-item').length <= 1) group.remove();
            });
            this.updateDuplicatesSelectedCount();
            const data = await apiFetch('/apps/budget/api/bills/payment-pairs');
            this.renderBillPairs(document.getElementById('duplicates-bill-pairs'), data?.pairs || []);
        } catch (error) {
            showError(error?.message || t('budget', 'The payment could not be merged'));
            button.disabled = false;
        }
    }

    renderDuplicateGroups(container, groups) {
        const totalDuplicates = groups.reduce((sum, g) => sum + g.length - 1, 0);

        let html = `
            <div class="duplicates-summary">
                <p>${t('budget', 'Found {groupCount} group(s) with {duplicateCount} suspected duplicate(s). The oldest transaction in each group is kept by default. Review and adjust the selection, then delete the checked items.', { groupCount: groups.length, duplicateCount: totalDuplicates })}</p>
                <div class="duplicates-actions">
                    <button id="duplicates-delete-btn" class="budget-btn primary">
                        ${t('budget', 'Delete Selected')} (<span id="duplicates-selected-count">${totalDuplicates}</span>)
                    </button>
                    <button id="duplicates-select-none-btn" class="budget-btn secondary">${t('budget', 'Deselect All')}</button>
                </div>
            </div>
            <div class="duplicates-groups">
        `;

        groups.forEach((group, groupIdx) => {
            const first = group[0];
            const amount = formatters.formatCurrency(first.amount, first.currency, this.settings);

            html += `
                <div class="duplicate-group">
                    <div class="duplicate-group-header">
                        <strong>${dom.escapeHtml(first.description) || t('budget', '(no description)')}</strong>
                        &mdash; ${amount} (${dom.escapeHtml(first.type)})
                        &mdash; ${dom.escapeHtml(first.accountName)}
                    </div>
                    <div class="duplicate-group-items">
            `;

            group.forEach((tx, txIdx) => {
                // Pre-select all except the first (oldest) in the group
                const isExtra = txIdx > 0;
                const checked = isExtra ? 'checked' : '';
                const keepLabel = !isExtra ? `<span class="keep-badge">${t('budget', 'keep')}</span>` : '';
                const billLabel = tx.billId ? `<span class="bill-badge">${t('budget', 'bill')}</span>` : '';
                const statusLabel = tx.status === 'scheduled'
                    ? `<span class="scheduled-badge">${t('budget', 'scheduled')}</span>`
                    : (tx.status === 'pending' ? `<span class="pending-badge">${t('budget', 'pending')}</span>` : '');

                html += `
                    <label class="duplicate-item ${isExtra ? 'pre-selected' : 'keep-item'}">
                        <input type="checkbox" class="duplicate-checkbox"
                            data-group="${groupIdx}" data-tx-id="${tx.id}" ${checked}>
                        <span class="duplicate-item-details">
                            <span class="duplicate-date">${dom.escapeHtml(tx.date)}</span>
                            <span class="duplicate-vendor">${dom.escapeHtml(tx.vendor) || '-'}</span>
                            <span class="duplicate-category">${(tx.isSplit || tx.is_split) ? dom.escapeHtml(t('budget', 'Split')) : (dom.escapeHtml(tx.categoryName) || '-')}</span>
                            <span class="duplicate-amount">${formatters.formatCurrency(tx.amount, tx.currency, this.settings)}</span>
                            ${keepLabel}${billLabel}${statusLabel}
                        </span>
                    </label>
                `;
            });

            html += '</div></div>';
        });

        html += '</div>';
        container.innerHTML = html;

        // Update selected count on checkbox changes
        container.addEventListener('change', (e) => {
            if (e.target.classList.contains('duplicate-checkbox')) {
                this.updateDuplicatesSelectedCount();
            }
        });

        // Delete selected
        document.getElementById('duplicates-delete-btn').addEventListener('click', () => {
            this.deleteDuplicates();
        });

        // Deselect all
        document.getElementById('duplicates-select-none-btn').addEventListener('click', () => {
            container.querySelectorAll('.duplicate-checkbox').forEach(cb => cb.checked = false);
            this.updateDuplicatesSelectedCount();
        });
    }

    updateDuplicatesSelectedCount() {
        const checked = document.querySelectorAll('.duplicate-checkbox:checked');
        const countEl = document.getElementById('duplicates-selected-count');
        const deleteBtn = document.getElementById('duplicates-delete-btn');
        if (countEl) countEl.textContent = checked.length;
        if (deleteBtn) deleteBtn.disabled = checked.length === 0;
    }

    async deleteDuplicates() {
        const checked = document.querySelectorAll('.duplicate-checkbox:checked');
        const ids = Array.from(checked).map(cb => parseInt(cb.dataset.txId));

        if (ids.length === 0) return;

        const billCount = Array.from(checked).filter(cb => {
            const item = cb.closest('.duplicate-item');
            return item && item.querySelector('.bill-badge');
        }).length;

        let message = n('budget', 'Delete %n suspected duplicate transaction? This cannot be undone.', 'Delete %n suspected duplicate transactions? This cannot be undone.', ids.length);
        if (billCount > 0) {
            message += '\n\n' + n('budget', '%n of these was generated from bill payments. Make sure they are truly duplicates before deleting.', '%n of these were generated from bill payments. Make sure they are truly duplicates before deleting.', billCount);
        }

        if (!await confirmDialog(message, { destructive: true })) return;

        const deleteBtn = document.getElementById('duplicates-delete-btn');
        deleteBtn.disabled = true;
        deleteBtn.textContent = t('budget', 'Deleting...');

        try {
            const result = await apiFetch('/apps/budget/api/transactions/bulk-delete', {
                method: 'POST',
                body: { ids }
            });

            if (result.success > 0) {
                showSuccess(n('budget', 'Deleted %n duplicate transaction', 'Deleted %n duplicate transactions', result.success));
                this._duplicatesDirty = true;

                // Remove deleted items from the UI
                checked.forEach(cb => {
                    const item = cb.closest('.duplicate-item');
                    if (item) item.remove();
                });

                // Remove groups that now have only one item
                document.querySelectorAll('#duplicates-groups-section .duplicate-group').forEach(group => {
                    const remaining = group.querySelectorAll('.duplicate-item');
                    if (remaining.length <= 1) {
                        group.remove();
                    }
                });

                this.updateDuplicatesSelectedCount();

                // Check if all groups are resolved
                const remainingGroups = document.querySelectorAll('#duplicates-groups-section .duplicate-group');
                if (remainingGroups.length === 0) {
                    const section = document.getElementById('duplicates-groups-section');
                    section.innerHTML = `<p class="empty-message">${t('budget', 'All duplicates have been resolved.')}</p>`;
                }
            }

            if (result.failed > 0) {
                showError(n('budget', 'Failed to delete %n transaction', 'Failed to delete %n transactions', result.failed));
            }
        } catch (error) {
            console.error('Failed to delete duplicates:', error);
            showError(t('budget', 'Failed to delete duplicates'));
        } finally {
            if (deleteBtn && document.body.contains(deleteBtn)) {
                deleteBtn.disabled = false;
                deleteBtn.textContent = t('budget', 'Delete Selected') + ` (${document.querySelectorAll('.duplicate-checkbox:checked').length})`;
            }
        }
    }
}
