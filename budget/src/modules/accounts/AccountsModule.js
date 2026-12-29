/**
 * Accounts Module - Account management and visualization
 */
import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import { showSuccess, showError, showWarning } from '../../utils/notifications.js';
import { once } from '../../utils/submitGuard.js';
import { confirmDialog, promptDialog } from '../../utils/dialogs.js';
import { setDateValue, clearDateValue } from '../../utils/datepicker.js';
import { downloadTransactionsCsv, isLiabilityType, LIABILITY_ACCOUNT_TYPES } from '../../utils/helpers.js';
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import { openAccounts, usableCategories, categoryTreeOf, isReadOnlyShare } from '../../utils/accounts.js';
import { showLoading, clearLoading, showLoadError } from '../../utils/loading.js';
import { apiFetch, ApiError } from '../../utils/api.js';
import { renderTransactionRow } from '../transactions/transactionRow.js';
import { showRowsOf } from '../../utils/rowsScroll.js';
import { categoryTypeFor } from '../../utils/formSelects.js';
import Chart from '../../utils/chart.js';

// Which account attributes are rendered in the accounts view (tiles + list).
// User-configurable through the gear menu in the accounts header, stored in
// localStorage alongside the grid/list preference.
const ACCOUNTS_DISPLAY_STORAGE_KEY = 'budget-accounts-display';

// `column: true` attributes occupy a column of the list view and can be
// reordered; `fixed: true` ones can't be hidden. Labels are functions so they
// are translated at render time, not at module load.
const ACCOUNT_ATTRIBUTES = [
    { key: 'name', label: () => t('budget', 'Name'), column: true, fixed: true, width: 'minmax(0, 1fr)', mobileWidth: 'minmax(0, 1fr)' },
    { key: 'type', label: () => t('budget', 'Account type'), column: true, width: '120px' },
    { key: 'institution', label: () => t('budget', 'Institution'), column: true, width: '140px' },
    { key: 'accountNumber', label: () => t('budget', 'Account number'), column: true, width: '120px' },
    { key: 'lastReconciled', label: () => t('budget', 'Last reconciled'), column: true, width: '120px' },
    { key: 'balance', label: () => t('budget', 'Balance'), column: true, fixed: true, width: '140px', mobileWidth: '100px' },
    { key: 'convertedBalance', label: () => t('budget', 'Converted balance') },
    { key: 'sparkline', label: () => t('budget', 'Balance trend (tiles only)') },
    { key: 'status', label: () => t('budget', 'Status (tiles only)') }
];
const ACCOUNT_COLUMN_KEYS = ACCOUNT_ATTRIBUTES.filter(a => a.column).map(a => a.key);
// Meta-line attributes of a tile, ordered by the same preference as the list
const ACCOUNT_META_KEYS = ['type', 'institution', 'accountNumber', 'lastReconciled'];
const ACCOUNT_ATTRIBUTE_DEFAULTS = {
    type: true,
    institution: true,
    accountNumber: false,
    lastReconciled: false,
    convertedBalance: true,
    sparkline: true,
    status: true
};
const ACCOUNT_ORDER_DEFAULTS = [...ACCOUNT_COLUMN_KEYS];
const ACCOUNT_SORT_FIELDS = ['name', 'balance', 'type', 'institution', 'lastReconciled', 'created'];
const ACCOUNT_SORT_DEFAULTS = { field: 'name', direction: 'asc' };

// The account page's reconciliation history opens on this many of its
// newest rows; a toggle under the table shows the rest (#418).
const RECON_HISTORY_COLLAPSED_ROWS = 2;

/** The bank details the server masks, and where the account page shows them. */
const BANK_DETAILS = {
    accountNumber: 'account-number',
    routingNumber: 'routing-number',
    iban: 'account-iban',
    sortCode: 'sort-code',
    swiftBic: 'swift-bic',
    walletAddress: 'wallet-address',
};

export default class AccountsModule {
    constructor(app) {
        this.app = app;

        // Account details state
        this.currentAccount = null;
        this.accountTransactions = [];
        this.accountCurrentPage = 1;
        this.accountRowsPerPage = 50;
        this.accountFilters = {};
        this.accountSort = { field: 'date', direction: 'desc' };
        this.accountTotalPages = 1;
        this.accountTotal = 0;
        this.selectedAccountFilterTags = new Set();
        this.allAccountFilterTagSets = null;
    }

    // ============================================
    // State Proxies
    // ============================================

    get accounts() { return this.app.accounts; }
    set accounts(value) { this.app.accounts = value; }

    get categories() { return this.app.categories; }
    get categoryTree() { return this.app.categoryTree; }
    get settings() { return this.app.settings; }
    get data() { return this.app.data; }

    // ============================================
    // Helper Method Proxies
    // ============================================

    formatCurrency(amount, currency = null) {
        return formatters.formatCurrency(amount, currency, this.settings);
    }

    formatDate(date) {
        return formatters.formatDate(date, this.settings);
    }

    getPrimaryCurrency() {
        return this.app.getPrimaryCurrency();
    }

    populateAccountDropdowns() {
        return this.app.populateAccountDropdowns();
    }

    loadTransactions() {
        return this.app.loadTransactions();
    }

    showView(viewName) {
        return this.app.router.showView(viewName);
    }

    hideModals() {
        return this.app.hideModals();
    }

    loadInitialData() {
        return this.app.loadInitialData();
    }

    editTransaction(id) {
        return this.app.editTransaction(id);
    }

    deleteTransaction(id) {
        return this.app.deleteTransaction(id);
    }

    loadAndDisplayTransactionTags() {
        return this.app.loadAndDisplayTransactionTags();
    }

    getSelectedTransactionTags() {
        return this.app.getSelectedTransactionTags();
    }

    saveTransactionTags(transactionId, tagIds) {
        return this.app.saveTransactionTags(transactionId, tagIds);
    }

    setupCategoriesEventListeners() {
        return this.app.setupCategoriesEventListeners();
    }

    renderCategoriesTree() {
        return this.app.renderCategoriesTree();
    }

    loadDashboard() {
        return this.app.loadDashboard();
    }

    // ============================================
    // Accounts Module Methods
    // ============================================

    async loadAccounts() {
        if (this.app.currentView === 'accounts') showLoading('accounts-assets-grid');
        try {
            const [accounts, summary] = await Promise.all([
                apiFetch('/apps/budget/api/accounts'),
                apiFetch('/apps/budget/api/reports/summary').catch(() => null)
            ]);

            // Check if we got a CSRF error instead of accounts
            if (accounts && accounts.message === "CSRF check failed") {
                throw new Error('CSRF check failed - please refresh the page');
            }

            if (!Array.isArray(accounts)) {
                console.error('API returned non-array:', accounts);
                throw new Error('API returned invalid data format');
            }

            // Update the instance accounts array
            this.accounts = accounts;
            // Kept so display-config changes can re-render without refetching
            this.lastAccountsSummary = summary;

            // Render the accounts page with new layout
            this.renderAccountsPage(accounts, summary);

            // Also update account dropdowns
            this.populateAccountDropdowns();
            // Add click handlers for account cards
            this.setupAccountCardClickHandlers();
        } catch (error) {
            console.error('Failed to load accounts:', error);
            clearLoading('accounts-assets-grid');
        }
    }

    renderAccountsPage(accounts, summary = null) {
        // Helper function to get field with both camelCase and snake_case support
        const getField = (obj, camelName, snakeName = null) => {
            if (!snakeName) {
                snakeName = camelName.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
            }
            return obj[camelName] || obj[snakeName] || null;
        };

        // Categorize accounts into assets and liabilities
        const assetTypes = ['checking', 'savings', 'investment', 'cash', 'cryptocurrency', 'money_market'];
        const liabilityTypes = LIABILITY_ACCOUNT_TYPES;

        const assets = accounts.filter(acc => assetTypes.includes(getField(acc, 'type')));
        const liabilities = accounts.filter(acc => liabilityTypes.includes(getField(acc, 'type')));
        // Closed accounts still count in the totals (their balance is zero by
        // rule) but are listed in their own collapsed section (#372).
        const closed = accounts.filter(acc => acc.closed);
        const openAssets = assets.filter(acc => !acc.closed);
        const openLiabilities = liabilities.filter(acc => !acc.closed);

        // Use currency-converted totals from summary if available, otherwise fall back to raw sums
        const primaryCurrency = summary?.baseCurrency || this.getPrimaryCurrency();
        let totalAssets = 0;
        let totalLiabilities = 0;

        if (summary?.totals) {
            totalAssets = summary.totals.totalAssets || 0;
            totalLiabilities = summary.totals.totalLiabilities || 0;
        } else {
            assets.forEach(acc => {
                totalAssets += parseFloat(getField(acc, 'balance')) || 0;
            });
            liabilities.forEach(acc => {
                const balance = parseFloat(getField(acc, 'balance')) || 0;
                totalLiabilities -= balance; // balances are negative when owed, so negate to get positive total
            });
        }

        const netWorth = totalAssets - totalLiabilities;

        // Update summary cards
        const totalAssetsEl = document.getElementById('summary-total-assets');
        const totalLiabilitiesEl = document.getElementById('summary-total-liabilities');
        const netWorthEl = document.getElementById('summary-net-worth');
        const assetsSubtotalEl = document.getElementById('assets-subtotal');
        const liabilitiesSubtotalEl = document.getElementById('liabilities-subtotal');

        if (totalAssetsEl) {
            totalAssetsEl.textContent = this.formatCurrency(totalAssets, primaryCurrency);
            totalAssetsEl.classList.toggle('positive', totalAssets >= 0);
            totalAssetsEl.classList.toggle('negative', totalAssets < 0);
        }
        if (totalLiabilitiesEl) {
            totalLiabilitiesEl.textContent = this.formatCurrency(totalLiabilities, primaryCurrency);
            totalLiabilitiesEl.classList.toggle('positive', totalLiabilities <= 0);
            totalLiabilitiesEl.classList.toggle('negative', totalLiabilities > 0);
        }
        if (netWorthEl) {
            netWorthEl.textContent = this.formatCurrency(netWorth, primaryCurrency);
            netWorthEl.classList.toggle('positive', netWorth >= 0);
            netWorthEl.classList.toggle('negative', netWorth < 0);
        }
        if (assetsSubtotalEl) {
            assetsSubtotalEl.textContent = this.formatCurrency(totalAssets, primaryCurrency);
            assetsSubtotalEl.classList.toggle('positive', totalAssets >= 0);
            assetsSubtotalEl.classList.toggle('negative', totalAssets < 0);
        }
        if (liabilitiesSubtotalEl) {
            liabilitiesSubtotalEl.textContent = this.formatCurrency(totalLiabilities, primaryCurrency);
            liabilitiesSubtotalEl.classList.toggle('positive', totalLiabilities <= 0);
            liabilitiesSubtotalEl.classList.toggle('negative', totalLiabilities > 0);
        }

        // Show warning for accounts with unconvertible currencies
        const warningEl = document.getElementById('accounts-conversion-warning');
        if (warningEl) {
            const unconverted = summary?.unconvertedCurrencies || [];
            if (unconverted.length > 0) {
                warningEl.textContent = t('budget', 'Accounts in {currencies} are excluded from totals because exchange rates are unavailable. Add rates in Settings > Exchange Rates.', { currencies: unconverted.join(', ') });
                warningEl.style.display = 'block';
            } else {
                warningEl.style.display = 'none';
            }
        }

        // Render account cards/rows for each section
        const viewMode = this.getAccountsViewMode();
        const { attributes, order, sort } = this.getAccountsDisplayConfig();
        const renderFn = viewMode === 'list'
            ? (account) => this.renderAccountRow(account, getField, attributes, order)
            : (account) => this.renderAccountCard(account, getField, attributes, order);

        const sortedAssets = this.sortAccountsForDisplay(openAssets, getField, sort);
        const sortedLiabilities = this.sortAccountsForDisplay(openLiabilities, getField, sort);
        const sortedClosed = this.sortAccountsForDisplay(closed, getField, sort);

        const assetsGrid = document.getElementById('accounts-assets-grid');
        const liabilitiesGrid = document.getElementById('accounts-liabilities-grid');
        const assetsSection = document.getElementById('accounts-assets-section');
        const liabilitiesSection = document.getElementById('accounts-liabilities-section');
        const closedGrid = document.getElementById('accounts-closed-grid');
        const closedSection = document.getElementById('accounts-closed-section');

        // Toggle grid/list CSS class + publish the list column template
        const rowColumns = this.buildAccountRowColumns(attributes, order);
        [assetsGrid, liabilitiesGrid, closedGrid].forEach(el => {
            if (el) {
                el.classList.toggle('accounts-grid', viewMode === 'grid');
                el.classList.toggle('accounts-list', viewMode === 'list');
                el.style.setProperty('--account-row-cols', rowColumns.full);
                el.style.setProperty('--account-row-cols-mobile', rowColumns.mobile);
            }
        });

        if (assetsGrid) {
            if (sortedAssets.length > 0) {
                assetsGrid.innerHTML = sortedAssets.map(renderFn).join('');
                assetsSection.style.display = 'block';
            } else {
                assetsGrid.innerHTML = '<div class="accounts-empty-state">' + t('budget', 'No asset accounts yet') + '</div>';
            }
        }

        if (liabilitiesGrid) {
            if (sortedLiabilities.length > 0) {
                liabilitiesGrid.innerHTML = sortedLiabilities.map(renderFn).join('');
                liabilitiesSection.style.display = 'block';
            } else {
                liabilitiesSection.style.display = 'none';
            }
        }

        if (closedGrid && closedSection) {
            if (sortedClosed.length > 0) {
                closedGrid.innerHTML = sortedClosed.map(renderFn).join('');
                const closedTitle = document.getElementById('accounts-closed-title');
                if (closedTitle) {
                    closedTitle.textContent = t('budget', 'Closed accounts ({count})', { count: sortedClosed.length });
                }
                closedSection.style.display = 'block';
            } else {
                closedGrid.innerHTML = '';
                closedSection.style.display = 'none';
            }
        }

        // Load sparklines asynchronously (tiles only, and only when enabled)
        if (viewMode !== 'list' && attributes.sparkline) {
            this.loadAccountSparklines(accounts);
        }
    }

    // ============================================
    // Accounts display configuration
    // ============================================

    /**
     * Read the accounts display preferences (visible attributes + ordering),
     * merged over the defaults so a partial/legacy payload stays usable.
     */
    getAccountsDisplayConfig() {
        let stored = {};
        try {
            stored = JSON.parse(localStorage.getItem(ACCOUNTS_DISPLAY_STORAGE_KEY) || '{}') || {};
        } catch (error) {
            stored = {};
        }

        const attributes = { ...ACCOUNT_ATTRIBUTE_DEFAULTS };
        Object.keys(ACCOUNT_ATTRIBUTE_DEFAULTS).forEach(key => {
            if (typeof stored.attributes?.[key] === 'boolean') {
                attributes[key] = stored.attributes[key];
            }
        });

        // Keep only known keys, then append any column the stored order predates
        const storedOrder = Array.isArray(stored.order) ? stored.order : [];
        const order = storedOrder.filter((key, index) =>
            ACCOUNT_COLUMN_KEYS.includes(key) && storedOrder.indexOf(key) === index
        );
        ACCOUNT_ORDER_DEFAULTS.forEach(key => {
            if (!order.includes(key)) order.push(key);
        });

        const sort = { ...ACCOUNT_SORT_DEFAULTS };
        if (ACCOUNT_SORT_FIELDS.includes(stored.sort?.field)) {
            sort.field = stored.sort.field;
        }
        if (stored.sort?.direction === 'desc' || stored.sort?.direction === 'asc') {
            sort.direction = stored.sort.direction;
        }

        return { attributes, order, sort };
    }

    setAccountsDisplayConfig(config) {
        try {
            localStorage.setItem(ACCOUNTS_DISPLAY_STORAGE_KEY, JSON.stringify(config));
        } catch (error) {
            console.error('Failed to save accounts display preferences:', error);
        }
    }

    resetAccountsDisplayConfig() {
        try {
            localStorage.removeItem(ACCOUNTS_DISPLAY_STORAGE_KEY);
        } catch (error) {
            console.error('Failed to reset accounts display preferences:', error);
        }
    }

    /**
     * Re-render the accounts page from cached data (no refetch) after a
     * display-config change.
     */
    rerenderAccounts() {
        if (!Array.isArray(this.accounts)) {
            return this.loadAccounts();
        }
        this.renderAccountsPage(this.accounts, this.lastAccountsSummary || null);
        this.setupAccountCardClickHandlers();
    }

    sortAccountsForDisplay(accounts, getField, sort) {
        const direction = sort.direction === 'desc' ? -1 : 1;

        const textKey = (account) => {
            switch (sort.field) {
                case 'type':
                    return this.getAccountTypeInfo(getField(account, 'type') || 'unknown').label || '';
                case 'institution':
                    return getField(account, 'institution') || '';
                case 'lastReconciled':
                    return this.accountField(account, 'lastReconciled') || '';
                case 'created':
                    return this.accountField(account, 'createdAt') || '';
                default:
                    return getField(account, 'name') || '';
            }
        };

        return [...accounts].sort((a, b) => {
            if (sort.field === 'balance') {
                const diff = (parseFloat(getField(a, 'balance')) || 0) - (parseFloat(getField(b, 'balance')) || 0);
                if (diff !== 0) return diff * direction;
            } else {
                const aKey = textKey(a);
                const bKey = textKey(b);
                // Accounts missing the sort attribute always sink to the bottom
                if (aKey === '' || bKey === '') {
                    if (aKey !== bKey) return aKey === '' ? 1 : -1;
                } else {
                    const cmp = aKey.localeCompare(bKey, undefined, { numeric: true, sensitivity: 'base' });
                    if (cmp !== 0) return cmp * direction;
                }
            }
            // Stable tie-break so equal keys keep a predictable order
            return (getField(a, 'name') || '').localeCompare(getField(b, 'name') || '');
        });
    }

    /**
     * Columns that renderAccountRow() actually emits, in display order.
     */
    visibleAccountColumns(attributes, order) {
        return order
            .map(key => ACCOUNT_ATTRIBUTES.find(attr => attr.key === key))
            .filter(attr => attr && (attr.fixed || attributes[attr.key]));
    }

    /**
     * Grid templates for list rows, matching the cells rendered by
     * renderAccountRow(). Published as --account-row-cols(-mobile) on the
     * container. The narrow template keeps only the columns the ≤900px media
     * query leaves visible.
     */
    buildAccountRowColumns(attributes, order) {
        const visible = this.visibleAccountColumns(attributes, order);
        // Leading 28px track is the bulk-selection checkbox (#381).
        return {
            full: ['28px', '36px', ...visible.map(attr => attr.width), '80px'].join(' '),
            mobile: ['28px', '36px', ...visible.filter(attr => attr.mobileWidth).map(attr => attr.mobileWidth), '70px'].join(' ')
        };
    }

    /**
     * camelCase/snake_case tolerant field read.
     *
     * Deliberately not the local getField() closure: minification renames that
     * to a single letter, and xgettext then mistakes `t(obj, 'fieldName')` in
     * the bundle for a translation call and dumps the field name into the .pot.
     */
    accountField(account, camelName) {
        const snakeName = camelName.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
        return account[camelName] || account[snakeName] || null;
    }

    formatLastReconciled(account) {
        const value = this.accountField(account, 'lastReconciled');
        return value ? this.formatDate(value) : t('budget', 'Never reconciled');
    }

    renderAccountCard(account, getField, attributes = ACCOUNT_ATTRIBUTE_DEFAULTS, order = ACCOUNT_ORDER_DEFAULTS) {
        const accountType = getField(account, 'type') || 'unknown';
        const accountName = getField(account, 'name') || t('budget', 'Unnamed Account');
        const accountBalance = parseFloat(getField(account, 'balance')) || 0;
        const accountCurrency = getField(account, 'currency') || this.getPrimaryCurrency();
        const accountId = getField(account, 'id') || 0;
        const institution = getField(account, 'institution') || '';
        const accountNumber = this.accountField(account, 'accountNumber') || '';

        const typeInfo = this.getAccountTypeInfo(accountType);
        const healthStatus = this.getAccountHealthStatus(account);

        // For liabilities: negative = you owe (red), positive = overpayment/credit (green), zero = paid off
        const isLiability = ['credit_card', 'loan', 'mortgage', 'line_of_credit'].includes(accountType);
        const displayBalance = isLiability ? Math.abs(accountBalance) : accountBalance;
        const balanceClass = isLiability
            ? (accountBalance <= 0 ? 'negative' : 'positive')
            : (accountBalance >= 0 ? 'positive' : 'negative');
        const balanceLabel = isLiability
            ? (accountBalance < 0 ? t('budget', 'Owed') : accountBalance > 0 ? t('budget', 'Credit') : t('budget', 'Balance'))
            : t('budget', 'Balance');

        // Tiles show the same attributes in the same order as the list columns
        const metaItems = {
            type: () => `<span class="account-type-badge">${typeInfo.label}</span>`,
            institution: () => (institution ? `<span class="account-institution">${dom.escapeHtml(institution)}</span>` : ''),
            accountNumber: () => (accountNumber ? `<span class="account-number">${dom.escapeHtml(accountNumber)}</span>` : ''),
            lastReconciled: () => `<span class="account-reconciled">${this.formatLastReconciled(account)}</span>`
        };

        return `
            <div class="account-card${account.closed ? ' is-closed' : ''}" data-type="${accountType}" data-account-id="${accountId}" tabindex="0">
                ${account._shared ? '' : this.renderAccountSelectCheckbox(accountId)}
                <div class="account-card-header">
                    <div class="account-icon" style="background-color: ${typeInfo.color};">
                        <span class="${typeInfo.icon}" aria-hidden="true"></span>
                    </div>
                    <div class="account-details">
                        <h3 class="account-name">${dom.escapeHtml(accountName)}</h3>
                        <div class="account-meta">
                            ${account.closed ? `<span class="account-closed-badge" title="${t('budget', 'Closed: history kept, no new activity')}">${t('budget', 'Closed')}</span>` : ''}
                            ${account.excludedFromReports ? `<span class="account-excluded-badge" title="${t('budget', 'Excluded from reports, dashboard & forecast')}">${t('budget', 'Excluded')}</span>` : ''}
                            ${account.excludedFromBudget ? `<span class="account-excluded-badge" title="${t('budget', 'Spending in this account does not count towards budgets')}">${t('budget', 'Not in budgets')}</span>` : ''}
                            ${order.filter(key => ACCOUNT_META_KEYS.includes(key) && attributes[key]).map(key => metaItems[key]()).join('')}
                        </div>
                    </div>
                </div>

                <div class="account-card-balance">
                    <div class="balance-info">
                        <span class="balance-label">${balanceLabel}</span>
                        <span class="balance-amount ${balanceClass}">
                            ${this.formatCurrency(displayBalance, accountCurrency)}
                        </span>
                        ${attributes.convertedBalance && account.convertedBalance != null ? `<span class="balance-converted">\u2248 ${this.formatCurrency(isLiability ? Math.abs(account.convertedBalance) : account.convertedBalance, account.baseCurrency)}</span>` : ''}
                    </div>
                    ${attributes.sparkline ? `
                    <div class="account-sparkline" data-account-id="${accountId}">
                        <svg viewBox="0 0 80 32" preserveAspectRatio="none">
                            <path class="sparkline-path neutral" d="M0,16 L80,16"></path>
                        </svg>
                    </div>` : ''}
                </div>

                <div class="account-card-footer">
                    ${attributes.status ? `
                    <div class="account-status">
                        <span class="account-status-dot ${healthStatus.class}"></span>
                        <span>${healthStatus.tooltip}</span>
                    </div>` : '<div class="account-status-placeholder"></div>'}
                    <div class="account-actions">
                        ${isReadOnlyShare(account) ? '' : `<button class="account-action-btn edit-btn edit-account-btn" data-account-id="${accountId}" title="${t('budget', 'Edit Account')}" aria-label="${t('budget', 'Edit Account')}">
                            <span class="icon-rename" aria-hidden="true"></span>
                        </button>`}
                        ${account._shared ? '' : `<button class="account-action-btn delete-btn delete-account-btn" data-account-id="${accountId}" title="${t('budget', 'Delete Account')}" aria-label="${t('budget', 'Delete Account')}">
                            <span class="icon-delete" aria-hidden="true"></span>
                        </button>`}
                    </div>
                </div>
            </div>
        `;
    }

    renderAccountRow(account, getField, attributes = ACCOUNT_ATTRIBUTE_DEFAULTS, order = ACCOUNT_ORDER_DEFAULTS) {
        const accountType = getField(account, 'type') || 'unknown';
        const accountName = getField(account, 'name') || t('budget', 'Unnamed Account');
        const accountBalance = parseFloat(getField(account, 'balance')) || 0;
        const accountCurrency = getField(account, 'currency') || this.getPrimaryCurrency();
        const accountId = getField(account, 'id') || 0;
        const institution = getField(account, 'institution') || '';
        const accountNumber = this.accountField(account, 'accountNumber') || '';

        const typeInfo = this.getAccountTypeInfo(accountType);
        const isLiability = ['credit_card', 'loan', 'mortgage', 'line_of_credit'].includes(accountType);
        const displayBalance = isLiability ? Math.abs(accountBalance) : accountBalance;
        const balanceClass = isLiability
            ? (accountBalance <= 0 ? 'negative' : 'positive')
            : (accountBalance >= 0 ? 'positive' : 'negative');

        const cells = {
            name: () => `<div class="account-row-name">${dom.escapeHtml(accountName)}${account.closed ? ` <span class="account-closed-badge">${t('budget', 'Closed')}</span>` : ''}</div>`,
            type: () => `<div class="account-row-type">${typeInfo.label}</div>`,
            institution: () => `<div class="account-row-institution">${dom.escapeHtml(institution) || '—'}</div>`,
            accountNumber: () => `<div class="account-row-number">${dom.escapeHtml(accountNumber) || '—'}</div>`,
            lastReconciled: () => `<div class="account-row-reconciled">${this.formatLastReconciled(account)}</div>`,
            balance: () => `<div class="account-row-balance ${balanceClass}">
                    ${this.formatCurrency(displayBalance, accountCurrency)}
                    ${attributes.convertedBalance && account.convertedBalance != null ? `<span class="account-row-converted">≈ ${this.formatCurrency(isLiability ? Math.abs(account.convertedBalance) : account.convertedBalance, account.baseCurrency)}</span>` : ''}
                </div>`
        };

        return `
            <div class="account-row${account.closed ? ' is-closed' : ''}" data-type="${accountType}" data-account-id="${accountId}">
                <div class="account-row-select">${account._shared ? '' : this.renderAccountSelectCheckbox(accountId)}</div>
                <div class="account-row-icon" style="background-color: ${typeInfo.color};">
                    <span class="${typeInfo.icon}" aria-hidden="true"></span>
                </div>
                ${this.visibleAccountColumns(attributes, order).map(attr => cells[attr.key]()).join('')}
                <div class="account-row-actions">
                    ${isReadOnlyShare(account) ? '' : `<button class="account-action-btn edit-btn edit-account-btn" data-account-id="${accountId}" title="${t('budget', 'Edit')}" aria-label="${t('budget', 'Edit')}">
                        <span class="icon-rename" aria-hidden="true"></span>
                    </button>`}
                    ${account._shared ? '' : `<button class="account-action-btn delete-btn delete-account-btn" data-account-id="${accountId}" title="${t('budget', 'Delete')}" aria-label="${t('budget', 'Delete')}">
                        <span class="icon-delete" aria-hidden="true"></span>
                    </button>`}
                </div>
            </div>
        `;
    }

    // ============================================
    // Bulk account selection (#381)
    // ============================================

    /**
     * The tick box that puts an account in the bulk selection.
     *
     * Rendered into the markup rather than restored afterwards because both
     * grids are rebuilt wholesale on every load — a box wired up after the
     * fact would lose its state on the next refresh.
     */
    renderAccountSelectCheckbox(accountId) {
        const checked = this.selectedAccountIds?.has(accountId) ? ' checked' : '';
        return `<input type="checkbox" class="account-select-checkbox" data-account-id="${accountId}"
                    aria-label="${t('budget', 'Select account')}"${checked}>`;
    }

    /**
     * Wire the selection once, by delegation: the boxes themselves come and go
     * with every render.
     */
    setupAccountsBulkActions() {
        if (!this.selectedAccountIds) this.selectedAccountIds = new Set();

        const view = document.getElementById('accounts-view');
        if (view && !view._bulkWired) {
            view._bulkWired = true;
            view.addEventListener('change', (e) => {
                const box = e.target.closest?.('.account-select-checkbox');
                if (!box) return;
                const id = parseInt(box.dataset.accountId);
                if (box.checked) this.selectedAccountIds.add(id);
                else this.selectedAccountIds.delete(id);
                this.updateBulkAccountActions();
            });
        }

        const deleteBtn = document.getElementById('accounts-bulk-delete-btn');
        if (deleteBtn && !deleteBtn._bulkWired) {
            deleteBtn._bulkWired = true;
            deleteBtn.addEventListener('click', () => this.bulkDeleteAccounts());
        }

        const clearBtn = document.getElementById('accounts-clear-selection-btn');
        if (clearBtn && !clearBtn._bulkWired) {
            clearBtn._bulkWired = true;
            clearBtn.addEventListener('click', () => this.clearAccountSelection());
        }

        this.updateBulkAccountActions();
    }

    updateBulkAccountActions() {
        const toolbar = document.getElementById('accounts-bulk-toolbar');
        const countSpan = document.getElementById('accounts-bulk-count');
        const count = this.selectedAccountIds ? this.selectedAccountIds.size : 0;

        if (toolbar) toolbar.style.display = count > 0 ? 'flex' : 'none';
        if (countSpan) countSpan.textContent = n('budget', '%n selected', '%n selected', count);
    }

    clearAccountSelection() {
        this.selectedAccountIds?.clear();
        document.querySelectorAll('.account-select-checkbox').forEach(box => {
            box.checked = false;
        });
        this.updateBulkAccountActions();
    }

    /**
     * POST the whole selection in one request. Deliberately not a loop over the
     * single-account endpoint: that is rate limited to 10 calls a minute and an
     * account holding rows costs two of them, so clearing twenty would stall
     * partway through with no way to tell what had gone.
     */
    _sendBulkAccountDelete(ids, deleteTransactions) {
        return apiFetch('/apps/budget/api/accounts/bulk-delete', {
            method: 'POST',
            body: { ids, deleteTransactions },
            errorMessage: t('budget', 'Failed to delete accounts'),
        });
    }

    async bulkDeleteAccounts() {
        const ids = [...(this.selectedAccountIds || [])];
        if (ids.length === 0) return;

        if (!await confirmDialog(
            n('budget',
                'Delete %n account? Accounts that still have transactions are kept back and asked about separately.',
                'Delete %n accounts? Accounts that still have transactions are kept back and asked about separately.',
                ids.length)
                + '\n\n' + t('budget', 'Any bills, transfers or recurring income that use them are switched off.'),
            { destructive: true }
        )) {
            return;
        }

        try {
            // First pass clears what is already empty and reports the rest.
            let result = await this._readBulkResult(await this._sendBulkAccountDelete(ids, false));
            let deleted = result.deleted.length;
            let deletedTransactions = result.deletedTransactions || 0;
            const errors = [...result.errors];

            result.deleted.forEach(id => this.selectedAccountIds.delete(id));

            // Second pass, asked as its own question: these accounts have
            // ledgers, and the dialog names them and totals the rows rather
            // than saying "some" of anything.
            if (result.blocked.length > 0) {
                const names = result.blocked.map(a => a.name).join(', ');
                const rows = result.blocked.reduce((sum, a) => sum + (a.transactionCount || 0), 0);
                const question = n('budget',
                    '%n account still has transactions: {names}. Delete it along with its {rows} transaction(s)? This cannot be undone.',
                    '%n accounts still have transactions: {names}. Delete them along with their {rows} transaction(s)? This cannot be undone.',
                    result.blocked.length,
                    { names, rows });

                if (await confirmDialog(question, { destructive: true })) {
                    const blockedIds = result.blocked.map(a => a.id);
                    const second = await this._readBulkResult(await this._sendBulkAccountDelete(blockedIds, true));
                    deleted += second.deleted.length;
                    deletedTransactions += second.deletedTransactions || 0;
                    errors.push(...second.errors);
                    second.deleted.forEach(id => this.selectedAccountIds.delete(id));
                }
            }

            if (deleted > 0) {
                showSuccess(deletedTransactions > 0
                    ? n('budget',
                        '%n account and {count} transaction(s) deleted',
                        '%n accounts and {count} transaction(s) deleted',
                        deleted, { count: deletedTransactions })
                    : n('budget', '%n account deleted', '%n accounts deleted', deleted));
            }
            if (errors.length > 0) {
                showError(t('budget', 'Failed to delete: {errors}', {
                    errors: errors.map(e => e.error).join(', ')
                }));
            }

            await this.loadAccounts();
            await this.loadInitialData();
            this.updateBulkAccountActions();

            if (window.location.hash === '' || window.location.hash === '#/dashboard') {
                await this.app.loadDashboard();
            }
        } catch (error) {
            console.error('Failed to delete accounts:', error);
            showError(t('budget', 'Failed to delete accounts: {error}', { error: error.message }));
        }
    }

    _readBulkResult(body) {
        body = body || {};
        return {
            deleted: body.deleted || [],
            blocked: body.blocked || [],
            errors: body.errors || [],
            deletedTransactions: body.deletedTransactions || 0,
        };
    }

    getAccountsViewMode() {
        return localStorage.getItem('budget-accounts-view') || 'grid';
    }

    setAccountsViewMode(mode) {
        localStorage.setItem('budget-accounts-view', mode);
    }

    /**
     * Wire the accounts display gear menu (attribute toggles + ordering).
     * Called once during app setup.
     */
    setupAccountsDisplayConfigUI() {
        const btn = document.getElementById('accounts-config-btn');
        const dropdown = document.getElementById('accounts-config-dropdown');
        if (!btn || !dropdown) return;

        this.syncAccountsDisplayConfigUI();

        const close = () => {
            dropdown.style.display = 'none';
            btn.setAttribute('aria-expanded', 'false');
        };

        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const isVisible = dropdown.style.display !== 'none';
            dropdown.style.display = isVisible ? 'none' : 'block';
            btn.setAttribute('aria-expanded', isVisible ? 'false' : 'true');
        });

        document.addEventListener('click', (e) => {
            if (!btn.contains(e.target) && !dropdown.contains(e.target)) {
                close();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && dropdown.style.display !== 'none') {
                close();
            }
        });

        // Attribute rows are re-rendered on every change, so the toggle and
        // drag handlers are delegated from the two containers.
        ['accounts-attr-list', 'accounts-attr-extras'].forEach(id => {
            document.getElementById(id)?.addEventListener('change', (e) => {
                const checkbox = e.target.closest('.account-attr-toggle');
                if (!checkbox) return;
                const config = this.getAccountsDisplayConfig();
                config.attributes[checkbox.dataset.attr] = checkbox.checked;
                this.setAccountsDisplayConfig(config);
                this.rerenderAccounts();
            });
        });

        this.setupAccountsAttributeDragAndDrop();

        ['accounts-sort-field', 'accounts-sort-direction'].forEach(id => {
            document.getElementById(id)?.addEventListener('change', () => {
                const config = this.getAccountsDisplayConfig();
                config.sort = {
                    field: document.getElementById('accounts-sort-field')?.value || ACCOUNT_SORT_DEFAULTS.field,
                    direction: document.getElementById('accounts-sort-direction')?.value || ACCOUNT_SORT_DEFAULTS.direction
                };
                this.setAccountsDisplayConfig(config);
                this.rerenderAccounts();
            });
        });

        document.getElementById('accounts-config-reset')?.addEventListener('click', (e) => {
            e.preventDefault();
            this.resetAccountsDisplayConfig();
            this.syncAccountsDisplayConfigUI();
            this.rerenderAccounts();
        });
    }

    syncAccountsDisplayConfigUI() {
        const { sort } = this.getAccountsDisplayConfig();

        this.renderAccountsAttributeList();

        const fieldSelect = document.getElementById('accounts-sort-field');
        const dirSelect = document.getElementById('accounts-sort-direction');
        if (fieldSelect) fieldSelect.value = sort.field;
        if (dirSelect) dirSelect.value = sort.direction;
    }

    /**
     * Render the attribute rows of the config dropdown: the reorderable list
     * columns first, then the attributes that have no column of their own.
     */
    renderAccountsAttributeList() {
        const list = document.getElementById('accounts-attr-list');
        const extras = document.getElementById('accounts-attr-extras');
        if (!list || !extras) return;

        const { attributes, order } = this.getAccountsDisplayConfig();

        const row = (attr, draggable) => {
            const checked = attr.fixed || attributes[attr.key] ? 'checked' : '';
            const disabled = attr.fixed ? 'disabled' : '';
            const title = attr.fixed ? ` title="${t('budget', 'Always shown')}"` : '';
            return `
                <div class="accounts-attr-row" data-attr="${attr.key}" ${draggable ? 'draggable="true" tabindex="0"' : ''}>
                    ${draggable ? `<span class="accounts-attr-grip" aria-hidden="true">⠿</span>` : '<span class="accounts-attr-grip-spacer"></span>'}
                    <label${title}>
                        <input type="checkbox" class="account-attr-toggle" data-attr="${attr.key}" ${checked} ${disabled}>
                        <span>${attr.label()}</span>
                    </label>
                </div>
            `;
        };

        list.innerHTML = order
            .map(key => ACCOUNT_ATTRIBUTES.find(attr => attr.key === key))
            .filter(Boolean)
            .map(attr => row(attr, true))
            .join('');

        extras.innerHTML = ACCOUNT_ATTRIBUTES
            .filter(attr => !attr.column)
            .map(attr => row(attr, false))
            .join('');
    }

    /**
     * Drag (or Alt+Arrow) reordering of the list columns. Handlers are bound
     * once to the container; rows are moved in the DOM while dragging and the
     * resulting order is persisted on drop.
     */
    setupAccountsAttributeDragAndDrop() {
        const list = document.getElementById('accounts-attr-list');
        if (!list) return;

        const persistOrder = () => {
            const config = this.getAccountsDisplayConfig();
            config.order = [...list.querySelectorAll('.accounts-attr-row')].map(el => el.dataset.attr);
            this.setAccountsDisplayConfig(config);
            this.rerenderAccounts();
        };

        list.addEventListener('dragstart', (e) => {
            const row = e.target.closest('.accounts-attr-row');
            if (!row) return;
            row.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            // Firefox ignores a drag that carries no payload
            e.dataTransfer.setData('text/plain', row.dataset.attr);
        });

        list.addEventListener('dragover', (e) => {
            const dragging = list.querySelector('.dragging');
            if (!dragging) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';

            const after = [...list.querySelectorAll('.accounts-attr-row:not(.dragging)')]
                .find(row => e.clientY < row.getBoundingClientRect().top + row.offsetHeight / 2);
            if (after) {
                list.insertBefore(dragging, after);
            } else {
                list.appendChild(dragging);
            }
        });

        list.addEventListener('drop', (e) => e.preventDefault());

        list.addEventListener('dragend', (e) => {
            const row = e.target.closest('.accounts-attr-row');
            if (!row) return;
            row.classList.remove('dragging');
            persistOrder();
        });

        // Keyboard equivalent, so reordering doesn't require a pointer
        list.addEventListener('keydown', (e) => {
            if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
            const row = e.target.closest('.accounts-attr-row');
            if (!row) return;
            e.preventDefault();

            if (e.key === 'ArrowUp' && row.previousElementSibling) {
                list.insertBefore(row, row.previousElementSibling);
            } else if (e.key === 'ArrowDown' && row.nextElementSibling) {
                list.insertBefore(row.nextElementSibling, row);
            } else {
                return;
            }
            row.focus();
            persistOrder();
        });
    }

    /**
     * Each tile's balance trend: the account's daily balances over the last
     * week, as the server works them out for the dashboard's account chart
     * (signed, scheduled rows left out, shared accounts included). This
     * used to query the transactions list with parameter names it doesn't
     * read and wait for an array it never sends, so no line was drawn.
     */
    async loadAccountSparklines(accounts) {
        for (const account of accounts) {
            try {
                const accountId = account.id || account.Id;
                if (!accountId) continue;

                const history = await apiFetch(`/apps/budget/api/accounts/${accountId}/balance-history?days=7`)
                    .catch(() => null);
                if (!Array.isArray(history)) continue;

                this.renderSparkline(accountId, history.map(day => parseFloat(day.balance) || 0));
            } catch (error) {
                console.error(`Failed to load sparkline for account ${account.id}:`, error);
            }
        }
    }

    renderSparkline(accountId, balances) {
        const sparklineEl = document.querySelector(`.account-sparkline[data-account-id="${accountId}"] svg`);
        if (!sparklineEl || balances.length < 2) return;

        const width = 80;
        const height = 32;
        const padding = 2;

        // Find min and max for scaling
        const min = Math.min(...balances);
        const max = Math.max(...balances);
        const range = max - min || 1;

        // Generate path points
        const points = balances.map((val, i) => {
            const x = padding + (i / (balances.length - 1)) * (width - padding * 2);
            const y = padding + (1 - (val - min) / range) * (height - padding * 2);
            return `${x},${y}`;
        });

        const pathD = `M${points.join(' L')}`;

        // Determine trend color
        const trend = balances[balances.length - 1] - balances[0];
        const trendClass = trend > 0 ? 'positive' : (trend < 0 ? 'negative' : 'neutral');

        sparklineEl.innerHTML = `<path class="sparkline-path ${trendClass}" d="${pathD}"></path>`;
    }

    setupAccountCardClickHandlers() {
        document.querySelectorAll('.account-card, .account-row').forEach(el => {
            el.addEventListener('click', (e) => {
                // Don't trigger if clicking on action buttons, or on the bulk
                // selection tick box — opening the account would replace this
                // view and lose the selection being built up (#381).
                if (e.target.closest('.account-actions, .account-row-actions, button, .account-select-checkbox')) {
                    return;
                }
                const accountId = parseInt(el.dataset.accountId);
                if (accountId) {
                    this.showAccountDetails(accountId);
                }
            });
        });
    }

    async showAccountDetails(accountId) {
        try {
            // Find the account in our cached data
            const account = this.accounts.find(acc => acc.id === accountId);
            if (!account) {
                throw new Error('Account not found');
            }

            // Hide accounts list and show account details
            document.getElementById('accounts-view').style.display = 'none';
            document.getElementById('account-details-view').style.display = 'block';

            // Store current account for context
            this.currentAccount = account;

            // Populate account overview
            this.populateAccountOverview(account);

            // Initialize account-specific state for fresh view
            this.accountCurrentPage = 1;
            this.accountRowsPerPage = 50;
            this.accountFilters = {};
            this.accountSort = { field: 'date', direction: 'desc' };
            this.showAccountSort();

            // Load account transactions and metrics
            await this.loadAccountTransactions(accountId);
            await this.loadAccountMetrics(accountId);
            this.loadReconciliationHistory(accountId);
            this.loadBalanceHistory(accountId);

            // Setup account details event listeners
            this.setupAccountDetailsEventListeners();

        } catch (error) {
            console.error('Failed to show account details:', error);
            showError(t('budget', 'Failed to load account details'));
        }
    }

    /**
     * Refresh the current account view with updated data
     * Called after transactions are created/updated/deleted
     */
    async refreshCurrentAccountView() {
        if (!this.currentAccount) {
            return; // Not viewing an account details page
        }

        // Find updated account data from the accounts array
        const updatedAccount = this.accounts.find(acc => acc.id === this.currentAccount.id);
        if (!updatedAccount) {
            console.warn('Current account no longer exists');
            return;
        }

        // Update the reference
        this.currentAccount = updatedAccount;

        // Re-render the account overview with fresh data
        this.populateAccountOverview(updatedAccount);

        // Reload transactions to show the newly added/updated transaction,
        // and the figures above them that it changes
        await Promise.all([
            this.loadAccountTransactions(updatedAccount.id),
            this.loadAccountMetrics(updatedAccount.id),
            this.loadBalanceHistory(updatedAccount.id),
        ]);
    }

    populateAccountOverview(account) {
        // Update title and breadcrumb
        document.getElementById('account-details-title').textContent = account.name;

        // Get account type info
        const typeInfo = this.getAccountTypeInfo(account.type);
        const healthStatus = this.getAccountHealthStatus(account);

        // Update account header
        const typeIcon = document.getElementById('account-type-icon');
        if (typeIcon) {
            typeIcon.className = `account-type-icon ${typeInfo.icon}`;
            typeIcon.style.color = typeInfo.color;
        }

        document.getElementById('account-display-name').textContent = account.name;
        document.getElementById('account-type-label').textContent = typeInfo.label;

        // A closed account keeps its history but takes nothing new, so the
        // badge goes on and the actions that would add to it go away (#372).
        const closedBadge = document.getElementById('account-closed-badge');
        if (closedBadge) closedBadge.style.display = account.closed ? 'inline-flex' : 'none';
        const reconcileBtn = document.getElementById('reconcile-account-btn');
        // An account shared with you read-only takes no changes: no edit,
        // reconciling or new transactions, all refused by the server
        const readOnly = isReadOnlyShare(account);
        if (reconcileBtn) reconcileBtn.style.display = account.closed || readOnly ? 'none' : '';
        const editBtn = document.getElementById('edit-account-btn');
        if (editBtn) editBtn.style.display = readOnly ? 'none' : '';
        const addTransactionBtn = document.getElementById('account-add-transaction-btn');
        if (addTransactionBtn) addTransactionBtn.style.display = readOnly ? 'none' : '';
        // An import runs as you, not as the account's owner, so an import
        // into any account shared with you fails
        const importBtn = document.getElementById('account-import-btn');
        if (importBtn) importBtn.style.display = account._shared ? 'none' : '';

        const institutionEl = document.getElementById('account-institution');
        if (account.institution) {
            institutionEl.textContent = account.institution;
            institutionEl.style.display = 'inline';
        } else {
            institutionEl.style.display = 'none';
        }

        // Update health indicator
        const healthIndicator = document.getElementById('account-health-indicator');
        if (healthIndicator) {
            healthIndicator.className = `health-indicator ${healthStatus.class}`;
            if (healthStatus.tooltip) {
                healthIndicator.title = healthStatus.tooltip;
            }
        }

        // Update balance information
        const currentBalance = account.balance || 0;
        const currency = account.currency || this.getPrimaryCurrency();
        const isLiabilityAccount = ['credit_card', 'loan', 'mortgage', 'line_of_credit'].includes(account.type);
        const displayBalance = isLiabilityAccount ? Math.abs(currentBalance) : currentBalance;

        document.getElementById('account-current-balance').textContent = this.formatCurrency(displayBalance, currency);
        document.getElementById('account-current-balance').className = `balance-amount ${isLiabilityAccount ? (currentBalance < 0 ? 'negative' : 'positive') : (currentBalance >= 0 ? 'positive' : 'negative')}`;

        // Calculate available balance. What a card owes is negative, so one in
        // credit has more than its limit to spend.
        let availableBalance = currentBalance;
        const hasCreditLimit = account.type === 'credit_card' && !!account.creditLimit;
        if (hasCreditLimit) {
            availableBalance = account.creditLimit + currentBalance;
            // Show credit info
            document.getElementById('credit-info').style.display = 'block';
            document.getElementById('account-credit-limit-display').textContent = this.formatCurrency(account.creditLimit, currency);
        } else {
            document.getElementById('credit-info').style.display = 'none';
        }

        // Show minimum payment for liability accounts
        const isLiability = ['credit_card', 'loan', 'mortgage', 'line_of_credit'].includes(account.type);
        const minPaymentInfo = document.getElementById('minimum-payment-info');
        const minPaymentDisplay = document.getElementById('account-minimum-payment-display');
        if (minPaymentInfo && minPaymentDisplay) {
            if (isLiability && account.minimumPayment) {
                minPaymentInfo.style.display = 'block';
                minPaymentDisplay.textContent = this.formatCurrency(account.minimumPayment, currency);
            } else {
                minPaymentInfo.style.display = 'none';
            }
        }

        this.renderPromoInfo(account);

        // Statement due day tile for card accounts (#347)
        const statementDayInfo = document.getElementById('statement-day-info');
        const statementDayDisplay = document.getElementById('account-statement-day-display');
        if (statementDayInfo && statementDayDisplay) {
            const cardLike = ['credit_card', 'line_of_credit'].includes(account.type);
            if (cardLike && account.statementDay) {
                statementDayInfo.style.display = 'block';
                statementDayDisplay.textContent = t('budget', 'Day {day} each month', { day: account.statementDay });
            } else {
                statementDayInfo.style.display = 'none';
            }
        }

        // Payment bill tile / setup button for card accounts (#347)
        this.updateCardPaymentInfo(account);

        const availableEl = document.getElementById('account-available-balance');
        availableEl.textContent = this.formatCurrency(availableBalance, currency);
        availableEl.className = `balance-amount ${availableBalance >= 0 ? 'positive' : 'negative'}`;
        // A debt without a credit limit has nothing available to spend
        const availableItem = availableEl.closest('.balance-item');
        if (availableItem) availableItem.style.display = isLiabilityAccount && !hasCreditLimit ? 'none' : '';

        // Show projected balance (including scheduled future transactions) if
        // different from current. The server works it out: the stored
        // balance plus the pre-booked bills, transfers and income (#163).
        const projectedInfo = document.getElementById('projected-balance-info');
        const projectedEl = document.getElementById('account-projected-balance');
        if (projectedInfo && projectedEl) {
            const projectedBalance = parseFloat(account.projectedBalance ?? account.storedBalance ?? account.balance) || 0;
            if (Math.abs(projectedBalance - currentBalance) > 0.01) {
                projectedInfo.style.display = 'block';
                projectedEl.textContent = this.formatCurrency(projectedBalance, currency);
                projectedEl.className = `balance-amount projected ${projectedBalance >= 0 ? 'positive' : 'negative'}`;
            } else {
                projectedInfo.style.display = 'none';
            }
        }

        // Show accrued interest for accounts with interest tracking enabled
        const accruedInterestInfo = document.getElementById('accrued-interest-info');
        const totalOwingInfo = document.getElementById('total-owing-info');
        const rateHistorySection = document.getElementById('interest-rate-history-section');
        if (account.interestEnabled) {
            this.loadInterestDetails(account.id, currency);
        } else {
            if (accruedInterestInfo) accruedInterestInfo.style.display = 'none';
            if (totalOwingInfo) totalOwingInfo.style.display = 'none';
            if (rateHistorySection) rateHistorySection.style.display = 'none';
        }

        // Show unrealised P&L for investment and crypto accounts
        const isInvestmentType = ['investment', 'cryptocurrency'].includes(account.type);
        const investmentCostInfo = document.getElementById('investment-cost-info');
        const investmentValueInfo = document.getElementById('investment-value-info');
        const investmentPnlInfo = document.getElementById('investment-pnl-info');
        if (isInvestmentType) {
            this.loadValuation(account.id);
        } else {
            if (investmentCostInfo) investmentCostInfo.style.display = 'none';
            if (investmentValueInfo) investmentValueInfo.style.display = 'none';
            if (investmentPnlInfo) investmentPnlInfo.style.display = 'none';
        }

        // Update account details
        this.showMaskedBankDetails(account);
        document.getElementById('account-display-currency').textContent = currency;
        document.getElementById('account-opened').textContent = account.openingDate ? this.formatDate(account.openingDate) : t('budget', 'Not provided');
        document.getElementById('last-reconciled').textContent = account.lastReconciled ? this.formatDate(account.lastReconciled) : t('budget', 'Never');
    }

    /** @param {object} details An account, masked or in full */
    _writeBankDetails(details) {
        for (const [field, id] of Object.entries(BANK_DETAILS)) {
            const element = document.getElementById(id);
            if (element) element.textContent = details[field] || t('budget', 'Not provided');
        }
        const wallet = document.getElementById('wallet-address-item');
        if (wallet) wallet.style.display = details.walletAddress ? '' : 'none';
    }

    showMaskedBankDetails(account) {
        this._writeBankDetails({
            ...account,
            accountNumber: account.accountNumber ? '***' + account.accountNumber.slice(-4) : '',
        });

        // Only the account's owner may see them in full
        const button = document.getElementById('reveal-bank-details-btn');
        this._bankDetailsShown = false;
        if (!button) return;
        const hasAny = Object.keys(BANK_DETAILS).some(field => account[field]);
        button.style.display = hasAny && !account._shared ? '' : 'none';
        button.textContent = t('budget', 'Show full details');
    }

    /**
     * Show the bank details in full, or masked again. The server asks for the
     * user's password first, unless it was given a short while ago.
     */
    async toggleBankDetails() {
        const account = this.currentAccount;
        if (!account) return;
        if (this._bankDetailsShown) {
            this.showMaskedBankDetails(account);
            return;
        }

        try {
            await new Promise((resolve, reject) => {
                OC.PasswordConfirmation.requirePasswordConfirmation(resolve, {}, reject);
            });
        } catch {
            return; // the password dialog was closed
        }

        try {
            const details = await apiFetch(`/apps/budget/api/accounts/${account.id}/reveal`, {
                errorMessage: t('budget', 'Failed to show the full details'),
            });
            // Another account may have been opened meanwhile
            if (this.currentAccount?.id !== account.id) return;
            this._writeBankDetails(details);
            document.getElementById('reveal-bank-details-btn').textContent = t('budget', 'Hide full details');
            this._bankDetailsShown = true;
        } catch (error) {
            showError(error.message);
        }
    }

    /** Draw the account's balance over the period picked above the chart. */
    async loadBalanceHistory(accountId) {
        const section = document.getElementById('account-balance-history-section');
        const canvas = document.getElementById('account-balance-chart');
        if (!section || !canvas) return;

        const days = Number(section.querySelector('.period-btn.active')?.dataset.days) || 30;
        const history = await apiFetch(`/apps/budget/api/accounts/${accountId}/balance-history?days=${days}`).catch(() => null);
        // A slower answer for an account or period no longer shown
        const shown = Number(section.querySelector('.period-btn.active')?.dataset.days) || 30;
        if (this.currentAccount?.id !== accountId || shown !== days) return;

        this.app.charts.accountBalance?.destroy();
        this.app.charts.accountBalance = null;
        section.style.display = Array.isArray(history) && history.length > 0 ? '' : 'none';
        if (section.style.display === 'none') return;

        const currency = this.currentAccount.currency || null;
        const points = [...history].sort((a, b) => a.date.localeCompare(b.date));
        this.app.charts.accountBalance = new Chart(canvas.getContext('2d'), {
            type: 'line',
            data: {
                labels: points.map(point => this.formatDate(point.date)),
                datasets: [{
                    label: t('budget', 'Balance'),
                    data: points.map(point => point.balance),
                    borderColor: '#0082c9',
                    backgroundColor: 'rgba(0, 130, 201, 0.1)',
                    borderWidth: 2,
                    fill: true,
                    tension: 0,
                    pointRadius: 0,
                    pointHitRadius: 8,
                }],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        displayColors: false,
                        callbacks: { label: (context) => this.formatCurrency(context.parsed.y, currency) },
                    },
                },
                scales: {
                    x: { grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0 } },
                    // In full: a month's changes are often too small to show in thousands
                    y: { ticks: { maxTicksLimit: 7, callback: (value) => this.formatCurrency(value, currency) } },
                },
            },
        });
    }

    async loadReconciliationHistory(accountId) {
        const section = document.getElementById('recon-history-section');
        const body = document.getElementById('recon-history-body');
        if (!section || !body) return;

        try {
            const history = await apiFetch(`/apps/budget/api/accounts/${accountId}/reconciliation/history`);
            if (!Array.isArray(history) || history.length === 0) {
                section.style.display = 'none';
                return;
            }

            // In the account's own currency, at its own decimals (#511)
            const currency = this.currentAccount?.currency || null;
            body.innerHTML = history.map(session => `
                <tr>
                    <td>${this.formatDate(session.statementDate)}</td>
                    <td>${this.formatCurrency(session.statementBalance, currency)}</td>
                    <td>${session.reconciledCount}</td>
                    <td>${session.completedAt ? this.formatDate(session.completedAt) : '-'}</td>
                </tr>
            `).join('');
            this.setReconciliationHistoryExpanded(false);
            section.style.display = 'block';
        } catch (error) {
            section.style.display = 'none';
        }
    }

    /**
     * Show the whole reconciliation history, or only its newest rows. A
     * history that short has no toggle and always shows in full.
     */
    setReconciliationHistoryExpanded(expanded) {
        const body = document.getElementById('recon-history-body');
        const toggle = document.getElementById('recon-history-toggle');
        // Without the toggle there'd be no way back to the hidden rows
        if (!body || !toggle) return;

        const rows = Array.from(body.rows);
        rows.forEach((row, i) => {
            row.hidden = !expanded && i >= RECON_HISTORY_COLLAPSED_ROWS;
        });

        if (rows.length <= RECON_HISTORY_COLLAPSED_ROWS) {
            toggle.style.display = 'none';
            return;
        }

        toggle.textContent = expanded
            ? t('budget', 'Show fewer')
            : t('budget', 'Show all ({count})', { count: rows.length });
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.style.display = '';

        if (!toggle._hasListener) {
            toggle._hasListener = true;
            toggle.addEventListener('click', () => {
                this.setReconciliationHistoryExpanded(toggle.getAttribute('aria-expanded') !== 'true');
            });
        }
    }

    async loadInterestDetails(accountId, currency) {
        try {
            const data = await apiFetch(`/apps/budget/api/accounts/${accountId}/interest`).catch(() => null);
            if (!data) return;

            const accruedInterestEl = document.getElementById('account-accrued-interest');
            const accruedInterestInfo = document.getElementById('accrued-interest-info');
            const totalOwingEl = document.getElementById('account-total-owing');
            const totalOwingInfo = document.getElementById('total-owing-info');
            const rateHistorySection = document.getElementById('interest-rate-history-section');

            if (accruedInterestInfo && accruedInterestEl) {
                accruedInterestInfo.style.display = 'block';
                accruedInterestEl.textContent = this.formatCurrency(Math.abs(data.accruedInterest), currency);
                accruedInterestEl.className = `balance-amount ${data.isLiability ? 'negative' : 'positive'}`;
            }

            if (totalOwingInfo && totalOwingEl) {
                totalOwingInfo.style.display = 'block';
                // What is owed shows without a minus, as Current Balance does
                totalOwingEl.textContent = this.formatCurrency(data.isLiability ? Math.abs(data.totalOwing) : data.totalOwing, currency);
                totalOwingEl.className = `balance-amount ${data.totalOwing >= 0 ? 'positive' : 'negative'}`;
            }

            // Render rate history table
            if (rateHistorySection && data.rateHistory) {
                rateHistorySection.style.display = 'block';
                this.renderRateHistory(data.rateHistory, accountId);
            }
        } catch (error) {
            console.error('Failed to load interest details:', error);
        }
    }

    renderRateHistory(rates, accountId) {
        const tbody = document.getElementById('rate-history-body');
        if (!tbody) return;

        const compoundingLabels = {
            'daily': t('budget', 'Daily'),
            'monthly': t('budget', 'Monthly'),
            'yearly': t('budget', 'Yearly'),
            'simple': t('budget', 'Simple'),
        };

        tbody.innerHTML = rates.map((rate, _index) => `
            <tr>
                <td>${this.formatDate(rate.effectiveDate)}</td>
                <td>${dom.escapeHtml(rate.rate)}%</td>
                <td>${compoundingLabels[rate.compoundingFrequency] || rate.compoundingFrequency}</td>
                <td>
                    ${rates.length > 1 ? `
                        <button class="action-btn delete-btn delete-rate-btn"
                                data-rate-id="${rate.id}"
                                data-account-id="${accountId}"
                                title="${t('budget', 'Delete')}" aria-label="${t('budget', 'Delete')}">
                            <span class="icon-delete" aria-hidden="true"></span>
                        </button>
                    ` : ''}
                </td>
            </tr>
        `).join('');

        // Add event listeners for delete buttons
        tbody.querySelectorAll('.delete-rate-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const rateId = parseInt(btn.dataset.rateId);
                const acctId = parseInt(btn.dataset.accountId);
                try {
                    await apiFetch(`/apps/budget/api/accounts/${acctId}/interest-rates/${rateId}`, {
                        method: 'DELETE',
                        errorMessage: t('budget', 'Failed to delete rate change'),
                    });
                    showSuccess(t('budget', 'Rate change deleted'));
                    this.loadInterestDetails(acctId, this.currentAccount?.currency || 'USD');
                } catch (error) {
                    showError(error instanceof ApiError ? error.message : t('budget', 'Failed to delete rate change'));
                }
            });
        });

        // Add rate change button handler
        const addBtn = document.getElementById('add-rate-change-btn');
        if (addBtn && !addBtn._hasListener) {
            addBtn._hasListener = true;
            // The button is bound once, so it goes by the account now open
            addBtn.addEventListener('click', () => this.showAddRateChangeModal(this.currentAccount.id));
        }
    }

    async showAddRateChangeModal(accountId) {
        const rate = await promptDialog(t('budget', 'Enter new annual interest rate (%)'));
        if (rate === null) return;

        const rateFloat = parseFloat(rate);
        if (isNaN(rateFloat) || rateFloat < 0 || rateFloat > 999.9999) {
            showError(t('budget', 'Invalid rate. Must be between 0 and 999.9999'));
            return;
        }

        const effectiveDate = await promptDialog(t('budget', 'Effective date (YYYY-MM-DD)'), { defaultValue: formatters.getTodayDateString() });
        if (!effectiveDate) return;

        const compounding = await promptDialog(t('budget', 'Compounding frequency (daily, monthly, yearly, simple)'), { defaultValue: 'daily' });
        if (!compounding || !['daily', 'monthly', 'yearly', 'simple'].includes(compounding)) {
            showError(t('budget', 'Invalid compounding frequency'));
            return;
        }

        this.addRateChange(accountId, rateFloat, compounding, effectiveDate);
    }

    async addRateChange(accountId, rate, compoundingFrequency, effectiveDate) {
        try {
            await apiFetch(`/apps/budget/api/accounts/${accountId}/interest-rates`, {
                method: 'POST',
                body: { rate, compoundingFrequency, effectiveDate },
                errorMessage: t('budget', 'Failed to add rate change'),
            });
            showSuccess(t('budget', 'Rate change added'));
            this.loadInterestDetails(accountId, this.currentAccount?.currency || 'USD');
        } catch (error) {
            showError(error instanceof ApiError ? error.message : t('budget', 'Failed to add rate change'));
        }
    }

    async loadValuation(accountId) {
        try {
            const data = await apiFetch(`/apps/budget/api/accounts/${accountId}/valuation`).catch(() => null);
            if (!data) return;
            const baseCurrency = data.baseCurrency || 'GBP';

            const costInfo = document.getElementById('investment-cost-info');
            const costEl = document.getElementById('account-total-cost');
            const valueInfo = document.getElementById('investment-value-info');
            const valueEl = document.getElementById('account-current-value');
            const pnlInfo = document.getElementById('investment-pnl-info');
            const pnlEl = document.getElementById('account-unrealised-pnl');

            // Hide all if no meaningful data
            const hasData = data.netInvested !== 0 || data.currentValue !== 0;
            if (!hasData) {
                if (costInfo) costInfo.style.display = 'none';
                if (valueInfo) valueInfo.style.display = 'none';
                if (pnlInfo) pnlInfo.style.display = 'none';
                return;
            }

            if (costInfo && costEl) {
                costInfo.style.display = 'block';
                costEl.textContent = this.formatCurrency(data.netInvested, baseCurrency);
            }

            if (valueInfo && valueEl) {
                valueInfo.style.display = 'block';
                valueEl.textContent = this.formatCurrency(data.currentValue, baseCurrency);
            }

            if (pnlInfo && pnlEl) {
                pnlInfo.style.display = 'block';
                const pnlSign = data.unrealisedPnL >= 0 ? '+' : '';
                const pnlPct = data.pnlPercentage != null && isFinite(data.pnlPercentage)
                    ? ` (${pnlSign}${data.pnlPercentage.toFixed(1)}%)`
                    : '';
                let pnlText = `${pnlSign}${this.formatCurrency(data.unrealisedPnL, baseCurrency)}${pnlPct}`;
                if (data.conversionWarning) {
                    pnlText += ` ⚠`;
                }
                pnlEl.textContent = pnlText;
                pnlEl.className = `balance-amount ${data.unrealisedPnL >= 0 ? 'positive' : 'negative'}`;
                if (data.conversionWarning) {
                    pnlEl.title = t('budget', 'Some historical exchange rates could not be found. P&L may be approximate.');
                }
            }
        } catch (error) {
            console.error('Failed to load valuation:', error);
        }
    }

    async loadAccountTransactions(accountId) {
        try {
            // Build query for account-specific transactions
            const params = new URLSearchParams({
                accountId: accountId,
                limit: this.accountRowsPerPage,
                page: this.accountCurrentPage,
                sort: this.accountSort.field,
                direction: this.accountSort.direction
            });

            // Apply active filters to query params
            const filters = this.accountFilters || {};
            if (filters.category) params.set('category', filters.category);
            if (filters.type) params.set('type', filters.type);
            if (filters.status) params.set('status', filters.status);
            if (filters.dateFrom) params.set('dateFrom', filters.dateFrom);
            if (filters.dateTo) params.set('dateTo', filters.dateTo);
            if (filters.amountMin) params.set('amountMin', filters.amountMin);
            if (filters.amountMax) params.set('amountMax', filters.amountMax);
            if (filters.search) params.set('search', filters.search);
            if (filters.tagIds && filters.tagIds.length > 0) {
                filters.tagIds.forEach(tagId => {
                    params.append('tagIds[]', tagId);
                });
            }

            let result = null;
            try {
                result = await apiFetch('/apps/budget/api/transactions?' + params.toString());
            } catch (error) {
                if (!(error instanceof ApiError)) throw error;
            }

            if (result) {
                this.accountTransactions = result.transactions || result; // Handle both formats
                this.accountTotalPages = result.totalPages || 1;
                this.accountTotal = result.total || this.accountTransactions.length;
                this.accountRunningBalances = result.runningBalances ?? null;
            } else {
                // Fallback: filter from all transactions
                await this.loadTransactions();
                this.accountTransactions = this.transactions.filter(tx => tx.accountId === accountId);
                this.accountTotal = this.accountTransactions.length;
                this.accountTotalPages = Math.ceil(this.accountTotal / this.accountRowsPerPage);
            }

            // Render account transactions
            this.renderAccountTransactions();
            this.updateAccountPagination();
            // Another page, sort, filters or account start at the top of the
            // rows' box; the same page loaded again keeps its place (#399)
            showRowsOf(document.getElementById('account-transactions-table'), params.toString());

        } catch (error) {
            console.error('Failed to load account transactions:', error);
            // Not the "no transactions yet" empty state: that would tell the
            // user the account is empty when the fetch simply failed.
            this.accountTransactions = [];
            showLoadError('account-transactions-body', t('budget', 'Failed to load transactions'),
                () => this.loadAccountTransactions(accountId));
        }
    }

    renderAccountTransactions() {
        const tbody = document.getElementById('account-transactions-body');
        if (!tbody) return;

        if (!this.accountTransactions || this.accountTransactions.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="7" class="empty-state-small">${t('budget', 'No transactions found')}</td>
                </tr>
            `;
            return;
        }

        // Use backend-computed running balances directly
        const balances = this.accountRunningBalances || null;
        const currency = this.currentAccount?.currency || this.getPrimaryCurrency();

        tbody.innerHTML = this.accountTransactions.map(transaction => renderTransactionRow(transaction, {
            variant: 'register',
            accounts: this.app.accounts,
            categories: this.categories,
            currency,
            formatCurrency: (amount, cur) => this.formatCurrency(amount, cur),
            formatDate: (date) => this.formatDate(date),
            balance: balances && balances[transaction.id] !== undefined ? parseFloat(balances[transaction.id]) : undefined,
        })).join('');

        // Add event listeners for transaction actions
        this.setupAccountTransactionActionListeners();

        // Load and display tags for visible transactions
        this.loadAndDisplayTransactionTags();
    }

    setupAccountTransactionActionListeners() {
        // On a phone the register rows are cards, like the main transactions
        // list, and a tap on the card opens the edit form. Bound once on the
        // table, which outlives the re-rendered rows.
        const table = document.getElementById('account-transactions-table');
        if (table && this._registerTapTable !== table) {
            this._registerTapTable = table;
            table.addEventListener('click', (e) => {
                if (!window.matchMedia?.(dom.PHONE_CARD_QUERY).matches) return;
                const row = e.target.closest('tr.transaction-row');
                if (!row || e.target.closest('input, button, a, select, .linked-indicator')) return;
                // A row in an account shared read-only can't be changed
                if (row.dataset.readOnly) return;
                this.editTransaction(parseInt(row.dataset.transactionId, 10));
            });
        }

        // Edit transaction buttons
        document.querySelectorAll('.edit-transaction-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const transactionId = parseInt(e.target.dataset.transactionId);
                this.editTransaction(transactionId);
            });
        });

        // Delete transaction buttons
        document.querySelectorAll('.delete-transaction-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const transactionId = parseInt(e.target.dataset.transactionId);
                this.deleteTransaction(transactionId);
            });
        });

        // Linked transfer badge - navigate to linked transaction
        document.querySelectorAll('#account-transactions-body .linked-indicator').forEach(badge => {
            badge.addEventListener('click', (e) => {
                e.stopPropagation();
                const linkedId = parseInt(badge.getAttribute('data-linked-id'));
                const linkedAccountId = parseInt(badge.getAttribute('data-linked-account-id'));
                this.app.navigateToLinkedTransaction(linkedId, linkedAccountId);
            });
        });
    }

    /**
     * The server counts "this month" as the budget month running today, so
     * with a budget start day the two month tiles show which days that is.
     */
    _updateMetricPeriodHints() {
        const startDay = parseInt(this.settings?.budget_start_day || '1', 10);
        const label = startDay > 1 ? formatters.getPeriodDateRange('monthly', startDay).label : null;
        for (const id of ['total-income', 'total-expenses']) {
            const content = document.getElementById(id)?.parentElement;
            if (!content) continue;
            let hint = content.querySelector('.metric-period');
            if (!label) {
                hint?.remove();
                continue;
            }
            if (!hint) {
                hint = document.createElement('div');
                hint.className = 'metric-period';
                content.appendChild(hint);
            }
            hint.textContent = label;
        }
    }

    async loadAccountMetrics(accountId) {
        try {
            // Metrics are aggregated server-side over the WHOLE account, not the
            // currently displayed page of transactions (#285). Computing them
            // from this.accountTransactions only saw one page (max
            // accountRowsPerPage rows), so the count, this-month totals and
            // average were all wrong for accounts with more than a page of data.
            const metrics = await apiFetch(`/apps/budget/api/accounts/${accountId}/metrics`);
            const currency = this.currentAccount?.currency || this.getPrimaryCurrency();

            document.getElementById('total-transactions').textContent =
                (metrics.totalTransactions || 0).toLocaleString(formatters.userLocale());
            document.getElementById('total-income').textContent =
                this.formatCurrency(metrics.thisMonthIncome || 0, currency);
            document.getElementById('total-expenses').textContent =
                this.formatCurrency(metrics.thisMonthExpenses || 0, currency);
            document.getElementById('avg-transaction').textContent =
                this.formatCurrency(metrics.avgTransaction || 0, currency);
            this._updateMetricPeriodHints();

        } catch (error) {
            console.error('Failed to load account metrics:', error);
            // Show zeros on error
            document.getElementById('total-transactions').textContent = '0';
            document.getElementById('total-income').textContent = this.formatCurrency(0);
            document.getElementById('total-expenses').textContent = this.formatCurrency(0);
            document.getElementById('avg-transaction').textContent = this.formatCurrency(0);
        }
    }

    updateAccountPagination() {
        const prevBtn = document.getElementById('account-prev-page');
        const nextBtn = document.getElementById('account-next-page');
        const pageInfo = document.getElementById('account-page-info');

        if (prevBtn) prevBtn.disabled = this.accountCurrentPage <= 1;
        if (nextBtn) nextBtn.disabled = this.accountCurrentPage >= this.accountTotalPages;
        if (pageInfo) pageInfo.textContent = t('budget', 'Page {current} of {total}', { current: this.accountCurrentPage, total: this.accountTotalPages });
    }

    /**
     * Credit-card payment bill surface (#347): show the linked payment
     * bill's next due date, or offer to set one up when none exists.
     */
    async updateCardPaymentInfo(account) {
        const setupBtn = document.getElementById('setup-card-payment-btn');
        const infoTile = document.getElementById('card-payment-info');
        const infoEl = document.getElementById('account-card-payment');
        if (!setupBtn || !infoTile || !infoEl) return;
        setupBtn.style.display = 'none';
        infoTile.style.display = 'none';
        if (!['credit_card', 'line_of_credit'].includes(account.type)) return;
        // A closed card takes no payment bill: that would post into it (#372)
        if (account.closed) return;

        try {
            // Every active transfer into the card, whoever set it up: on a
            // shared card the other person's payment counts too, and the
            // viewer's own transfers alone offered a second one
            const transfers = await apiFetch(`/apps/budget/api/accounts/${account.id}/payment-transfers`).catch(() => null);
            if (!Array.isArray(transfers)) return;
            // The user may have navigated elsewhere while we fetched
            if (this.currentAccount?.id !== account.id) return;
            const paymentBill = transfers[0];
            if (paymentBill) {
                infoTile.style.display = 'block';
                const due = paymentBill.nextDueDate
                    ? formatters.formatDate(paymentBill.nextDueDate, this.app.settings)
                    : t('budget', 'No due date');
                const dynamicLabels = {
                    statement: t('budget', '{date} (statement balance)', { date: due }),
                    current_balance: t('budget', '{date} (current balance)', { date: due }),
                    minimum_payment: t('budget', '{date} (minimum payment)', { date: due }),
                };
                infoEl.textContent = dynamicLabels[paymentBill.amountType]
                    || `${due} · ${this.formatCurrency(paymentBill.amount, account.currency)}`;
            } else if (!isReadOnlyShare(account)) {
                // A payment bill would post into the card
                setupBtn.style.display = '';
            }
        } catch (error) {
            console.error('Failed to load card payment bill:', error);
        }
    }

    /**
     * Sort the register by one of its headings. A heading clicked again
     * turns the order round; another heading starts ascending, as in the
     * Transactions list. The headings carried the sortable markup but
     * nothing listened to them.
     *
     * @param {string} field date, description or amount
     */
    sortAccountTransactions(field) {
        if (!this.currentAccount) return;
        if (this.accountSort.field === field) {
            this.accountSort.direction = this.accountSort.direction === 'asc' ? 'desc' : 'asc';
        } else {
            this.accountSort = { field, direction: 'asc' };
        }
        this.accountCurrentPage = 1;
        this.showAccountSort();
        this.loadAccountTransactions(this.currentAccount.id);
    }

    /** The register headings' arrows and aria-sort, from accountSort */
    showAccountSort() {
        const { field, direction } = this.accountSort;
        document.querySelectorAll('#account-transactions-table th[data-sort]').forEach(th => {
            const sorted = th.dataset.sort === field;
            th.setAttribute('aria-sort', sorted ? (direction === 'asc' ? 'ascending' : 'descending') : 'none');
            const indicator = th.querySelector('.sort-indicator');
            if (indicator) {
                indicator.className = sorted ? `sort-indicator ${direction}` : 'sort-indicator';
            }
        });
    }

    setupAccountDetailsEventListeners() {
        if (this._accountDetailsListenersSetup) return;
        this._accountDetailsListenersSetup = true;

        const registerHead = document.querySelector('#account-transactions-table thead');
        if (registerHead) {
            registerHead.addEventListener('click', (e) => {
                const header = e.target.closest('th.sortable');
                if (header) {
                    this.sortAccountTransactions(header.dataset.sort);
                }
            });
        }

        // Back to accounts button
        const backBtn = document.getElementById('back-to-accounts-btn');
        if (backBtn) {
            backBtn.addEventListener('click', () => this.hideAccountDetails());
        }

        document.getElementById('reveal-bank-details-btn')
            ?.addEventListener('click', () => this.toggleBankDetails());

        const periods = document.getElementById('account-balance-periods');
        periods?.addEventListener('click', (e) => {
            const picked = e.target.closest('.period-btn');
            if (!picked) return;
            periods.querySelectorAll('.period-btn').forEach(button => {
                button.classList.toggle('active', button === picked);
                button.setAttribute('aria-pressed', String(button === picked));
            });
            this.loadBalanceHistory(this.currentAccount.id);
        });

        // Edit account button
        const editBtn = document.getElementById('edit-account-btn');
        if (editBtn) {
            editBtn.addEventListener('click', () => this.editAccount(this.currentAccount.id));
        }

        // Reconcile account button
        const reconcileBtn = document.getElementById('reconcile-account-btn');
        if (reconcileBtn) {
            reconcileBtn.addEventListener('click', () => this.reconcileAccount(this.currentAccount.id));
        }

        // Set up a statement payment bill for this card (#347)
        const setupPaymentBtn = document.getElementById('setup-card-payment-btn');
        if (setupPaymentBtn) {
            setupPaymentBtn.addEventListener('click', async () => {
                const account = this.currentAccount;
                if (!account) return;
                await this.app.router.showView('transfers');
                this.app.transfersModule.showTransferModal(null, {
                    name: t('budget', '{account} payment', { account: account.name }),
                    destinationAccountId: account.id,
                    amountType: 'statement',
                    dueDay: account.statementDay || null,
                });
            });
        }

        // Import button - navigate to import view with account pre-selected
        const importBtn = document.getElementById('account-import-btn');
        if (importBtn) {
            importBtn.addEventListener('click', () => {
                const accountId = this.currentAccount?.id;
                this.app.router.showView('import');
                // Pre-select the current account in the import form
                if (accountId) {
                    const importAccountSelect = document.getElementById('import-account');
                    if (importAccountSelect) {
                        importAccountSelect.value = accountId;
                    }
                }
            });
        }

        // Export button - download account transactions as CSV
        const exportBtn = document.getElementById('account-export-btn');
        if (exportBtn) {
            exportBtn.addEventListener('click', () => this.exportAccountTransactions());
        }

        // Account filter event listeners
        this.setupAccountFilterEventListeners();

        // Account pagination event listeners
        const prevBtn = document.getElementById('account-prev-page');
        const nextBtn = document.getElementById('account-next-page');

        if (prevBtn) {
            prevBtn.addEventListener('click', () => {
                if (this.accountCurrentPage > 1) {
                    this.accountCurrentPage--;
                    this.loadAccountTransactions(this.currentAccount.id);
                }
            });
        }

        if (nextBtn) {
            nextBtn.addEventListener('click', () => {
                if (this.accountCurrentPage < this.accountTotalPages) {
                    this.accountCurrentPage++;
                    this.loadAccountTransactions(this.currentAccount.id);
                }
            });
        }
    }

    setupAccountFilterEventListeners() {
        // Toggle filters button
        const toggleBtn = document.getElementById('account-toggle-filters-btn');
        if (toggleBtn) {
            toggleBtn.addEventListener('click', () => this.toggleAccountFiltersPanel());
        }

        // Apply filters button
        const applyBtn = document.getElementById('account-apply-filters-btn');
        if (applyBtn) {
            applyBtn.addEventListener('click', () => this.applyAccountFilters());
        }

        // Clear filters button
        const clearBtn = document.getElementById('account-clear-filters-btn');
        if (clearBtn) {
            clearBtn.addEventListener('click', () => this.clearAccountFilters());
        }

        // Auto-populate category filter
        const categoryFilter = document.getElementById('account-filter-category');
        if (categoryFilter && this.categories) {
            categoryFilter.innerHTML = '<option value="">' + t('budget', 'All Categories') + '</option><option value="uncategorized">' + t('budget', 'Uncategorized') + '</option>';
            dom.populateCategorySelect(categoryFilter, this.categoryTree || this.categories);
        }

        // Load and populate tags filter
        this.loadAccountFilterTags().then(() => this.populateAccountFilterTagsDropdown());
    }

    toggleAccountFiltersPanel() {
        const filtersPanel = document.getElementById('account-transaction-filters');
        const toggleBtn = document.getElementById('account-toggle-filters-btn');

        if (filtersPanel.style.display === 'none') {
            filtersPanel.style.display = 'block';
            toggleBtn.classList.add('active');
        } else {
            filtersPanel.style.display = 'none';
            toggleBtn.classList.remove('active');
        }
    }

    async loadAccountFilterTags() {
        try {
            const [tagSets, globalTags] = await Promise.all([
                apiFetch('/apps/budget/api/tag-sets').catch(() => null),
                apiFetch('/apps/budget/api/tags/global').catch(() => null)
            ]);

            if (tagSets) {
                this.allAccountFilterTagSets = tagSets;
            }

            if (globalTags) {
                if (globalTags.length > 0) {
                    this.allAccountFilterTagSets = this.allAccountFilterTagSets || [];
                    this.allAccountFilterTagSets.unshift({
                        id: 'global',
                        name: t('budget', 'Tags'),
                        tags: globalTags
                    });
                }
            }
        } catch (error) {
            console.error('Failed to load tags for account filter:', error);
        }
    }

    populateAccountFilterTagsDropdown() {
        const container = document.getElementById('account-filter-tags');
        if (!container) return;

        container.innerHTML = '';

        if (!this.allAccountFilterTagSets || this.allAccountFilterTagSets.length === 0) {
            container.innerHTML = '<div style="padding: 8px; color: var(--color-text-lighter); font-style: italic;">' + t('budget', 'No tags available') + '</div>';
            return;
        }

        const chipsArea = document.createElement('div');
        chipsArea.className = 'filter-tags-chips';

        const input = document.createElement('input');
        input.type = 'text';
        input.id = 'account-filter-tags-input';
        input.className = 'tags-autocomplete-input';
        input.placeholder = t('budget', 'Type to filter tags...');

        const dropdown = document.createElement('div');
        dropdown.className = 'tags-autocomplete-dropdown';
        dropdown.style.display = 'none';

        container.appendChild(chipsArea);
        container.appendChild(input);
        container.appendChild(dropdown);

        const allTags = [];
        this.allAccountFilterTagSets.forEach(tagSet => {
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

        const renderSelectedChips = () => {
            chipsArea.innerHTML = '';
            if (this.selectedAccountFilterTags.size === 0) {
                chipsArea.style.display = 'none';
                return;
            }
            chipsArea.style.display = 'flex';
            this.selectedAccountFilterTags.forEach(tagId => {
                const tag = allTags.find(tg => tg.id === tagId);
                if (!tag) return;
                const chip = document.createElement('span');
                chip.className = 'filter-tag-chip';
                chip.style.cssText = `display: inline-flex; align-items: center; gap: 4px; background-color: ${dom.escapeHtml(tag.color || '#888')}; color: white; padding: 2px 8px; border-radius: 10px; font-size: 11px; cursor: pointer;`;
                chip.innerHTML = `${dom.escapeHtml(tag.name)} <span style="font-weight: bold; margin-left: 2px;">×</span>`;
                chip.addEventListener('click', () => {
                    this.selectedAccountFilterTags.delete(tagId);
                    renderSelectedChips();
                    renderDropdown(input.value);
                });
                chipsArea.appendChild(chip);
            });
        };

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
                    const isSelected = this.selectedAccountFilterTags.has(tag.id);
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

            dropdown.innerHTML = html || '<div class="tags-autocomplete-empty">' + t('budget', 'No tags found') + '</div>';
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
                        this.selectedAccountFilterTags.delete(tg.id);
                    }
                });

                if (this.selectedAccountFilterTags.has(tagId)) {
                    this.selectedAccountFilterTags.delete(tagId);
                } else {
                    this.selectedAccountFilterTags.add(tagId);
                }

                renderSelectedChips();
                renderDropdown(input.value);
            }
        });

        // Prevent clicks inside dropdown from bubbling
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

    applyAccountFilters() {
        // Collect filter values
        this.accountFilters = {
            category: document.getElementById('account-filter-category')?.value || '',
            type: document.getElementById('account-filter-type')?.value || '',
            status: document.getElementById('account-filter-status')?.value || '',
            dateFrom: document.getElementById('account-filter-date-from')?.value || '',
            dateTo: document.getElementById('account-filter-date-to')?.value || '',
            amountMin: document.getElementById('account-filter-amount-min')?.value || '',
            amountMax: document.getElementById('account-filter-amount-max')?.value || '',
            search: document.getElementById('account-filter-search')?.value || '',
            tagIds: Array.from(this.selectedAccountFilterTags)
        };

        // Reset to first page and reload
        this.accountCurrentPage = 1;
        this.loadAccountTransactions(this.currentAccount.id);
    }

    clearAccountFilters() {
        // Clear all filter inputs
        document.getElementById('account-filter-category').value = '';
        document.getElementById('account-filter-type').value = '';
        document.getElementById('account-filter-status').value = '';
        clearDateValue('account-filter-date-from');
        clearDateValue('account-filter-date-to');
        document.getElementById('account-filter-amount-min').value = '';
        document.getElementById('account-filter-amount-max').value = '';
        document.getElementById('account-filter-search').value = '';

        // Clear tags
        this.selectedAccountFilterTags.clear();
        this.populateAccountFilterTagsDropdown();

        // Clear filters and reload
        this.accountFilters = {};
        this.accountCurrentPage = 1;
        this.loadAccountTransactions(this.currentAccount.id);
    }

    hideAccountDetails() {
        document.getElementById('account-details-view').style.display = 'none';
        document.getElementById('accounts-view').style.display = 'block';
        this.currentAccount = null;
    }

    async reconcileAccount(accountId) {
        // Navigate to transactions page and open reconciliation panel
        window.location.hash = '#/transactions';
        this.app.showView('transactions');
        await this.app.loadTransactions();

        // Resume an in-progress session instead of starting over
        try {
            const state = await apiFetch(`/apps/budget/api/accounts/${accountId}/reconciliation/session`);
            if (state?.session && this.app.transactionsModule) {
                await this.app.transactionsModule.enterReconcileSession(state);
                return;
            }
        } catch (error) {
            // Fall through to the start panel
        }

        const reconcileAccountSelect = document.getElementById('reconcile-account');
        if (reconcileAccountSelect) {
            // Populate the dropdown if empty (populateFilterDropdowns only runs on filter toggle)
            if (reconcileAccountSelect.options.length <= 1 && this.accounts) {
                reconcileAccountSelect.innerHTML = '<option value="">' + t('budget', 'Select account to reconcile') + '</option>';
                openAccounts(this.accounts).forEach(account => {
                    reconcileAccountSelect.innerHTML += `<option value="${account.id}">${dom.escapeHtml(account.name)}</option>`;
                });
            }
            reconcileAccountSelect.value = accountId;
        }
        const reconcilePanel = document.getElementById('reconcile-panel');
        if (reconcilePanel) {
            reconcilePanel.style.display = 'block';
        }
    }

    toggleTransactionReconciliation(_transactionId, _reconciled) {
        // Reconcile checkboxes are tracked locally; actual save happens on finish.
    }

    finishReconciliation() {
        // Delegated to TransactionsModule where the reconcile panel lives.
        if (this.app.transactionsModule) {
            this.app.transactionsModule.finishReconciliation();
        }
    }

    async loadCategories() {
        // Initialize category state with defaults
        this.categoryTree = [];
        this.allCategories = [];
        this.currentCategoryType = this.currentCategoryType || 'expense';
        this.selectedCategory = null;
        this.expandedCategories = this.expandedCategories || new Set();

        try {
            const categories = await apiFetch('/apps/budget/api/categories/tree');

            // Update category state with fetched data
            if (Array.isArray(categories)) {
                this.categoryTree = categories;
                this.allCategories = categories;
            }
        } catch (error) {
            console.error('Failed to load categories:', error);
        }

        // Always setup event listeners and render (even if fetch failed)
        this.setupCategoriesEventListeners();
        this.renderCategoriesTree();
    }

    async saveTransaction() {
        // Helper function to safely get and clean form values
        const getFormValue = (id, defaultValue = null, isNumeric = false, isInteger = false) => {
            const element = document.getElementById(id);
            if (!element) return defaultValue;

            const value = element.value ? String(element.value).trim() : '';
            if (value === '') return defaultValue;

            if (isInteger) {
                const intValue = parseInt(value);
                return isNaN(intValue) ? defaultValue : intValue;
            }

            if (isNumeric) {
                const numValue = parseFloat(value);
                return isNaN(numValue) ? defaultValue : numValue;
            }

            return value;
        };

        // Validate required fields
        const accountId = getFormValue('transaction-account', null, false, true);
        const date = getFormValue('transaction-date');
        const type = getFormValue('transaction-type');
        const amount = getFormValue('transaction-amount', null, true);
        const description = getFormValue('transaction-description');

        if (!accountId) {
            if (!Array.isArray(this.accounts) || this.accounts.length === 0) {
                showWarning(t('budget', 'No accounts available. Please create an account first.'));
                return;
            }
            showWarning(t('budget', 'Please select an account'));
            return;
        }
        if (!date) {
            showWarning(t('budget', 'Please enter a date'));
            return;
        }
        if (!type) {
            showWarning(t('budget', 'Please select a transaction type'));
            return;
        }
        if (amount === null || amount <= 0) {
            showWarning(t('budget', 'Please enter a valid amount'));
            return;
        }
        if (!description) {
            showWarning(t('budget', 'Please enter a description'));
            return;
        }

        const formData = {
            accountId: accountId,
            date: date,
            type: type,
            amount: amount,
            description: description,
            vendor: getFormValue('transaction-vendor'),
            categoryId: getFormValue('transaction-category', null, false, true),
            notes: getFormValue('transaction-notes')
        };

        const transactionId = getFormValue('transaction-id');


        try {
            const url = transactionId
                ? `/apps/budget/api/transactions/${transactionId}`
                : '/apps/budget/api/transactions';

            const method = transactionId ? 'PUT' : 'POST';

            const result = await apiFetch(url, {
                method: method,
                body: formData,
                errorMessage: t('budget', 'Failed to save transaction'),
            });
            const savedTransactionId = result.id || transactionId;

            // Save tags if any are selected
            const selectedTagIds = this.getSelectedTransactionTags();
            if (selectedTagIds.length > 0 && savedTransactionId) {
                await this.saveTransactionTags(savedTransactionId, selectedTagIds);
            }

            showSuccess(t('budget', 'Transaction saved successfully'));
            this.hideModals();
            this.loadTransactions();
            // Also reload account transactions if we're on account details view
            if (this.currentView === 'account-details' && this.currentAccount) {
                this.loadAccountTransactions(this.currentAccount.id);
            }
        } catch (error) {
            console.error('Failed to save transaction:', error);
            showError(error.message || t('budget', 'Failed to save transaction'));
        }
    }

    // Phase 4: Quick Add Transaction methods
    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveQuickAddTransaction() {
        return once('quick-add-save', document.querySelector('#quick-add-form [type="submit"]'), () => this._saveQuickAddTransaction());
    }

    async _saveQuickAddTransaction() {
        // Helper function to safely get and clean form values
        const getFormValue = (id, defaultValue = null, isNumeric = false, isInteger = false) => {
            const element = document.getElementById(id);
            if (!element) return defaultValue;

            const value = element.value ? String(element.value).trim() : '';
            if (value === '') return defaultValue;

            if (isInteger) {
                const intValue = parseInt(value);
                return isNaN(intValue) ? defaultValue : intValue;
            }

            if (isNumeric) {
                const numValue = parseFloat(value);
                return isNaN(numValue) ? defaultValue : numValue;
            }

            return value;
        };

        // Validate required fields
        const accountId = getFormValue('quick-add-account', null, false, true);
        const date = getFormValue('quick-add-date');
        const type = getFormValue('quick-add-type');
        const amount = getFormValue('quick-add-amount', null, true);
        const description = getFormValue('quick-add-description');

        if (!accountId) {
            if (!Array.isArray(this.accounts) || this.accounts.length === 0) {
                this.showQuickAddMessage(t('budget', 'No accounts available. Please create an account first.'), 'error');
                return;
            }
            this.showQuickAddMessage(t('budget', 'Please select an account'), 'error');
            return;
        }
        if (!date) {
            this.showQuickAddMessage(t('budget', 'Please enter a date'), 'error');
            return;
        }
        if (!type) {
            this.showQuickAddMessage(t('budget', 'Please select a transaction type'), 'error');
            return;
        }
        if (amount === null || amount <= 0) {
            this.showQuickAddMessage(t('budget', 'Please enter a valid amount'), 'error');
            return;
        }
        if (!description) {
            this.showQuickAddMessage(t('budget', 'Please enter a description'), 'error');
            return;
        }

        const formData = {
            accountId: accountId,
            date: date,
            type: type,
            amount: amount,
            description: description,
            vendor: null,
            categoryId: getFormValue('quick-add-category', null, false, true),
            notes: null
        };

        try {
            await apiFetch('/apps/budget/api/transactions', {
                method: 'POST',
                body: formData,
                errorMessage: t('budget', 'Failed to add transaction'),
            });

            this.showQuickAddMessage(t('budget', 'Transaction added successfully!'), 'success');
            this.resetQuickAddForm();
            // Reload transactions if on transactions view
            if (this.app.currentView === 'transactions') {
                this.app.loadTransactions();
            }
            // Reload dashboard to update totals
            if (this.app.currentView === 'dashboard') {
                this.app.loadDashboard();
            }
        } catch (error) {
            console.error('Failed to save quick add transaction:', error);
            this.showQuickAddMessage(error.message || t('budget', 'Failed to add transaction'), 'error');
        }
    }

    resetQuickAddForm() {
        const form = document.getElementById('quick-add-form');
        if (form) {
            form.reset();
            // Set today's date as default
            const dateInput = document.getElementById('quick-add-date');
            if (dateInput) {
                setDateValue(dateInput, formatters.getTodayDateString());
            }
            // The type is back to none chosen: list every category again
            this._fillQuickAddCategories?.();
        }
        // Hide message
        const messageEl = document.getElementById('quick-add-message');
        if (messageEl) {
            messageEl.style.display = 'none';
        }
    }

    showQuickAddMessage(message, type = 'info') {
        const messageEl = document.getElementById('quick-add-message');
        if (!messageEl) return;

        messageEl.textContent = message;
        messageEl.className = `quick-add-message ${type}`;
        messageEl.style.display = 'block';

        // Auto-hide success messages after 3 seconds
        if (type === 'success') {
            setTimeout(() => {
                messageEl.style.display = 'none';
            }, 3000);
        }
    }

    initQuickAddForm() {
        // Populate account dropdown
        const accountSelect = document.getElementById('quick-add-account');
        if (accountSelect && this.accounts) {
            accountSelect.innerHTML = '<option value="">' + t('budget', 'Select account') + '</option>';
            openAccounts(this.accounts).forEach(account => {
                const option = document.createElement('option');
                option.value = account.id;
                option.textContent = account.name;
                accountSelect.appendChild(option);
            });
        }

        // Populate category dropdown (hierarchical with indentation), for the
        // account picked: one someone shared with you takes only their
        // categories (usableCategories), so it follows the account. Only the
        // categories of the type chosen are listed (#497), every one while
        // no type is chosen; a category of the other type is cleared.
        const categorySelect = document.getElementById('quick-add-category');
        const typeSelect = document.getElementById('quick-add-type');
        const fillCategories = () => {
            if (!categorySelect) return;
            const current = categorySelect.value;
            const account = (this.accounts || []).find(a => String(a.id) === accountSelect?.value);
            const scoped = usableCategories(this.categories, [account], [current]);
            categorySelect.innerHTML = '<option value="">' + t('budget', 'No category') + '</option>';
            dom.populateCategorySelect(categorySelect, scoped ? categoryTreeOf(scoped) : (this.categoryTree || this.categories), {
                typeFilter: categoryTypeFor(typeSelect?.value) || undefined,
            });
            categorySelect.value = current;
            if (categorySelect.value !== current) categorySelect.value = '';
        };
        this._fillQuickAddCategories = fillCategories;
        fillCategories();
        if (accountSelect && !accountSelect.dataset.categoryScopeBound) {
            accountSelect.dataset.categoryScopeBound = '1';
            accountSelect.addEventListener('change', () => this._fillQuickAddCategories?.());
        }
        if (typeSelect && !typeSelect.dataset.categoryScopeBound) {
            typeSelect.dataset.categoryScopeBound = '1';
            typeSelect.addEventListener('change', () => this._fillQuickAddCategories?.());
        }

        // Set today's date as default
        const dateInput = document.getElementById('quick-add-date');
        if (dateInput && !dateInput.value) {
            setDateValue(dateInput, formatters.getTodayDateString());
        }
    }

    /**
     * The "0% until ..." tile on the account detail view. Only a liability
     * with an end date shows it. From the end date on it reads "ended" (the
     * promo covers start to the day before end); one still to start says so.
     */
    renderPromoInfo(account) {
        const info = document.getElementById('promo-rate-info');
        const display = document.getElementById('account-promo-display');
        if (!info || !display) return;

        const hasPromo = isLiabilityType(account.type)
            && account.promoRate !== null && account.promoRate !== undefined
            && !!account.promoEnd;
        if (!hasPromo) {
            info.style.display = 'none';
            return;
        }

        const rate = Number(account.promoRate);
        const date = this.formatDate(account.promoEnd);
        const today = formatters.getTodayDateString();
        if (account.promoEnd <= today) {
            display.textContent = /* xgettext:no-javascript-format */ t('budget', '{rate}% ended {date}', { rate, date });
        } else if (account.promoStart && account.promoStart > today) {
            const start = this.formatDate(account.promoStart);
            display.textContent = /* xgettext:no-javascript-format */ t('budget', '{rate}% from {start} until {date}', { rate, start, date });
        } else {
            display.textContent = /* xgettext:no-javascript-format */ t('budget', '{rate}% until {date}', { rate, date });
        }
        info.style.display = 'block';
    }

    /** Empty the promotional rate inputs; saving then removes the promo. */
    clearPromoRate() {
        const rate = document.getElementById('account-promo-rate');
        if (rate) rate.value = '';
        clearDateValue('account-promo-start');
        clearDateValue('account-promo-end');
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveAccount() {
        return once('account-save', document.querySelector('#account-form [type="submit"]'), () => this._saveAccount());
    }

    async _saveAccount() {
        try {
            // Get form elements
            const nameElement = document.getElementById('account-name');
            const typeElement = document.getElementById('account-type');

            if (!nameElement) {
                console.error('Account name element not found');
                showError(t('budget', 'Form error: Account name field not found'));
                return;
            }

            if (!typeElement) {
                console.error('Account type element not found');
                showError(t('budget', 'Form error: Account type field not found'));
                return;
            }

            // Helper function to safely get and clean form values
            const getFormValue = (id, defaultValue = null, isNumeric = false) => {
                const element = document.getElementById(id);
                if (!element) return defaultValue;

                const value = element.value ? String(element.value).trim() : '';
                if (value === '') return defaultValue;

                if (isNumeric) {
                    const numValue = parseFloat(value);
                    return isNaN(numValue) ? defaultValue : numValue;
                }

                return value;
            };

            const accountId = getFormValue('account-id');
            const isEdit = !!accountId;

            const formData = {
                name: getFormValue('account-name', ''),
                type: getFormValue('account-type', ''),
                currency: getFormValue('account-currency', 'USD'),
                institution: getFormValue('form-institution'),
                accountHolderName: getFormValue('account-holder-name'),
                openingDate: getFormValue('account-opening-date'),
                interestRate: getFormValue('account-interest-rate', null, true),
                creditLimit: getFormValue('account-credit-limit', null, true),
                overdraftLimit: getFormValue('account-overdraft-limit', null, true),
                minimumPayment: getFormValue('account-minimum-payment', null, true),
                statementDay: getFormValue('account-statement-day', null, true),
                interestEnabled: document.getElementById('account-interest-enabled')?.checked || false,
                compoundingFrequency: getFormValue('account-compounding-frequency', 'daily'),
                excludedFromReports: document.getElementById('account-excluded-from-reports')?.checked || false,
                excludedFromBudget: document.getElementById('account-excluded-from-budget')?.checked || false
            };

            // The sign of a liability balance is decided by intent, not by what was
            // typed, so the amount travels as a magnitude and this flag says what it
            // means. Sent whenever the TARGET type is a liability — including a type
            // flip — because the server refuses to guess (#353).
            const targetIsLiability = isLiabilityType(formData.type);
            const inCredit = document.getElementById('account-liability-in-credit')?.checked || false;
            if (targetIsLiability) {
                formData.liabilityInCredit = inCredit;
            }

            // Only include balance on create — on edit, balance is managed by transactions
            if (!isEdit) {
                const startingBalance = getFormValue('account-balance', 0, true) || 0;
                if (targetIsLiability && startingBalance < 0) {
                    showError(t('budget', 'Enter the amount owed as a positive number. Tick "This account is in credit" if the lender owes you instead.'));
                    return;
                }
                formData.balance = startingBalance;
            }

            // On edit, send the opening balance ONLY when it was actually changed.
            // Resubmitting it on every save is what allowed an unrelated edit — a
            // rename, a ticked box — to rewrite the stored balance (#353).
            if (isEdit) {
                const field = document.getElementById('account-opening-balance');
                const openingBalance = getFormValue('account-opening-balance', null, true);
                if (field?.dataset.dirty === 'true' && openingBalance !== null) {
                    if (targetIsLiability && openingBalance < 0) {
                        showError(t('budget', 'Enter the amount owed as a positive number. Tick "This account is in credit" if the lender owes you instead.'));
                        return;
                    }
                    formData.openingBalance = openingBalance;
                }
            }

            // A promotional rate belongs to liabilities only; the server refuses
            // one on anything else, so the keys are left out entirely. Entering
            // a rate with no start date means it starts today.
            if (targetIsLiability) {
                const promoRate = getFormValue('account-promo-rate', null, true);
                let promoStart = getFormValue('account-promo-start');
                const promoEnd = getFormValue('account-promo-end');
                if (promoRate !== null && promoStart === null) {
                    promoStart = formatters.getTodayDateString();
                }
                formData.promoRate = promoRate;
                formData.promoStart = promoStart;
                formData.promoEnd = promoEnd;
            }

            // Only an existing account can be closed; the server ignores the key
            // on create anyway (#372).
            if (isEdit) {
                formData.closed = document.getElementById('account-closed')?.checked || false;
            }

            // Sensitive fields: only include if user entered a value
            // For edits, empty means "keep existing" - don't send to avoid overwriting
            const sensitiveFields = ['accountNumber', 'routingNumber', 'sortCode', 'iban', 'swiftBic', 'walletAddress'];
            const sensitiveFieldIds = {
                accountNumber: 'form-account-number',
                routingNumber: 'form-routing-number',
                sortCode: 'form-sort-code',
                iban: 'form-iban',
                swiftBic: 'form-swift-bic',
                walletAddress: 'form-wallet-address'
            };

            sensitiveFields.forEach(field => {
                const value = getFormValue(sensitiveFieldIds[field]);
                // For new accounts: include all fields (null for empty)
                // For edits: only include if user entered a value
                if (!isEdit || value !== null) {
                    formData[field] = value;
                }
            });

            // Validate required fields on frontend
            if (!formData.name || formData.name === '') {
                console.error('Account name is empty');
                showWarning(t('budget', 'Please enter an account name'));
                nameElement.focus();
                return;
            }

            if (!formData.type || formData.type === '') {
                console.error('Account type is empty');
                showWarning(t('budget', 'Please select an account type'));
                typeElement.focus();
                return;
            }

            // Validate account name length
            if (formData.name.length > 255) {
                showWarning(t('budget', 'Account name is too long (maximum 255 characters)'));
                nameElement.focus();
                return;
            }

            // Validate balance on create only (balance is managed by transactions on edit)
            if (!isEdit && isNaN(formData.balance)) {
                showWarning(t('budget', 'Please enter a valid balance amount'));
                document.getElementById('account-balance').focus();
                return;
            }

            // A promotional rate needs an end date after its start; caught here
            // so the form says which box is wrong before the server refuses it
            if (targetIsLiability && formData.promoRate !== null) {
                if (!formData.promoEnd) {
                    showWarning(t('budget', 'Please enter the date the promotional rate ends'));
                    document.getElementById('account-promo-end')?.focus();
                    return;
                }
                if (formData.promoStart >= formData.promoEnd) {
                    showWarning(t('budget', 'The promotional rate must start before it ends.'));
                    document.getElementById('account-promo-start')?.focus();
                    return;
                }
            }

            // Make API request (accountId already defined above for isEdit check)
            const url = accountId
                ? `/apps/budget/api/accounts/${accountId}`
                : '/apps/budget/api/accounts';

            const method = accountId ? 'PUT' : 'POST';

            // No errorMessage: the toast below already says "Failed to save
            // account: …", so a failure without a server message shows its
            // HTTP status there.
            await apiFetch(url, {
                method: method,
                body: formData,
            });

            showSuccess(t('budget', 'Account saved successfully'));
            this.hideModals();
            await this.loadAccounts();
            await this.loadInitialData(); // Refresh dropdowns

            // Refresh dashboard if currently viewing it
            if (window.location.hash === '' || window.location.hash === '#/dashboard') {
                await this.app.loadDashboard();
            }

            // Refresh account details view if it's currently visible
            const detailsView = document.getElementById('account-details-view');
            if (detailsView && detailsView.style.display !== 'none' && accountId) {
                const updatedAccount = this.accounts.find(a => a.id === parseInt(accountId));
                if (updatedAccount) {
                    this.currentAccount = updatedAccount;
                    this.populateAccountOverview(updatedAccount);
                }
            }
        } catch (error) {
            console.error('Failed to save account:', error);

            // Show specific error message if available
            const errorMsg = error.message || t('budget', 'Unknown error occurred');
            showError(t('budget', 'Failed to save account: {error}', { error: errorMsg }));

            // Don't hide modal on error so user can fix and retry
        }
    }

    /**
     * The "closed" control (#372). Hidden on a new account — nothing is born
     * closed — and on an open account whose balance is not zero it carries the
     * same warning the server will give, so the rule is visible before submit.
     */
    syncClosedControl(account) {
        const group = document.getElementById('account-closed-group');
        const box = document.getElementById('account-closed');
        const hint = document.getElementById('account-closed-hint');
        if (!group || !box) return;

        if (!account) {
            group.style.display = 'none';
            box.checked = false;
            if (hint) hint.style.display = 'none';
            return;
        }

        group.style.display = '';
        box.checked = !!account.closed;
        if (!hint) return;

        const balance = parseFloat(account.balance) || 0;
        if (!account.closed && Math.abs(balance) > 0) {
            hint.textContent = t('budget', 'This account has a balance of {balance}. It must be zero before it can be closed.', {
                balance: this.formatCurrency(balance, account.currency)
            });
            hint.style.display = 'block';
        } else {
            hint.style.display = 'none';
        }
    }

    showAccountModal(accountId = null) {
        const modal = document.getElementById('account-modal');
        const title = document.getElementById('account-modal-title');

        if (!modal || !title) {
            console.error('Account modal or title not found');
            return;
        }

        // Which opening of the dialog a load belongs to: one for an account
        // opened earlier (or before Add Account) must never fill it.
        const load = {};
        this._accountDialogLoad = load;
        const form = document.getElementById('account-form');
        // While it loads the fields can't be used and Save is off; Cancel
        // stays usable
        const setLoading = (loading) => {
            const fields = form?.querySelector('.modal-scroll');
            const save = form?.querySelector('[type="submit"]');
            fields?.toggleAttribute('inert', loading);
            if (save) save.disabled = loading;
            if (loading) {
                form?.setAttribute('aria-busy', 'true');
            } else {
                form?.removeAttribute('aria-busy');
            }
        };

        if (accountId) {
            title.textContent = t('budget', 'Edit Account');
            // Cleared and unusable until this account's values are in. It used
            // to show the previous account's values meanwhile, and anything
            // typed in that moment was overwritten by the load while Save
            // still reported success.
            this.resetAccountForm();
            setLoading(true);
            // Populate first, THEN apply type-conditional field visibility. The load
            // is async, so running the conditionals on a fixed timer raced it — if
            // they ran before the type was set, the type-specific fields (credit
            // limit, etc.) stayed hidden until the type was toggled (#330).
            this.loadAccountData(accountId, () => this._accountDialogLoad === load).then((loaded) => {
                if (this._accountDialogLoad !== load) return;
                setLoading(false);
                if (!loaded) {
                    // An empty form's Save would create a new account
                    this.hideModals();
                    return;
                }
                this.setupAccountTypeConditionals();
                this.setupBankingFieldValidation();
                document.getElementById('account-name')?.focus();
            });
        } else {
            title.textContent = t('budget', 'Add Account');
            setLoading(false);
            this.resetAccountForm();
            setTimeout(() => {
                this.setupAccountTypeConditionals();
                this.setupBankingFieldValidation();
            }, 100);
        }

        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');

        // Focus on the name field
        const nameField = document.getElementById('account-name');
        if (nameField) {
            nameField.focus();
        }
    }

    /**
     * Fill the dialog with an account.
     *
     * @param {number} accountId
     * @param {Function} [stillWanted] - False once the dialog has been opened
     *   again, for another account or to add one: the answer is dropped
     * @returns {Promise<boolean>} Whether the dialog now holds the account
     */
    async loadAccountData(accountId, stillWanted = () => true) {
        try {
            const account = await apiFetch(`/apps/budget/api/accounts/${accountId}`);
            if (!stillWanted()) {
                return false;
            }

            document.getElementById('account-id').value = account.id;
            document.getElementById('account-name').value = account.name;
            document.getElementById('account-type').value = account.type;

            // Balance is managed by transactions — show as read-only on edit
            const balanceField = document.getElementById('account-balance');
            if (balanceField) {
                balanceField.value = account.balance;
                balanceField.disabled = true;
                balanceField.title = t('budget', 'Balance is calculated from transactions');
            }
            const balanceLabel = document.getElementById('account-balance-label');
            if (balanceLabel) {
                balanceLabel.textContent = t('budget', 'Current Balance');
            }
            const balanceHelp = document.getElementById('account-balance-help');
            if (balanceHelp) {
                balanceHelp.textContent = t('budget', 'Calculated from transactions');
            }

            // Show opening balance field on edit with live current balance update
            const openingBalanceGroup = document.getElementById('opening-balance-group');
            const openingBalanceField = document.getElementById('account-opening-balance');
            if (openingBalanceGroup && openingBalanceField) {
                openingBalanceGroup.style.display = '';

                const isLiability = isLiabilityType(account.type);
                const originalOpening = parseFloat(account.openingBalance) || 0;
                const originalBalance = parseFloat(account.balance) || 0;
                const netChange = originalBalance - originalOpening;

                // Liabilities show a MAGNITUDE with the meaning carried by the
                // in-credit tick, so a signed number can no longer say two
                // different things (#353). Assets keep the signed value — a
                // negative opening balance there is a legitimate overdraft.
                openingBalanceField.value = isLiability ? Math.abs(originalOpening) : originalOpening;
                openingBalanceField.dataset.signMode = isLiability ? 'magnitude' : 'signed';
                openingBalanceField.dataset.netChange = String(netChange);
                // Only send the field when the user actually changes it. Resubmitting
                // it on every save is what let an unrelated edit rewrite the balance.
                delete openingBalanceField.dataset.dirty;

                const inCreditBox = document.getElementById('account-liability-in-credit');
                if (inCreditBox) {
                    // Ticked from the stored SIGN, so a mis-signed debt shows up as
                    // an obviously wrong "you have overpaid this" the user can correct.
                    inCreditBox.checked = isLiability && originalOpening > 0;
                    // null = never declared, so the explainer only fires on legacy rows.
                    inCreditBox.dataset.storedInCredit = account.liabilityInCredit === true ? 'true'
                        : (account.liabilityInCredit === false ? 'false' : 'null');
                }

                // Replace rather than add: loadAccountData runs on every dialog
                // open and the modal is a shared singleton, so addEventListener
                // stacked a new handler each time and the preview went stale.
                openingBalanceField.oninput = () => {
                    openingBalanceField.dataset.dirty = 'true';
                    this.updateOpeningBalancePreview();
                };
            }

            document.getElementById('account-currency').value = account.currency;
            document.getElementById('form-institution').value = account.institution || '';

            // Sensitive fields: don't populate with masked values, use placeholder instead
            // This prevents the masked value from being saved back and corrupting the data
            const sensitiveFields = [
                { id: 'form-account-number', hasValue: !!account.accountNumber },
                { id: 'form-routing-number', hasValue: !!account.routingNumber },
                { id: 'form-sort-code', hasValue: !!account.sortCode },
                { id: 'form-iban', hasValue: !!account.iban },
                { id: 'form-swift-bic', hasValue: !!account.swiftBic },
                { id: 'form-wallet-address', hasValue: !!account.walletAddress }
            ];

            sensitiveFields.forEach(field => {
                const element = document.getElementById(field.id);
                if (element) {
                    // Remember the authored hint (e.g. "9 digits (US banks)") so
                    // the masked placeholder can be undone without losing it.
                    if (element.dataset.placeholderDefault === undefined) {
                        element.dataset.placeholderDefault = element.placeholder;
                    }
                    element.value = ''; // Don't populate with masked value
                    element.placeholder = field.hasValue
                        ? t('budget', '••••••••  (leave blank to keep current)')
                        : element.dataset.placeholderDefault;
                }
            });

            document.getElementById('account-holder-name').value = account.accountHolderName || '';
            setDateValue('account-opening-date', account.openingDate || '');
            document.getElementById('account-promo-rate').value = account.promoRate ?? '';
            setDateValue('account-promo-start', account.promoStart || '');
            setDateValue('account-promo-end', account.promoEnd || '');
            document.getElementById('account-interest-rate').value = account.interestRate || '';
            document.getElementById('account-credit-limit').value = account.creditLimit || '';
            document.getElementById('account-overdraft-limit').value = account.overdraftLimit || '';
            document.getElementById('account-minimum-payment').value = account.minimumPayment || '';
            document.getElementById('account-statement-day').value = account.statementDay || '';

            const interestEnabledEl = document.getElementById('account-interest-enabled');
            if (interestEnabledEl) interestEnabledEl.checked = account.interestEnabled || false;
            const compoundingEl = document.getElementById('account-compounding-frequency');
            if (compoundingEl) compoundingEl.value = account.compoundingFrequency || 'daily';
            const excludedEl = document.getElementById('account-excluded-from-reports');
            if (excludedEl) excludedEl.checked = account.excludedFromReports || false;
            const offBudgetEl = document.getElementById('account-excluded-from-budget');
            if (offBudgetEl) offBudgetEl.checked = account.excludedFromBudget || false;
            this.syncClosedControl(account);
            return true;
        } catch (error) {
            console.error('Failed to load account data:', error);
            if (stillWanted()) {
                showError(t('budget', 'Failed to load account data'));
            }
            return false;
        }
    }

    /**
     * Sign the opening-balance field the way the server will, so the Current
     * Balance readout below it previews the real outcome before Save (#353).
     */
    openingBalanceSignedValue() {
        const field = document.getElementById('account-opening-balance');
        if (!field) {
            return 0;
        }
        const typed = parseFloat(field.value) || 0;
        if (field.dataset.signMode !== 'magnitude') {
            return typed;
        }
        const inCredit = document.getElementById('account-liability-in-credit')?.checked || false;
        return inCredit ? Math.abs(typed) : -Math.abs(typed);
    }

    /**
     * Refresh the read-only Current Balance field from the typed opening
     * balance. Editing only: on a new account that field is the starting
     * balance being typed, and the hidden opening balance (0) overwrote it
     * whenever the type, currency or "in credit" changed.
     */
    updateOpeningBalancePreview() {
        const field = document.getElementById('account-opening-balance');
        const balanceField = document.getElementById('account-balance');
        if (!field || !balanceField || !document.getElementById('account-id')?.value) {
            return;
        }
        const netChange = parseFloat(field.dataset.netChange) || 0;
        balanceField.value = (this.openingBalanceSignedValue() + netChange).toFixed(2);
    }

    /**
     * Keep the balance controls in step with the selected account type (#353).
     *
     * Runs on every dialog open as well as on a type change, so the magnitude
     * conversion is gated on signMode ACTUALLY changing — converting on a plain
     * open would flip the prefilled value a second time.
     */
    renderLiabilityBalanceControl() {
        const typeEl = document.getElementById('account-type');
        const field = document.getElementById('account-opening-balance');
        const group = document.getElementById('liability-in-credit-group');
        const inCreditBox = document.getElementById('account-liability-in-credit');
        if (!typeEl || !field) {
            return;
        }

        const isLiability = isLiabilityType(typeEl.value);
        const wasLiability = field.dataset.signMode === 'magnitude';

        if (field.dataset.signMode && wasLiability !== isLiability) {
            // A real type flip. Reinterpret what is on screen for the new
            // convention and mark it dirty, so the flip always carries an
            // explicit value and the server never has to guess.
            const typed = parseFloat(field.value) || 0;
            field.value = isLiability || inCreditBox?.checked ? Math.abs(typed) : -Math.abs(typed);
            field.dataset.dirty = 'true';
            if (inCreditBox) {
                inCreditBox.checked = false;
            }
        }
        field.dataset.signMode = isLiability ? 'magnitude' : 'signed';

        if (group) {
            group.style.display = isLiability ? '' : 'none';
        }

        const label = document.getElementById('account-opening-balance-label');
        if (label) {
            label.textContent = isLiability
                ? t('budget', 'Amount owed')
                : t('budget', 'Opening Balance');
        }
        const helpText = document.getElementById('account-opening-balance-help');
        if (helpText) {
            helpText.textContent = isLiability
                ? t('budget', 'Enter what you owe as a plain positive number — the app records it as a debt for you.')
                : t('budget', 'The starting balance when this account was created');
        }
        const balanceLabelEl = document.getElementById('account-balance-label');
        if (balanceLabelEl && !document.getElementById('account-id')?.value) {
            balanceLabelEl.textContent = isLiability
                ? t('budget', 'Amount owed')
                : t('budget', 'Starting Balance');
        }

        // Only for a row whose sign was never declared: say plainly how the app is
        // currently reading it, which is how a user finds out their debt became an asset.
        const notice = document.getElementById('liability-in-credit-notice');
        if (notice) {
            const undeclared = inCreditBox?.dataset.storedInCredit === 'null';
            if (isLiability && inCreditBox?.checked && undeclared) {
                notice.textContent = t('budget', 'This account is currently recorded as being in credit — as if the lender owes you this money, which adds it to your net worth. If you actually owe it, untick the box above and save.');
                notice.style.display = '';
            } else {
                notice.style.display = 'none';
            }
        }

        this.updateOpeningBalancePreview();
    }

    resetAccountForm() {
        const form = document.getElementById('account-form');
        if (!form) {
            console.error('Account form not found');
            return;
        }
        form.reset();
        clearDateValue('account-opening-date');
        this.clearPromoRate();
        this.syncClosedControl(null);

        const accountId = document.getElementById('account-id');
        const currency = document.getElementById('account-currency');
        const balance = document.getElementById('account-balance');

        if (accountId) accountId.value = '';
        if (currency) currency.value = this.settings?.default_currency || 'GBP';
        if (balance) {
            balance.value = '0';
            balance.disabled = false;
            balance.title = '';
        }
        const balanceLabel = document.getElementById('account-balance-label');
        if (balanceLabel) {
            balanceLabel.textContent = t('budget', 'Starting Balance');
        }
        const balanceHelp = document.getElementById('account-balance-help');
        if (balanceHelp) {
            balanceHelp.textContent = t('budget', 'The balance this account starts with');
        }

        // A reused form still carries the previous account's masked placeholders.
        ['form-account-number', 'form-routing-number', 'form-sort-code',
            'form-iban', 'form-swift-bic', 'form-wallet-address'].forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.placeholder = el.dataset.placeholderDefault ?? el.placeholder;
            }
        });

        // Hide opening balance field on new account form
        const openingBalanceGroup = document.getElementById('opening-balance-group');
        if (openingBalanceGroup) {
            openingBalanceGroup.style.display = 'none';
        }
        const openingBalanceField = document.getElementById('account-opening-balance');
        if (openingBalanceField) {
            openingBalanceField.value = '0';
            // The modal is a shared singleton — leaving these set would carry the
            // previous account's sign convention into the next one (#353).
            delete openingBalanceField.dataset.signMode;
            delete openingBalanceField.dataset.dirty;
            openingBalanceField.dataset.netChange = '0';
            openingBalanceField.oninput = null;
        }
        const inCreditGroup = document.getElementById('liability-in-credit-group');
        if (inCreditGroup) {
            inCreditGroup.style.display = 'none';
        }
        const inCreditBox = document.getElementById('account-liability-in-credit');
        if (inCreditBox) {
            inCreditBox.checked = false;
            inCreditBox.dataset.storedInCredit = 'null';
        }
        const inCreditNotice = document.getElementById('liability-in-credit-notice');
        if (inCreditNotice) {
            inCreditNotice.style.display = 'none';
        }
    }

    async editAccount(id) {
        this.showAccountModal(id);
    }

    /**
     * Send the account DELETE request. When deleteTransactions is true, the
     * server clears the account's ledger before removing it (#336).
     */
    _sendAccountDelete(id, deleteTransactions) {
        return apiFetch(`/apps/budget/api/accounts/${id}`
            + (deleteTransactions ? '?deleteTransactions=true' : ''), {
            method: 'DELETE',
            errorMessage: t('budget', 'Failed to delete account'),
        });
    }

    async deleteAccount(id) {
        if (!await confirmDialog(
            t('budget', 'Are you sure you want to delete this account? This action cannot be undone.')
                + '\n\n' + t('budget', 'Any bills, transfers or recurring income that use it are switched off.'),
            { destructive: true }
        )) {
            return;
        }

        try {
            let result;
            try {
                result = await this._sendAccountDelete(id, false);
            } catch (error) {
                // The account still has transactions — offer to delete those too
                // rather than making the user empty the ledger by hand (#336).
                if (!(error instanceof ApiError) || error.status !== 409
                    || error.data?.code !== 'has_transactions') {
                    throw error;
                }
                const count = error.data.transactionCount || 0;
                const question = count > 0
                    ? t('budget', 'This account still has {count} transaction(s). Delete them along with the account? This cannot be undone.', { count })
                    : t('budget', 'This account still has transactions. Delete them along with the account? This cannot be undone.');
                if (!await confirmDialog(question, { destructive: true })) {
                    return;
                }
                result = await this._sendAccountDelete(id, true);
            }

            showSuccess(result?.deletedTransactions > 0
                ? t('budget', 'Account and its {count} transaction(s) deleted', { count: result?.deletedTransactions })
                : t('budget', 'Account deleted successfully'));
            await this.loadAccounts();
            await this.loadInitialData(); // Refresh dropdowns

            // Refresh dashboard if currently viewing it
            if (window.location.hash === '' || window.location.hash === '#/dashboard') {
                await this.app.loadDashboard();
            }
        } catch (error) {
            console.error('Failed to delete account:', error);
            showError(t('budget', 'Failed to delete account: {error}', { error: error.message }));
        }
    }

    async setupAccountTypeConditionals() {
        const accountType = document.getElementById('account-type').value;
        const currency = document.getElementById('account-currency').value || 'USD';

        // Hide all conditional groups first
        document.querySelectorAll('.form-group.conditional').forEach(group => {
            group.style.display = 'none';
        });

        // Get banking field requirements for the selected currency
        try {
            await apiFetch(`/apps/budget/api/accounts/banking-requirements/${currency}`);
        } catch (error) {
            console.warn('Failed to load banking requirements:', error);
        }

        // Show relevant fields based on account type and currency
        switch (accountType) {
            case 'checking':
            case 'savings':
                // Show all banking fields — users fill in whichever applies to their bank
                // (e.g., a USD account at a European bank still uses IBAN)
                document.getElementById('routing-number-group').style.display = 'block';
                document.getElementById('sort-code-group').style.display = 'block';
                document.getElementById('iban-group').style.display = 'block';
                document.getElementById('swift-bic-group').style.display = 'block';
                document.getElementById('overdraft-limit-group').style.display = 'block';

                if (accountType === 'savings') {
                    document.getElementById('interest-rate-group').style.display = 'block';
                    document.getElementById('interest-enabled-group').style.display = 'block';
                    document.getElementById('compounding-frequency-group').style.display = 'block';
                }
                break;

            case 'credit_card':
                // Show credit card specific fields
                document.getElementById('credit-limit-group').style.display = 'block';
                document.getElementById('interest-rate-group').style.display = 'block';
                document.getElementById('interest-enabled-group').style.display = 'block';
                document.getElementById('compounding-frequency-group').style.display = 'block';
                document.getElementById('minimum-payment-group').style.display = 'block';
                document.getElementById('statement-day-group').style.display = 'block';
                document.getElementById('promo-rate-group').style.display = 'block';
                break;

            case 'loan':
            case 'mortgage':
            case 'line_of_credit':
                // Show loan/liability specific fields
                document.getElementById('interest-rate-group').style.display = 'block';
                document.getElementById('interest-enabled-group').style.display = 'block';
                document.getElementById('compounding-frequency-group').style.display = 'block';
                document.getElementById('minimum-payment-group').style.display = 'block';
                document.getElementById('promo-rate-group').style.display = 'block';
                if (accountType === 'line_of_credit') {
                    // Statement cycles are card-like, not loan-like
                    document.getElementById('statement-day-group').style.display = 'block';
                }
                break;

            case 'investment':
            case 'money_market':
                // Show investment account fields
                document.getElementById('routing-number-group').style.display = 'block';
                document.getElementById('sort-code-group').style.display = 'block';
                document.getElementById('iban-group').style.display = 'block';
                document.getElementById('swift-bic-group').style.display = 'block';
                document.getElementById('interest-rate-group').style.display = 'block';
                document.getElementById('interest-enabled-group').style.display = 'block';
                document.getElementById('compounding-frequency-group').style.display = 'block';
                break;

            case 'cash':
                // No additional fields for cash accounts
                break;

            case 'cryptocurrency': {
                // Show wallet address field only
                const walletGroup = document.getElementById('wallet-address-group');
                if (walletGroup) {
                    walletGroup.style.display = 'block';
                }
                break;
            }
        }

        // Match the balance inputs' step to the selected currency's precision
        // (crypto → 8dp, JOD → 3dp, fiat → 2dp) rather than the account type (#331).
        const step = formatters.currencyStep(currency, this.app?.settings || {});
        ['account-balance', 'account-opening-balance'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.step = step;
        });

        // Balance controls follow the selected type: magnitude + in-credit tick
        // for a debt, signed for an asset (#353).
        this.renderLiabilityBalanceControl();

        // Field visibility just changed — a whole column block may now be empty
        this.refreshAccountSections();
    }

    /**
     * Hide a column block whose every field is hidden for the chosen account
     * type — a Cash account has no rates or limits, so the heading and its
     * dividing rule shouldn't be left stranded on screen.
     *
     * Visibility is read from the inline display that setupAccountTypeConditionals
     * writes rather than from offsetParent, so this works while the dialog is
     * still hidden.
     */
    refreshAccountSections() {
        document.querySelectorAll('#account-form .form-block').forEach(block => {
            const hasVisibleField = Array.from(block.querySelectorAll('.form-group'))
                .some(group => group.style.display !== 'none');
            block.style.display = hasVisibleField ? '' : 'none';
        });
    }

    async setupInstitutionAutocomplete() {
        const input = document.getElementById('form-institution');
        const suggestions = document.getElementById('institution-suggestions');
        const query = input.value.toLowerCase();

        if (query.length < 2) {
            suggestions.style.display = 'none';
            return;
        }

        try {
            // Get banking institutions from backend
            if (!this.bankingInstitutions) {
                this.bankingInstitutions = await apiFetch('/apps/budget/api/accounts/banking-institutions');
            }

            // Get currency to show relevant banks
            const currency = document.getElementById('account-currency').value || 'USD';
            const currencyMap = { 'USD': 'US', 'GBP': 'UK', 'EUR': 'EU', 'CAD': 'CA' };
            const region = currencyMap[currency] || 'US';

            const banks = this.bankingInstitutions[region] || this.bankingInstitutions['US'];
            const filteredBanks = banks.filter(bank =>
                bank.toLowerCase().includes(query)
            ).slice(0, 8);

            if (filteredBanks.length > 0) {
                suggestions.innerHTML = filteredBanks.map(bank =>
                    `<div class="autocomplete-item" data-bank-name="${bank}">${bank}</div>`
                ).join('');
                suggestions.style.display = 'block';
            } else {
                suggestions.style.display = 'none';
            }
        } catch (error) {
            console.warn('Failed to load banking institutions:', error);
            suggestions.style.display = 'none';
        }
    }

    selectInstitution(bankName) {
        document.getElementById('form-institution').value = bankName;
        document.getElementById('institution-suggestions').style.display = 'none';
    }

    // Real-time validation methods
    async validateBankingField(fieldType, value, fieldId) {
        if (!value || value.length < 3) {
            this.clearValidationFeedback(fieldId);
            return;
        }

        try {
            let result;
            try {
                result = await apiFetch(`/apps/budget/api/accounts/validate/${fieldType}`, {
                    method: 'POST',
                    // routing-number -> routingNumber, the controller's parameter name
                    body: { [fieldType.replace(/-(\w)/g, (_, c) => c.toUpperCase())]: value },
                });
            } catch (error) {
                // A refused check still shows its error body as the feedback
                if (!(error instanceof ApiError) || !error.data) throw error;
                result = error.data;
            }
            this.showValidationFeedback(fieldId, result);

            // Auto-format if validation succeeded
            if (result.valid && result.formatted && result.formatted !== value) {
                document.getElementById(fieldId).value = result.formatted;
            }
        } catch (error) {
            console.warn(`Failed to validate ${fieldType}:`, error);
        }
    }

    showValidationFeedback(fieldId, result) {
        const field = document.getElementById(fieldId);
        const formGroup = field.closest('.form-group');

        // Remove existing feedback
        this.clearValidationFeedback(fieldId);

        // Add validation state
        field.classList.remove('error', 'success');
        field.classList.add(result.valid ? 'success' : 'error');

        // Add feedback message
        if (!result.valid && result.error) {
            const feedback = document.createElement('div');
            feedback.className = 'field-feedback error';
            feedback.textContent = result.error;
            feedback.id = `${fieldId}-feedback`;
            formGroup.appendChild(feedback);
        } else if (result.valid) {
            const feedback = document.createElement('div');
            feedback.className = 'field-feedback success';
            feedback.innerHTML = '<span class="icon-checkmark"></span> ' + t('budget', 'Valid');
            feedback.id = `${fieldId}-feedback`;
            formGroup.appendChild(feedback);
        }
    }

    clearValidationFeedback(fieldId) {
        const field = document.getElementById(fieldId);

        field.classList.remove('error', 'success');

        const existingFeedback = document.getElementById(`${fieldId}-feedback`);
        if (existingFeedback) {
            existingFeedback.remove();
        }
    }

    setupBankingFieldValidation() {
        // IBAN validation
        const ibanField = document.getElementById('form-iban');
        if (ibanField) {
            ibanField.addEventListener('blur', () => {
                this.validateBankingField('iban', ibanField.value, 'form-iban');
            });
        }

        // Routing number validation
        const routingField = document.getElementById('form-routing-number');
        if (routingField) {
            routingField.addEventListener('blur', () => {
                this.validateBankingField('routing-number', routingField.value, 'form-routing-number');
            });
        }

        // Sort code validation
        const sortCodeField = document.getElementById('form-sort-code');
        if (sortCodeField) {
            sortCodeField.addEventListener('blur', () => {
                this.validateBankingField('sort-code', sortCodeField.value, 'form-sort-code');
            });
        }

        // SWIFT/BIC validation
        const swiftField = document.getElementById('form-swift-bic');
        if (swiftField) {
            swiftField.addEventListener('blur', () => {
                this.validateBankingField('swift-bic', swiftField.value, 'form-swift-bic');
            });
        }

        // Currency change handler
        const currencyField = document.getElementById('account-currency');
        if (currencyField) {
            currencyField.addEventListener('change', () => {
                this.setupAccountTypeConditionals();
            });
        }
    }

    // Helper methods for account display
    getAccountTypeInfo(accountType) {
        const typeMap = {
            'checking': {
                icon: 'icon-checkmark',
                color: '#4A90E2',
                label: t('budget', 'Checking Account')
            },
            'savings': {
                icon: 'icon-folder',
                color: '#50E3C2',
                label: t('budget', 'Savings Account')
            },
            'credit_card': {
                icon: 'icon-category-integration',
                color: '#F5A623',
                label: t('budget', 'Credit Card')
            },
            'investment': {
                icon: 'icon-category-monitoring',
                color: '#7ED321',
                label: t('budget', 'Investment')
            },
            'loan': {
                icon: 'icon-file',
                color: '#D0021B',
                label: t('budget', 'Loan')
            },
            'mortgage': {
                icon: 'icon-home',
                color: '#B8541A',
                label: t('budget', 'Mortgage')
            },
            'line_of_credit': {
                icon: 'icon-category-integration',
                color: '#C2185B',
                label: t('budget', 'Line of Credit')
            },
            'cash': {
                icon: 'icon-category-monitoring',
                color: '#9013FE',
                label: t('budget', 'Cash')
            },
            'cryptocurrency': {
                icon: 'icon-link',
                color: '#F7931A',
                label: t('budget', 'Cryptocurrency')
            }
        };

        return typeMap[accountType] || {
            icon: 'icon-folder',
            color: '#999999',
            label: t('budget', 'Unknown')
        };
    }

    getAccountHealthStatus(account) {
        const balance = account.balance || 0;
        const type = account.type;

        // For credit cards, check credit utilization
        if (type === 'credit_card' && account.creditLimit) {
            const utilization = Math.max(0, -balance) / account.creditLimit;
            if (utilization > 0.9) {
                return {
                    class: 'critical',
                    icon: 'icon-error',
                    tooltip: t('budget', 'Credit utilization very high')
                };
            } else if (utilization > 0.7) {
                return {
                    class: 'warning',
                    icon: 'icon-triangle-s',
                    tooltip: t('budget', 'Credit utilization high')
                };
            }
        }

        // Check overdraft limits
        if (account.overdraftLimit && balance < -account.overdraftLimit) {
            return {
                class: 'critical',
                icon: 'icon-error',
                tooltip: t('budget', 'Exceeds overdraft limit')
            };
        }

        // For regular accounts, check for negative balances. Inside an agreed
        // overdraft is nothing to warn about.
        if (balance < 0 && !account.overdraftLimit && !['credit_card', 'loan', 'mortgage', 'line_of_credit'].includes(type)) {
            return {
                class: 'warning',
                icon: 'icon-triangle-s',
                tooltip: t('budget', 'Negative balance')
            };
        }

        return {
            class: 'healthy',
            icon: 'icon-checkmark',
            tooltip: t('budget', 'Account is in good standing')
        };
    }

    viewAccountTransactions(accountId) {
        // Switch to transactions view and filter by account
        this.showView('transactions');

        // Set the account filter
        const accountFilter = document.getElementById('filter-account');
        if (accountFilter) {
            accountFilter.value = accountId.toString();
        }

        // Load transactions for this account
        this.loadTransactions();
    }

    /**
     * Download this account's transactions as CSV.
     *
     * Asks the server for everything matching the current filters rather than
     * writing out the page already on screen, which silently stopped at 50 rows
     * and made a year-end export look complete when it wasn't (#344).
     */
    async exportAccountTransactions() {
        const account = this.currentAccount;
        if (!account) {
            return;
        }

        if (!this.accountTransactions || this.accountTransactions.length === 0) {
            showWarning(t('budget', 'No transactions to export'));
            return;
        }

        const params = new URLSearchParams({ accountId: account.id });
        const filters = this.accountFilters || {};
        const passThrough = ['category', 'type', 'status', 'dateFrom', 'dateTo', 'amountMin', 'amountMax', 'search'];
        passThrough.forEach(key => {
            if (filters[key]) {
                params.set(key, filters[key]);
            }
        });
        if (filters.tagIds && filters.tagIds.length > 0) {
            filters.tagIds.forEach(tagId => params.append('tagIds[]', tagId));
        }
        if (this.accountSort) {
            params.set('sort', this.accountSort.field);
            params.set('direction', this.accountSort.direction);
        }

        try {
            await downloadTransactionsCsv(params, account.name || 'account');
        } catch (error) {
            console.error('Failed to export transactions:', error);
            showError(t('budget', 'Failed to export transactions'));
        }
    }
}
