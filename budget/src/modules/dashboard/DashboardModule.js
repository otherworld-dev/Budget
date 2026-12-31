/**
 * DashboardModule - Handles all dashboard-related functionality
 *
 * This module manages:
 * - Loading and displaying dashboard data
 * - Hero tiles (Net Worth, Income, Expenses, Savings)
 * - Dashboard widgets (accounts, transactions, charts, alerts, etc.)
 * - Dashboard customization (drag & drop, show/hide tiles)
 * - Chart rendering (spending, trends, net worth history)
 */

import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import Chart from '../../utils/chart.js';
import { DASHBOARD_WIDGETS } from '../../config/dashboardWidgets.js';
import { showSuccess, showError } from '../../utils/notifications.js';
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import { GridStack } from 'gridstack';
import 'gridstack/dist/gridstack.min.css';
import { groupProjects, progressFor } from '../projects/projectMath.js';
import { progressBarAttrs, overBudgetText } from '../../utils/budgetProgress.js';
import { apiFetch, ApiError } from '../../utils/api.js';
import { isClosedAccount } from '../../utils/accounts.js';
import { isLiabilityType } from '../../utils/helpers.js';
import { semanticColour } from '../../utils/amountColours.js';
import { splitPartText } from '../../utils/tags.js';
import { hiddenCategoryBranch, withoutHiddenCategories, categoryPickerRows } from '../../utils/categoryVisibility.js';
import { rowCategoryName } from '../transactions/transactionRow.js';
import { loadRunway, resetRunway, renderRunwayTile, openRunwaySetup, setRunwayContext, RUNWAY_TILE_KEYS } from './runway/RunwayTiles.js';

const GRIDSTACK_SIZE_MAP = {
    xs: { w: 1, h: 1 },
    s: { w: 1, h: 4 },
    m: { w: 2, h: 4 },
    l: { w: 3, h: 4 },  // w will be set dynamically to match column count
};

/** Widget types that support multiple instances on the dashboard */
const DUPLICABLE_WIDGETS = ['trendChart', 'spendingChart', 'netWorthHistory', 'assetValueHistory', 'recentTransactions'];
const MAX_INSTANCES = 5;

/** Category dots a Recent Transactions row shows for a split before the line stops being a label. */
const MAX_SPLIT_CATEGORY_DOTS = 3;

/**
 * Time-series chart tiles that display a date range and get a read-only period
 * indicator. These all default to a 6-month view and are driven by the unified
 * `dateRange` tile setting, so the indicator is always accurate for them.
 */
const PERIOD_INDICATOR_WIDGETS = ['trendChart', 'spendingChart', 'netWorthHistory', 'assetValueHistory'];

// Hero tiles whose figures cover the current budget period
const PERIOD_HERO_WIDGETS = [
    'income', 'expenses', 'savings', 'savingsRate', 'cashFlow',
    'budgetRemaining', 'budgetHealth', 'accountIncome', 'accountExpenses',
];

export default class DashboardModule {
    constructor(app) {
        this.app = app;
        this._pendingSettings = {};
        this._saveSettingsTimer = null;
        this._saveSettingsPromise = null;
    }

    /**
     * Debounced settings save — coalesces multiple rapid updates into a single
     * API call. Merges all pending key/value pairs and flushes after 300ms of
     * inactivity. Returns a promise that resolves when the save completes.
     */
    _saveSettings(settings) {
        Object.assign(this._pendingSettings, settings);

        if (this._saveSettingsTimer) {
            clearTimeout(this._saveSettingsTimer);
        }

        this._saveSettingsPromise = new Promise((resolve, reject) => {
            this._saveSettingsTimer = setTimeout(async () => {
                const toSave = { ...this._pendingSettings };
                this._pendingSettings = {};
                this._saveSettingsTimer = null;

                try {
                    await apiFetch('/apps/budget/api/settings', {
                        method: 'PUT',
                        body: toSave
                    });

                    // Update local settings cache
                    Object.assign(this.settings, toSave);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            }, 300);
        });

        return this._saveSettingsPromise;
    }

    // State proxies
    get accounts() { return this.app.accounts; }
    get categories() { return this.app.categories; }
    get settings() { return this.app.settings; }
    get charts() { return this.app.charts; }
    get dashboardConfig() { return this.app.dashboardConfig; }
    get dashboardLocked() { return this.app.dashboardLocked; }
    set dashboardLocked(value) { this.app.dashboardLocked = value; }
    get widgetDataLoaded() { return this.app.widgetDataLoaded; }
    get widgetData() { return this.app.widgetData; }
    get savingsGoals() { return this.app.savingsGoals; }

    // ===========================
    // Instance Helpers
    // ===========================

    /** Get the base widget type from an instance ID (e.g., 'trendChart__2' → 'trendChart') */
    getWidgetType(instanceId) {
        if (instanceId.includes('__')) {
            return this.dashboardConfig.widgets?.instances?.[instanceId] || instanceId.split('__')[0];
        }
        return instanceId;
    }

    /** Check if an instanceId is a duplicate (not the base) */
    isDuplicateInstance(instanceId) {
        return instanceId.includes('__');
    }

    /** Generate next instance ID for a widget type */
    generateInstanceId(widgetType) {
        const instances = this.dashboardConfig.widgets?.instances || {};
        let max = 1;
        for (const key of Object.keys(instances)) {
            if (key.startsWith(widgetType + '__')) {
                const num = parseInt(key.split('__')[1]);
                if (num >= max) max = num + 1;
            }
        }
        return `${widgetType}__${max}`;
    }

    /** Count how many instances exist for a widget type (including the base) */
    countInstances(widgetType) {
        let count = 1; // base instance
        const instances = this.dashboardConfig.widgets?.instances || {};
        for (const key of Object.keys(instances)) {
            if (instances[key] === widgetType) count++;
        }
        return count;
    }

    /** Get the card element for an instance */
    getWidgetCard(instanceId) {
        return document.querySelector(`[data-widget-id="${instanceId}"]`);
    }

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
    // Main Dashboard Load
    // ===========================

    async loadDashboard() {
        try {
            // Hero stats follow the configured budget cycle, not the calendar month.
            const now = new Date();
            const budgetStartDay = parseInt(this.settings?.budget_start_day || '1', 10);
            const currentPeriod = formatters.getPeriodDateRange('monthly', budgetStartDay, now);
            const periodStart = currentPeriod.start;
            const periodEnd = currentPeriod.end;
            const periodMonth = formatters.budgetMonthForCycle(periodStart, periodEnd);

            // The trend and spending charts are month series: calendar months,
            // or budget months when the user chose them in Settings (#457).
            // They cover whole months and stop at the current one's end; a
            // calendar series running to a cycle's end in next month would
            // add an empty bar for it.
            const chartStartDay = formatters.reportMonthStartDay(this.settings);
            const chartMonth = formatters.currentBudgetMonth(chartStartDay, now);
            const sixMonthsAgo = formatters.budgetMonthRange(formatters.shiftMonth(chartMonth, -5), chartStartDay).start;
            const endOfMonth = formatters.budgetMonthRange(chartMonth, chartStartDay).end;
            // The hero tiles compare this budget period so far with the same
            // number of days of the one before
            const previousPeriod = formatters.comparablePreviousRange(
                formatters.budgetMonthRange(formatters.shiftMonth(periodMonth, -1), budgetStartDay),
                currentPeriod,
                formatters.formatDateForAPI(now),
            );

            // Cache-busting timestamp to ensure fresh data
            const cacheBuster = Date.now();

            // The runway tiles fetch once per load, after edits included
            this._resetRunwayTiles();
            // So does the Uncategorized count, or categorising rows elsewhere
            // would leave it stale until a page reload
            delete this.widgetDataLoaded.uncategorizedCount;

            // Projects tile (#391): asked for alongside the rest and never
            // rejects, so a failure only leaves the tile out
            const projectsRequest = this.fetchProjectsForTile();

            // A failed summary, trend or transactions request draws those
            // tiles empty and still lets the rest of the dashboard set up
            const orEmpty = (fallback) => (error) => {
                if (error instanceof ApiError) return fallback;
                throw error;
            };

            // Load all dashboard data in parallel for better performance
            const [summary, previousSummary, trendData, transactions, billsRaw, budgetDataRaw, goalsRaw, pensionRaw, assetRaw, netWorthRaw, alertsRaw, debtSummary, assetValueHistory, investmentRaw] = await Promise.all([
                // Current budget cycle summary for hero stats
                apiFetch(`/apps/budget/api/reports/summary?startDate=${periodStart}&endDate=${periodEnd}&_=${cacheBuster}`).catch(orEmpty({})),
                // The same days of the cycle before, for the hero tiles' "vs last month"
                apiFetch(`/apps/budget/api/reports/summary?startDate=${previousPeriod.start}&endDate=${previousPeriod.end}&_=${cacheBuster}`).catch(orEmpty({})),
                // 6-month summary for trend charts
                apiFetch(`/apps/budget/api/reports/summary?startDate=${sixMonthsAgo}&endDate=${endOfMonth}&_=${cacheBuster}`).catch(orEmpty({})),
                apiFetch(`/apps/budget/api/transactions?limit=${this._recentTxLimit()}`).catch(orEmpty([])),
                apiFetch(this.upcomingBillsUrl()).catch(() => null),
                apiFetch(`/apps/budget/api/reports/budget?startDate=${periodStart}&endDate=${periodEnd}&snapshotMonth=${periodMonth}`).catch(() => null),
                apiFetch('/apps/budget/api/savings-goals').catch(() => null),
                apiFetch('/apps/budget/api/pensions/summary').catch(() => null),
                apiFetch('/apps/budget/api/assets/summary').catch(() => null),
                apiFetch('/apps/budget/api/net-worth/snapshots?days=30').catch(() => null),
                apiFetch('/apps/budget/api/alerts').catch(() => null),
                apiFetch('/apps/budget/api/debts/summary').catch(() => null),
                apiFetch('/apps/budget/api/assets/value-history?days=30').catch(() => null),
                apiFetch('/apps/budget/api/investments/summary').catch(() => null)
            ]);

            const bills = billsRaw ?? [];
            const budgetData = budgetDataRaw && typeof budgetDataRaw === 'object' ? budgetDataRaw : { categories: [] };
            const savingsGoals = goalsRaw ?? [];
            const pensionSummary = pensionRaw ?? { totalPensionWorth: 0, pensionCount: 0 };
            const assetSummary = assetRaw ?? { totalAssetWorth: 0, assetCount: 0 };
            const netWorthSnapshots = netWorthRaw ?? [];
            const budgetAlerts = alertsRaw ?? [];

            // Update Hero Section (current month data)
            summary.previousTotals = previousSummary.totals || null;
            this.updateDashboardHero(summary, pensionSummary, assetSummary, investmentRaw ?? {});
            this.updateHeroPeriodHints(budgetStartDay > 1 ? currentPeriod.label : null);

            // Reveal hero section after data is loaded
            const heroEl = document.querySelector('.dashboard-hero');
            if (heroEl) heroEl.style.opacity = '1';

            // Update Account Widget (current balances from current month summary)
            this.updateAccountsWidget(summary.accounts || []);

            // Update Budget Alerts Widget
            this.updateBudgetAlertsWidget(budgetAlerts);
            this.widgetDataLoaded.budgetAlerts = true;

            // Update Recent Transactions
            this.updateRecentTransactions(transactions.transactions || transactions);
            this.widgetDataLoaded.recentTransactions = true;

            // Update Upcoming Bills Widget
            this.widgetData.upcomingBills = bills;
            this.updateUpcomingBillsWidget(bills);
            this.widgetDataLoaded.upcomingBills = true;

            // Update Budget Progress Widget
            this.updateBudgetProgressWidget(budgetData.categories || []);
            this.widgetDataLoaded.budgetProgress = true;

            // Update Savings Goals Widget
            this.updateSavingsGoalsWidget(savingsGoals);
            this.widgetDataLoaded.savingsGoals = true;

            // Projects tile (#391): waited for here so the card is showing
            // when Gridstack builds the grid and the tile gets its saved
            // place. Arriving later, it would be added in the first free slot.
            this.updateProjectsWidget(await projectsRequest);
            this.widgetDataLoaded.projects = true;

            // Update Pension Dashboard Card
            this.updatePensionsSummary(pensionSummary);

            // Update Assets Dashboard Card
            this.updateAssetsSummary(assetSummary, assetValueHistory);

            // Update Debt Payoff Dashboard Card
            this.updateDebtPayoffWidget(debtSummary);
            this.widgetDataLoaded.debtPayoff = true;

            // Phase 1: Update New Hero Tiles (use existing data)
            this.updateSavingsRateHero(summary);
            this.updateCashFlowHero(summary);
            this.updateBudgetRemainingHero(budgetData);
            this.updateBudgetHealthHero(budgetAlerts, budgetData);
            this._lowBalanceSummaryAccounts = summary.accounts || [];
            this.updateLowBalanceAlertHero();

            // Per-Account Hero Tiles
            this._lastSummary = summary;
            this.updateAccountIncomeHero(summary);
            this.updateAccountExpensesHero(summary);

            // Phase 1: Update New Widget Tiles (use existing data)
            if (trendData.spending) {
                this.updateTopCategoriesWidget(trendData.spending, trendData.currency);
                this.widgetDataLoaded.topCategories = true;
            }
            this.updateAccountPerformanceWidget(summary.accounts || []);
            this.widgetDataLoaded.accountPerformance = true;
            this.updateBudgetBreakdownWidget(budgetData.categories || []);
            this.widgetDataLoaded.budgetBreakdown = true;
            this.updateGoalsSummaryWidget(savingsGoals);
            this.widgetDataLoaded.goalsSummary = true;
            this.updatePaymentBreakdownWidget(summary.accounts || []);
            this.widgetDataLoaded.paymentBreakdown = true;
            this.updateReconciliationStatusWidget(summary.accounts || []);
            this.widgetDataLoaded.reconciliationStatus = true;

            // Update Charts (using 6-month trend data)
            if (trendData.spending) {
                this.updateSpendingChart(trendData.spending, 'spendingChart', { dateFrom: sixMonthsAgo, dateTo: endOfMonth }, trendData.currency);
            }
            if (trendData.trends) {
                this.updateTrendChart(trendData.trends, 'trendChart', trendData.currency);
            }

            // Update Net Worth History Chart
            this.updateNetWorthHistoryChart(netWorthSnapshots);

            // Update Asset Value History Chart
            if (assetValueHistory) {
                this.updateAssetValueHistoryChart(assetValueHistory);
            }

            // Setup dashboard controls
            this.setupDashboardControls();

            // Populate account selectors (trend chart has "All Accounts" default in HTML)
            this.populateAccountSelector('trend-account-select');
            this.populateAccountSelector('hero-account-income-select');
            this.populateAccountSelector('hero-account-expenses-select');
            this.populateAccountSelector('spending-account-select');
            this.populateAccountSelector('net-worth-account-select');
            this.populateAccountSelector('recent-transactions-account-select');

            // Refresh widgets that have a saved account selection
            await this.refreshSavedWidgetSelections();

            // Apply dashboard widget order (must be before visibility)
            this.applyDashboardOrder();

            // Apply dashboard widget visibility (must complete before Gridstack init)
            await this.applyDashboardVisibility();

            // Create DOM for any saved duplicate instances
            this.createSavedInstances();
            // The other tiles got theirs when the lock state was applied
            if (!this.dashboardLocked) this.addTileControls();

            // Initialize Gridstack for dashboard layout
            this.initGridstack();

            // Apply responsive layout ordering
            this.applyDashboardLayout();

            // Show the read-only period indicator on date-range tiles
            this.updateTilePeriodIndicators();
            // Show the read-only account indicator on account-scoped tiles
            this.updateTileAccountIndicators();

            // Fetch data for duplicate instances (after Gridstack so tiles are sized)
            setTimeout(() => this.refreshAllInstances(), 50);

            // Remove tiles that ended up hidden — run after all async data loading settles
            // (some tiles get display:none set by lazy load callbacks)
            setTimeout(() => {
                this._removeHiddenTilesFromGrid();
                this._compactEmptyTiles();
            }, 500);

        } catch (error) {
            console.error('Failed to load dashboard:', error);
        }
    }

    // ===========================
    // Hero Tile Updates
    // ===========================

    updateDashboardHero(summary, pensionSummary = {}, assetSummary = {}, investmentSummary = {}) {
        const totals = summary.totals || {};
        // The accounts' money is in the currency they share, or the base
        // currency; pensions, assets and investments are in the base currency
        const baseCurrency = summary.baseCurrency || this.getPrimaryCurrency();
        const currency = summary.currency || baseCurrency;

        // Show conversion indicator if multi-currency conversion was applied
        this.updateConversionIndicator(summary);

        // Net Worth (accounts + pensions + assets + investments)
        const netWorthEl = document.getElementById('hero-net-worth-value');
        if (netWorthEl) {
            const otherWorth = (pensionSummary.totalPensionWorth || 0)
                + (assetSummary.totalAssetWorth || 0)
                + (investmentSummary.totalInvestmentWorth || 0);
            const netWorth = (totals.currentBalance || 0) + otherWorth;
            netWorthEl.textContent = this.formatCurrency(netWorth, otherWorth ? baseCurrency : currency);
            netWorthEl.className = `hero-value ${netWorth >= 0 ? '' : 'expenses'}`;
        }

        // Income This Month
        const incomeEl = document.getElementById('hero-income-value');
        if (incomeEl) {
            incomeEl.textContent = this.formatCurrency(totals.totalIncome || 0, currency);
        }

        // Calculate month-over-month change for income: this budget period
        // so far against the same days of the one before. The summary's
        // trend buckets are calendar months, which with a start day cut this
        // period in two.
        const previous = summary.previousTotals;
        const incomeChangeEl = document.getElementById('hero-income-change');
        if (incomeChangeEl && previous) {
            const currentMonth = totals.totalIncome || 0;
            const lastMonth = previous.totalIncome || 0;
            const change = lastMonth > 0 ? ((currentMonth - lastMonth) / lastMonth * 100) : 0;
            if (change !== 0) {
                incomeChangeEl.innerHTML = `${change >= 0 ? '↑' : '↓'} ${t('budget', '{percent}% vs last month', { percent: Math.abs(change).toFixed(1) })}`;
                incomeChangeEl.className = `hero-change ${change >= 0 ? 'positive' : 'negative'}`;
            }
        }

        // Expenses This Month
        const expensesEl = document.getElementById('hero-expenses-value');
        if (expensesEl) {
            expensesEl.textContent = this.formatCurrency(totals.totalExpenses || 0, currency);
        }

        // Calculate month-over-month change for expenses
        const expensesChangeEl = document.getElementById('hero-expenses-change');
        if (expensesChangeEl && previous) {
            const currentMonth = totals.totalExpenses || 0;
            const lastMonth = previous.totalExpenses || 0;
            const change = lastMonth > 0 ? ((currentMonth - lastMonth) / lastMonth * 100) : 0;
            if (change !== 0) {
                // For expenses, down is good
                expensesChangeEl.innerHTML = `${change >= 0 ? '↑' : '↓'} ${t('budget', '{percent}% vs last month', { percent: Math.abs(change).toFixed(1) })}`;
                expensesChangeEl.className = `hero-change ${change <= 0 ? 'positive' : 'negative'}`;
            }
        }

        // Net Savings
        const savingsEl = document.getElementById('hero-savings-value');
        const savingsRateEl = document.getElementById('hero-savings-rate');
        if (savingsEl) {
            const netSavings = (totals.totalIncome || 0) - (totals.totalExpenses || 0);
            savingsEl.textContent = this.formatCurrency(netSavings, currency);
            savingsEl.className = `hero-value ${netSavings >= 0 ? 'income' : 'expenses'}`;

            // Savings rate
            if (savingsRateEl && totals.totalIncome > 0) {
                const savingsRate = (netSavings / totals.totalIncome * 100);
                savingsRateEl.textContent = `${savingsRate >= 0 ? '' : '-'}${/* xgettext:no-javascript-format */ t('budget', '{percent}% savings rate', { percent: Math.abs(savingsRate).toFixed(1) })}`;
            }
        }
    }

    /**
     * Show the days the period-based hero tiles cover when a budget start
     * day is set. Their labels say "This Month", which only holds literally
     * for a start day of the 1st (#386).
     *
     * @param {string|null} label - The period's date span, or null to remove the hints
     */
    updateHeroPeriodHints(label) {
        document.querySelectorAll('.hero-card[data-widget-id]').forEach(card => {
            if (!PERIOD_HERO_WIDGETS.includes(this.getWidgetType(card.getAttribute('data-widget-id')))) return;
            const content = card.querySelector('.hero-content');
            if (!content) return;

            let hint = content.querySelector('.hero-period');
            if (!label) {
                if (hint) hint.remove();
                return;
            }
            if (!hint) {
                const anchor = content.querySelector('.hero-label-row') || content.querySelector('.hero-label');
                if (!anchor) return;
                hint = document.createElement('span');
                hint.className = 'hero-period';
                anchor.after(hint);
            }
            hint.textContent = label;
        });
    }

    /** The Low Balance Alert threshold from the tile's settings; 0 (overdrawn) by default. */
    _lowBalanceThreshold() {
        const value = Number(this.dashboardConfig?.hero?.tileSettings?.lowBalanceAlert?.lowBalanceThreshold);
        return Number.isFinite(value) ? value : 0;
    }

    /**
     * Low Balance Alert: open asset accounts whose balance is below the
     * tile's threshold, each compared in its own currency. Liabilities are
     * left out, as their balance is what is owed and is negative by design.
     * This tile never had a writer or a threshold, so it sat at "--".
     */
    updateLowBalanceAlertHero() {
        const el = document.getElementById('hero-low-balance-value');
        if (!el) return;

        const threshold = this._lowBalanceThreshold();
        // Type and closed come from the account list; the balance from this
        // load's summary where it has the account, as it is the fresher one
        const freshBalance = new Map((this._lowBalanceSummaryAccounts || []).map(a => [String(a.id), a.balance]));
        const low = (this.accounts || [])
            .filter(a => !isClosedAccount(a) && !isLiabilityType(a.type))
            .map(a => ({
                account: a,
                balance: Number(freshBalance.has(String(a.id)) ? freshBalance.get(String(a.id)) : a.balance),
            }))
            .filter(({ balance }) => Number.isFinite(balance) && balance < threshold)
            .sort((a, b) => a.balance - b.balance);

        el.textContent = low.length.toLocaleString(formatters.userLocale());
        el.classList.toggle('expenses', low.length > 0);
        el.title = low.map(({ account, balance }) => `${account.name}: ${this.formatCurrency(balance, account.currency)}`).join('\n');

        const subEl = document.getElementById('hero-low-balance-change');
        if (!subEl) return;
        if (low.length > 0) {
            const lowest = low[0];
            subEl.textContent = t('budget', 'Lowest: {account} at {balance}', {
                account: lowest.account.name,
                balance: this.formatCurrency(lowest.balance, lowest.account.currency),
            }, undefined, { escape: false });
        } else if (threshold === 0) {
            subEl.textContent = t('budget', 'No accounts overdrawn');
        } else {
            subEl.textContent = t('budget', 'No accounts below {amount}', {
                amount: this.formatCurrency(threshold),
            }, undefined, { escape: false });
        }
    }

    updateSavingsRateHero(summary) {
        const el = document.getElementById('hero-savings-rate-value');
        if (!el || !summary?.totals) return;

        const income = summary.totals.totalIncome || 0;
        const savings = summary.totals.netSavings || (income - (summary.totals.totalExpenses || 0));
        const rate = income > 0 ? (savings / income * 100) : 0;

        el.textContent = `${rate.toFixed(1)}%`;
        el.className = `hero-value ${rate >= 0 ? 'income' : 'expenses'}`;

        const changeEl = document.getElementById('hero-savings-rate-change');
        if (changeEl) {
            const trend = rate >= 20 ? 'positive' : rate >= 10 ? 'neutral' : 'negative';
            const icon = rate >= 20 ? '↑' : rate >= 10 ? '→' : '↓';
            changeEl.innerHTML = `<span class="trend-icon ${trend}">${icon} ${rate >= 20 ? t('budget', 'Great') : rate >= 10 ? t('budget', 'Good') : t('budget', 'Low')}</span>`;
            changeEl.className = `hero-change ${trend}`;
        }
    }

    updateCashFlowHero(summary) {
        const el = document.getElementById('hero-cash-flow-value');
        if (!el || !summary?.totals) return;

        const income = summary.totals.totalIncome || 0;
        const expenses = summary.totals.totalExpenses || 0;
        const cashFlow = income - expenses;

        el.textContent = this.formatCurrency(cashFlow, summary.currency || summary.baseCurrency || this.getPrimaryCurrency());
        el.className = `hero-value ${cashFlow >= 0 ? 'income' : 'expenses'}`;

        const changeEl = document.getElementById('hero-cash-flow-change');
        const previous = summary.previousTotals;
        if (changeEl && previous) {
            // This budget period so far against the same days of the one before
            const lastCF = (previous.totalIncome || 0) - (previous.totalExpenses || 0);
            const change = lastCF !== 0 ? ((cashFlow - lastCF) / Math.abs(lastCF) * 100) : 0;
            if (change !== 0) {
                changeEl.innerHTML = `${change >= 0 ? '↑' : '↓'} ${t('budget', '{percent}% vs last month', { percent: Math.abs(change).toFixed(1) })}`;
                changeEl.className = `hero-change ${change >= 0 ? 'positive' : 'negative'}`;
            }
        }
    }

    // ===========================
    // Per-Account Hero Tiles
    // ===========================

    populateAccountSelector(selectId) {
        const select = document.getElementById(selectId);
        if (!select || select.hasAttribute('data-populated')) return;
        select.setAttribute('data-populated', 'true');

        // "All Accounts" option is already in template HTML for selects that need it
        this.accounts.forEach(account => {
            const option = document.createElement('option');
            option.value = account.id;
            option.textContent = account.name;
            select.appendChild(option);
        });

        // Restore saved selection (check hero settings first, then widget settings)
        const savedValue = this.dashboardConfig.hero?.settings?.[selectId]
            ?? this.dashboardConfig.widgets?.settings?.[selectId];
        if (savedValue && select.querySelector(`option[value="${savedValue}"]`)) {
            select.value = savedValue;
        }
    }

    /**
     * A saved account selection is only usable if that account still exists.
     * Imported configs and factory resets leave stale ids behind, which caused
     * 404s and permanently empty tiles — fall back to all accounts instead.
     */
    _validAccountId(accountId) {
        if (!accountId) return null;
        const accounts = this.accounts || [];
        return accounts.some(a => String(a.id) === String(accountId)) ? accountId : null;
    }

    async refreshSavedWidgetSelections() {
        const refreshes = [];
        const tileSettings = this.dashboardConfig.widgets?.tileSettings || {};

        // Refresh base tiles that have saved settings (accountId or dateRange)
        const widgetRefreshMap = {
            trendChart: (s) => {
                const months = { '30d': 1, '90d': 3, '6m': 6, '1y': 12 }[s.dateRange] || 6;
                return this.refreshTrendChart(months, this._validAccountId(s.accountId));
            },
            spendingChart: (s) => {
                return this.refreshSpendingChart('spendingChart', this._validAccountId(s.accountId));
            },
            netWorthHistory: (s) => {
                const days = { '30d': 30, '90d': 90, '6m': 180, '1y': 365 }[s.dateRange] || 30;
                return this.refreshNetWorthChart(days, this._validAccountId(s.accountId));
            },
            recentTransactions: (s) => {
                return this.refreshRecentTransactions(this._validAccountId(s.accountId));
            },
            assetValueHistory: (s) => {
                const days = { '30d': 30, '90d': 90, '6m': 180, '1y': 365 }[s.dateRange] || 30;
                return this.refreshAssetValueChart(days);
            },
            topCategories: () => this.refreshTopCategoriesWidget('topCategories'),
            budgetProgress: () => this.refreshBudgetProgressWidget('budgetProgress'),
            budgetBreakdown: () => this.refreshBudgetBreakdownWidget('budgetBreakdown'),
        };

        for (const [widgetId, refreshFn] of Object.entries(widgetRefreshMap)) {
            const settings = tileSettings[widgetId];
            // excludeShared is a re-scope just like accountId/dateRange, so a tile
            // whose only non-default setting is excludeShared must still re-fetch.
            if (settings && (settings.accountId || settings.dateRange || settings.excludeShared)) {
                refreshes.push(refreshFn(settings));
            }
        }

        if (refreshes.length > 0) {
            await Promise.all(refreshes);
        }
    }

    /**
     * The date range a tile shows when the user hasn't chosen one. Net worth and
     * asset history default to 30 days (their initial render); Weekly Spending
     * defaults to 7 days (its name); the budget tiles default to the current
     * budget period (their initial render); the trend and spending charts
     * default to 6 months.
     */
    _defaultDateRange(baseType) {
        if (baseType === 'netWorthHistory' || baseType === 'assetValueHistory') return '30d';
        if (baseType === 'weeklyTrend') return '7d';
        if (baseType === 'budgetProgress' || baseType === 'budgetBreakdown') return 'period';
        return '6m';
    }

    /** Human-readable label for a tile's date-range setting (per-widget default). */
    _dateRangeLabel(dateRange, baseType) {
        const labels = {
            '7d': t('budget', 'Last 7 days'),
            '30d': t('budget', 'Last 30 days'),
            '90d': t('budget', 'Last 90 days'),
            '6m': t('budget', 'Last 6 months'),
            '1y': t('budget', 'Last year'),
            'period': t('budget', 'Current budget period'),
        };
        return labels[dateRange] || labels[this._defaultDateRange(baseType)];
    }

    /**
     * What a tile's period indicator says.
     *
     * A tile following the budget cycle names the days it covers ("Jul 25 –
     * Aug 24") rather than repeating the setting back: which days are in the
     * cycle is the whole question the setting exists to answer.
     *
     * @param {string} instanceId - Tile instance
     * @param {string} baseType - Its widget type
     * @returns {string} Indicator text
     */
    _tilePeriodLabel(instanceId, baseType) {
        const dateRange = this.dashboardConfig?.widgets?.tileSettings?.[instanceId]?.dateRange;
        if (dateRange === 'period') {
            return this._tileRangeParams(instanceId).label || this._dateRangeLabel(dateRange, baseType);
        }
        return this._dateRangeLabel(dateRange, baseType);
    }

    /**
     * The window a tile charts, from its saved date-range setting.
     *
     * Every tile that asks the server for a date span goes through here, so the
     * ranges stay literal — "Last 30 days" is 30 days, not the month to date
     * (#333) — and 'period' picks up the user's own budget cycle.
     *
     * @param {string} instanceId - Tile instance (duplicates resolve to their base type)
     * @returns {object} {startDate, endDate, label} — label is the date span for 'period', else null
     */
    _tileRangeParams(instanceId) {
        const baseType = this.getWidgetType(instanceId);
        const settings = this.dashboardConfig?.widgets?.tileSettings?.[instanceId] || {};
        const { start, end, label } = formatters.resolveTileDateRange(settings.dateRange, {
            budgetStartDay: parseInt(this.settings?.budget_start_day || '1', 10),
            fallback: this._defaultDateRange(baseType),
        });
        return { startDate: start, endDate: end, label };
    }

    /**
     * The date-range field for a tile's settings modal.
     *
     * "Current budget period" is offered only to tiles that declare
     * budgetPeriodRange — it is the answer to "how much have I spent this
     * cycle", which a balance-history or multi-month series tile is not asking.
     *
     * "Last 7 days" is offered only to tiles that declare shortRange — those
     * resolve their dateRange setting through _tileRangeParams (which handles
     * '7d' correctly). trendChart, netWorthHistory and assetValueHistory
     * instead convert dateRange through hardcoded day/month lookup maps with
     * no '7d' key, so offering the option there would silently render some
     * other window (#333).
     *
     * @param {object} schema - The widget's settingsSchema
     * @param {string} current - The tile's saved (or default) date range
     * @returns {string} Form-group markup
     */
    _dateRangeField(schema, current) {
        const options = [];
        if (schema.shortRange) {
            options.push(['7d', t('budget', 'Last 7 days')]);
        }
        options.push(
            ['30d', t('budget', 'Last 30 days')],
            ['90d', t('budget', 'Last 90 days')],
            ['6m', t('budget', 'Last 6 months')],
            ['1y', t('budget', 'Last year')],
        );
        if (schema.budgetPeriodRange) {
            options.push(['period', t('budget', 'Current budget period')]);
        }
        const markup = options
            .map(([value, label]) =>
                `<option value="${value}" ${current === value ? 'selected' : ''}>${label}</option>`)
            .join('\n                        ');
        return `
                <div class="form-group">
                    <label>${t('budget', 'Date Range')}</label>
                    <select aria-label="${t('budget', 'Date Range')}" class="tile-setting-input" data-setting="dateRange">
                        ${markup}
                    </select>
                </div>
            `;
    }

    /**
     * The Upcoming Bills tile's "Exclude shared bills" box. Offered when bills
     * shared with the user are listed, or when it is already ticked so it can
     * be unticked again.
     *
     * @param {object} schema - The tile's settingsSchema
     * @param {object} currentSettings - The tile's saved settings
     * @returns {string} Form-group markup, or '' when not offered
     */
    _excludeSharedBillsField(schema, currentSettings) {
        if (!schema.excludeSharedBills) return '';
        const checked = !!currentSettings.excludeSharedBills;
        const hasShared = (this.widgetData?.upcomingBills || []).some(bill => bill?._shared);
        if (!checked && !hasShared) return '';
        return this._checkboxField('excludeSharedBills', t('budget', 'Exclude shared bills'), checked);
    }

    /**
     * The Upcoming Bills tile's box for keeping bills that are more than a
     * week overdue, which the tile otherwise drops. Off until the user
     * turns it on.
     *
     * @param {object} schema - The tile's settingsSchema
     * @param {object} currentSettings - The tile's saved settings
     * @returns {string} Form-group markup, or '' when not offered
     */
    _showAllOverdueField(schema, currentSettings) {
        if (!schema.showAllOverdue) return '';
        return this._checkboxField(
            'showAllOverdue',
            t('budget', 'Show bills overdue for more than a week'),
            !!currentSettings.showAllOverdue
        );
    }

    /**
     * A settings-modal checkbox.
     *
     * @param {string} setting - data-setting name the modal saves under
     * @param {string} label - Label, already translated
     * @param {boolean} checked - Current value
     * @returns {string} Form-group markup
     */
    _checkboxField(setting, label, checked) {
        return `
                <div class="form-group">
                    <label style="display: flex; align-items: center; gap: 8px; font-weight: normal; cursor: pointer;">
                        <input type="checkbox" class="tile-setting-input" data-setting="${setting}"
                            style="width: auto; min-height: auto;" ${checked ? 'checked' : ''}>
                        ${label}
                    </label>
                </div>
            `;
    }

    /**
     * A numeric tile setting (forward horizon, forecast months, years to
     * compare), resolved against the choices the tile offers.
     *
     * @param {string} instanceId - Tile instance
     * @param {string} key - Setting name, e.g. 'forwardHorizon'
     * @param {number[]} allowed - Choices this tile offers
     * @param {number} fallback - Used when nothing valid is saved
     * @returns {number}
     */
    _tileNumberSetting(instanceId, key, allowed, fallback) {
        const settings = this.dashboardConfig?.widgets?.tileSettings?.[instanceId] || {};
        return formatters.resolveTileNumberSetting(settings[key], allowed, fallback);
    }

    /**
     * A settings-modal field offering a fixed set of numbers.
     *
     * @param {string} setting - data-setting name the modal saves under
     * @param {string} label - Field label, already translated
     * @param {number[]} choices - Values to offer
     * @param {number} current - Currently selected value
     * @param {Function} labelFor - (n) => translated option label
     * @returns {string} Form-group markup
     */
    _numberChoiceField(setting, label, choices, current, labelFor) {
        const markup = choices
            .map((n) => `<option value="${n}" ${Number(current) === n ? 'selected' : ''}>${labelFor(n)}</option>`)
            .join('\n                        ');
        return `
                <div class="form-group">
                    <label>${label}</label>
                    <select class="tile-setting-input" data-setting="${setting}" aria-label="${label}">
                        ${markup}
                    </select>
                </div>
            `;
    }

    /**
     * Show a read-only indicator in each date-range tile's header reflecting the
     * period it is currently displaying. The period itself is changed via the
     * tile's gear settings (issue #250) — this is display-only.
     */
    updateTilePeriodIndicators() {
        document.querySelectorAll('.dashboard-card[data-widget-id]').forEach(card => {
            const instanceId = card.getAttribute('data-widget-id');
            const baseType = this.getWidgetType(instanceId);
            const header = card.querySelector('.card-header');
            if (!header) return;

            let indicator = header.querySelector('.tile-period-indicator');

            // Only the time-series chart tiles get an indicator (their displayed
            // period reliably tracks the dateRange setting and per-widget default).
            if (!PERIOD_INDICATOR_WIDGETS.includes(baseType)) {
                if (indicator) indicator.remove();
                return;
            }

            const label = this._tilePeriodLabel(instanceId, baseType);
            if (!indicator) {
                indicator = document.createElement('span');
                indicator.className = 'tile-period-indicator';
                const controls = header.querySelector('.card-header-controls');
                if (controls) {
                    controls.insertBefore(indicator, controls.firstChild);
                } else {
                    header.appendChild(indicator);
                }
            }
            indicator.textContent = label;
        });
    }

    /** Display name for a tile's saved account selection ("All accounts" when none/invalid). */
    _accountLabel(accountId) {
        const valid = this._validAccountId(accountId);
        if (!valid) return t('budget', 'All accounts');
        const account = (this.accounts || []).find(a => String(a.id) === String(valid));
        return account ? account.name : t('budget', 'All accounts');
    }

    /**
     * Show a read-only indicator in each account-scoped tile's header naming the
     * account it is analyzing (or "All accounts"). Eligibility follows the
     * widget's own settings schema (any tile that offers an account selector),
     * so it surfaces that gear selection on every such tile (issue #296).
     */
    updateTileAccountIndicators() {
        const tileSettings = this.dashboardConfig?.widgets?.tileSettings || {};
        document.querySelectorAll('.dashboard-card[data-widget-id]').forEach(card => {
            const instanceId = card.getAttribute('data-widget-id');
            const header = card.querySelector('.card-header');
            if (!header) return;

            let indicator = header.querySelector('.tile-account-indicator');

            if (!this.findWidgetDef(instanceId)?.settingsSchema?.accountSelector) {
                if (indicator) indicator.remove();
                return;
            }

            const label = this._accountLabel(tileSettings[instanceId]?.accountId);
            if (!indicator) {
                indicator = document.createElement('span');
                indicator.className = 'tile-account-indicator';
                const controls = header.querySelector('.card-header-controls');
                if (controls) {
                    controls.insertBefore(indicator, controls.firstChild);
                } else {
                    header.appendChild(indicator);
                }
            }
            indicator.textContent = label;
        });
    }

    updateAccountIncomeHero(summary) {
        summary = summary || this._lastSummary;
        if (!summary?.accounts) return;

        const select = document.getElementById('hero-account-income-select');
        const valueEl = document.getElementById('hero-account-income-value');
        if (!select || !valueEl) return;

        const selectedId = select.value || (summary.accounts[0]?.id);
        if (!selectedId) return;

        const accountData = summary.accounts.find(a => a.id == selectedId);
        if (accountData) {
            const currency = accountData.currency || this.getPrimaryCurrency();
            valueEl.textContent = this.formatCurrency(accountData.income || 0, currency);
        }
    }

    updateAccountExpensesHero(summary) {
        summary = summary || this._lastSummary;
        if (!summary?.accounts) return;

        const select = document.getElementById('hero-account-expenses-select');
        const valueEl = document.getElementById('hero-account-expenses-value');
        if (!select || !valueEl) return;

        const selectedId = select.value || (summary.accounts[0]?.id);
        if (!selectedId) return;

        const accountData = summary.accounts.find(a => a.id == selectedId);
        if (accountData) {
            const currency = accountData.currency || this.getPrimaryCurrency();
            valueEl.textContent = this.formatCurrency(accountData.expenses || 0, currency);
        }
    }

    async saveHeroAccountSelection(selectId, accountId) {
        if (!this.dashboardConfig.hero.settings) {
            this.dashboardConfig.hero.settings = {};
        }
        this.dashboardConfig.hero.settings[selectId] = accountId;
        await this.saveDashboardVisibility();
    }

    async saveWidgetAccountSelection(selectId, accountId) {
        if (!this.dashboardConfig.widgets.settings) {
            this.dashboardConfig.widgets.settings = {};
        }
        this.dashboardConfig.widgets.settings[selectId] = accountId;
        await this.saveDashboardVisibility();
    }

    updateBudgetRemainingHero(budgetData) {
        const el = document.getElementById('hero-budget-remaining-value');
        if (!el) return;

        if (!budgetData || !budgetData.categories || budgetData.categories.length === 0) {
            el.textContent = '--';
            return;
        }

        // Spending budgets only: an income target still to arrive is not
        // money left to spend
        const spending = budgetData.categories.filter(cat => cat.type !== 'income');
        // A weekly, quarterly or yearly budget counts its share of the
        // month, as the Budget page counts it; the budget report already
        // sends it so for the month asked for
        const monthsBudget = (cat) => cat.budgeted || cat.budget || 0;
        const totalRemaining = spending.reduce((sum, cat) => {
            const remaining = monthsBudget(cat) - (cat.spent || 0);
            return sum + (remaining > 0 ? remaining : 0);
        }, 0);

        el.textContent = this.formatCurrency(totalRemaining, this.getPrimaryCurrency());
        el.className = `hero-value ${totalRemaining >= 0 ? 'income' : 'expenses'}`;

        const changeEl = document.getElementById('hero-budget-remaining-change');
        if (changeEl) {
            const categoryCount = spending.filter(c => (monthsBudget(c) - (c.spent || 0)) > 0).length;
            changeEl.textContent = n('budget', '%n category under budget', '%n categories under budget', categoryCount);
        }
    }

    /**
     * Share of this month's spending budgets with no alert. Counted from the
     * budget report: it counted the rows of an element that doesn't exist,
     * so it always read "--". An income target isn't a spending budget, and
     * the alerts leave it out too; an envelope overdrawn by its carried
     * overspend still counts, as on the Budget Progress tile.
     */
    updateBudgetHealthHero(budgetAlerts, budgetData = null) {
        const el = document.getElementById('hero-budget-health-value');
        if (!el) return;

        const totalBudgets = (budgetData?.categories || []).filter(c => c.type !== 'income'
            && ((c.budgeted || c.budget || 0) > 0 || Math.abs(c.carried || 0) >= 0.005)).length;

        if (totalBudgets === 0) {
            el.textContent = '--';
            return;
        }

        // A combined budget's alert is over categories counted already (#503)
        const alertCount = Array.isArray(budgetAlerts) ? budgetAlerts.filter(a => !a.combinedBudgetId).length : 0;
        const onTrack = Math.max(totalBudgets - alertCount, 0);
        const healthScore = (onTrack / totalBudgets * 100);

        el.textContent = `${healthScore.toFixed(0)}%`;
        el.className = `hero-value ${healthScore >= 75 ? 'income' : healthScore >= 50 ? '' : 'expenses'}`;

        const changeEl = document.getElementById('hero-budget-health-change');
        if (changeEl) {
            changeEl.textContent = t('budget', '{onTrack}/{total} on track', { onTrack, total: totalBudgets });
        }
    }

    updateDaysUntilDebtFreeHero() {
        const el = document.getElementById('hero-debt-free-value');
        if (!el) return;

        const plan = this.widgetData.daysUntilDebtFree;
        if (!plan || !plan.debts || plan.debts.length === 0) {
            // No debts — hide the tile
            const tile = document.querySelector('[data-widget-id="daysUntilDebtFree"]');
            if (tile) tile.style.display = 'none';
            return;
        }

        if (!plan.payoffDate) {
            el.textContent = t('budget', 'N/A');
            return;
        }

        const today = new Date();
        const payoff = new Date(plan.payoffDate);
        const msPerDay = 1000 * 60 * 60 * 24;
        const daysLeft = Math.max(0, Math.round((payoff - today) / msPerDay));

        el.textContent = daysLeft.toLocaleString(formatters.userLocale());

        const changeEl = document.getElementById('hero-debt-free-change');
        if (changeEl) {
            const payoffDisplay = payoff.toLocaleDateString(formatters.userLocale(), { month: 'short', year: 'numeric' });
            changeEl.textContent = t('budget', 'Debt free by {date}', { date: payoffDisplay });
        }
    }

    // ===========================
    // Currency Conversion Indicator
    // ===========================

    updateConversionIndicator(summary) {
        // Remove any existing indicator
        const existing = document.getElementById('currency-conversion-indicator');
        if (existing) existing.remove();

        if (!summary.currencyConverted) return;

        // Place indicator inside the net worth hero tile
        const netWorthContent = document.querySelector('.hero-net-worth .hero-content');
        if (!netWorthContent) return;

        const indicator = document.createElement('span');
        indicator.id = 'currency-conversion-indicator';
        indicator.className = 'hero-subtext conversion-info';

        const unconverted = summary.unconvertedCurrencies || [];
        if (unconverted.length > 0) {
            indicator.className = 'hero-subtext conversion-warning';
            indicator.innerHTML = `&#9888; ${t('budget', 'Rates unavailable for {currencies}', { currencies: unconverted.join(', ') })}`;
        } else {
            indicator.textContent = t('budget', 'Converted to {currency} at current rates', { currency: summary.baseCurrency });
        }

        netWorthContent.appendChild(indicator);
    }

    // ===========================
    // Widget Updates
    // ===========================

    getAccountsTileConfig() {
        const config = this.dashboardConfig.widgets?.settings?.accountsTile;
        return config || { order: [], hidden: [] };
    }

    async saveAccountsTileConfig(config) {
        if (!this.dashboardConfig.widgets.settings) {
            this.dashboardConfig.widgets.settings = {};
        }
        this.dashboardConfig.widgets.settings.accountsTile = config;
        await this.saveDashboardVisibility();
    }

    updateAccountsWidget(accounts) {
        const container = document.getElementById('accounts-summary');
        if (!container || !Array.isArray(accounts)) return;

        if (accounts.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No accounts yet')}</div>`;
            return;
        }

        // Store full accounts list for config panel
        this._allDashboardAccounts = accounts;

        const accountTypeIcons = {
            checking: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M21 18v1c0 1.1-.9 2-2 2H5c-1.11 0-2-.9-2-2V5c0-1.1.89-2 2-2h14c1.1 0 2 .9 2 2v1h-9c-1.11 0-2 .9-2 2v8c0 1.1.89 2 2 2h9zm-9-2h10V8H12v8zm4-2.5c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/></svg>',
            savings: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.5 3.5L18 2l-1.5 1.5L15 2l-1.5 1.5L12 2l-1.5 1.5L9 2 7.5 3.5 6 2v14H3v3c0 1.11.89 2 2 2h14c1.11 0 2-.89 2-2v-3h-3V2l-1.5 1.5zM19 19H5v-1h14v1z"/></svg>',
            credit_card: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20 4H4c-1.11 0-1.99.89-1.99 2L2 18c0 1.11.89 2 2 2h16c1.11 0 2-.89 2-2V6c0-1.11-.89-2-2-2zm0 14H4v-6h16v6zm0-10H4V6h16v2z"/></svg>',
            investment: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 6l2.29 2.29-4.88 4.88-4-4L2 16.59 3.41 18l6-6 4 4 6.3-6.29L22 12V6z"/></svg>',
            cash: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1.41 16.09V20h-2.67v-1.93c-1.71-.36-3.16-1.46-3.27-3.4h1.96c.1 1.05.82 1.87 2.65 1.87 1.96 0 2.4-.98 2.4-1.59 0-.83-.44-1.61-2.67-2.14-2.48-.6-4.18-1.62-4.18-3.67 0-1.72 1.39-2.84 3.11-3.21V4h2.67v1.95c1.86.45 2.79 1.86 2.85 3.39H14.3c-.05-1.11-.64-1.87-2.22-1.87-1.5 0-2.4.68-2.4 1.64 0 .84.65 1.39 2.67 1.91s4.18 1.39 4.18 3.91c-.01 1.83-1.38 2.83-3.12 3.16z"/></svg>',
            loan: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 14V6c0-1.1-.9-2-2-2H3C1.9 4 1 4.9 1 6v8c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zm-2 0H3V6h14v8zm-7-7c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3zm13 0v11c0 1.1-.9 2-2 2H4v-2h17V7h2z"/></svg>'
        };

        const accountTypeLabels = {
            checking: t('budget', 'Checking'),
            savings: t('budget', 'Savings'),
            credit_card: t('budget', 'Credit Card'),
            investment: t('budget', 'Investment'),
            cash: t('budget', 'Cash'),
            loan: t('budget', 'Loan')
        };

        // Apply tile config: order and visibility
        const tileConfig = this.getAccountsTileConfig();
        const hiddenIds = new Set(tileConfig.hidden || []);

        // Sort: use saved order, append any new accounts at the end
        let sortedAccounts;
        if (tileConfig.order && tileConfig.order.length > 0) {
            const orderMap = {};
            tileConfig.order.forEach((id, idx) => { orderMap[id] = idx; });
            sortedAccounts = [...accounts].sort((a, b) => {
                const aIdx = orderMap[a.id] ?? 999;
                const bIdx = orderMap[b.id] ?? 999;
                return aIdx - bIdx;
            });
        } else {
            sortedAccounts = accounts;
        }

        // Filter hidden accounts
        const visibleAccounts = sortedAccounts.filter(a => !hiddenIds.has(a.id));

        if (visibleAccounts.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'All accounts hidden')}</div>`;
            return;
        }

        container.innerHTML = visibleAccounts.map(account => {
            const type = account.type || 'checking';
            const balance = parseFloat(account.balance) || 0;
            const currency = account.currency || this.getPrimaryCurrency();
            const icon = accountTypeIcons[type] || accountTypeIcons.checking;

            return `
                <div class="account-widget-item" data-account-id="${account.id}">
                    <div class="account-widget-info">
                        <div class="account-widget-icon">${icon}</div>
                        <div>
                            <div class="account-widget-name">${dom.escapeHtml(account.name)}</div>
                            <div class="account-widget-type">${accountTypeLabels[type] || type.replace('_', ' ')}</div>
                        </div>
                    </div>
                    <div class="account-widget-balance">
                        <div class="account-widget-amount ${balance >= 0 ? 'positive' : 'negative'}">
                            ${this.formatCurrency(balance, currency)}
                        </div>
                        ${account.convertedBalance != null ? `<div class="account-widget-converted">\u2248 ${this.formatCurrency(account.convertedBalance, account.baseCurrency)}</div>` : ''}
                    </div>
                </div>
            `;
        }).join('');
    }

    setupAccountsTileConfig() {
        const settingsBtn = document.getElementById('accounts-tile-settings-btn');
        if (!settingsBtn) return;

        settingsBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.openTileSettingsModal('accounts', 'widget');
        });
    }

    renderAccountsTileConfigList() {
        const listEl = document.getElementById('tile-settings-modal-list');
        if (!listEl) return;

        const accounts = this._allDashboardAccounts || [];
        if (accounts.length === 0) {
            listEl.innerHTML = `<div class="empty-state-small">${t('budget', 'No accounts')}</div>`;
            return;
        }

        const tileConfig = this.getAccountsTileConfig();
        const hiddenIds = new Set(tileConfig.hidden || []);

        // Sort accounts by saved order
        let sortedAccounts;
        if (tileConfig.order && tileConfig.order.length > 0) {
            const orderMap = {};
            tileConfig.order.forEach((id, idx) => { orderMap[id] = idx; });
            sortedAccounts = [...accounts].sort((a, b) => {
                const aIdx = orderMap[a.id] ?? 999;
                const bIdx = orderMap[b.id] ?? 999;
                return aIdx - bIdx;
            });
        } else {
            sortedAccounts = accounts;
        }

        listEl.innerHTML = sortedAccounts.map(account => `
            <div class="tile-config-item" draggable="true" data-account-id="${account.id}">
                <span class="tile-config-drag-handle" aria-hidden="true">&#x2630;</span>
                <span class="tile-config-name">${dom.escapeHtml(account.name)}</span>
                <span class="tile-config-move">
                    <button type="button" class="tile-config-move-btn" data-direction="-1" title="${t('budget', 'Move up')}" aria-label="${t('budget', 'Move up')}">&#x2191;</button>
                    <button type="button" class="tile-config-move-btn" data-direction="1" title="${t('budget', 'Move down')}" aria-label="${t('budget', 'Move down')}">&#x2193;</button>
                </span>
                <label class="tile-config-toggle">
                    <input type="checkbox" ${!hiddenIds.has(account.id) ? 'checked' : ''} data-account-id="${account.id}">
                </label>
            </div>
        `).join('');

        // Visibility toggles
        listEl.querySelectorAll('input[type="checkbox"]').forEach(cb => {
            cb.addEventListener('change', async () => {
                const config = this.getAccountsTileConfig();
                const accountId = parseInt(cb.dataset.accountId);
                if (cb.checked) {
                    config.hidden = (config.hidden || []).filter(id => id !== accountId);
                } else {
                    if (!config.hidden) config.hidden = [];
                    if (!config.hidden.includes(accountId)) config.hidden.push(accountId);
                }
                await this.saveAccountsTileConfig(config);
                this.updateAccountsWidget(this._allDashboardAccounts);
            });
        });

        // Drag and drop reordering
        let dragItem = null;
        listEl.querySelectorAll('.tile-config-item').forEach(item => {
            item.addEventListener('dragstart', (e) => {
                dragItem = item;
                item.classList.add('dragging');
                e.dataTransfer.effectAllowed = 'move';
            });
            item.addEventListener('dragend', () => {
                item.classList.remove('dragging');
                dragItem = null;
            });
            item.addEventListener('dragover', (e) => {
                e.preventDefault();
                if (!dragItem || dragItem === item) return;
                const rect = item.getBoundingClientRect();
                const midY = rect.top + rect.height / 2;
                if (e.clientY < midY) {
                    listEl.insertBefore(dragItem, item);
                } else {
                    listEl.insertBefore(dragItem, item.nextSibling);
                }
            });
        });

        // Up/down buttons: the keyboard and touch route to the same order,
        // saved the same way as a drop.
        listEl.querySelectorAll('.tile-config-move-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const item = btn.closest('.tile-config-item');
                const dir = parseInt(btn.dataset.direction, 10);
                const neighbour = dir < 0 ? item.previousElementSibling : item.nextElementSibling;
                if (!neighbour) return;
                listEl.insertBefore(item, dir < 0 ? neighbour : neighbour.nextSibling);
                btn.focus();
                const config = this.getAccountsTileConfig();
                config.order = Array.from(listEl.querySelectorAll('.tile-config-item'))
                    .map(el => parseInt(el.dataset.accountId));
                await this.saveAccountsTileConfig(config);
                this.updateAccountsWidget(this._allDashboardAccounts);
            });
        });

        // Allow drop on the list container
        listEl.addEventListener('dragover', (e) => e.preventDefault());

        listEl.addEventListener('drop', async (e) => {
            e.preventDefault();
            // Save new order from DOM
            const config = this.getAccountsTileConfig();
            config.order = Array.from(listEl.querySelectorAll('.tile-config-item'))
                .map(el => parseInt(el.dataset.accountId));
            await this.saveAccountsTileConfig(config);
            this.updateAccountsWidget(this._allDashboardAccounts);
        });

        // Also save on dragend as a fallback (some browsers don't fire drop reliably)
        listEl.addEventListener('dragend', async () => {
            const config = this.getAccountsTileConfig();
            const newOrder = Array.from(listEl.querySelectorAll('.tile-config-item'))
                .map(el => parseInt(el.dataset.accountId));
            const currentOrder = config.order || [];
            // Only save if order actually changed
            if (JSON.stringify(newOrder) !== JSON.stringify(currentOrder)) {
                config.order = newOrder;
                await this.saveAccountsTileConfig(config);
                this.updateAccountsWidget(this._allDashboardAccounts);
            }
        });
    }

    /**
     * The category cell of one Recent Transactions row.
     *
     * A split transaction holds no category of its own -- splitting moves them
     * onto its parts (#359) -- so resolving one from categoryId alone labelled
     * every split "Uncategorized" however carefully it had been sorted, which
     * is what #360 was reported as. The rows this tile renders come from
     * /api/transactions, which has attached the parts since #359, so they only
     * had to be read.
     *
     * This is one line of a narrow tile rather than a table cell, so the names
     * are joined and left to an ellipsis, with the part-by-part breakdown in
     * the tooltip the way the account register does it. A category funding two
     * parts of the same receipt is named once, and still itemised twice in the
     * tooltip. Only the first few parts get a dot -- past that the line is all
     * dot and no name.
     */
    _recentTransactionCategoryCell(tx) {
        const uncategorized = t('budget', 'Uncategorized');
        const colorFor = (id) => this.categories?.find(c => c.id === id)?.color || '#999';
        const dot = (color) => `<span class="recent-transaction-category-dot" style="background: ${dom.escapeHtml(color)}"></span>`;
        const cell = (dots, label, title) =>
            `<span class="recent-transaction-category"${title ? ` title="${title}"` : ''}>`
            + `${dots}<span class="recent-transaction-category-name">${label}</span></span>`;

        const isSplit = !!(tx.isSplit || tx.is_split);
        const parts = isSplit && Array.isArray(tx.splitCategories) ? tx.splitCategories : null;

        if (parts && parts.length > 0) {
            const seen = new Set();
            const distinct = parts.filter(part => {
                const key = part.categoryId ?? 'none';
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });

            return cell(
                distinct.slice(0, MAX_SPLIT_CATEGORY_DOTS).map(part => dot(colorFor(part.categoryId))).join(''),
                distinct.map(part => dom.escapeHtml(part.categoryName || uncategorized)).join(' / '),
                parts.map(part => dom.escapeHtml(
                    splitPartText(part, this.formatCurrency(part.amount), uncategorized)
                )).join('&#10;')
            );
        }

        if (isSplit) {
            // Split, but this payload did not carry the parts. Naming it a
            // split is at least true, where "Uncategorized" is not.
            return cell(dot('#999'), dom.escapeHtml(t('budget', 'Split')), dom.escapeHtml(t('budget', 'Split transaction')));
        }

        // A row in an account shared with you may be filed under an owner's
        // category not shared with you: named as the row came (rowCategoryName)
        const category = this.categories?.find(c => c.id === tx.categoryId || c.id === tx.category_id);
        return cell(
            dot(category ? category.color : '#999'),
            dom.escapeHtml(rowCategoryName(tx, category) ?? uncategorized),
            ''
        );
    }

    updateRecentTransactions(transactions, instanceId = 'recentTransactions') {
        let container;
        if (this.isDuplicateInstance(instanceId)) {
            const card = this.getWidgetCard(instanceId);
            container = card ? card.querySelector('.recent-transactions-list') : null;
        } else {
            container = document.getElementById('recent-transactions');
        }
        if (!container) return;

        if (!Array.isArray(transactions) || transactions.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No recent transactions')}</div>`;
            return;
        }

        const txSettings = this.dashboardConfig.widgets?.tileSettings?.[instanceId] || {};
        // Same default as the tile settings dialog offers (config/dashboardWidgets.js).
        const rowCount = txSettings.rowCount || 5;
        container.innerHTML = transactions.slice(0, rowCount).map(tx => {
            const isCredit = tx.type === 'credit';
            const amount = parseFloat(tx.amount) || 0;
            const date = tx.date ? this.formatDate(tx.date) : '';

            return `
                <div class="recent-transaction-item">
                    <div class="recent-transaction-info">
                        <div class="recent-transaction-icon ${isCredit ? 'income' : 'expense'}">
                            ${isCredit ?
                                '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M16 6l2.29 2.29-4.88 4.88-4-4L2 16.59 3.41 18l6-6 4 4 6.3-6.29L22 12V6z"/></svg>' :
                                '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M16 18l2.29-2.29-4.88-4.88-4 4L2 7.41 3.41 6l6 6 4-4 6.3 6.29L22 12v6z"/></svg>'
                            }
                        </div>
                        <div class="recent-transaction-details">
                            <div class="recent-transaction-description">${dom.escapeHtml(tx.description || tx.vendor || t('budget', 'Transaction'))}</div>
                            <div class="recent-transaction-meta">
                                <span class="recent-transaction-date">${date}</span>
                                ${this._recentTransactionCategoryCell(tx)}
                            </div>
                        </div>
                    </div>
                    <div class="recent-transaction-amount ${isCredit ? 'credit' : 'debit'}">
                        ${isCredit ? '+' : '-'}${this.formatCurrency(amount, tx.accountCurrency)}
                    </div>
                </div>
            `;
        }).join('');
    }

    /**
     * Which budgets the alerts tile covers, and which categories the user has
     * silenced (#389). Both are plain user settings, and the server applies
     * them inside getAlerts(), so the tile, the notifications and the digest
     * show the same set. They are read here to draw the picker and to explain
     * a tile the filter has emptied.
     *
     * @returns {{scope: string, muted: number[]}} scope is 'all' or 'manual'
     */
    getBudgetAlertFilter() {
        const scope = this.settings?.budget_alert_scope === 'manual' ? 'manual' : 'all';

        let muted = [];
        try {
            const parsed = JSON.parse(this.settings?.budget_alert_muted_categories || '[]');
            if (Array.isArray(parsed)) {
                muted = parsed.map(id => parseInt(id, 10)).filter(id => Number.isInteger(id));
            }
        } catch (e) {
            // A malformed setting means nothing is muted, as it does server-side
        }

        return { scope, muted };
    }

    updateBudgetAlertsWidget(alerts) {
        const card = document.getElementById('budget-alerts-card');
        const container = document.getElementById('budget-alerts');

        if (!card || !container) return;

        if (!Array.isArray(alerts) || alerts.length === 0) {
            const { scope, muted } = this.getBudgetAlertFilter();

            // Nothing to say: hide the card, as the tile has always done
            if (scope === 'all' && muted.length === 0) {
                card.style.display = 'none';
                return;
            }

            // A filter that leaves nothing would otherwise take the tile away
            // and its gear with it, so there would be no way back (#389).
            card.style.display = '';
            container.innerHTML = `<div class="empty-state-small">${
                muted.length > 0
                    ? n('budget', 'No budget alerts. %n category is muted.', 'No budget alerts. %n categories are muted.', muted.length)
                    : t('budget', 'No budget alerts from the budgets you set.')
            }</div>`;
            return;
        }

        // Show the card
        card.style.display = '';
        const currency = this.getPrimaryCurrency();

        container.innerHTML = alerts.map(alert => {
            const severityClass = alert.severity === 'danger' ? 'alert-danger' : 'alert-warning';
            const severityIcon = alert.severity === 'danger'
                ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L1 21h22L12 2zm0 3.83L19.53 19H4.47L12 5.83zM11 10v4h2v-4h-2zm0 6v2h2v-2h-2z"/></svg>'
                : '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>';

            // "Over" only when the budget was actually exceeded (danger). Spending
            // that exactly meets the budget is "100% used", not "0% over" (#293).
            const percentDisplay = alert.severity === 'danger'
                ? /* xgettext:no-javascript-format */ t('budget', '{percent}% over', { percent: Math.max(0, Math.round(alert.percentage - 100)) })
                : t('budget', '{percent}% used', { percent: Math.round(alert.percentage) });

            return `
                <div class="budget-alert-item ${severityClass}">
                    <div class="alert-icon">${severityIcon}</div>
                    <div class="alert-content">
                        <div class="alert-category">${dom.escapeHtml(alert.categoryName)}</div>
                        <div class="alert-progress">
                            <div class="alert-progress-bar" ${progressBarAttrs(alert.percentage, alert.categoryName)}>
                                <div class="alert-progress-fill ${severityClass}" style="width: ${Math.min(100, alert.percentage)}%"></div>
                            </div>
                            <span class="alert-percent">${percentDisplay}</span>
                        </div>
                        <div class="alert-amounts">
                            <span class="alert-spent">${this.formatCurrency(alert.spent, currency)}</span>
                            <span class="alert-separator">/</span>
                            <span class="alert-budget">${this.formatCurrency(alert.budgetAmount, currency)}</span>
                        </div>
                    </div>
                </div>
            `;
        }).join('');
    }

    /**
     * The alerts tile's category picker: one row per category with a budget in
     * play, ticked unless the user has muted it. Rows whose budget was worked
     * out from a bill are marked, since those are the ones that started
     * turning up on the tile when #269 added the fallback (#389).
     */
    _budgetAlertsTileConfigHtml(statuses) {
        const muted = new Set(this.getBudgetAlertFilter().muted);
        const currency = this.getPrimaryCurrency();

        return statuses.map(status => {
            const derived = status.budgetSource === 'recurring'
                ? ` <span class="tile-config-source">${t('budget', '(from a bill)')}</span>`
                : '';

            return `
                <div class="tile-config-item tile-config-item--static" data-category-id="${status.categoryId}">
                    <span class="tile-config-name">${dom.escapeHtml(status.categoryName)}${derived}</span>
                    <span class="tile-config-meta">${this.formatCurrency(status.budgetAmount, currency)}</span>
                    <label class="tile-config-toggle">
                        <input type="checkbox" data-category-id="${status.categoryId}"
                            ${muted.has(status.categoryId) ? '' : 'checked'}>
                    </label>
                </div>
            `;
        }).join('');
    }

    /**
     * Fill the tile settings modal's list with the categories that can alert.
     * The status endpoint already returns exactly those, with each budget's
     * amount and where it came from.
     */
    async renderBudgetAlertsTileConfigList() {
        const listEl = document.getElementById('tile-settings-modal-list');
        if (!listEl) return;

        let statuses = [];
        try {
            statuses = await apiFetch('/apps/budget/api/alerts/status').catch((e) => {
                if (e instanceof ApiError) return [];
                throw e;
            });
        } catch (e) {
            console.error('Failed to load the categories that can alert', e);
        }

        if (!Array.isArray(statuses) || statuses.length === 0) {
            listEl.innerHTML = `<div class="empty-state-small">${t('budget', 'No category has a budget yet.')}</div>`;
            return;
        }

        listEl.innerHTML = this._budgetAlertsTileConfigHtml(statuses);

        listEl.querySelectorAll('input[type="checkbox"]').forEach(cb => {
            cb.addEventListener('change', () => {
                const categoryId = parseInt(cb.dataset.categoryId, 10);
                const { muted } = this.getBudgetAlertFilter();
                this.saveBudgetAlertFilter({
                    muted: cb.checked
                        ? muted.filter(id => id !== categoryId)
                        : [...muted, categoryId],
                });
            });
        });
    }

    /**
     * Save the alert filter and redraw the tile from the server. Storing it as
     * a user setting rather than in the tile config is what lets the
     * notifications and the digest honour the same choice (#389). The local
     * copy is updated first so a quick second toggle builds on it rather than
     * on a stale list, since the save itself is debounced.
     */
    async saveBudgetAlertFilter({ scope, muted } = {}) {
        const current = this.getBudgetAlertFilter();
        const toSave = {
            budget_alert_scope: scope ?? current.scope,
            budget_alert_muted_categories: JSON.stringify(muted ?? current.muted),
        };

        Object.assign(this.settings, toSave);

        try {
            await this._saveSettings(toSave);
        } catch (e) {
            console.error('Failed to save the budget alert filter', e);
            showError(t('budget', 'Failed to save the budget alert filter'));
            return;
        }

        await this.refreshBudgetAlertsWidget();
    }

    /**
     * Refetch the alerts and repaint. The filter is applied server-side, so a
     * change has to go back for a fresh set rather than repaint what is
     * already on screen.
     */
    async refreshBudgetAlertsWidget() {
        try {
            const alerts = await apiFetch('/apps/budget/api/alerts').catch((e) => {
                if (e instanceof ApiError) return [];
                throw e;
            });
            this.updateBudgetAlertsWidget(alerts);
        } catch (e) {
            console.error('Failed to refresh the budget alerts tile', e);
        }
    }

    /**
     * Fill the tile settings modal's list with a tick per expense category
     * for a Spending by Category tile (#413). The tile saves the ones that
     * are unticked, so a category made later shows without being ticked. A
     * category hidden along with its parent is shown unticked and greyed out,
     * keeping its own choice for when the parent is ticked again.
     */
    renderSpendingTileCategoryList(widgetId) {
        const listEl = document.getElementById('tile-settings-modal-list');
        if (!listEl) return;

        const categories = this.app.categories || [];
        const rows = categoryPickerRows(categories);
        if (rows.length === 0) {
            listEl.innerHTML = `<div class="empty-state-small">${t('budget', 'No categories yet')}</div>`;
            return;
        }

        const saved = this.dashboardConfig.widgets?.tileSettings?.[widgetId]?.hiddenCategories || [];
        const ownChoice = new Set(saved.map(id => parseInt(id, 10)));
        const branch = hiddenCategoryBranch(saved, categories);

        listEl.innerHTML = rows.map(row => {
            const withParent = branch.has(row.id) && !ownChoice.has(row.id);
            return `
                <div class="tile-config-item tile-config-item--static" style="padding-left: ${8 + row.depth * 16}px;">
                    <span class="tile-config-name">${dom.escapeHtml(row.name)}</span>
                    <label class="tile-config-toggle">
                        <input type="checkbox" data-category-id="${row.id}"
                            aria-label="${dom.escapeHtml(row.name)}"
                            ${branch.has(row.id) ? '' : 'checked'} ${withParent ? 'disabled' : ''}>
                    </label>
                </div>
            `;
        }).join('');

        listEl.querySelectorAll('input[type="checkbox"]').forEach(cb => {
            cb.addEventListener('change', () => {
                this.saveSpendingTileCategory(widgetId, parseInt(cb.dataset.categoryId, 10), cb.checked);
            });
        });
    }

    /** Tick or untick one category on a Spending by Category tile and redraw it */
    saveSpendingTileCategory(widgetId, categoryId, shown) {
        const widgets = this.dashboardConfig.widgets;
        if (!widgets.tileSettings) widgets.tileSettings = {};
        if (!widgets.tileSettings[widgetId]) widgets.tileSettings[widgetId] = {};
        const settings = widgets.tileSettings[widgetId];

        const hidden = (settings.hiddenCategories || [])
            .map(id => parseInt(id, 10))
            .filter(id => id !== categoryId);
        if (!shown) hidden.push(categoryId);
        settings.hiddenCategories = hidden;

        this.saveDashboardVisibility();
        // Redraw the list so the categories under this one follow it
        this.renderSpendingTileCategoryList(widgetId);
        this.refreshTileAfterSettingsChange(widgetId, 'widgets');
    }

    updateDebtPayoffWidget(summary) {
        const card = document.getElementById('debt-payoff-card');
        if (!card) return;

        // Hide the card if no debt
        if (!summary || summary.debtCount === 0) {
            card.style.display = 'none';
            return;
        }

        card.style.display = '';
        const currency = this.getPrimaryCurrency();

        // Update summary stats
        const totalEl = document.getElementById('debt-total-balance');
        const countEl = document.getElementById('debt-account-count');
        const minEl = document.getElementById('debt-minimum-payment');
        const estimateEl = document.getElementById('debt-payoff-estimate');

        if (totalEl) totalEl.textContent = this.formatCurrency(summary.totalBalance, currency);
        if (countEl) countEl.textContent = summary.debtCount.toString();
        if (minEl) minEl.textContent = this.formatCurrency(summary.totalMinimumPayment, currency);

        // Show payoff estimate if available
        if (estimateEl) {
            if (summary.highestInterestRate > 0) {
                estimateEl.innerHTML = `<span class="debt-hint">${t('budget', 'Highest rate: {rate}% APR', { rate: summary.highestInterestRate.toFixed(1) })}</span>`;
            } else {
                estimateEl.innerHTML = '';
            }
        }
    }

    async renderDebtChartWidget() {
        try {
            // Try active scenario first, fall back to default plan
            let plan;
            const scenarios = await apiFetch('/apps/budget/api/debt-scenarios').catch(() => null);
            if (!scenarios) return;
            const active = Array.isArray(scenarios) ? scenarios.find(s => s.isActive) : null;

            if (active) {
                plan = await apiFetch(`/apps/budget/api/debt-scenarios/${active.id}/calculate`).catch(() => null);
                if (!plan) return;
            } else {
                plan = await apiFetch('/apps/budget/api/debts/payoff-plan?strategy=avalanche').catch(() => null);
                if (!plan) return;
            }

            if (!plan || !plan.debts || plan.debts.length === 0) return;

            // Stats row
            const statsEl = document.getElementById('debt-chart-widget-stats');
            if (statsEl) {
                const totalDebt = plan.debts.reduce((sum, d) => sum + (parseFloat(d.originalBalance) || 0), 0);
                const payoffDate = plan.payoffDate ? formatters.parseLocalDate(plan.payoffDate).toLocaleDateString(formatters.userLocale(), { month: 'short', year: 'numeric' }) : 'N/A';
                statsEl.innerHTML = `
                    <div style="flex:1;"><div style="font-size:10px;color:var(--color-text-maxcontrast);">${t('budget', 'Total Debt')}</div><div style="font-size:14px;font-weight:bold;color:var(--color-error);">${this.formatCurrency(totalDebt)}</div></div>
                    <div style="flex:1;"><div style="font-size:10px;color:var(--color-text-maxcontrast);">${t('budget', 'Debt Free')}</div><div style="font-size:14px;font-weight:bold;color:var(--color-success);">${payoffDate}</div></div>
                `;
            }

            // End date label
            const endEl = document.getElementById('debt-chart-widget-end');
            if (endEl && plan.payoffDate) {
                endEl.textContent = formatters.parseLocalDate(plan.payoffDate).toLocaleDateString(formatters.userLocale(), { year: 'numeric' });
            }

            // Mini sparkline chart
            const canvas = document.getElementById('debt-chart-widget-canvas');
            if (!canvas || !plan.timeline || plan.timeline.length === 0) return;

            const colors = ['#e74c3c', '#f39c12', '#3498db', '#2ecc71', '#9b59b6', '#1abc9c'];
            const labels = plan.timeline.map(() => '');

            // Build per-debt balance data
            const datasets = plan.debts.map((debt, i) => {
                const data = plan.timeline.map(entry => {
                    const p = entry.payments?.find(p => p.debtId === debt.id);
                    return p ? Math.max(0, p.remainingBalance) : 0;
                });
                return {
                    data,
                    borderColor: colors[i % colors.length],
                    backgroundColor: colors[i % colors.length] + '40',
                    fill: true,
                    tension: 0.3,
                    pointRadius: 0,
                    borderWidth: 1,
                };
            });

            if (this.debtChartWidget) this.debtChartWidget.destroy();
            this.debtChartWidget = new Chart(canvas.getContext('2d'), {
                type: 'line',
                data: { labels, datasets },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { display: false }, tooltip: { enabled: false } },
                    scales: {
                        x: { display: false },
                        y: { display: false, stacked: true },
                    },
                },
            });
        } catch (e) {
            console.error('Failed to render debt chart widget', e);
        }
    }

    async renderDebtProgressWidget() {
        try {
            const [progress, summary] = await Promise.all([
                apiFetch('/apps/budget/api/debts/progress').catch(() => null),
                apiFetch('/apps/budget/api/debts/summary').catch(() => null),
            ]);
            if (!progress || !summary) return;

            if (summary.debtCount === 0) return;

            // Countdown
            const monthsEl = document.getElementById('debt-progress-months');
            if (monthsEl) {
                monthsEl.textContent = progress.hasActiveScenario ? progress.totalMonths : '?';
            }

            // Progress bar
            // An active scenario may cover only some of the debts
            const currentDebt = progress.hasActiveScenario ? progress.actualBalance : Math.abs(summary.totalBalance || 0);
            const originalDebt = progress.hasActiveScenario ? progress.originalTotalDebt : currentDebt;
            const paidOff = originalDebt > 0 ? Math.max(0, Math.min(100, ((originalDebt - currentDebt) / originalDebt) * 100)) : 0;

            const remainingEl = document.getElementById('debt-progress-remaining');
            if (remainingEl) remainingEl.textContent = this.formatCurrency(currentDebt) + ' ' + t('budget', 'remaining');

            const percentEl = document.getElementById('debt-progress-percent');
            if (percentEl) percentEl.textContent = Math.round(paidOff) + '% ' + t('budget', 'paid off');

            const barEl = document.getElementById('debt-progress-bar');
            if (barEl) barEl.style.width = paidOff + '%';

            // Next payoff & status
            if (progress.hasActiveScenario) {
                // Get plan to find first unpaid debt
                const scenarios = await apiFetch('/apps/budget/api/debt-scenarios').catch(() => null);
                if (!scenarios) return;
                const active = Array.isArray(scenarios) ? scenarios.find(s => s.isActive) : null;
                if (active) {
                    const plan = await apiFetch(`/apps/budget/api/debt-scenarios/${active.id}/calculate`).catch(() => null);
                    if (!plan) return;
                    const nextDebt = plan.debts?.find(d => d.payoffMonth);
                    const nextNameEl = document.getElementById('debt-progress-next-name');
                    const nextDateEl = document.getElementById('debt-progress-next-date');
                    if (nextDebt && nextNameEl) {
                        nextNameEl.textContent = nextDebt.name;
                        const payoffDate = new Date();
                        formatters.shiftMonthsClamped(payoffDate, nextDebt.payoffMonth);
                        if (nextDateEl) nextDateEl.textContent = payoffDate.toLocaleDateString(formatters.userLocale(), { month: 'short', year: 'numeric' });
                    }
                }

                const statusEl = document.getElementById('debt-progress-status');
                if (statusEl) {
                    const statusMap = {
                        'ahead': { text: t('budget', 'Ahead of schedule'), color: 'var(--color-success)' },
                        'behind': { text: t('budget', 'Behind schedule'), color: 'var(--color-error)' },
                        'on_track': { text: t('budget', 'On track'), color: 'var(--color-success)' },
                    };
                    const s = statusMap[progress.status] || statusMap['on_track'];
                    statusEl.textContent = s.text;
                    statusEl.style.color = s.color;
                }
            }
        } catch (e) {
            console.error('Failed to render debt progress widget', e);
        }
    }

    /** Empty-state markup shared by the bills widgets. */
    _emptyBillsState(container, message) {
        container.innerHTML = `<div class="empty-state-small">${message}</div>`;
    }

    /**
     * Upcoming Bills fetches as far ahead as its Look ahead setting can go
     * and narrows at render time, so a settings change re-renders from
     * cache. Without days the server's 30-day default applied, and a 60 or
     * 90-day horizon showed nothing past 30 days.
     */
    upcomingBillsUrl() {
        return `/apps/budget/api/bills/upcoming?days=${Math.max(...formatters.FORWARD_HORIZONS)}`;
    }

    /**
     * A bills tile's Account and Rows settings: the bills paying from or
     * into the account it is set to, as many as it is set to show. Both were
     * offered and ignored, so the header named one account while the tile
     * listed the first five bills of every account.
     */
    _tileBills(instanceId, bills) {
        const settings = this.dashboardConfig?.widgets?.tileSettings?.[instanceId] || {};
        const accountId = this._validAccountId(settings.accountId);
        if (accountId) {
            bills = bills.filter(bill => String(bill.accountId) === String(accountId)
                || String(bill.destinationAccountId) === String(accountId));
        }
        return bills.slice(0, this._tileRowCount(instanceId));
    }

    /** A tile's Rows to show setting, five when unset. */
    _tileRowCount(instanceId) {
        const rowCount = parseInt(this.dashboardConfig?.widgets?.tileSettings?.[instanceId]?.rowCount, 10);
        return rowCount > 0 ? rowCount : 5;
    }

    updateUpcomingBillsWidget(bills) {
        const container = document.getElementById('upcoming-bills');
        if (!container) return;

        // A refresh after a settings change calls this with no argument; fall
        // back to the array cached at load time rather than going blank.
        if (bills === undefined) {
            bills = this.widgetData.upcomingBills;
        }

        const horizon = this._tileNumberSetting('upcomingBills', 'forwardHorizon', formatters.FORWARD_HORIZONS, 30);
        const tileSettings = this.dashboardConfig?.widgets?.tileSettings?.upcomingBills || {};
        // Bills more than a week overdue drop off unless the tile is set to keep them
        bills = this.filterBillsByHorizon(bills, horizon, null, { keepAllOverdue: !!tileSettings.showAllOverdue });
        // Bills shared with the user are listed unless the tile leaves them out
        if (tileSettings.excludeSharedBills) {
            bills = bills.filter(bill => !bill._shared);
        }
        bills = this._tileBills('upcomingBills', bills);
        if (bills.length === 0) {
            this._emptyBillsState(container, t('budget', 'No upcoming bills'));
            return;
        }

        const todayStr = formatters.getTodayDateString();

        container.innerHTML = bills.map(bill => {
            const dueDateStr = bill.nextDueDate || bill.next_due_date;
            const daysUntilDue = formatters.daysBetweenDates(todayStr, dueDateStr);

            let statusClass = '';
            let dueText = '';

            if (daysUntilDue < 0) {
                statusClass = 'overdue';
                dueText = n('budget', 'Overdue by %n day', 'Overdue by %n days', Math.abs(daysUntilDue));
            } else if (daysUntilDue === 0) {
                statusClass = 'due-soon';
                dueText = t('budget', 'Due today');
            } else if (daysUntilDue <= 7) {
                statusClass = 'due-soon';
                dueText = n('budget', 'Due in %n day', 'Due in %n days', daysUntilDue);
            } else {
                dueText = t('budget', 'Due {date}', { date: formatters.parseLocalDate(dueDateStr).toLocaleDateString(formatters.userLocale(), { month: 'short', day: 'numeric' }) });
            }

            return `
                <div class="bill-widget-item ${statusClass}">
                    <div class="bill-widget-info">
                        <div class="bill-widget-name">${dom.escapeHtml(bill.name)}</div>
                        <div class="bill-widget-due ${statusClass}">${dueText}</div>
                    </div>
                    <div class="bill-widget-amount">${this.formatCurrency(bill.amount, bill.currency)}</div>
                </div>
            `;
        }).join('');
    }

    updateBudgetProgressWidget(categories) {
        const container = document.getElementById('budget-progress');
        if (!container) return;

        if (!Array.isArray(categories) || categories.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No budgets configured')}</div>`;
            return;
        }

        // Aggregate to top-level if setting is enabled
        const budgetSettings = this.dashboardConfig.widgets?.tileSettings?.budgetProgress || {};
        let catData = categories;
        if (budgetSettings.topLevelOnly) {
            catData = this.aggregateToTopLevel(categories);
        }

        // Filter to only categories with budgets. An envelope whose carried
        // overspend has used up this month's budget stays: it is over budget,
        // not unbudgeted.
        const overdrawn = c => (c.budgeted || c.budget || 0) <= 0 && Math.abs(c.carried || 0) >= 0.005;
        const budgetedCategories = catData.filter(c => c.budgeted > 0 || c.budget > 0 || overdrawn(c));

        if (budgetedCategories.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No budgets configured')}</div>`;
            return;
        }

        container.innerHTML = budgetedCategories.slice(0, 5).map(cat => {
            const budgeted = cat.budgeted || cat.budget || 0;
            const spent = cat.spent || 0;
            // spent is netted and can be negative (refunds exceeded spending,
            // #361); a negative width is invalid CSS and the fill would paint
            // FULL, so clamp at zero like the Budget page does
            // Nothing is left in an overdrawn envelope, so any spending is over
            const percentage = budgeted > 0
                ? Math.min(Math.max((spent / budgeted) * 100, 0), 100)
                : (spent > 0 ? 100 : 0);
            const actualPercentage = budgeted > 0 ? (spent / budgeted) * 100 : 0;

            // An income target is money to come in: reaching or passing it
            // is on track, never over budget
            let statusClass = 'good';
            if (cat.type === 'income') statusClass = 'good';
            else if (actualPercentage > 100 || (budgeted <= 0 && spent > 0)) statusClass = 'over';
            else if (actualPercentage > 80) statusClass = 'danger';
            else if (actualPercentage > 50) statusClass = 'warning';

            const color = cat.color || '#0082c9';

            return `
                <div class="budget-widget-item">
                    <div class="budget-widget-header">
                        <div class="budget-widget-name">
                            <span class="budget-widget-color" style="background: ${color}"></span>
                            ${dom.escapeHtml(cat.categoryName || cat.name)}
                        </div>
                        <div class="budget-widget-amounts">
                            ${this.formatCurrency(spent)} / ${this.formatCurrency(budgeted)}
                        </div>
                    </div>
                    <div class="budget-progress-bar" ${progressBarAttrs(budgeted > 0 ? actualPercentage : percentage, cat.categoryName || cat.name)}>
                        <div class="budget-progress-fill ${statusClass}" style="width: ${percentage}%"></div>
                    </div>
                    ${overBudgetText(statusClass === 'over')}
                </div>
            `;
        }).join('');
    }

    /**
     * The budget report for one of the budget tiles, scoped by its settings.
     *
     * @param {string} instanceId - budgetProgress or budgetBreakdown
     * @returns {Promise<Array>} The report's categories
     */
    async _fetchTileBudgetReport(instanceId) {
        const settings = this.dashboardConfig.widgets?.tileSettings?.[instanceId] || {};
        // label is only set when the range resolved to the budget period,
        // saved or by default
        const { startDate, endDate, label } = this._tileRangeParams(instanceId);

        let url = `/apps/budget/api/reports/budget?startDate=${startDate}&endDate=${endDate}`;
        if (label) {
            url += `&snapshotMonth=${formatters.budgetMonthForCycle(startDate, endDate)}`;
        }
        if (settings.accountId) {
            url += `&accountId=${settings.accountId}`;
        }
        if (settings.excludeShared) {
            url += '&excludeShared=1';
        }
        const data = await apiFetch(url, { errorMessage: 'Failed to fetch budget data' });
        return data.categories || [];
    }

    async refreshBudgetProgressWidget(instanceId = 'budgetProgress') {
        try {
            this.updateBudgetProgressWidget(await this._fetchTileBudgetReport(instanceId));
        } catch (error) {
            console.error('Failed to refresh budget progress:', error);
        }
    }

    async refreshBudgetBreakdownWidget(instanceId = 'budgetBreakdown') {
        try {
            this.updateBudgetBreakdownWidget(await this._fetchTileBudgetReport(instanceId));
        } catch (error) {
            console.error('Failed to refresh budget breakdown:', error);
        }
    }

    async refreshTopCategoriesWidget(instanceId = 'topCategories') {
        try {
            const settings = this.dashboardConfig.widgets?.tileSettings?.[instanceId] || {};
            const { startDate, endDate } = this._tileRangeParams(instanceId);

            let url = `/apps/budget/api/reports/spending?startDate=${startDate}&endDate=${endDate}`;
            if (settings.accountId) {
                url += `&accountId=${settings.accountId}`;
            }
            if (settings.excludeShared) {
                url += '&excludeShared=1';
            }
            const data = await apiFetch(url, { errorMessage: 'Failed to fetch spending data' });
            this.updateTopCategoriesWidget(this._categorySpendingRows(data.data || []), data.currency);
        } catch (error) {
            console.error('Failed to refresh top categories:', error);
        }
    }

    /**
     * The spending report's rows for a category tile. The report ends with a
     * row for money with no category (for the Reports page); the tiles show
     * categories only, as on their first draw from the dashboard summary.
     */
    _categorySpendingRows(rows) {
        return Array.isArray(rows) ? rows.filter(row => !row.uncategorized) : rows;
    }

    updateSavingsGoalsWidget(goals) {
        const container = document.getElementById('savings-goals-summary');
        if (!container) return;

        if (!Array.isArray(goals) || goals.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No savings goals yet')}</div>`;
            return;
        }

        container.innerHTML = goals.slice(0, 3).map(goal => {
            const target = goal.targetAmount || goal.target_amount || 0;
            const current = goal.currentAmount || goal.current_amount || 0;
            // clamp: a negative width is invalid CSS and the fill paints full
            const percentage = target > 0 ? Math.min(Math.max((current / target) * 100, 0), 100) : 0;
            const safeColor = goal.color && /^#[0-9a-fA-F]{3,6}$/.test(goal.color) ? goal.color : '';
            const fillStyle = safeColor ? `background: ${safeColor};` : '';

            return `
                <div class="savings-goal-item">
                    <div class="savings-goal-header">
                        <div class="savings-goal-name">${dom.escapeHtml(goal.name)}</div>
                        <div class="savings-goal-target">${t('budget', 'Target: {amount}', { amount: this.formatCurrency(target) })}</div>
                    </div>
                    <div class="savings-goal-progress">
                        <div class="savings-goal-fill" style="width: ${percentage}%; ${fillStyle}"></div>
                    </div>
                    <div class="savings-goal-footer">
                        <span class="savings-goal-current">${t('budget', '{amount} saved', { amount: this.formatCurrency(current) })}</span>
                        <span>${percentage.toFixed(0)}%</span>
                    </div>
                </div>
            `;
        }).join('');
    }

    /**
     * The projects for the tile (#391). Never rejects: a failure gives an
     * empty list, which hides the tile, so it can never blank the dashboard.
     */
    async fetchProjectsForTile() {
        try {
            return await apiFetch('/apps/budget/api/projects').catch((e) => {
                if (e instanceof ApiError) return [];
                throw e;
            });
        } catch (error) {
            console.error('Failed to load projects for the dashboard:', error);
            return [];
        }
    }

    /** Repaint the Projects tile from fresh data, after the dashboard's first load */
    async loadProjectsWidget() {
        this.updateProjectsWidget(await this.fetchProjectsForTile());
    }

    updateProjectsWidget(projects) {
        // A lazy-load path (applyDashboardVisibility/showWidget) may call this
        // with no argument when it thinks the tile hasn't loaded yet — that
        // means "repaint with fresh data", not "there is no data" (#391).
        if (projects === undefined) {
            this.loadProjectsWidget();
            return;
        }

        const card = document.getElementById('projects-card');
        const container = document.getElementById('projects-widget');
        if (!card || !container) return;

        const { open } = groupProjects(Array.isArray(projects) ? projects : []);
        const hiddenByUser = this.dashboardConfig?.widgets?.visibility?.projects === false;
        if (open.length === 0 || hiddenByUser) {
            card.style.display = 'none';
            // A tile the user hid is already parked by hideWidget()
            if (!hiddenByUser) this._syncConditionalTileSlot('projects', false);
            return;
        }

        card.style.display = '';
        this._syncConditionalTileSlot('projects', true);
        container.innerHTML = open.slice(0, 5).map(project => {
            const bar = progressFor(project.spent, project.totalAmount);
            return `
                <div class="project-tile-item">
                    <div class="project-tile-header">
                        <span class="project-tile-name">${dom.escapeHtml(project.name)}</span>
                        <span class="project-tile-percent">${bar.percent}%</span>
                    </div>
                    <div class="budget-progress-bar" ${progressBarAttrs(bar.percent, project.name)}><div class="budget-progress-fill ${bar.status}" style="width: ${bar.width}%"></div></div>
                    ${overBudgetText(project.spent > project.totalAmount && project.totalAmount > 0)}
                    <div class="project-tile-footer">${t('budget', '{spent} of {total}', { spent: this.formatCurrency(project.spent), total: this.formatCurrency(project.totalAmount) })}</div>
                </div>`;
        }).join('');
    }

    updatePensionsSummary(summary) {
        const currency = summary.baseCurrency || this.getPrimaryCurrency();
        const pensionWorth = summary.totalPensionWorth || 0;
        const projectedIncome = summary.totalProjectedIncome || 0;
        const count = summary.pensionCount || 0;

        const worthEl = document.getElementById('pensions-total-worth');
        const countEl = document.getElementById('pensions-count');

        if (worthEl) {
            worthEl.textContent = this.formatCurrency(pensionWorth, currency);
        }
        if (countEl) {
            countEl.textContent = count;
        }

        // Update dashboard hero card. With no pensions at all it would only
        // ever read 0, so it steps aside while the dashboard is locked.
        document.querySelector('.hero-pension')?.classList.toggle(
            'hero-card--empty', count === 0 && pensionWorth === 0 && projectedIncome === 0);
        const heroPensionValue = document.getElementById('hero-pension-value');
        const heroPensionCount = document.getElementById('hero-pension-count');
        const heroPensionLabel = document.querySelector('.hero-pension .hero-label');

        if (heroPensionValue) {
            // Show pension worth if available, otherwise show projected income
            if (pensionWorth > 0) {
                heroPensionValue.textContent = this.formatCurrency(pensionWorth, currency);
                if (heroPensionLabel) heroPensionLabel.textContent = t('budget', 'Pension Worth');
            } else if (projectedIncome > 0) {
                heroPensionValue.textContent = this.formatCurrency(projectedIncome, currency) + '/yr';
                if (heroPensionLabel) heroPensionLabel.textContent = t('budget', 'Pension Income');
            } else {
                heroPensionValue.textContent = this.formatCurrency(0, currency);
                if (heroPensionLabel) heroPensionLabel.textContent = t('budget', 'Pension Worth');
            }
        }
        if (heroPensionCount) {
            let subtext = n('budget', '%n pension', '%n pensions', count);
            // If showing income but also have some pot value, mention it
            if (pensionWorth > 0 && projectedIncome > 0) {
                subtext += ` · ${t('budget', '{amount}/yr income', { amount: this.formatCurrency(projectedIncome, currency) })}`;
            }
            heroPensionCount.textContent = subtext;
        }
    }

    updateAssetsSummary(summary, valueHistory = null) {
        const currency = summary.baseCurrency || this.getPrimaryCurrency();
        const assetWorth = summary.totalAssetWorth || 0;
        const count = summary.assetCount || 0;

        const worthEl = document.getElementById('assets-total-worth');
        const countEl = document.getElementById('assets-count');

        if (worthEl) {
            worthEl.textContent = this.formatCurrency(assetWorth, currency);
        }
        if (countEl) {
            countEl.textContent = count;
        }

        // Update dashboard hero card (hidden while there are no assets, as above)
        document.querySelector('.hero-assets')?.classList.toggle('hero-card--empty', count === 0);
        const heroAssetsValue = document.getElementById('hero-assets-value');
        const heroAssetsCount = document.getElementById('hero-assets-count');
        const heroAssetsChange = document.getElementById('hero-assets-change');

        if (heroAssetsValue) {
            heroAssetsValue.textContent = this.formatCurrency(assetWorth, currency);
        }
        if (heroAssetsCount) {
            heroAssetsCount.textContent = n('budget', '%n asset', '%n assets', count);
        }

        // Show 30-day change indicator
        if (heroAssetsChange && valueHistory?.change) {
            const { amount, percentage } = valueHistory.change;
            if (amount !== 0) {
                const arrow = amount >= 0 ? '\u2191' : '\u2193';
                const absAmount = this.formatCurrency(Math.abs(amount), currency);
                heroAssetsChange.textContent = `${arrow} ${t('budget', '{amount} ({percent}%) vs 30d ago', { amount: absAmount, percent: Math.abs(percentage).toFixed(1) })}`;
                heroAssetsChange.className = `hero-change ${amount >= 0 ? 'positive' : 'negative'}`;
            } else {
                heroAssetsChange.textContent = '';
            }
        }
    }

    // Phase 1: New Widget Tiles
    updateTopCategoriesWidget(spending, currency = null) {
        const container = document.getElementById('top-categories-list');
        if (!container) return;

        // Handle both object and array formats
        let spendingData;
        if (Array.isArray(spending)) {
            if (spending.length === 0) {
                container.innerHTML = `<div class="empty-state-small">${t('budget', 'No spending data')}</div>`;
                return;
            }
            spendingData = spending;
        } else if (typeof spending === 'object') {
            const entries = Object.entries(spending);
            if (entries.length === 0) {
                container.innerHTML = `<div class="empty-state-small">${t('budget', 'No spending data')}</div>`;
                return;
            }
            spendingData = entries.map(([categoryId, amount]) => ({ categoryId: parseInt(categoryId), amount }));
        } else {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No spending data')}</div>`;
            return;
        }

        // Aggregate to top-level if setting is enabled
        const topCatSettings = this.dashboardConfig.widgets?.tileSettings?.topCategories || {};
        if (topCatSettings.topLevelOnly) {
            spendingData = this.aggregateToTopLevel(spendingData);
        }

        const topCategories = spendingData
            .sort((a, b) => Math.abs(b.total || b.amount || 0) - Math.abs(a.total || a.amount || 0))
            .slice(0, 5);

        container.innerHTML = topCategories.map(item => {
            // API already includes name and color in the spending data
            const name = item.name || 'Unknown';
            const color = item.color || '#999';
            const amount = item.total || item.amount || 0;
            return `
                <div class="top-category-item">
                    <span class="category-dot" style="background: ${color}"></span>
                    <span class="category-name">${dom.escapeHtml(name)}</span>
                    <span class="category-amount">${this.formatCurrency(Math.abs(amount), currency)}</span>
                </div>
            `;
        }).join('');
    }

    updateAccountPerformanceWidget(accounts) {
        const container = document.getElementById('account-performance-list');
        if (!container || !Array.isArray(accounts)) return;

        if (accounts.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No account data')}</div>`;
            return;
        }

        // What came in less what went out this month, in the account's currency
        const accountsWithPerformance = accounts
            .map(acc => ({ ...acc, changeAmount: acc.net || 0 }))
            .sort((a, b) => Math.abs(b.changeAmount) - Math.abs(a.changeAmount))
            .slice(0, 5);

        container.innerHTML = accountsWithPerformance.map(account => {
            const change = account.changeAmount;
            const isPositive = change >= 0;
            return `
                <div class="account-performance-item">
                    <div class="account-name">${dom.escapeHtml(account.name)}</div>
                    <div class="account-balance">${this.formatCurrency(account.balance || 0, account.currency)}</div>
                    <div class="account-change ${isPositive ? 'positive' : 'negative'}">
                        ${isPositive ? '↑' : '↓'} ${this.formatCurrency(Math.abs(change), account.currency)}
                    </div>
                </div>
            `;
        }).join('');
    }

    updateBudgetBreakdownWidget(categories) {
        const container = document.getElementById('budget-breakdown-table');
        if (!container) return;

        if (!Array.isArray(categories) || categories.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No budget data')}</div>`;
            return;
        }

        if (this.dashboardConfig.widgets?.tileSettings?.budgetBreakdown?.topLevelOnly) {
            categories = this.aggregateToTopLevel(categories);
        }

        container.innerHTML = `
            <table class="budget-breakdown-table">
                <thead>
                    <tr>
                        <th>${t('budget', 'Category')}</th>
                        <th>${t('budget', 'Budget')}</th>
                        <th>${t('budget', 'Spent')}</th>
                        <th>${t('budget', 'Remaining')}</th>
                    </tr>
                </thead>
                <tbody>
                    ${categories.map(cat => {
                        const budget = cat.budgeted || cat.budget || 0;
                        const spent = cat.spent || 0;
                        const remaining = budget - spent;
                        return `
                            <tr>
                                <td>${dom.escapeHtml(cat.categoryName || cat.name)}</td>
                                <td>${this.formatCurrency(budget)}</td>
                                <td>${this.formatCurrency(spent)}</td>
                                <td class="${remaining >= 0 ? 'positive' : 'negative'}">
                                    ${this.formatCurrency(remaining)}
                                </td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        `;
    }

    updateGoalsSummaryWidget(goals) {
        const container = document.getElementById('goals-summary-list');
        if (!container) return;

        if (!Array.isArray(goals) || goals.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No savings goals')}</div>`;
            return;
        }

        container.innerHTML = goals.map(goal => {
            const target = goal.targetAmount || goal.target_amount || 0;
            const current = goal.currentAmount || goal.current_amount || 0;
            // clamp: a negative width is invalid CSS and the fill paints full
            const percentage = target > 0 ? Math.min(Math.max((current / target) * 100, 0), 100) : 0;
            const safeColor = goal.color && /^#[0-9a-fA-F]{3,6}$/.test(goal.color) ? goal.color : '';
            const fillStyle = safeColor ? `background: ${safeColor};` : '';

            return `
                <div class="goal-summary-item">
                    <div class="goal-summary-header">
                        <span class="goal-name">${dom.escapeHtml(goal.name)}</span>
                        <span class="goal-percentage">${percentage.toFixed(0)}%</span>
                    </div>
                    <div class="goal-summary-progress">
                        <div class="goal-summary-fill" style="width: ${percentage}%; ${fillStyle}"></div>
                    </div>
                    <div class="goal-summary-footer">
                        <span>${this.formatCurrency(current)}</span>
                        <span>${this.formatCurrency(target)}</span>
                    </div>
                </div>
            `;
        }).join('');
    }

    updatePaymentBreakdownWidget(accounts) {
        const container = document.getElementById('payment-breakdown-list');
        if (!container || !Array.isArray(accounts)) return;

        if (accounts.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No account data')}</div>`;
            return;
        }

        // Group by account type
        const breakdown = accounts.reduce((acc, account) => {
            const type = account.type || 'Other';
            if (!acc[type]) {
                acc[type] = { count: 0, total: 0 };
            }
            acc[type].count++;
            // Another currency's balance comes converted as well
            acc[type].total += (account.convertedBalance ?? account.balance ?? 0);
            return acc;
        }, {});

        const typeLabels = {
            'checking': t('budget', 'Checking'),
            'savings': t('budget', 'Savings'),
            'cash': t('budget', 'Cash'),
            'credit_card': t('budget', 'Credit Cards'),
            'investment': t('budget', 'Investments'),
            'loan': t('budget', 'Loans'),
            'mortgage': t('budget', 'Mortgage'),
            'line_of_credit': t('budget', 'Line of Credit'),
            'cryptocurrency': t('budget', 'Cryptocurrency'),
            'money_market': t('budget', 'Money Market'),
            'Other': t('budget', 'Other')
        };

        container.innerHTML = Object.entries(breakdown).map(([type, data]) => `
            <div class="payment-method-item">
                <div class="payment-method-header">
                    <span class="payment-method-name">${typeLabels[type] || dom.escapeHtml(type)}</span>
                    <span class="payment-method-count">${n('budget', '%n account', '%n accounts', data.count)}</span>
                </div>
                <div class="payment-method-total">${this.formatCurrency(data.total)}</div>
            </div>
        `).join('');
    }

    updateReconciliationStatusWidget(accounts) {
        const container = document.getElementById('reconciliation-status-list');
        if (!container || !Array.isArray(accounts)) return;

        if (accounts.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No accounts to reconcile')}</div>`;
            return;
        }

        // The summary doesn't say when an account was last reconciled; the
        // account list does. The longest ago comes first, never before that.
        const known = new Map((this.accounts || []).map(acc => [Number(acc.id), acc.lastReconciled || '']));
        const byAge = accounts
            .map(acc => ({ name: acc.name, lastReconciled: known.get(Number(acc.id)) || '' }))
            .sort((a, b) => a.lastReconciled.localeCompare(b.lastReconciled));

        container.innerHTML = byAge.slice(0, 5).map(account => `
            <div class="reconciliation-item">
                <div class="reconciliation-name">${dom.escapeHtml(account.name)}</div>
                <div class="reconciliation-status">
                    <span class="reconciliation-badge">${account.lastReconciled
                        ? formatters.formatDate(account.lastReconciled, this.settings)
                        : t('budget', 'Never reconciled')}</span>
                </div>
            </div>
        `).join('');
    }

    // ===========================
    // Phase 2/3 Widget Updates
    // ===========================

    updateMonthlyComparisonWidget() {
        const container = document.getElementById('monthly-comparison-content');
        if (!container) return;

        const data = this.widgetData.monthlyComparison;
        if (!data || !data.current) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No data available')}</div>`;
            return;
        }

        // The summary endpoint nests its figures under totals
        const current = data.current.totals || {};
        const previous = data.previous?.totals || {};
        const currentIncome = parseFloat(current.totalIncome || 0);
        const currentExpenses = parseFloat(current.totalExpenses || 0);
        const prevIncome = parseFloat(previous.totalIncome || 0);
        const prevExpenses = parseFloat(previous.totalExpenses || 0);

        const incomeChange = prevIncome > 0 ? ((currentIncome - prevIncome) / prevIncome * 100).toFixed(1) : 0;
        const expenseChange = prevExpenses > 0 ? ((currentExpenses - prevExpenses) / prevExpenses * 100).toFixed(1) : 0;

        const incomeArrow = incomeChange >= 0 ? '↑' : '↓';
        const expenseArrow = expenseChange >= 0 ? '↑' : '↓';

        container.innerHTML = `
            ${data.periodLabel ? `<div class="comparison-period">${dom.escapeHtml(data.periodLabel)}</div>` : ''}
            <div class="comparison-row">
                <span class="comparison-label">${t('budget', 'Income')}</span>
                <span class="comparison-value">${this.formatCurrency(currentIncome, data.current.currency)}</span>
                <span class="comparison-change ${incomeChange >= 0 ? 'positive' : 'negative'}">${incomeArrow} ${Math.abs(incomeChange)}%</span>
            </div>
            <div class="comparison-row">
                <span class="comparison-label">${t('budget', 'Expenses')}</span>
                <span class="comparison-value">${this.formatCurrency(currentExpenses, data.current.currency)}</span>
                <span class="comparison-change ${expenseChange <= 0 ? 'positive' : 'negative'}">${expenseArrow} ${Math.abs(expenseChange)}%</span>
            </div>
        `;
    }

    updateLargeTransactionsWidget() {
        const container = document.getElementById('large-transactions-list');
        if (!container) return;

        const transactions = this.widgetData.largeTransactions;
        if (!Array.isArray(transactions) || transactions.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No large transactions')}</div>`;
            return;
        }

        // Sort by absolute amount descending
        const sorted = [...transactions].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));

        container.innerHTML = sorted.slice(0, this._tileRowCount('largeTransactions')).map(tx => `
            <div class="widget-list-item">
                <div class="widget-item-info">
                    <div class="widget-item-name">${dom.escapeHtml(tx.vendor || tx.description || t('budget', 'Unknown'))}</div>
                    <div class="widget-item-meta">${formatters.formatDate(tx.date, this.settings)}</div>
                </div>
                <div class="widget-item-amount ${tx.type === 'credit' ? 'positive' : 'negative'}">${this.formatCurrency(tx.amount, tx.accountCurrency)}</div>
            </div>
        `).join('');
    }

    updateWeeklyTrendWidget() {
        const container = document.getElementById('weekly-trend-content');
        if (!container) return;

        const data = this.widgetData.weeklyTrend;
        if (!data || !Array.isArray(data) || data.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No spending data for this period')}</div>`;
            return;
        }

        const total = data.reduce((sum, d) => sum + Math.abs(parseFloat(d.total || 0)), 0);
        const days = Math.max(1, parseInt(data[0]?.days, 10) || 7);
        const avgDaily = total / days;
        const spanLabel = this._dateRangeLabel(
            this.dashboardConfig?.widgets?.tileSettings?.weeklyTrend?.dateRange,
            'weeklyTrend'
        );

        container.innerHTML = `
            <div class="widget-stat">
                <div class="widget-stat-value">${this.formatCurrency(total, data[0]?.currency)}</div>
                <div class="widget-stat-label">${dom.escapeHtml(spanLabel)}</div>
            </div>
            <div class="widget-stat">
                <div class="widget-stat-value">${this.formatCurrency(avgDaily, data[0]?.currency)}</div>
                <div class="widget-stat-label">${t('budget', 'Daily average')}</div>
            </div>
        `;
    }

    updateInvestmentsWidget() {
        const container = document.getElementById('investments-widget-content');
        if (!container) return;

        const data = this.widgetData.investments;
        if (!data || !data.portfolioCount) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No investments yet')}</div>`;
            return;
        }

        const gain = data.totalUnrealisedGain || 0;
        container.innerHTML = `
            <div class="widget-stat">
                <div class="widget-stat-value">${dom.escapeHtml(this.formatCurrency(data.totalValue || 0, data.baseCurrency))}</div>
                <div class="widget-stat-label">${gain > 0 ? '+' : ''}${dom.escapeHtml(this.formatCurrency(gain, data.baseCurrency))} ${t('budget', 'unrealised gain')}</div>
            </div>
            ${data.portfolios.map(portfolio => `
                <div class="widget-list-item">
                    <div class="widget-item-info"><div class="widget-item-name">${dom.escapeHtml(portfolio.name)}</div></div>
                    <div class="widget-item-amount">${dom.escapeHtml(this.formatCurrency(Number(portfolio.value), portfolio.currency))}</div>
                </div>`).join('')}
        `;
    }

    updatePensionProjectionWidget() {
        const container = document.getElementById('pension-projection-widget-content');
        if (!container) return;

        const data = this.widgetData.pensionProjection;
        if (!data || !data.pensionCount) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No pensions to project')}</div>`;
            return;
        }

        const ageHint = (data.currentAge === null || data.currentAge === undefined)
            ? `<div class="widget-subtext">${t('budget', 'Set your date of birth in your Nextcloud profile for an accurate horizon')}</div>`
            : '';

        container.innerHTML = `
            <div class="widget-stat">
                <div class="widget-stat-value">${this.formatCurrency(data.totalProjectedValue || 0)}</div>
                <div class="widget-stat-label">${t('budget', 'Projected at retirement')}</div>
            </div>
            <div class="widget-stat">
                <div class="widget-stat-value">${this.formatCurrency(data.totalProjectedAnnualIncome || 0)}</div>
                <div class="widget-stat-label">${t('budget', 'Projected income / yr')}</div>
            </div>
            ${ageHint}
        `;
    }

    updateUnmatchedTransfersWidget() {
        const container = document.getElementById('unmatched-transfers-list');
        if (!container) return;

        const transactions = this.widgetData.unmatchedTransfers;
        if (!transactions) return; // still looking
        if (!Array.isArray(transactions) || transactions.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No unmatched transfers')}</div>`;
            return;
        }

        container.innerHTML = transactions.slice(0, 5).map(tx => `
            <div class="widget-list-item">
                <div class="widget-item-info">
                    <div class="widget-item-name">${dom.escapeHtml(tx.vendor || tx.description || t('budget', 'Unknown'))}</div>
                    <div class="widget-item-meta">${formatters.formatDate(tx.date, this.settings)} · ${this.formatCurrency(tx.amount, tx.accountCurrency)}</div>
                </div>
            </div>
        `).join('');
    }

    updateCategoryTrendsWidget() {
        const container = document.getElementById('category-trends-content');
        if (!container) return;

        const data = this.widgetData.categoryTrends;
        if (!data || !Array.isArray(data) || data.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No category trends available')}</div>`;
            return;
        }

        // One account's figures are in its own currency
        const accountId = this._validAccountId(this.dashboardConfig?.widgets?.tileSettings?.categoryTrends?.accountId);
        const currency = accountId ? this.app.accounts?.find(a => Number(a.id) === Number(accountId))?.currency : undefined;

        container.innerHTML = data.slice(0, 5).map(cat => {
            const changePercent = cat.previousTotal > 0
                ? ((cat.currentTotal - cat.previousTotal) / cat.previousTotal * 100).toFixed(1)
                : 0;
            const arrow = changePercent >= 0 ? '↑' : '↓';

            return `
                <div class="widget-list-item">
                    <div class="widget-item-info">
                        <span class="category-color" style="background-color: ${cat.color || '#3b82f6'}; width: 10px; height: 10px; border-radius: 50%; display: inline-block; margin-right: 6px;"></span>
                        <div class="widget-item-name">${dom.escapeHtml(cat.name)}</div>
                    </div>
                    <div class="widget-item-amount">
                        ${this.formatCurrency(cat.currentTotal, currency)}
                        <span class="comparison-change ${changePercent <= 0 ? 'positive' : 'negative'}" style="font-size: 0.8em; margin-left: 4px;">${arrow} ${Math.abs(changePercent)}%</span>
                    </div>
                </div>
            `;
        }).join('');
    }

    updateBillsDueSoonWidget() {
        const container = document.getElementById('bills-due-soon-list');
        if (!container) return;

        const horizon = this._tileNumberSetting('billsDueSoon', 'forwardHorizon', formatters.FORWARD_HORIZONS, 30);
        const bills = this._tileBills('billsDueSoon', this.filterBillsByHorizon(this.widgetData.billsDueSoon, horizon));
        if (bills.length === 0) {
            this._emptyBillsState(container, t('budget', 'No bills due soon'));
            return;
        }

        const todayStr = formatters.getTodayDateString();

        container.innerHTML = bills.map(bill => {
            const dueDateStr = bill.nextDueDate || bill.next_due_date;
            const daysUntilDue = formatters.daysBetweenDates(todayStr, dueDateStr);

            let statusClass = '';
            let dueText = '';
            if (daysUntilDue < 0) {
                statusClass = 'overdue';
                dueText = n('budget', 'Overdue by %n day', 'Overdue by %n days', Math.abs(daysUntilDue));
            } else if (daysUntilDue === 0) {
                statusClass = 'due-soon';
                dueText = t('budget', 'Due today');
            } else {
                statusClass = daysUntilDue <= 7 ? 'due-soon' : '';
                dueText = n('budget', 'Due in %n day', 'Due in %n days', daysUntilDue);
            }

            return `
                <div class="bill-widget-item ${statusClass}">
                    <div class="bill-widget-info">
                        <div class="bill-widget-name">${dom.escapeHtml(bill.name)}</div>
                        <div class="bill-widget-due ${statusClass}">${dueText}</div>
                    </div>
                    <div class="bill-widget-amount">${this.formatCurrency(bill.amount, bill.currency)}</div>
                </div>
            `;
        }).join('');
    }

    /**
     * Bills falling due within a forward horizon.
     *
     * Bills already a little overdue are kept — dropping them would make an
     * unpaid bill disappear from the tile that exists to chase it — but not
     * indefinitely, or the list fills with history.
     *
     * @param {Array} bills - Bills as the API returns them
     * @param {number} horizonDays - How far ahead to look
     * @param {string} [todayStr] - YYYY-MM-DD, for testing
     * @param {object} [options]
     * @param {boolean} [options.keepAllOverdue=false] - Keep every overdue
     *   bill, however late, for a tile set to show them all
     * @returns {Array} Matching bills, soonest first
     */
    filterBillsByHorizon(bills, horizonDays, todayStr = null, { keepAllOverdue = false } = {}) {
        const today = todayStr || formatters.getTodayDateString();
        const dueOf = (b) => b.nextDueDate || b.next_due_date;
        return (Array.isArray(bills) ? bills : [])
            .filter((b) => {
                const due = dueOf(b);
                if (!due) return false;
                const days = formatters.daysBetweenDates(today, due);
                return (keepAllOverdue || days >= -7) && days <= horizonDays;
            })
            .sort((a, b) => (dueOf(a) || '').localeCompare(dueOf(b) || ''));
    }

    /**
     * Income Tracking: the monthly income rate in the base currency, how many
     * of this month's payments have come in, and the next ones due, each in
     * its account's currency. It was handed the summary endpoint and read it
     * as a list, so it always said there was no recurring income.
     */
    updateIncomeTrackingWidget() {
        const container = document.getElementById('income-tracking-content');
        if (!container) return;

        const { summary = null, incomes = [] } = this.widgetData.incomeTracking || {};
        if (!summary || incomes.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No recurring income set up')}</div>`;
            return;
        }

        // Payments due this month: those still to come plus those already in
        const received = summary.receivedThisMonth || 0;
        const due = received + (summary.expectedThisMonth || 0);
        const percent = due > 0 ? Math.round(received / due * 100) : 0;
        const upcoming = [...incomes]
            .sort((a, b) => (a.nextExpectedDate || '9999-12-31').localeCompare(b.nextExpectedDate || '9999-12-31'))
            .slice(0, 5);

        container.innerHTML = `
            <div class="widget-list-item">
                <div class="widget-item-info">
                    <div class="widget-item-name">${t('budget', 'Monthly income')}</div>
                    <div class="widget-item-meta">${t('budget', '{received} of {due} received this month', { received, due })}</div>
                </div>
                <div class="widget-item-amount positive">${this.formatCurrency(summary.monthlyTotal || 0, summary.baseCurrency || null)}</div>
            </div>
            <div class="budget-progress-bar" ${progressBarAttrs(percent, t('budget', 'Income received this month'))}><div class="budget-progress-fill good" style="width: ${percent}%"></div></div>
            ${upcoming.map(income => `
                <div class="widget-list-item">
                    <div class="widget-item-info">
                        <div class="widget-item-name">${dom.escapeHtml(income.name)}</div>
                        <div class="widget-item-meta">${income.nextExpectedDate ? dom.escapeHtml(formatters.formatDate(income.nextExpectedDate, this.settings)) : ''}</div>
                    </div>
                    <div class="widget-item-amount positive">${this.formatCurrency(income.nextAmount ?? income.amount, income.currency || null)}</div>
                </div>
            `).join('')}
        `;
    }

    updateRecentImportsWidget() {
        const container = document.getElementById('recent-imports-list');
        if (!container) return;

        const data = this.widgetData.recentImports;
        if (!Array.isArray(data) || data.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No recent imports')}</div>`;
            return;
        }

        container.innerHTML = data.slice(0, 5).map(imp => {
            const accountName = imp.account_name || t('budget', 'Unknown');
            const count = parseInt(imp.count) || 0;
            const importedAt = imp.imported_at ? formatters.formatDate(imp.imported_at.split(' ')[0], this.settings) : '';

            return `
                <div class="widget-list-item">
                    <div class="widget-item-info">
                        <div class="widget-item-name">${dom.escapeHtml(accountName)}</div>
                        <div class="widget-item-meta">${n('budget', '%n transaction', '%n transactions', count)}${importedAt ? ` · ${importedAt}` : ''}</div>
                    </div>
                </div>
            `;
        }).join('');
    }

    updateRuleEffectivenessWidget() {
        const container = document.getElementById('rule-effectiveness-content');
        if (!container) return;

        const rules = this.widgetData.ruleEffectiveness;
        if (!Array.isArray(rules) || rules.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No import rules configured')}</div>`;
            return;
        }

        const activeRules = rules.filter(r => r.isActive !== false);
        container.innerHTML = `
            <div class="widget-stat">
                <div class="widget-stat-value">${activeRules.length}</div>
                <div class="widget-stat-label">${t('budget', 'Active rules')}</div>
            </div>
            <div class="widget-stat">
                <div class="widget-stat-value">${rules.length}</div>
                <div class="widget-stat-label">${t('budget', 'Total rules')}</div>
            </div>
        `;
    }

    updateSpendingVelocityWidget() {
        const container = document.getElementById('spending-velocity-content');
        if (!container) return;

        const data = this.widgetData.spendingVelocity;
        if (!data) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No spending data available')}</div>`;
            return;
        }

        const dailyRate = parseFloat(data.dailyRate || 0);
        const projectedMonthly = dailyRate * 30;

        container.innerHTML = `
            <div class="widget-stat">
                <div class="widget-stat-value">${this.formatCurrency(dailyRate)}</div>
                <div class="widget-stat-label">${t('budget', 'Per day')}</div>
            </div>
            <div class="widget-stat">
                <div class="widget-stat-value">${this.formatCurrency(projectedMonthly)}</div>
                <div class="widget-stat-label">${t('budget', 'Projected monthly')}</div>
            </div>
        `;
    }

    /**
     * The Uncategorized hero tile. It is a hero, so the lazy loader calls
     * update…Hero; this only existed as update…Widget, aimed at a container
     * the page never had, so the tile sat at "--" forever (#493).
     */
    updateUncategorizedCountHero() {
        const el = document.getElementById('hero-uncategorized-value');
        if (!el) return;

        const count = Number(this.widgetData.uncategorizedCount) || 0;
        el.textContent = count.toLocaleString(formatters.userLocale());
    }

    // ===========================
    // Chart Updates
    // ===========================

    /** A category id plus all its descendant ids (drill-down from an aggregated top-level slice) */
    categoryWithDescendants(catId) {
        const cats = this.app.categories || [];
        const ids = [parseInt(catId)];
        const collect = (parentId) => {
            for (const c of cats) {
                if (c.parentId === parentId) {
                    ids.push(c.id);
                    collect(c.id);
                }
            }
        };
        collect(parseInt(catId));
        return ids;
    }

    updateSpendingChart(spending, instanceId = 'spendingChart', range = null, currency = null) {
        let canvas;
        if (this.isDuplicateInstance(instanceId)) {
            const card = this.getWidgetCard(instanceId);
            canvas = card ? card.querySelector('canvas') : null;
        } else {
            canvas = document.getElementById('spending-chart');
        }
        if (!canvas) return;

        // Destroy existing chart
        if (this.charts[instanceId]) {
            this.charts[instanceId].destroy();
        }

        // Handle both object and array formats
        let spendingData;
        if (Array.isArray(spending)) {
            if (spending.length === 0) return;
            spendingData = spending;
        } else if (typeof spending === 'object') {
            const entries = Object.entries(spending);
            if (entries.length === 0) return;
            spendingData = entries.map(([categoryId, amount]) => ({ categoryId: parseInt(categoryId), amount }));
        } else {
            return;
        }

        // Leave out the categories unticked in the tile's settings, before the
        // top-level rollup so a hidden subcategory doesn't come back inside
        // its parent's slice (#413)
        const spendingSettings = this.dashboardConfig.widgets?.tileSettings?.[instanceId] || {};
        const hiddenBranch = hiddenCategoryBranch(spendingSettings.hiddenCategories, this.app.categories || []);
        const shownData = withoutHiddenCategories(spendingData, spendingSettings.hiddenCategories, this.app.categories || []);
        const hiddenCount = spendingData.length - shownData.length;
        spendingData = shownData;

        // Aggregate to top-level categories if setting is enabled
        if (spendingSettings.topLevelOnly) {
            spendingData = this.aggregateToTopLevel(spendingData);
        }

        const ctx = canvas.getContext('2d');

        // Sort by absolute amount and take top 10
        const sortedData = spendingData
            .sort((a, b) => Math.abs(b.total || b.amount || 0) - Math.abs(a.total || a.amount || 0))
            .slice(0, 10);

        const labels = sortedData.map(item => item.name || t('budget', 'Unknown'));
        const data = sortedData.map(item => Math.abs(item.total || item.amount || 0));
        const colors = sortedData.map(item => item.color || '#999');

        // Slice click → transactions view filtered to that category, scoped
        // to the charted period and the tile's account (#317)
        const tileAccountId = this._validAccountId(spendingSettings.accountId);
        const handleSliceClick = (event, elements) => {
            if (!elements || elements.length === 0) return;
            const item = sortedData[elements[0].index];
            if (!item) return;
            let catId = item.id ?? item.categoryId ?? null;
            if (catId && spendingSettings.topLevelOnly) {
                catId = this.categoryWithDescendants(catId).filter(id => !hiddenBranch.has(id));
            }
            this.app.openTransactionsForCategory(catId, {
                dateFrom: range?.dateFrom || '',
                dateTo: range?.dateTo || '',
                accountId: tileAccountId || '',
                report: { excludeShared: !!spendingSettings.excludeShared },
            });
        };

        const spendingChartType = spendingSettings.chartType || 'doughnut';
        const isSpendingBar = spendingChartType === 'bar';
        this.charts[instanceId] = new Chart(ctx, {
            type: isSpendingBar ? 'bar' : 'doughnut',
            data: {
                labels,
                datasets: [{
                    data,
                    backgroundColor: colors,
                    ...(isSpendingBar ? { borderRadius: 4 } : {})
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                ...(isSpendingBar ? { indexAxis: 'y' } : {}),
                onClick: handleSliceClick,
                onHover: (event, elements) => {
                    const target = event.native?.target;
                    if (target) target.style.cursor = elements.length ? 'pointer' : 'default';
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: (context) => `${context.label}: ${this.formatCurrency(context.raw, currency)}`,
                            footer: () => t('budget', 'Click to view transactions')
                        }
                    }
                },
                layout: { padding: 10 }
            }
        });

        // Populate custom legend
        let legendContainer;
        if (this.isDuplicateInstance(instanceId)) {
            const card = this.getWidgetCard(instanceId);
            legendContainer = card ? card.querySelector('.spending-legend') : null;
        } else {
            legendContainer = document.getElementById('spending-chart-legend');
        }
        if (legendContainer) {
            // Total across ALL categories, not just the top 10 shown in the chart,
            // so the header total and per-category percentages reflect real
            // spending. spendingData still holds the full set here (slice copies),
            // less any hidden categories, so the percentages add up to 100.
            const totalSpending = spendingData.reduce(
                (sum, item) => sum + Math.abs(item.total || item.amount || 0), 0
            );
            const hiddenNote = hiddenCount > 0
                ? `<div class="spending-hidden-note">${n('budget', '%n category hidden', '%n categories hidden', hiddenCount)}</div>`
                : '';
            legendContainer.innerHTML = `
                <div class="spending-breakdown">
                    <div class="spending-breakdown-header">
                        <strong>${t('budget', 'Total Spending')}</strong>
                        <strong>${this.formatCurrency(totalSpending, currency)}</strong>
                    </div>
                    ${hiddenNote}
                    ${sortedData.map((item, index) => {
                        const amount = data[index];
                        const percentage = totalSpending > 0 ? ((amount / totalSpending) * 100).toFixed(1) : 0;
                        return `
                            <div class="spending-breakdown-item">
                                <div class="spending-breakdown-label">
                                    <span class="spending-dot" style="background: ${colors[index]}"></span>
                                    <span class="spending-category-name">${dom.escapeHtml(labels[index])}</span>
                                </div>
                                <div class="spending-breakdown-values">
                                    <span class="spending-percentage">${percentage}%</span>
                                    <span class="spending-amount">${this.formatCurrency(amount, currency)}</span>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
        }
    }

    updateTrendChart(trends, instanceId = 'trendChart', currency = null) {
        let canvas;
        if (this.isDuplicateInstance(instanceId)) {
            const card = this.getWidgetCard(instanceId);
            canvas = card ? card.querySelector('canvas') : null;
        } else {
            canvas = document.getElementById('trend-chart');
        }
        if (!canvas) return;

        if (this.charts[instanceId]) {
            this.charts[instanceId].destroy();
        }

        const card = this.isDuplicateInstance(instanceId)
            ? this.getWidgetCard(instanceId)
            : document.getElementById('trend-chart-card');
        formatters.showMonthGroupingNote(card?.querySelector('.month-grouping-note'), trends?.monthStartDay || 1);

        if (!trends || !trends.labels || trends.labels.length === 0) return;

        const ctx = canvas.getContext('2d');
        const trendSettings = this.dashboardConfig.widgets?.tileSettings?.[instanceId] || {};
        const trendChartType = trendSettings.chartType || 'line';
        const isBar = trendChartType === 'bar';
        const trendShowLegend = trendSettings.showLegend !== false;

        // The month in progress is only part of a month, so its drop is not a
        // real fall: draw the line into it dashed and say "so far" on hover.
        // The server sends each month as Y-m (`months`), formatted here in the
        // user's language; `labels` is its English "M Y", kept for older servers.
        const months = Array.isArray(trends.months) && trends.months.length === trends.labels.length ? trends.months : null;
        const labels = months ? months.map(m => formatters.formatYearMonth(m)) : trends.labels;
        // With budget months (#457) the month in progress is the budget month
        const monthStartDay = trends.monthStartDay || 1;
        const thisMonth = formatters.currentBudgetMonth(monthStartDay);
        const lastIndex = trends.labels.length - 1;
        const partialIndex = months && months[lastIndex] === thisMonth ? lastIndex : -1;
        const partialSegment = {
            borderDash: (segCtx) => (partialIndex > 0 && segCtx.p1DataIndex === partialIndex ? [6, 4] : undefined),
        };

        this.charts[instanceId] = new Chart(ctx, {
            type: isBar ? 'bar' : 'line',
            data: {
                labels,
                datasets: [
                    {
                        label: t('budget', 'Income'),
                        data: trends.income || [],
                        borderColor: semanticColour('positive', '#46ba61'),
                        backgroundColor: isBar ? semanticColour('positive', 'rgba(70, 186, 97, 0.6)', 0.6) : semanticColour('positive', 'rgba(70, 186, 97, 0.1)', 0.1),
                        fill: !isBar,
                        tension: isBar ? 0 : 0.3,
                        segment: partialSegment,
                    },
                    {
                        label: t('budget', 'Expenses'),
                        data: trends.expenses || [],
                        borderColor: semanticColour('negative', '#e9322d'),
                        backgroundColor: isBar ? semanticColour('negative', 'rgba(233, 50, 45, 0.6)', 0.6) : semanticColour('negative', 'rgba(233, 50, 45, 0.1)', 0.1),
                        fill: !isBar,
                        tension: isBar ? 0 : 0.3,
                        segment: partialSegment,
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    legend: { display: trendShowLegend, position: 'top' },
                    tooltip: {
                        callbacks: {
                            title: (items) => {
                                const label = items[0]?.label || '';
                                return items[0]?.dataIndex === partialIndex
                                    ? t('budget', '{month} (so far)', { month: label })
                                    : label;
                            },
                            label: (context) => `${context.dataset.label}: ${this.formatCurrency(context.raw, currency)}`
                        }
                    }
                },
                scales: {
                    y: { ticks: { callback: (value) => formatters.formatCurrencyCompact(value, currency, this.settings) } }
                }
            }
        });
    }

    updateNetWorthHistoryChart(data, accountId = null, instanceId = 'netWorthHistory') {
        let canvas, emptyState, statusEl;
        if (this.isDuplicateInstance(instanceId)) {
            const card = this.getWidgetCard(instanceId);
            canvas = card ? card.querySelector('canvas') : null;
            emptyState = card ? card.querySelector('.chart-empty-state') : null;
            statusEl = card ? card.querySelector('.net-worth-status') : null;
        } else {
            canvas = document.getElementById('net-worth-chart');
            emptyState = document.getElementById('net-worth-chart-empty');
            statusEl = document.getElementById('net-worth-snapshot-status');
        }
        if (!canvas) return;

        if (this.charts[instanceId]) {
            this.charts[instanceId].destroy();
        }

        // Toggle the chart container (not just the canvas) so the empty-state
        // can fill the card body and stay vertically centered; show it as a
        // flex box so its own centering rules apply (#294).
        const container = canvas.closest('.chart-container');
        if (!data || data.length === 0) {
            if (container) container.style.display = 'none';
            if (emptyState) emptyState.style.display = 'flex';
            if (statusEl) statusEl.style.display = 'none';
            return;
        }

        if (container) container.style.display = '';
        canvas.style.display = 'block';
        if (emptyState) emptyState.style.display = 'none';

        const currency = this.getPrimaryCurrency();
        const labels = data.map(s => s.date);

        let datasets;
        if (accountId) {
            if (statusEl) statusEl.style.display = 'none';
            datasets = [{
                label: t('budget', 'Balance'),
                data: data.map(s => s.balance),
                borderColor: '#0082c9',
                backgroundColor: 'rgba(0, 130, 201, 0.1)',
                fill: true, tension: 0.3, borderWidth: 2
            }];
        } else {
            this.updateNetWorthStatus(data, statusEl);
            datasets = [
                {
                    label: t('budget', 'Net Worth'),
                    data: data.map(s => s.netWorth),
                    borderColor: semanticColour('positive', '#46ba61'),
                    backgroundColor: semanticColour('positive', 'rgba(70, 186, 97, 0.1)', 0.1),
                    fill: true, tension: 0.3, borderWidth: 2
                },
                {
                    label: t('budget', 'Assets'),
                    data: data.map(s => s.totalAssets),
                    borderColor: '#0082c9',
                    borderDash: [5, 5],
                    fill: false, tension: 0.3, borderWidth: 1.5
                },
                {
                    label: t('budget', 'Liabilities'),
                    data: data.map(s => s.totalLiabilities),
                    borderColor: semanticColour('negative', '#e9322d'),
                    borderDash: [5, 5],
                    fill: false, tension: 0.3, borderWidth: 1.5
                }
            ];
        }

        this.charts[instanceId] = new Chart(canvas, {
            type: 'line',
            data: { labels, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                    mode: 'index',
                    intersect: false
                },
                plugins: {
                    legend: {
                        display: true,
                        position: 'bottom',
                        labels: {
                            usePointStyle: true,
                            padding: 15
                        }
                    },
                    tooltip: {
                        callbacks: {
                            label: (context) => {
                                return `${context.dataset.label}: ${this.formatCurrency(context.raw, currency)}`;
                            }
                        }
                    }
                },
                scales: {
                    y: {
                        ticks: {
                            callback: (value) => formatters.formatCurrencyCompact(value, currency, this.settings)
                        }
                    },
                    x: {
                        ticks: {
                            maxTicksLimit: 8
                        }
                    }
                }
            }
        });
    }

    updateAssetValueHistoryChart(data, instanceId = 'assetValueHistory') {
        let canvas, emptyState;
        if (this.isDuplicateInstance(instanceId)) {
            const card = this.getWidgetCard(instanceId);
            canvas = card ? card.querySelector('canvas') : null;
            emptyState = card ? card.querySelector('.chart-empty-state') : null;
        } else {
            canvas = document.getElementById('asset-value-history-chart');
            emptyState = document.getElementById('asset-value-chart-empty');
        }
        if (!canvas) return;

        if (this.charts[instanceId]) {
            this.charts[instanceId].destroy();
        }

        const history = data?.history || [];

        // Toggle the chart container (not just the canvas) so the empty-state
        // can fill the card body and stay vertically centered; show it as a
        // flex box so its own centering rules apply (#294).
        const container = canvas.closest('.chart-container');
        if (history.length === 0) {
            if (container) container.style.display = 'none';
            if (emptyState) emptyState.style.display = 'flex';
            return;
        }

        if (container) container.style.display = '';
        canvas.style.display = 'block';
        if (emptyState) emptyState.style.display = 'none';

        const currency = data.baseCurrency || this.getPrimaryCurrency();
        const labels = history.map(p => p.date);
        const values = history.map(p => p.totalValue);

        this.charts[instanceId] = new Chart(canvas, {
            type: 'line',
            data: {
                labels,
                datasets: [{
                    label: t('budget', 'Asset Value'),
                    data: values,
                    borderColor: '#ff9800',
                    backgroundColor: 'rgba(255, 152, 0, 0.1)',
                    fill: true,
                    tension: 0.3,
                    borderWidth: 2
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                    mode: 'index',
                    intersect: false
                },
                plugins: {
                    legend: {
                        display: false
                    },
                    tooltip: {
                        callbacks: {
                            label: (context) => {
                                return `${t('budget', 'Portfolio')}: ${this.formatCurrency(context.raw, currency)}`;
                            }
                        }
                    }
                },
                scales: {
                    y: {
                        ticks: {
                            callback: (value) => formatters.formatCurrencyCompact(value, currency, this.settings)
                        }
                    },
                    x: {
                        ticks: {
                            maxTicksLimit: 8
                        }
                    }
                }
            }
        });
    }

    async refreshAssetValueChart(days, instanceId = 'assetValueHistory') {
        try {
            const data = await apiFetch(`/apps/budget/api/assets/value-history?days=${days}`, {
                errorMessage: 'Failed to fetch asset value history'
            });
            this.updateAssetValueHistoryChart(data, instanceId);
        } catch (error) {
            console.error('Failed to refresh asset value chart:', error);
        }
    }

    /**
     * Projected balance over the coming months.
     *
     * The line starts at today's balance so the first projection is read as a
     * change rather than a standalone figure.
     *
     * @param {string} instanceId - Tile instance
     */
    updateCashFlowForecastWidget(instanceId = 'cashFlowForecast') {
        let canvas, emptyState;
        if (this.isDuplicateInstance(instanceId)) {
            const card = this.getWidgetCard(instanceId);
            canvas = card ? card.querySelector('canvas') : null;
            emptyState = card ? card.querySelector('.chart-empty-state') : null;
        } else {
            canvas = document.getElementById('cash-flow-forecast-chart');
            emptyState = document.getElementById('cash-flow-forecast-empty');
        }
        if (!canvas) return;

        if (this.charts[instanceId]) {
            this.charts[instanceId].destroy();
        }

        const forecast = this.widgetData?.[instanceId] || this.widgetData?.cashFlowForecast;
        const projections = forecast?.monthlyProjections;
        const container = canvas.closest('.chart-container');

        if (!Array.isArray(projections) || projections.length === 0) {
            if (container) container.style.display = 'none';
            if (emptyState) emptyState.style.display = 'flex';
            return;
        }

        if (container) container.style.display = '';
        canvas.style.display = 'block';
        if (emptyState) emptyState.style.display = 'none';

        const currency = this.getPrimaryCurrency();
        const labels = [t('budget', 'Now'), ...projections.map(formatters.projectionMonthLabel)];
        const balances = [forecast.currentBalance ?? 0, ...projections.map((p) => p.balance)];

        this.charts[instanceId] = new Chart(canvas.getContext('2d'), {
            type: 'line',
            data: {
                labels,
                datasets: [{
                    label: t('budget', 'Projected balance'),
                    data: balances,
                    borderColor: '#0082c9',
                    backgroundColor: 'rgba(0, 130, 201, 0.1)',
                    fill: true, tension: 0.3, borderWidth: 2,
                }],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => `${t('budget', 'Balance')}: ${this.formatCurrency(ctx.raw, currency)}`,
                            afterBody: (items) => {
                                // The anchor point is today, which has no projection behind it.
                                const p = projections[(items?.[0]?.dataIndex ?? 0) - 1];
                                if (!p) return '';
                                return [
                                    `${t('budget', 'Income')}: ${this.formatCurrency(p.income, currency)}`,
                                    `${t('budget', 'Expenses')}: ${this.formatCurrency(p.expenses, currency)}`,
                                ];
                            },
                        },
                    },
                },
                scales: {
                    y: { ticks: { callback: (v) => formatters.formatCurrencyCompact(v, currency, this.settings) } },
                },
            },
        });
    }

    /**
     * Income against expenses, one pair of bars per year.
     *
     * Mirrors the Reports page's year-over-year chart, from the same payload,
     * so the two surfaces cannot disagree. The service returns newest first;
     * the chart reads left to right, so the years are reversed for display.
     *
     * @param {string} instanceId - Tile instance
     */
    updateYoyComparisonWidget(instanceId = 'yoyComparison') {
        let canvas, emptyState;
        if (this.isDuplicateInstance(instanceId)) {
            const card = this.getWidgetCard(instanceId);
            canvas = card ? card.querySelector('canvas') : null;
            emptyState = card ? card.querySelector('.chart-empty-state') : null;
        } else {
            canvas = document.getElementById('yoy-comparison-chart');
            emptyState = document.getElementById('yoy-comparison-empty');
        }
        if (!canvas) return;

        if (this.charts[instanceId]) {
            this.charts[instanceId].destroy();
        }

        const payload = this.widgetData?.[instanceId] || this.widgetData?.yoyComparison;
        const years = Array.isArray(payload?.years) ? [...payload.years].reverse() : [];
        const container = canvas.closest('.chart-container');

        if (years.length === 0) {
            if (container) container.style.display = 'none';
            if (emptyState) emptyState.style.display = 'flex';
            return;
        }

        if (container) container.style.display = '';
        canvas.style.display = 'block';
        if (emptyState) emptyState.style.display = 'none';

        const currency = payload.currency || this.getPrimaryCurrency();
        const yoySettings = this.dashboardConfig?.widgets?.tileSettings?.[instanceId] || {};
        const yoyShowLegend = yoySettings.showLegend !== false;

        this.charts[instanceId] = new Chart(canvas.getContext('2d'), {
            type: 'bar',
            data: {
                labels: years.map((y) => String(y.year)),
                datasets: [
                    {
                        label: t('budget', 'Income'),
                        data: years.map((y) => y.income),
                        backgroundColor: semanticColour('positive', 'rgba(46, 125, 50, 0.7)', 0.7),
                        borderColor: semanticColour('positive', 'rgba(46, 125, 50, 1)', 1),
                        borderWidth: 1,
                    },
                    {
                        label: t('budget', 'Expenses'),
                        data: years.map((y) => y.expenses),
                        backgroundColor: semanticColour('negative', 'rgba(198, 40, 40, 0.7)', 0.7),
                        borderColor: semanticColour('negative', 'rgba(198, 40, 40, 1)', 1),
                        borderWidth: 1,
                    },
                ],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: yoyShowLegend },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => `${ctx.dataset.label}: ${this.formatCurrency(ctx.raw, currency)}`,
                        },
                    },
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        ticks: { callback: (v) => formatters.formatCurrencyCompact(v, currency, this.settings) },
                    },
                },
            },
        });
    }

    updateNetWorthStatus(snapshots, statusEl) {
        if (!statusEl) return;

        // Find the most recent automatic snapshot
        const autoSnapshots = snapshots.filter(s => s.source === 'auto');
        const lastAutoSnapshot = autoSnapshots.length > 0 ? autoSnapshots[autoSnapshots.length - 1] : null;

        // Build status message
        let statusHTML = '<div class="net-worth-status-content">';
        statusHTML += '<span class="status-icon">📊</span>';

        if (lastAutoSnapshot) {
            const lastDate = new Date(lastAutoSnapshot.date);
            const now = new Date();
            const hoursAgo = Math.floor((now - lastDate) / (1000 * 60 * 60));
            const daysAgo = Math.floor(hoursAgo / 24);

            let timeAgoText;
            if (daysAgo === 0) {
                if (hoursAgo === 0) {
                    timeAgoText = t('budget', 'just now');
                } else {
                    timeAgoText = n('budget', '%n hour ago', '%n hours ago', hoursAgo);
                }
            } else if (daysAgo === 1) {
                timeAgoText = t('budget', 'yesterday');
            } else {
                timeAgoText = n('budget', '%n day ago', '%n days ago', daysAgo);
            }

            statusHTML += `<span class="status-text">${t('budget', 'Snapshots recorded automatically daily')} • ${t('budget', 'Last: {time}', { time: timeAgoText })}</span>`;
        } else {
            statusHTML += `<span class="status-text">${t('budget', 'Snapshots recorded automatically daily')}</span>`;
        }

        statusHTML += `<button id="record-net-worth-btn-inline" class="btn-link-small">${t('budget', 'Record now')}</button>`;
        statusHTML += '</div>';

        statusEl.innerHTML = statusHTML;
        statusEl.style.display = 'block';

        // Wire up inline record button
        const inlineBtn = document.getElementById('record-net-worth-btn-inline');
        if (inlineBtn && !inlineBtn.hasAttribute('data-initialized')) {
            inlineBtn.setAttribute('data-initialized', 'true');
            inlineBtn.addEventListener('click', async () => {
                await this.recordNetWorthSnapshot();
            });
        }
    }

    // ===========================
    // Dashboard Controls
    // ===========================

    setupDashboardControls() {
        // Trend account selector
        const trendAccountSelect = document.getElementById('trend-account-select');
        if (trendAccountSelect && !trendAccountSelect.hasAttribute('data-initialized')) {
            trendAccountSelect.setAttribute('data-initialized', 'true');
            trendAccountSelect.addEventListener('change', async () => {
                const periodSelect = document.getElementById('trend-period-select');
                const months = periodSelect ? parseInt(periodSelect.value) : 6;
                const accountId = trendAccountSelect.value || null;
                await this.refreshTrendChart(months, accountId);
                await this.saveWidgetAccountSelection('trend-account-select', trendAccountSelect.value);
            });
        }

        // Trend period selector
        const trendPeriodSelect = document.getElementById('trend-period-select');
        if (trendPeriodSelect && !trendPeriodSelect.hasAttribute('data-initialized')) {
            trendPeriodSelect.setAttribute('data-initialized', 'true');
            trendPeriodSelect.addEventListener('change', async (e) => {
                const months = parseInt(e.target.value);
                const accountSelect = document.getElementById('trend-account-select');
                const accountId = accountSelect ? (accountSelect.value || null) : null;
                await this.refreshTrendChart(months, accountId);
            });
        }

        // Spending account selector
        const spendingAccountSelect = document.getElementById('spending-account-select');
        if (spendingAccountSelect && !spendingAccountSelect.hasAttribute('data-initialized')) {
            spendingAccountSelect.setAttribute('data-initialized', 'true');
            spendingAccountSelect.addEventListener('change', async () => {
                const accountId = spendingAccountSelect.value || null;
                await this.refreshSpendingChart('spendingChart', accountId);
                await this.saveWidgetAccountSelection('spending-account-select', spendingAccountSelect.value);
            });
        }

        // Net Worth account selector
        const netWorthAccountSelect = document.getElementById('net-worth-account-select');
        if (netWorthAccountSelect && !netWorthAccountSelect.hasAttribute('data-initialized')) {
            netWorthAccountSelect.setAttribute('data-initialized', 'true');
            netWorthAccountSelect.addEventListener('change', async () => {
                const activeBtn = document.querySelector('#net-worth-period-selector .period-btn.active');
                const days = activeBtn ? parseInt(activeBtn.dataset.days) : 30;
                const accountId = netWorthAccountSelect.value || null;
                await this.refreshNetWorthChart(days, accountId);
                await this.saveWidgetAccountSelection('net-worth-account-select', netWorthAccountSelect.value);
            });
        }

        // Net Worth period selector
        const netWorthPeriodSelector = document.getElementById('net-worth-period-selector');
        if (netWorthPeriodSelector && !netWorthPeriodSelector.hasAttribute('data-initialized')) {
            netWorthPeriodSelector.setAttribute('data-initialized', 'true');
            netWorthPeriodSelector.addEventListener('click', async (e) => {
                if (e.target.classList.contains('period-btn')) {
                    // Update active button
                    netWorthPeriodSelector.querySelectorAll('.period-btn').forEach(btn => btn.classList.remove('active'));
                    e.target.classList.add('active');
                    // Refresh chart with new period, respecting account filter
                    const days = parseInt(e.target.dataset.days);
                    const accountSelect = document.getElementById('net-worth-account-select');
                    const accountId = accountSelect ? (accountSelect.value || null) : null;
                    await this.refreshNetWorthChart(days, accountId);
                }
            });
        }

        // Asset Value period selector
        const assetValuePeriodSelector = document.getElementById('asset-value-period-selector');
        if (assetValuePeriodSelector && !assetValuePeriodSelector.hasAttribute('data-initialized')) {
            assetValuePeriodSelector.setAttribute('data-initialized', 'true');
            assetValuePeriodSelector.addEventListener('click', async (e) => {
                if (e.target.classList.contains('period-btn')) {
                    assetValuePeriodSelector.querySelectorAll('.period-btn').forEach(btn => btn.classList.remove('active'));
                    e.target.classList.add('active');
                    const days = parseInt(e.target.dataset.days);
                    await this.refreshAssetValueChart(days);
                }
            });
        }

        // Record Net Worth Snapshot button
        const recordNetWorthBtn = document.getElementById('record-net-worth-btn');
        if (recordNetWorthBtn && !recordNetWorthBtn.hasAttribute('data-initialized')) {
            recordNetWorthBtn.setAttribute('data-initialized', 'true');
            recordNetWorthBtn.addEventListener('click', async () => {
                await this.recordNetWorthSnapshot();
            });
        }

        // Recent Transactions account selector
        const recentTxAccountSelect = document.getElementById('recent-transactions-account-select');
        if (recentTxAccountSelect && !recentTxAccountSelect.hasAttribute('data-initialized')) {
            recentTxAccountSelect.setAttribute('data-initialized', 'true');
            recentTxAccountSelect.addEventListener('change', async () => {
                const accountId = recentTxAccountSelect.value || null;
                await this.refreshRecentTransactions(accountId);
                await this.saveWidgetAccountSelection('recent-transactions-account-select', recentTxAccountSelect.value);
            });
        }

        // Per-account hero tile selectors
        ['hero-account-income-select', 'hero-account-expenses-select'].forEach(selectId => {
            const select = document.getElementById(selectId);
            if (select && !select.hasAttribute('data-initialized')) {
                select.setAttribute('data-initialized', 'true');
                select.addEventListener('change', () => {
                    if (selectId.includes('income')) {
                        this.updateAccountIncomeHero();
                    } else {
                        this.updateAccountExpensesHero();
                    }
                    this.saveHeroAccountSelection(selectId, select.value);
                });
            }
        });
    }

    async refreshTrendChart(months, accountId = null, instanceId = 'trendChart') {
        try {
            const chartStartDay = formatters.reportMonthStartDay(this.settings);
            let startDate;
            if (chartStartDay > 1) {
                // Whole budget months (#457), as the dashboard loads them
                const chartMonth = formatters.currentBudgetMonth(chartStartDay);
                startDate = formatters.budgetMonthRange(formatters.shiftMonth(chartMonth, -months), chartStartDay).start;
            } else {
                const start = new Date();
                start.setMonth(start.getMonth() - months);
                startDate = formatters.formatDateForAPI(start);
            }

            let url = `/apps/budget/api/reports/summary?startDate=${startDate}`;
            if (accountId) {
                url += `&accountId=${accountId}`;
            }
            if (this.dashboardConfig.widgets?.tileSettings?.[instanceId]?.excludeShared) {
                url += '&excludeShared=1';
            }

            const data = await apiFetch(url);

            if (data.trends) {
                this.updateTrendChart(data.trends, instanceId, data.currency);
            }
        } catch (error) {
            console.error('Failed to refresh trend chart:', error);
        }
    }

    /**
     * @param {string} instanceId - Tile instance; its saved date range decides the window
     * @param {number|null} accountId - Restrict to one account
     */
    async refreshSpendingChart(instanceId = 'spendingChart', accountId = null) {
        try {
            const { startDate: startStr, endDate: endStr } = this._tileRangeParams(instanceId);

            let url = `/apps/budget/api/reports/spending?startDate=${startStr}&endDate=${endStr}`;
            if (accountId) {
                url += `&accountId=${accountId}`;
            }
            if (this.dashboardConfig.widgets?.tileSettings?.[instanceId]?.excludeShared) {
                url += '&excludeShared=1';
            }

            const data = await apiFetch(url);

            if (data.data) {
                this.updateSpendingChart(this._categorySpendingRows(data.data), instanceId, { dateFrom: startStr, dateTo: endStr }, data.currency);
            }
        } catch (error) {
            console.error('Failed to refresh spending chart:', error);
        }
    }

    async refreshNetWorthChart(days, accountId = null, instanceId = 'netWorthHistory') {
        try {
            if (accountId) {
                let history;
                try {
                    history = await apiFetch(`/apps/budget/api/accounts/${accountId}/balance-history?days=${days}`, {
                        errorMessage: 'Failed to fetch balance history'
                    });
                } catch (error) {
                    if (error instanceof ApiError && error.status === 404) {
                        // Saved account no longer exists — fall back to all accounts
                        return this.refreshNetWorthChart(days, null, instanceId);
                    }
                    throw error;
                }
                this.updateNetWorthHistoryChart(history, accountId, instanceId);
            } else {
                const snapshots = await apiFetch(`/apps/budget/api/net-worth/snapshots?days=${days}`, {
                    errorMessage: 'Failed to fetch net worth snapshots'
                });
                this.updateNetWorthHistoryChart(snapshots, null, instanceId);
            }
        } catch (error) {
            console.error('Failed to refresh net worth chart:', error);
        }
    }

    /** Fetch limit for a Recent Transactions instance: the tile's saved rows-to-show setting */
    _recentTxLimit(instanceId = 'recentTransactions') {
        const rowCount = parseInt(this.dashboardConfig?.widgets?.tileSettings?.[instanceId]?.rowCount, 10);
        return rowCount > 0 ? rowCount : 5;
    }

    async refreshRecentTransactions(accountId = null, instanceId = 'recentTransactions') {
        try {
            let url = `/apps/budget/api/transactions?limit=${this._recentTxLimit(instanceId)}`;
            if (accountId) {
                url += `&accountId=${accountId}`;
            }
            if (this.dashboardConfig.widgets?.tileSettings?.[instanceId]?.excludeShared) {
                url += '&excludeShared=1';
            }
            const data = await apiFetch(url, { errorMessage: 'Failed to fetch recent transactions' });
            this.updateRecentTransactions(data.transactions || data, instanceId);
        } catch (error) {
            console.error('Failed to refresh recent transactions:', error);
        }
    }

    /** Refresh any duplicable widget instance using its per-instance settings */
    async refreshWidgetInstance(instanceId) {
        const baseType = this.getWidgetType(instanceId);
        const settings = this.dashboardConfig.widgets?.tileSettings?.[instanceId] || {};
        const dateRange = settings.dateRange || this._defaultDateRange(baseType);

        // The balance-history tiles take a day count and the trend chart a month
        // count; the spending chart resolves its own window from the setting.
        const dateRangeMap = { '30d': 30, '90d': 90, '6m': 180, '1y': 365 };
        const days = dateRangeMap[dateRange] || 180;
        const monthsMap = { '30d': 1, '90d': 3, '6m': 6, '1y': 12 };
        const months = monthsMap[dateRange] || 6;

        switch (baseType) {
            case 'trendChart':
                return this.refreshTrendChart(months, this._validAccountId(settings.accountId), instanceId);
            case 'spendingChart':
                return this.refreshSpendingChart(instanceId, this._validAccountId(settings.accountId));
            case 'netWorthHistory':
                return this.refreshNetWorthChart(days, this._validAccountId(settings.accountId), instanceId);
            case 'assetValueHistory':
                return this.refreshAssetValueChart(days, instanceId);
            case 'recentTransactions':
                return this.refreshRecentTransactions(this._validAccountId(settings.accountId), instanceId);
        }
    }

    async recordNetWorthSnapshot() {
        try {
            await apiFetch('/apps/budget/api/net-worth/snapshots', {
                method: 'POST',
                errorMessage: 'Failed to record snapshot'
            });

            showSuccess(t('budget', 'Net worth snapshot recorded'));

            // Refresh the chart with current period
            const activeBtn = document.querySelector('#net-worth-period-selector .period-btn.active');
            const days = activeBtn ? parseInt(activeBtn.dataset.days) : 30;
            await this.refreshNetWorthChart(days);
        } catch (error) {
            console.error('Failed to record net worth snapshot:', error);
            showError(t('budget', 'Failed to record snapshot'));
        }
    }

    // ===========================
    // Dashboard Customization
    // ===========================

    parseDashboardConfig(settingValue, category) {
        // Get defaults from widget registry
        const widgets = DASHBOARD_WIDGETS[category];
        const defaults = {
            order: Object.keys(widgets),
            visibility: Object.keys(widgets).reduce((acc, key) => {
                acc[key] = widgets[key].defaultVisible;
                return acc;
            }, {})
        };

        if (!settingValue) return defaults;

        try {
            const saved = JSON.parse(settingValue);
            if (!saved || typeof saved !== 'object') return defaults;

            const savedOrder = Array.isArray(saved.order) ? saved.order : [];
            const savedVisibility = saved.visibility || {};

            // Merge: preserve user settings, add any new widgets from defaults
            const allWidgetIds = new Set([...savedOrder, ...defaults.order]);
            const mergedOrder = savedOrder.filter(id => allWidgetIds.has(id));

            // Append any new widgets that aren't in saved order
            defaults.order.forEach(id => {
                if (!mergedOrder.includes(id)) {
                    mergedOrder.push(id);
                }
            });

            const mergedVisibility = { ...defaults.visibility, ...savedVisibility };


            const config = {
                order: mergedOrder,
                visibility: mergedVisibility,
                settings: saved.settings || {}
            };

            // Backward compat: add sizes if missing
            if (!config.sizes) {
                config.sizes = saved.sizes || {};
            }

            // Backward compat: add tileSettings if missing
            if (!config.tileSettings) {
                config.tileSettings = saved.tileSettings || {};
            }

            // Restore duplicate tile instances
            if (!config.instances) {
                config.instances = saved.instances || {};
            }

            // Restore positions for Gridstack
            if (!config.positions) {
                config.positions = saved.positions || {};
            }

            return config;
        } catch (e) {
            console.error('Failed to parse dashboard config', e);
            return defaults;
        }
    }

    async applyDashboardVisibility() {
        // Apply hero visibility (with lazy loading for Phase 2+)
        for (const [key, visible] of Object.entries(this.dashboardConfig.hero.visibility)) {
            const widget = DASHBOARD_WIDGETS.hero[key];
            if (!widget) continue;

            const element = document.querySelector(`[data-widget-id="${key}"][data-widget-category="hero"]`);
            if (!element) continue;

            // Lazy load data if becoming visible and not yet loaded
            if (visible && this.app.needsLazyLoad(key) && !this.widgetDataLoaded[key]) {
                await this.app.loadWidgetData(key);
                // Call the appropriate update method
                const updateMethod = `update${key.charAt(0).toUpperCase() + key.slice(1)}Hero`;
                if (typeof this[updateMethod] === 'function') {
                    this[updateMethod]();
                }
            }

            element.style.display = visible ? '' : 'none';
        }

        // Apply widget visibility (with lazy loading for Phase 2+)
        for (const [key, visible] of Object.entries(this.dashboardConfig.widgets.visibility)) {
            // Resolve base widget type for instances (e.g., trendChart__2 → trendChart)
            const baseType = this.getWidgetType(key);
            const widget = DASHBOARD_WIDGETS.widgets[baseType];
            if (!widget && !this.isDuplicateInstance(key)) continue;

            const element = document.querySelector(`[data-widget-id="${key}"][data-widget-category="widget"]`);
            if (!element) continue;

            // Initialize Quick Add form when it becomes visible (Phase 4)
            if (visible && key === 'quickAdd' && !this.widgetDataLoaded[key]) {
                this.app.initQuickAddForm();
                this.widgetDataLoaded[key] = true;
            }

            // Lazy load data if becoming visible and not yet loaded
            if (visible && !this.isDuplicateInstance(key) && this.app.needsLazyLoad(key) && !this.widgetDataLoaded[key]) {
                await this.app.loadWidgetData(key);
                const updateMethod = `update${key.charAt(0).toUpperCase() + key.slice(1)}Widget`;
                if (typeof this[updateMethod] === 'function') {
                    this[updateMethod]();
                }
            }

            // Respect conditional widgets — don't override display:none set by data logic
            const conditionalTiles = ['budgetAlerts', 'debtPayoff', 'projects'];
            if (visible) {
                const isConditionallyHidden = conditionalTiles.includes(key) &&
                    element.style.display === 'none';
                if (!isConditionallyHidden) {
                    element.style.display = '';
                    const wrapper = element.closest('.grid-stack-item');
                    if (wrapper) wrapper.style.display = '';
                }
            } else {
                element.style.display = 'none';
                const wrapper = element.closest('.grid-stack-item');
                if (wrapper) wrapper.style.display = 'none';
            }
        }
    }

    async hideWidget(widgetId, category) {
        const config = category === 'hero' ? this.dashboardConfig.hero : this.dashboardConfig.widgets;
        config.visibility[widgetId] = false;

        if (category !== 'hero' && this.gridstack) {
            const wrapper = document.querySelector(`[gs-id="${widgetId}"]`);
            if (wrapper) {
                this.gridstack.removeWidget(wrapper, false);
                const stash = document.getElementById('hidden-widgets');
                if (stash) {
                    wrapper.style.display = 'none';
                    stash.appendChild(wrapper);
                }
            }
        } else {
            const element = document.querySelector(`[data-widget-id="${widgetId}"]`);
            if (element) element.style.display = 'none';
        }

        this.updateAddTilesMenu();
        await this.saveDashboardVisibility();
    }

    async showWidget(widgetId, category) {
        const config = category === 'hero' ? this.dashboardConfig.hero : this.dashboardConfig.widgets;
        config.visibility[widgetId] = true;

        if (category === 'hero') {
            // Scoped: the Add Tiles menu's own button carries the same id
            const element = document.querySelector(`[data-widget-id="${widgetId}"][data-widget-category="hero"]`);
            if (element) element.style.display = '';
        } else if (this.gridstack) {
            let wrapper = document.querySelector(`[gs-id="${widgetId}"]`);

            if (wrapper) {
                // Ensure card inside is visible
                const card = wrapper.querySelector('.dashboard-card');
                if (card) card.style.display = '';

                this._addWrapperToGrid(widgetId, wrapper);
            }
        }

        if (!this.dashboardLocked) {
            this.addTileControls();
        }

        if (widgetId === 'quickAdd' && !this.widgetDataLoaded.quickAdd) {
            this.app.initQuickAddForm();
            this.widgetDataLoaded.quickAdd = true;
        }

        // Lazy-load + render data for a just-added widget so it populates
        // immediately instead of only after a page refresh.
        if (this.app.needsLazyLoad(widgetId) && !this.isDuplicateInstance(widgetId) && !this.widgetDataLoaded[widgetId]) {
            await this.app.loadWidgetData(widgetId);
            const suffix = category === 'hero' ? 'Hero' : 'Widget';
            const updateMethod = `update${widgetId.charAt(0).toUpperCase() + widgetId.slice(1)}${suffix}`;
            if (typeof this[updateMethod] === 'function') {
                this[updateMethod]();
            }
        }

        this.updateAddTilesMenu();
        await this.saveDashboardVisibility();
    }

    /** Move a tile's wrapper from the stash into the grid and let Gridstack place it */
    _addWrapperToGrid(widgetId, wrapper) {
        const size = this.getWidgetSize(widgetId, 'widgets');
        const mapped = GRIDSTACK_SIZE_MAP[size] || { w: 1, h: 4 };
        const w = size === 'l' ? (this.gridColumns || 3) : mapped.w;

        // Clear stale Gridstack data
        delete wrapper.gridstackNode;
        wrapper.removeAttribute('gs-x');
        wrapper.removeAttribute('gs-y');
        wrapper.removeAttribute('gs-w');
        wrapper.removeAttribute('gs-h');
        wrapper.style.display = '';

        // Remove from stash (don't append to grid — let addWidget handle it)
        if (wrapper.parentElement) {
            wrapper.parentElement.removeChild(wrapper);
        }

        // Let Gridstack add it to the grid and register it
        this.gridstack.addWidget({ el: wrapper, w, h: mapped.h, autoPosition: true });
    }

    /**
     * Keep a conditional tile's grid slot in step with its card once Gridstack
     * is running (#391). The first load waits for the Projects tile's data
     * before building the grid, so there the saved layout places it. After
     * that a project created or finished changes the tile without a page
     * reload, and a repaint can find it parked as hidden or needing parking.
     * Before Gridstack starts there is nothing to do: _wrapCardsForGridstack
     * reads the card's own display.
     */
    _syncConditionalTileSlot(widgetId, shown) {
        if (!this.gridstack) return;
        const wrapper = document.querySelector(`.grid-stack-item[gs-id="${widgetId}"]`);
        const stash = document.getElementById('hidden-widgets');
        if (!wrapper || !stash) return;

        const parked = stash.contains(wrapper);
        if (shown && parked) {
            this._addWrapperToGrid(widgetId, wrapper);
            if (!this.dashboardLocked) {
                this.addTileControls();
            }
        } else if (!shown && !parked) {
            this.gridstack.removeWidget(wrapper, false);
            wrapper.style.display = 'none';
            stash.appendChild(wrapper);
        }
    }

    async saveDashboardVisibility() {
        try {
            await this._saveSettings({
                dashboard_hero_config: JSON.stringify(this.dashboardConfig.hero),
                dashboard_widgets_config: JSON.stringify(this.dashboardConfig.widgets)
            });
        } catch (error) {
            console.error('Failed to save dashboard config:', error);
            showError(t('budget', 'Failed to save dashboard layout'));
        }
    }

    // ===========================
    // Widget Instance Templates
    // ===========================

    /** Create DOM for a widget instance. Returns the card element. */
    createWidgetDOM(instanceId) {
        const widgetType = this.getWidgetType(instanceId);
        const widgetDef = DASHBOARD_WIDGETS.widgets[widgetType];
        if (!widgetDef) return null;

        const size = this.getWidgetSize(instanceId, 'widgets');
        const templateFn = this._widgetTemplates[widgetType];
        if (!templateFn) return null;

        const card = document.createElement('div');
        card.className = `dashboard-card dashboard-tile-${size}`;
        card.setAttribute('data-widget-id', instanceId);
        card.setAttribute('data-widget-category', 'widget');
        card.innerHTML = templateFn.call(this, instanceId, widgetDef);

        return card;
    }

    get _widgetTemplates() {
        return {
            trendChart: (instanceId, def) => `
                <div class="card-header">
                    <h3>${def.name}</h3>
                    <div class="card-header-controls"></div>
                </div>
                <div class="chart-container">
                    <canvas></canvas>
                </div>
                <div class="chart-legend"></div>
            `,
            spendingChart: (instanceId, def) => `
                <div class="card-header">
                    <h3>${def.name}</h3>
                    <div class="card-header-controls"></div>
                </div>
                <div class="spending-chart-wrapper">
                    <div class="chart-container chart-container-doughnut">
                        <canvas></canvas>
                    </div>
                    <div class="spending-legend"></div>
                </div>
            `,
            netWorthHistory: (instanceId, def) => `
                <div class="card-header">
                    <h3>${def.name}</h3>
                    <div class="card-header-controls"></div>
                </div>
                <div class="net-worth-status" style="display:none;"></div>
                <div class="chart-container">
                    <canvas></canvas>
                </div>
                <div class="chart-empty-state" style="display: none;">
                    <div class="empty-state-content">
                        <p class="empty-state-title">${t('budget', 'No net worth history yet')}</p>
                        <p class="empty-state-subtitle">${t('budget', 'Snapshots are recorded automatically every day.')}</p>
                    </div>
                </div>
            `,
            assetValueHistory: (instanceId, def) => `
                <div class="card-header">
                    <h3>${def.name}</h3>
                    <div class="card-header-controls"></div>
                </div>
                <div class="chart-container">
                    <canvas></canvas>
                </div>
                <div class="chart-empty-state" style="display: none;">
                    <div class="empty-state-content">
                        <p class="empty-state-title">${t('budget', 'No asset value history yet')}</p>
                        <p class="empty-state-subtitle">${t('budget', 'Add snapshots to your assets to track their combined value over time.')}</p>
                    </div>
                </div>
            `,
            recentTransactions: (instanceId, def) => `
                <div class="card-header">
                    <h3>${def.name}</h3>
                    <div class="card-header-controls">
                        <a href="#transactions" class="card-link">${t('budget', 'View All')}</a>
                    </div>
                </div>
                <div class="recent-transactions-list"></div>
            `,
        };
    }

    // ===========================
    // Gridstack Integration
    // ===========================

    _wrapCardsForGridstack(gridEl) {
        gridEl.classList.add('grid-stack');
        const visibility = this.dashboardConfig.widgets?.visibility || {};
        const stash = document.getElementById('hidden-widgets');
        const cards = Array.from(gridEl.querySelectorAll('[data-widget-category="widget"]'));
        cards.forEach(card => {
            if (card.closest('.grid-stack-item')) return; // already wrapped
            const widgetId = card.dataset.widgetId;
            // Use saved visibility config as source of truth, but respect conditional
            // tiles that are hidden by data logic (e.g., budgetAlerts only shows with alerts)
            const conditionalTiles = ['budgetAlerts', 'debtPayoff', 'projects'];
            const isConditional = conditionalTiles.includes(widgetId);
            const configVisible = visibility[widgetId] === true || (visibility[widgetId] === undefined && card.style.display !== 'none');
            const isVisible = configVisible && !(isConditional && card.style.display === 'none');

            const wrapper = document.createElement('div');
            wrapper.className = 'grid-stack-item';
            wrapper.setAttribute('gs-id', widgetId);
            const content = document.createElement('div');
            content.className = 'grid-stack-item-content';
            card.parentNode.insertBefore(wrapper, card);
            content.appendChild(card);
            wrapper.appendChild(content);

            if (!isVisible) {
                // Move hidden tiles to stash immediately — don't leave in grid
                wrapper.style.display = 'none';
                if (stash) stash.appendChild(wrapper);
            }
        });
    }

    _computeInitialPositions() {
        const visibility = this.dashboardConfig.widgets?.visibility || {};
        const visibleCount = Object.values(visibility).filter(v => v !== false).length;

        // Use saved positions if available AND they cover the visible tiles
        const savedPositions = this.dashboardConfig.widgets?.positions;
        if (savedPositions && Object.keys(savedPositions).length > 0) {
            // Check that saved positions include most visible tiles
            const positionedVisible = Object.keys(savedPositions).filter(id => visibility[id] !== false).length;
            if (positionedVisible >= visibleCount * 0.8) {
                // Add auto-positions for any visible tiles missing from saved positions
                for (const [id, vis] of Object.entries(visibility)) {
                    if (vis !== false && !savedPositions[id]) {
                        const size = this.getWidgetSize(id, 'widgets');
                        const mapped = GRIDSTACK_SIZE_MAP[size] || { w: 1, h: 4 };
                        savedPositions[id] = { x: 0, y: 0, w: mapped.w, h: mapped.h, autoPosition: true };
                    }
                }
                return savedPositions;
            }
        }

        // Derive from order + sizes (fresh computation)
        // Only include tiles whose wrappers are actually in the grid (not stashed)
        const cols = this.gridColumns || 3;
        const gridEl = document.querySelector('.dashboard-grid');
        const order = this.dashboardConfig.widgets?.order || [];
        const positions = {};
        let x = 0, y = 0;

        for (const widgetId of order) {
            if (visibility[widgetId] === false) continue;
            // Skip tiles that aren't in the grid (stashed or never wrapped)
            if (gridEl && !gridEl.querySelector(`[gs-id="${widgetId}"]`)) continue;
            const size = this.getWidgetSize(widgetId, 'widgets');
            const mapped = GRIDSTACK_SIZE_MAP[size] || { w: 1, h: 4 };
            const w = size === 'l' ? cols : mapped.w;
            const h = mapped.h;

            if (size === 'l' && x !== 0) { y += 4; x = 0; }
            if (x + w > cols) { y += 4; x = 0; }

            positions[widgetId] = { x, y, w, h };
            x += w;
            if (x >= cols) { x = 0; y += h; }
        }

        return positions;
    }

    initGridstack() {
        const gridEl = document.querySelector('.dashboard-grid');
        if (!gridEl || this.gridstack) return;

        this._wrapCardsForGridstack(gridEl);
        const positions = this._computeInitialPositions();

        // The saved layout is laid out at its full width first. A phone then
        // collapses it to one column (#249, _setupResponsiveColumns below),
        // so gridstack keeps the full layout to go back to.
        this.gridstack = GridStack.init({
            column: this.gridColumns || 3,
            cellHeight: 100,
            margin: 10,
            float: false,
            animate: true,
            disableOneColumnMode: true,
            disableResize: true,
            staticGrid: false,
        }, gridEl);

        // Disable dragging if dashboard is locked or on a touch screen (must
        // be done after init so that drag handlers are created and can be
        // toggled later)
        if (!this._tilesDraggable()) {
            this.gridstack.disable();
        }

        // Apply positions — all tiles in the grid at this point are visible
        // (hidden tiles were moved to stash during _wrapCardsForGridstack)
        const items = [];
        for (const [widgetId, pos] of Object.entries(positions)) {
            const el = gridEl.querySelector(`[gs-id="${widgetId}"]`);
            if (el) {
                items.push({ el, ...pos });
            }
        }
        this.gridstack.load(items);

        // Ensure gs-w/gs-h attributes are set on all items for consistent CSS grid rendering
        this.gridstack.getGridItems().forEach(el => {
            const node = el.gridstackNode;
            if (node) {
                if (!el.getAttribute('gs-w')) el.setAttribute('gs-w', node.w);
                if (!el.getAttribute('gs-h')) el.setAttribute('gs-h', node.h);
                if (el.getAttribute('gs-x') === null) el.setAttribute('gs-x', node.x);
                if (el.getAttribute('gs-y') === null) el.setAttribute('gs-y', node.y);
            }
        });

        // Re-flow to a single full-width column on phones and back on resize.
        this._setupResponsiveColumns();

        // Listen for changes (drag end) — delay to avoid saving during initial layout
        this._gridstackReady = false;
        setTimeout(() => { this._gridstackReady = true; }, 500);
        this.gridstack.on('change', (_event, _changedItems) => {
            // Only the user's own rearranging is saved. Tiles shrinking or
            // growing with their data, and the one-column reflow on a phone,
            // are how the layout is shown, not a new layout.
            if (this._gridstackReady && !this.dashboardLocked && !this._compactingTiles && !this._reflowingColumns) {
                this._saveGridstackPositions();
            }
        });

        // Resize charts after any drag or layout change
        this.gridstack.on('dragstop resizestop change', () => {
            requestAnimationFrame(() => this.resizeAllCharts());
        });

        // Initial chart resize after Gridstack has laid out tiles, then reveal.
        // Reveal FIRST — the grid must never stay invisible because a chart
        // resize threw (that exact failure blanked the dashboard, see #273/#274 data).
        requestAnimationFrame(() => {
            gridEl.style.opacity = '1';
            this.resizeAllCharts();
        });
    }

    /** Column count for the current viewport: 1 on phones, configured count otherwise (#249). */
    _responsiveColumnCount() {
        return window.innerWidth < 768 ? 1 : (this.gridColumns || 3);
    }

    /** Switch the grid to the viewport-appropriate column count (keeps layouts per column). */
    _applyResponsiveColumns() {
        if (!this.gridstack) return;
        const target = this._responsiveColumnCount();
        const current = this.gridstack.getColumn();
        if (current === target) return;
        // Going to one column on a phone, and back, changes only how the
        // layout is shown, so it isn't saved.
        this._reflowingColumns = current === 1 || target === 1;
        try {
            const layout = target === 1
                ? (_column, _oldColumn, newNodes, nodes) => this._stackInOrder(newNodes, nodes)
                : 'moveScale';
            this.gridstack.column(target, layout);
            this._updateFullWidthTiles(target);
        } finally {
            this._reflowingColumns = false;
        }
    }

    /**
     * Gridstack layout for one column: each tile full width, one under
     * another in the saved order. A phone keeps its own order this way,
     * since rearranging there saves only the order (see
     * _saveGridstackPositions).
     */
    _stackInOrder(newNodes, nodes) {
        const order = this.dashboardConfig.widgets?.order || [];
        const rank = node => {
            const index = order.indexOf(node.el?.getAttribute('gs-id') ?? node.id);
            return index === -1 ? order.length : index;
        };
        let y = 0;
        [...nodes]
            .sort((a, b) => rank(a) - rank(b) || a.y - b.y || a.x - b.x)
            .forEach(node => {
                node.x = 0;
                node.w = 1;
                node.y = y;
                y += node.h;
                newNodes.push(node);
            });
    }

    /** The grid shows fewer columns than the saved layout has: a phone. */
    _gridNarrowed() {
        return !!this.gridstack && this.gridstack.getColumn() < (this.gridColumns || 3);
    }

    /** Apply responsive columns now and on viewport resize (debounced, bound once). */
    _setupResponsiveColumns() {
        this._applyResponsiveColumns();
        if (this._responsiveColumnsBound) return;
        this._responsiveColumnsBound = true;
        let resizeTimer = null;
        window.addEventListener('resize', () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                this._applyResponsiveColumns();
                this.resizeAllCharts();
            }, 150);
        });
    }

    _removeHiddenTilesFromGrid() {
        if (!this.gridstack) return;
        const stash = document.getElementById('hidden-widgets');
        const gridEl = document.querySelector('.dashboard-grid');
        if (!stash || !gridEl) return;

        // After all data has loaded and update methods have run,
        // remove any tiles whose cards are still display:none
        // (conditional tiles with no data, or Phase 2+ tiles not yet populated)
        gridEl.querySelectorAll('.grid-stack-item').forEach(wrapper => {
            const card = wrapper.querySelector('.dashboard-card');
            if (card && card.style.display === 'none') {
                this.gridstack.removeWidget(wrapper, false);
                wrapper.style.display = 'none';
                stash.appendChild(wrapper);
            }
        });
    }

    /**
     * A tile with nothing to show yet ("No upcoming bills", an empty chart)
     * takes two grid rows instead of its full four while the dashboard is
     * locked. It is a view-only change: the saved layout keeps each tile's
     * real height (see _saveGridstackPositions), and unlocking or the data
     * arriving puts the tile back to full size.
     */
    _compactEmptyTiles() {
        if (!this.gridstack) return;
        const COMPACT_H = 2;
        this._compactingTiles = true;
        try {
            this.gridstack.batchUpdate();
            this.gridstack.getGridItems().forEach(el => {
                const node = el.gridstackNode;
                const card = el.querySelector('.dashboard-card');
                if (!node || !card) return;
                const compact = !!this.dashboardLocked && this._isTileEmpty(card);
                if (compact && !el.dataset.fullH && node.h > COMPACT_H) {
                    el.dataset.fullH = String(node.h);
                    this.gridstack.update(el, { h: COMPACT_H });
                } else if (!compact && el.dataset.fullH) {
                    this.gridstack.update(el, { h: parseInt(el.dataset.fullH, 10) });
                    delete el.dataset.fullH;
                }
            });
            this.gridstack.batchUpdate(false);
        } finally {
            this._compactingTiles = false;
        }
        requestAnimationFrame(() => this.resizeAllCharts());
    }

    /**
     * True when everything a tile shows, apart from its header, is an empty
     * state message: no chart, and no other visible text.
     */
    _isTileEmpty(card) {
        const visible = el => el.getClientRects().length > 0;
        const empties = [...card.querySelectorAll('.empty-state-small, .chart-empty-state')].filter(visible);
        if (empties.length === 0) return false;
        if ([...card.querySelectorAll('canvas')].some(visible)) return false;

        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.textContent.trim()) continue;
            const el = node.parentElement;
            if (!el || !visible(el)) continue;
            if (el.closest('.card-header, .empty-state-small, .chart-empty-state, .widget-tile-controls')) continue;
            return false;
        }
        return true;
    }

    _saveGridstackPositions() {
        if (!this.gridstack) return;
        const positions = {};
        this.gridstack.getGridItems().forEach(el => {
            const id = el.getAttribute('gs-id');
            if (id) {
                const node = el.gridstackNode;
                if (node) {
                    // A compacted empty tile is saved at its real height.
                    const h = el.dataset.fullH ? parseInt(el.dataset.fullH, 10) : node.h;
                    positions[id] = { x: node.x, y: node.y, w: node.w, h };
                }
            }
        });

        if (!this.dashboardConfig.widgets) this.dashboardConfig.widgets = {};
        // On a phone these are one-column positions: saving them would put
        // every tile in one narrow column on a wider screen. A move there
        // changes the order only.
        if (!this._gridNarrowed()) {
            this.dashboardConfig.widgets.positions = positions;
        }

        // Update order from sorted positions — but don't overwrite with empty
        // (preserves order for tiles temporarily hidden)
        if (Object.keys(positions).length > 0) {
            const sorted = Object.entries(positions)
                .sort(([, a], [, b]) => a.y - b.y || a.x - b.x)
                .map(([id]) => id);

            // Merge: keep hidden tiles in order, update visible tile positions
            const existingOrder = this.dashboardConfig.widgets.order || [];
            const hiddenInOrder = existingOrder.filter(id => !sorted.includes(id));
            this.dashboardConfig.widgets.order = [...sorted, ...hiddenInOrder];
        }

        this.saveDashboardVisibility('widgets');
    }

    _updateFullWidthTiles(cols) {
        if (!this.gridstack) return;
        const sizes = this.dashboardConfig.widgets?.sizes || {};
        this.gridstack.getGridItems().forEach(el => {
            const id = el.getAttribute('gs-id');
            if (id && sizes[id] === 'l') {
                this.gridstack.update(el, { w: cols });
            }
        });
    }

    // ===========================
    // Hero Tile Drag-and-Drop
    // ===========================

    setupHeroDragAndDrop() {
        const container = document.querySelector('.dashboard-hero');
        if (!container) return;

        const cards = container.querySelectorAll('[data-widget-category="hero"]');
        cards.forEach(card => {
            card.setAttribute('draggable', 'true');
            card.style.cursor = 'move';

            card.addEventListener('dragstart', (e) => {
                this._heroDragItem = card;
                card.classList.add('hero-dragging');
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', card.dataset.widgetId);
            });

            card.addEventListener('dragend', () => {
                card.classList.remove('hero-dragging');
                container.querySelectorAll('[data-widget-category="hero"]').forEach(c => {
                    c.classList.remove('hero-drag-over');
                });
                this._heroDragItem = null;
            });

            card.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (this._heroDragItem && this._heroDragItem !== card) {
                    card.classList.add('hero-drag-over');
                }
            });

            card.addEventListener('dragleave', () => {
                card.classList.remove('hero-drag-over');
            });

            card.addEventListener('drop', (e) => {
                e.preventDefault();
                card.classList.remove('hero-drag-over');
                if (!this._heroDragItem || this._heroDragItem === card) return;

                // Determine insertion position
                const allCards = Array.from(container.querySelectorAll('[data-widget-category="hero"]'));
                const dragIdx = allCards.indexOf(this._heroDragItem);
                const dropIdx = allCards.indexOf(card);

                if (dragIdx < dropIdx) {
                    container.insertBefore(this._heroDragItem, card.nextSibling);
                } else {
                    container.insertBefore(this._heroDragItem, card);
                }

                // Save new order
                this._saveHeroOrder();
            });
        });
    }

    /**
     * Move a hero tile one place earlier (-1) or later (1) among the visible
     * hero tiles, and save the order as a drop does.
     *
     * @returns {boolean} whether it moved
     */
    moveHeroTile(card, dir) {
        const container = card?.parentElement;
        if (!container) return false;
        const visible = Array.from(container.querySelectorAll('[data-widget-category="hero"]'))
            .filter(c => c.style.display !== 'none');
        const index = visible.indexOf(card);
        const neighbour = visible[index + dir];
        if (index < 0 || !neighbour) return false;

        if (dir < 0) {
            container.insertBefore(card, neighbour);
        } else {
            container.insertBefore(card, neighbour.nextSibling);
        }
        this._saveHeroOrder();
        return true;
    }

    /**
     * Move a gridstack tile one place earlier (-1) or later (1) in reading
     * order. Gridstack's own change event then saves the layout, exactly as
     * after a drag.
     *
     * @returns {boolean} whether it moved
     */
    moveGridTile(card, dir) {
        if (!this.gridstack) return false;
        const item = card?.closest('.grid-stack-item');
        if (!item?.gridstackNode) return false;
        const items = this.gridstack.getGridItems()
            .filter(el => el.gridstackNode)
            .sort((a, b) => a.gridstackNode.y - b.gridstackNode.y || a.gridstackNode.x - b.gridstackNode.x);
        const index = items.indexOf(item);
        const neighbour = items[index + dir];
        if (index < 0 || !neighbour) return false;

        // Put the later of the two where the earlier one is; gridstack moves
        // the other out of the way.
        const [later, earlier] = dir < 0 ? [item, neighbour] : [neighbour, item];
        const { x, y } = earlier.gridstackNode;
        this.gridstack.update(later, { x, y });
        return true;
    }

    teardownHeroDragAndDrop() {
        const container = document.querySelector('.dashboard-hero');
        if (!container) return;

        container.querySelectorAll('[data-widget-category="hero"]').forEach(card => {
            card.removeAttribute('draggable');
            card.style.cursor = '';
            card.classList.remove('hero-dragging', 'hero-drag-over');
        });
    }

    _saveHeroOrder() {
        const container = document.querySelector('.dashboard-hero');
        if (!container) return;

        const cards = Array.from(container.querySelectorAll('[data-widget-category="hero"]'));
        const order = cards.map(card => card.dataset.widgetId);
        // Below 1200px applyDashboardLayout pins each tile's place with a
        // CSS order, which would keep showing the old order until a reload.
        // The elements are in the new order now, so let that show.
        cards.forEach(card => { card.style.order = ''; });

        if (!this.dashboardConfig.hero) this.dashboardConfig.hero = {};
        this.dashboardConfig.hero.order = order;
        this.saveDashboardVisibility('hero');
    }

    getDefaultSize(widgetKey) {
        for (const category of ['hero', 'widgets']) {
            const widget = DASHBOARD_WIDGETS[category]?.[widgetKey];
            if (widget) return widget.defaultSize || 's';
        }
        return 's';
    }

    getWidgetSize(widgetId, category) {
        const config = this.dashboardConfig[category];
        if (config?.sizes?.[widgetId]) return config.sizes[widgetId];
        // Resolve instance ID to base type for default size lookup
        const baseType = this.getWidgetType(widgetId);
        const widgets = DASHBOARD_WIDGETS[category] || {};
        for (const [key, def] of Object.entries(widgets)) {
            if (def.id === baseType || key === baseType || def.id === widgetId || key === widgetId) return def.defaultSize || 's';
        }
        return 's';
    }

    applyTileSizes() {
        const grid = document.querySelector('.dashboard-grid');
        if (!grid) return;

        const sizes = this.dashboardConfig.widgets?.sizes || {};
        grid.querySelectorAll('[data-widget-category="widget"]').forEach(card => {
            const widgetId = card.dataset.widgetId;
            const size = sizes[widgetId] || this.getWidgetSize(widgetId, 'widgets');
            card.classList.remove('dashboard-tile-xs', 'dashboard-tile-s', 'dashboard-tile-m', 'dashboard-tile-l');
            card.classList.add(`dashboard-tile-${size}`);
        });
    }



    applyDashboardOrder() {
        // Hero cards (unchanged logic)
        const heroContainer = document.querySelector('.dashboard-hero');
        if (heroContainer) {
            const heroOrder = this.dashboardConfig.hero?.order || [];
            const heroCards = Array.from(heroContainer.querySelectorAll('[data-widget-category="hero"]'));
            heroCards.sort((a, b) => {
                const aIdx = heroOrder.indexOf(a.dataset.widgetId);
                const bIdx = heroOrder.indexOf(b.dataset.widgetId);
                return (aIdx === -1 ? 999 : aIdx) - (bIdx === -1 ? 999 : bIdx);
            });
            heroCards.forEach(card => heroContainer.appendChild(card));
        }

        // Widget card positions are managed by Gridstack — just apply size classes
        this.applyTileSizes();
    }

    applyDashboardLayout() {

        const isMobile = window.innerWidth < 1200;

        if (isMobile) {
            // On mobile, apply CSS order property for single-column layout
            let orderIndex = 0;

            // Hero cards first
            this.dashboardConfig.hero.order.forEach((widgetId) => {
                const card = document.querySelector(`[data-widget-id="${widgetId}"][data-widget-category="hero"]`);
                if (card && this.dashboardConfig.hero.visibility[widgetId]) {
                    card.style.order = orderIndex++;
                }
            });

            // Then widget cards
            this.dashboardConfig.widgets.order.forEach((widgetId) => {
                const card = document.querySelector(`[data-widget-id="${widgetId}"][data-widget-category="widget"]`);
                if (card && this.dashboardConfig.widgets.visibility[widgetId]) {
                    card.style.order = orderIndex++;
                }
            });
        } else {
            // On desktop, clear order and let CSS Grid handle layout
            document.querySelectorAll('[data-widget-id]').forEach(card => {
                card.style.order = '';
            });
        }
    }

    /**
     * Query-string scope suffix for an insight tile, from its saved settings:
     * accountId (when the endpoint supports it) and excludeShared (#286).
     * These settings were saved by the gear menu but never applied to the
     * lazy-load fetches — every consumer below now threads them through.
     */
    _tileScopeParams(widgetKey, { account = true } = {}) {
        const settings = this.dashboardConfig?.widgets?.tileSettings?.[widgetKey] || {};
        let params = '';
        if (account) {
            const accountId = this._validAccountId(settings.accountId);
            if (accountId) params += `&accountId=${accountId}`;
        }
        if (settings.excludeShared) params += '&excludeShared=1';
        return params;
    }

    // Phase 2: Lazy loading infrastructure
    needsLazyLoad(widgetKey) {
        // Phase 1 tiles don't need lazy loading (use existing data)
        const phase1Tiles = [
            'savingsRate', 'cashFlow', 'budgetRemaining', 'budgetHealth',
            'topCategories', 'accountPerformance', 'budgetBreakdown',
            'goalsSummary', 'paymentBreakdown', 'reconciliationStatus',
            'lowBalanceAlert'
        ];
        return !phase1Tiles.includes(widgetKey);
    }

    /** What the runway tiles read from the dashboard. */
    _useRunwayContext() {
        setRunwayContext({
            accounts: () => this.accounts || [],
            settings: () => this.settings || {},
            charts: () => this.charts || {},
            openTransaction: (id) => this.app.editTransaction?.(id),
        });
    }

    /** Lets the next load fetch the runway again (a dashboard load, or an edit). */
    _resetRunwayTiles() {
        resetRunway();
        RUNWAY_TILE_KEYS.forEach((key) => { delete this.widgetDataLoaded[key]; });
    }

    async loadWidgetData(widgetKey, force = false) {
        if (this.widgetDataLoaded[widgetKey] && !force) return; // Already loaded

        try {
            switch(widgetKey) {
                case 'uncategorizedCount': {
                    // The total the Transactions list shows for its
                    // Uncategorized filter, so the tile and the list agree
                    // (#493). The old /transactions/uncategorized fetch was
                    // capped at 100 rows and only counted own accounts.
                    const page = await apiFetch('/apps/budget/api/transactions?category=uncategorized&limit=1');
                    this.widgetData.uncategorizedCount = Number(page?.total ?? 0);
                    break;
                }

                case 'monthlyComparison': {
                    // This budget month against the one before, so a budget
                    // start day compares whole periods, not calendar months
                    const mcStartDay = parseInt(this.settings?.budget_start_day || '1', 10);
                    const mcMonth = formatters.currentBudgetMonth(mcStartDay);
                    const thisMonth = formatters.budgetMonthRange(mcMonth, mcStartDay);
                    const lastMonth = formatters.budgetMonthRange(formatters.shiftMonth(mcMonth, -1), mcStartDay);

                    const mcScope = this._tileScopeParams('monthlyComparison');
                    const [current, previous] = await Promise.all([
                        apiFetch(`/apps/budget/api/reports/summary?startDate=${thisMonth.start}&endDate=${thisMonth.end}${mcScope}`),
                        apiFetch(`/apps/budget/api/reports/summary?startDate=${lastMonth.start}&endDate=${lastMonth.end}${mcScope}`)
                    ]);

                    this.widgetData.monthlyComparison = {
                        current,
                        previous,
                        periodLabel: mcStartDay > 1 ? thisMonth.label : null,
                    };
                    break;
                }

                case 'largeTransactions': {
                    const ltRange = this._tileRangeParams(widgetKey);
                    const largest = await apiFetch(`/apps/budget/api/transactions?limit=${this._tileRowCount(widgetKey)}&sort=amount&dateFrom=${ltRange.startDate}&dateTo=${ltRange.endDate}${this._tileScopeParams(widgetKey)}`);
                    this.widgetData.largeTransactions = largest?.transactions || [];
                    break;
                }

                case 'investments': {
                    this.widgetData.investments = await apiFetch('/apps/budget/api/investments/summary').catch((e) => {
                        if (e instanceof ApiError) return null;
                        throw e;
                    });
                    break;
                }

                case 'pensionProjection': {
                    this.widgetData.pensionProjection = await apiFetch('/apps/budget/api/pensions/projection').catch((e) => {
                        if (e instanceof ApiError) return null;
                        throw e;
                    });
                    break;
                }

                // Phase 3 cases
                case 'cashFlowForecast': {
                    // The endpoint takes forecastMonths; the old days=90 was not a
                    // parameter it accepts and was silently ignored.
                    const cfMonths = this._tileNumberSetting(widgetKey, 'forecastMonths', formatters.FORECAST_MONTHS, 6);
                    this.widgetData.cashFlowForecast = await apiFetch(`/apps/budget/api/forecast/live?forecastMonths=${cfMonths}${this._tileScopeParams(widgetKey, { account: false })}`);
                    break;
                }

                case 'yoyComparison': {
                    const yoyYears = this._tileNumberSetting(widgetKey, 'yearsToCompare', formatters.YEARS_TO_COMPARE, 2);
                    this.widgetData.yoyComparison = await apiFetch(`/apps/budget/api/yoy/years?years=${yoyYears}${this._tileScopeParams(widgetKey)}`);
                    break;
                }

                case 'incomeTracking': {
                    // The headline from the summary, the list from the
                    // incomes themselves, both held to the tile's account
                    const accountId = this._validAccountId(this.dashboardConfig?.widgets?.tileSettings?.incomeTracking?.accountId);
                    const [summary, incomes] = await Promise.all([
                        apiFetch(`/apps/budget/api/recurring-income/summary${accountId ? `?accountId=${accountId}` : ''}`),
                        apiFetch('/apps/budget/api/recurring-income?activeOnly=true'),
                    ]);
                    this.widgetData.incomeTracking = {
                        summary,
                        incomes: (Array.isArray(incomes) ? incomes : [])
                            .filter(income => income.isActive !== false)
                            .filter(income => !accountId || String(income.accountId) === String(accountId)),
                    };
                    break;
                }

                // One shared request for every runway tile
                case 'runway':
                case 'runwayChart':
                case 'runwayOneOffs':
                case 'runwayScenarios':
                case 'runwayBreakdown':
                case 'runwayOverview': {
                    this._useRunwayContext();
                    const runway = await loadRunway().catch((error) => {
                        renderRunwayTile(widgetKey, null);
                        throw error;
                    });
                    renderRunwayTile(widgetKey, runway);
                    break;
                }

                case 'daysUntilDebtFree': {
                    this.widgetData.daysUntilDebtFree = await apiFetch('/apps/budget/api/debts/payoff-plan?strategy=avalanche');
                    break;
                }

                case 'debtChart':
                    // Data is fetched directly inside renderDebtChartWidget
                    await this.renderDebtChartWidget();
                    break;

                case 'debtProgress':
                    // Data is fetched directly inside renderDebtProgressWidget
                    await this.renderDebtProgressWidget();
                    break;

                case 'recentImports': {
                    this.widgetData.recentImports = await apiFetch('/apps/budget/api/import/history?limit=5').catch((e) => {
                        if (e instanceof ApiError) return [];
                        throw e;
                    });
                    break;
                }

                case 'ruleEffectiveness': {
                    this.widgetData.ruleEffectiveness = await apiFetch('/apps/budget/api/import-rules');
                    break;
                }

                case 'weeklyTrend': {
                    const wtRange = this._tileRangeParams(widgetKey);
                    const weekData = await apiFetch(`/apps/budget/api/reports/summary?startDate=${wtRange.startDate}&endDate=${wtRange.endDate}${this._tileScopeParams(widgetKey)}`);
                    // Inclusive span, so the renderer's daily average matches the
                    // window the user picked rather than assuming a week.
                    const wtDays = formatters.daysBetweenDates(wtRange.startDate, wtRange.endDate) + 1;
                    this.widgetData.weeklyTrend = [{ total: weekData.totals?.totalExpenses || 0, days: wtDays, currency: weekData.currency }];
                    break;
                }

                case 'unmatchedTransfers': {
                    // The Match Transfers page's own search over the newest
                    // transactions. The tiles after this one don't wait for it.
                    apiFetch('/apps/budget/api/transactions/unmatched-transfers').then((found) => {
                        this.widgetData.unmatchedTransfers = (found?.candidates || []).map(pair => pair.transaction);
                        this.updateUnmatchedTransfersWidget();
                    }).catch(error => console.error('Failed to look for unmatched transfers:', error));
                    break;
                }

                case 'billsDueSoon': {
                    // Cached unfiltered: the horizon is applied at render time in
                    // updateBillsDueSoonWidget, so a settings change can re-render
                    // from cache instead of forcing a refetch.
                    // Active bills and transfers, as Upcoming Bills and the
                    // Nextcloud widget list them: it left transfers out and
                    // kept inactive bills that still had a due date
                    this.widgetData.billsDueSoon = await apiFetch('/apps/budget/api/bills?activeOnly=true');
                    break;
                }

                case 'categoryTrends': {
                    const ctRange = this._tileRangeParams(widgetKey);
                    const ctThisMonth = { start: ctRange.startDate, end: ctRange.endDate };
                    const ctLastMonth = formatters.precedingWindow(ctRange.startDate, ctRange.endDate);

                    const ctScope = this._tileScopeParams('categoryTrends');
                    const [ctCurrentRows, ctPrevRows] = await Promise.all([
                        apiFetch(`/apps/budget/api/categories/spending?startDate=${ctThisMonth.start}&endDate=${ctThisMonth.end}${ctScope}`),
                        apiFetch(`/apps/budget/api/categories/spending?startDate=${ctLastMonth.start}&endDate=${ctLastMonth.end}${ctScope}`)
                    ]);

                    // categories/spending returns netted, signed totals for
                    // ALL categories (income included) since v2.44.2. An
                    // income category usually nets negative and falls to the
                    // >0 filter below only by accident — a month where its
                    // debits exceed its credits would render as "spending".
                    // Scope the tile to expense-type categories explicitly,
                    // with the Budget page's resolution: anything not known
                    // to be income counts as expense.
                    const ctIncomeIds = new Set((this.app.categories || [])
                        .filter(cat => cat.type === 'income')
                        .map(cat => Number(cat.id)));

                    const ctTopLevel = !!this.dashboardConfig?.widgets?.tileSettings?.categoryTrends?.topLevelOnly;
                    const ctExpenses = (rows) => {
                        const expenses = (Array.isArray(rows) ? rows : []).filter(c => !ctIncomeIds.has(Number(c.categoryId)));
                        return ctTopLevel ? this.aggregateToTopLevel(expenses) : expenses;
                    };
                    const ctCurrent = ctExpenses(ctCurrentRows);
                    const ctPrev = ctExpenses(ctPrevRows);

                    // Build lookup for previous month
                    const prevMap = {};
                    ctPrev.forEach(c => { prevMap[c.categoryId] = parseFloat(c.spent || 0); });

                    this.widgetData.categoryTrends = ctCurrent
                        .map(c => ({
                            name: c.name,
                            color: c.color,
                            currentTotal: parseFloat(c.spent || 0),
                            previousTotal: prevMap[c.categoryId] || 0,
                        }))
                        .filter(c => c.currentTotal > 0 || c.previousTotal > 0)
                        .sort((a, b) => b.currentTotal - a.currentTotal);
                    break;
                }

                case 'spendingVelocity': {
                    const svNow = new Date();
                    const svMonthStart = formatters.getMonthStart(svNow.getFullYear(), svNow.getMonth() + 1);
                    const svToday = formatters.formatDateForAPI(svNow);
                    const svDayOfMonth = svNow.getDate();

                    const svData = await apiFetch(`/apps/budget/api/reports/summary?startDate=${svMonthStart}&endDate=${svToday}`);
                    const totalSpent = parseFloat(svData.totals?.totalExpenses || 0);
                    this.widgetData.spendingVelocity = {
                        dailyRate: svDayOfMonth > 0 ? totalSpent / svDayOfMonth : 0,
                    };
                    break;
                }
            }

            this.widgetDataLoaded[widgetKey] = true;
        } catch (error) {
            console.error(`Failed to load data for ${widgetKey}:`, error);
        }
    }

    // ===========================
    // Dashboard Customization
    // ===========================

    setupDashboardCustomization() {
        const toggleBtn = document.getElementById('toggle-dashboard-lock-btn');
        if (!toggleBtn) return;

        this.applySavedLayoutSettings();

        toggleBtn.addEventListener('click', () => this.toggleDashboardLock());

        // Add Tiles dropdown
        const addTilesBtn = document.getElementById('add-tiles-btn');
        const addTilesMenu = document.getElementById('add-tiles-menu');

        if (addTilesBtn && addTilesMenu) {
            addTilesBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const isVisible = addTilesMenu.style.display !== 'none';
                addTilesMenu.style.display = isVisible ? 'none' : 'block';
            });

            // Close dropdown when clicking outside
            document.addEventListener('click', (e) => {
                if (!addTilesBtn.contains(e.target) && !addTilesMenu.contains(e.target)) {
                    addTilesMenu.style.display = 'none';
                }
            });
        }

        // Setup column picker
        this.setupColumnPicker();

        // Setup tile-level config panels
        this.setupAccountsTileConfig();
    }

    /**
     * The lock and the number of columns as they were left. The page is wired
     * up before the settings arrive, so this runs again once they have.
     */
    applySavedLayoutSettings() {
        this.app.dashboardLocked = this.settings.dashboard_locked !== 'false'; // Default to locked
        this.gridColumns = parseInt(this.app.settings?.dashboard_grid_columns) || 3;
        this.updateDashboardLockUI();
        document.querySelectorAll('#dashboard-columns-picker .columns-btn').forEach(btn => {
            btn.classList.toggle('active', parseInt(btn.dataset.cols) === this.gridColumns);
        });
    }

    setupColumnPicker() {
        const picker = document.getElementById('dashboard-columns-picker');
        if (!picker) return;

        // Highlight current column count
        picker.querySelectorAll('.columns-btn').forEach(btn => {
            btn.classList.toggle('active', parseInt(btn.dataset.cols) === this.gridColumns);
            btn.onclick = () => {
                const cols = parseInt(btn.dataset.cols);
                this.gridColumns = cols;

                picker.querySelectorAll('.columns-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');

                this._saveSettings({ dashboard_grid_columns: cols.toString() });

                // Update Gridstack column count (respects the mobile 1-column override)
                if (this.gridstack) {
                    this._applyResponsiveColumns();
                }

                // Resize charts after layout change
                requestAnimationFrame(() => this.resizeAllCharts());
            };
        });
    }

    /**
     * Whether tiles can be dragged right now. Never on a touch screen:
     * gridstack takes a swipe anywhere on a tile as a drag, so the page
     * would hardly scroll while unlocked. The toolbar's Move earlier / Move
     * later buttons reorder tiles there instead.
     */
    _tilesDraggable() {
        return !this.dashboardLocked && !window.matchMedia?.('(hover: none)').matches;
    }

    async toggleDashboardLock() {
        this.app.dashboardLocked = !this.app.dashboardLocked;

        // Update UI immediately
        this.updateDashboardLockUI();

        // Update Gridstack static mode
        if (this.gridstack) {
            if (this._tilesDraggable()) {
                this.gridstack.enable();
            } else {
                this.gridstack.disable();
            }
        }

        // Toggle hero tile drag-and-drop
        if (this._tilesDraggable()) {
            this.setupHeroDragAndDrop();
        } else {
            this.teardownHeroDragAndDrop();
        }

        // Save state to backend
        try {
            await this._saveSettings({
                dashboard_locked: this.app.dashboardLocked.toString()
            });
        } catch (error) {
            console.error('Failed to save lock state:', error);
            showError(t('budget', 'Failed to save dashboard lock state'));
        }
    }

    updateDashboardLockUI() {
        const btn = document.getElementById('toggle-dashboard-lock-btn');
        const btnText = document.getElementById('lock-btn-text');
        const hint = document.getElementById('dashboard-hint');
        const icon = document.getElementById('lock-btn-icon');
        const addTilesDropdown = document.getElementById('add-tiles-dropdown');

        if (!btn || !btnText || !hint) return;

        document.getElementById('dashboard-view')?.classList.toggle('dashboard-locked', !!this.dashboardLocked);
        // Locked is the everyday state, so it gets no banner: just the lock
        // icon. The hint only shows while the tiles can be moved.
        hint.style.display = this.dashboardLocked ? 'none' : '';
        btnText.classList.toggle('visually-hidden', !!this.dashboardLocked);
        const btnLabel = this.dashboardLocked ? t('budget', 'Unlock Dashboard') : t('budget', 'Lock Dashboard');
        btn.setAttribute('aria-label', btnLabel);
        btn.title = btnLabel;

        const lockedSvg = '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path>';
        const unlockedSvg = '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 5-5 5 5 0 0 1 5 5"></path>';

        const columnsPicker = document.getElementById('dashboard-columns-picker');

        if (this.dashboardLocked) {
            // Locked state
            btnText.textContent = t('budget', 'Unlock Dashboard');
            hint.querySelector('span:last-child').textContent = t('budget', 'Dashboard is locked. Click unlock to reorder tiles.');
            if (icon) icon.innerHTML = lockedSvg;
            // Hide Add Tiles button, column picker, and tile settings buttons
            if (addTilesDropdown) addTilesDropdown.style.display = 'none';
            if (columnsPicker) columnsPicker.style.display = 'none';
            document.querySelectorAll('.tile-settings-btn').forEach(b => b.style.display = 'none');
            const tileModal = document.getElementById('tile-settings-modal');
            if (tileModal) tileModal.style.display = 'none';
            // Remove all tile controls
            document.querySelectorAll('.widget-tile-controls').forEach(el => el.remove());
            // Inline selectors removed — settings are in the tile settings modal
            document.querySelectorAll('#dashboard-view .card-select, #dashboard-view .card-header-controls .period-selector').forEach(el => el.style.display = 'none');
        } else {
            // Unlocked state
            btnText.textContent = t('budget', 'Lock Dashboard');
            hint.querySelector('span:last-child').textContent = window.matchMedia?.('(hover: none)').matches
                ? t('budget', 'Use the arrows on each tile to reorder your dashboard')
                : t('budget', 'Drag tiles to reorder your dashboard');
            if (icon) icon.innerHTML = unlockedSvg;
            // Show Add Tiles button, column picker, and tile settings buttons
            if (addTilesDropdown) addTilesDropdown.style.display = 'block';
            if (columnsPicker) columnsPicker.style.display = 'flex';
            document.querySelectorAll('.tile-settings-btn').forEach(b => b.style.display = '');
            // Hide inline selectors when unlocked — use gear icon / settings modal instead
            document.querySelectorAll('#dashboard-view .card-select, #dashboard-view .card-header-controls .period-selector').forEach(el => el.style.display = 'none');
            // Add tile controls to all visible widgets
            this.addTileControls();
        }

        // Update Add Tiles dropdown content
        this.updateAddTilesMenu();

        // Rearranging needs every tile at its real size; viewing doesn't.
        this._compactEmptyTiles();
    }

    addTileControls() {
        // Remove existing controls first
        document.querySelectorAll('.widget-tile-controls').forEach(el => el.remove());

        const addControls = (card, category) => {
            const widgetId = card.dataset.widgetId;
            if (!widgetId) return;

            const controls = document.createElement('div');
            controls.className = 'widget-tile-controls';

            // Size picker
            const widgetDef = this.findWidgetDef(widgetId);
            const allowedSizes = widgetDef?.allowedSizes;
            if (allowedSizes && allowedSizes.length > 1) {
                const configCategory = category === 'hero' ? 'hero' : 'widgets';
                const currentSize = this.getWidgetSize(widgetId, configCategory);

                const sizePicker = document.createElement('div');
                sizePicker.className = 'tile-size-picker';
                allowedSizes.forEach(size => {
                    const btn = document.createElement('button');
                    btn.className = `size-btn ${size === currentSize ? 'active' : ''}`;
                    btn.dataset.size = size;
                    btn.textContent = size.toUpperCase();
                    btn.title = {
                        xs: t('budget', 'Extra small'),
                        s: t('budget', 'Small'),
                        m: t('budget', 'Medium'),
                        l: t('budget', 'Large'),
                    }[size];
                    // "XS", "M"... read as letters; the full size is the name.
                    btn.setAttribute('aria-label', btn.title);
                    btn.setAttribute('aria-pressed', size === currentSize ? 'true' : 'false');
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        this.changeTileSize(widgetId, size, card);
                        sizePicker.querySelectorAll('.size-btn').forEach(b => {
                            b.classList.remove('active');
                            b.setAttribute('aria-pressed', 'false');
                        });
                        btn.classList.add('active');
                        btn.setAttribute('aria-pressed', 'true');
                    };
                    sizePicker.appendChild(btn);
                });
                controls.appendChild(sizePicker);

                // Divider after size picker
                const div1 = document.createElement('div');
                div1.className = 'tile-controls-divider';
                controls.appendChild(div1);
            }

            // Move earlier / later: the keyboard and touch route to what
            // dragging does, saved the same way a drag is.
            [[-1, t('budget', 'Move earlier'), '\u2190'], [1, t('budget', 'Move later'), '\u2192']].forEach(([dir, label, arrow]) => {
                const moveBtn = document.createElement('button');
                moveBtn.type = 'button';
                moveBtn.className = 'tile-move-btn';
                moveBtn.dataset.direction = String(dir);
                moveBtn.textContent = arrow;
                moveBtn.title = label;
                moveBtn.setAttribute('aria-label', label);
                moveBtn.onclick = (e) => {
                    e.stopPropagation();
                    if (category === 'hero') {
                        this.moveHeroTile(card, dir);
                    } else {
                        this.moveGridTile(card, dir);
                    }
                    moveBtn.focus();
                };
                controls.appendChild(moveBtn);
            });
            const moveDivider = document.createElement('div');
            moveDivider.className = 'tile-controls-divider';
            controls.appendChild(moveDivider);

            // Gear icon (widgets only — hero tiles have no settings, except
            // the runway hero, which opens the setup every runway tile shares,
            // and Low Balance Alert's threshold)
            if (category !== 'hero' || widgetDef?.settingsSchema?.runwaySetup || widgetDef?.settingsSchema?.lowBalanceThreshold) {
                const gearBtn = document.createElement('button');
                gearBtn.className = 'tile-gear-btn';
                gearBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>';
                gearBtn.title = t('budget', 'Tile Settings');
                gearBtn.setAttribute('aria-label', gearBtn.title);
                gearBtn.onclick = (e) => {
                    e.stopPropagation();
                    this.openTileSettingsModal(widgetId, category);
                };
                controls.appendChild(gearBtn);

                // Divider before remove
                const div2 = document.createElement('div');
                div2.className = 'tile-controls-divider';
                controls.appendChild(div2);
            }

            // Remove button
            const removeBtn = document.createElement('button');
            removeBtn.className = 'widget-remove-btn';
            removeBtn.innerHTML = '&times;';
            removeBtn.title = this.isDuplicateInstance(widgetId) ? t('budget', 'Remove tile') : t('budget', 'Hide tile');
            removeBtn.setAttribute('aria-label', removeBtn.title);
            removeBtn.onclick = (e) => {
                e.stopPropagation();
                if (this.isDuplicateInstance(widgetId)) {
                    this.removeWidgetInstance(widgetId);
                } else {
                    this.hideWidget(widgetId, category === 'widget' ? 'widgets' : 'hero');
                }
            };
            controls.appendChild(removeBtn);

            card.style.position = 'relative';
            // First in the card: on a touch screen the CSS takes it out of
            // its corner overlay and lays it above the header (it would
            // otherwise sit on the title, as nothing hides it there)
            card.prepend(controls);
        };

        document.querySelectorAll('.hero-card').forEach(card => addControls(card, 'hero'));
        document.querySelectorAll('.dashboard-card').forEach(card => addControls(card, 'widget'));
    }

    findWidgetDef(widgetId) {
        const baseType = this.getWidgetType(widgetId);
        for (const category of ['hero', 'widgets']) {
            for (const [key, def] of Object.entries(DASHBOARD_WIDGETS[category] || {})) {
                if (key === baseType || def.id === baseType || key === widgetId || def.id === widgetId) return def;
            }
        }
        return null;
    }

    changeTileSize(widgetId, newSize, card) {
        if (!this.dashboardConfig.widgets.sizes) this.dashboardConfig.widgets.sizes = {};
        this.dashboardConfig.widgets.sizes[widgetId] = newSize;

        // Update CSS class (for content styling like XS max-height)
        card.classList.remove('dashboard-tile-xs', 'dashboard-tile-s', 'dashboard-tile-m', 'dashboard-tile-l');
        card.classList.add(`dashboard-tile-${newSize}`);

        // Update Gridstack dimensions
        if (this.gridstack) {
            const mapped = GRIDSTACK_SIZE_MAP[newSize] || { w: 1, h: 4 };
            const w = newSize === 'l' ? (this.gridColumns || 3) : mapped.w;
            const wrapper = card.closest('.grid-stack-item');
            if (wrapper) {
                this.gridstack.update(wrapper, { w, h: mapped.h });
            }
            // A phone shows every tile full width, so keep the new size in
            // the saved layout for a wider screen.
            const saved = this.dashboardConfig.widgets.positions?.[widgetId];
            if (saved && this._gridNarrowed()) {
                saved.w = w;
                saved.h = mapped.h;
            }
        }

        this.saveDashboardVisibility('widgets');

        requestAnimationFrame(() => {
            const canvas = card.querySelector('canvas');
            if (canvas) {
                const chartKeys = Object.keys(this.charts || {});
                for (const key of chartKeys) {
                    if (this.charts[key]?.canvas === canvas) {
                        this.charts[key].resize();
                        break;
                    }
                }
            }
        });
    }

    openTileSettingsModal(widgetId, category) {
        const modal = document.getElementById('tile-settings-modal');
        if (!modal) return;

        const widgetDef = this.findWidgetDef(widgetId);
        const schema = widgetDef?.settingsSchema || {};
        const configCategory = category === 'hero' ? 'hero' : 'widgets';
        const currentSettings = this.dashboardConfig[configCategory]?.tileSettings?.[widgetId] || {};

        // Set title — append instance number for duplicates
        const titleEl = document.getElementById('tile-settings-modal-title');
        if (titleEl) {
            let title = widgetDef?.name || t('budget', 'Tile Settings');
            if (this.isDuplicateInstance(widgetId)) {
                const num = widgetId.split('__')[1];
                title += ` (${num})`;
            }
            titleEl.textContent = title;
        }

        const commonSection = document.getElementById('tile-settings-common');
        const specificSection = document.getElementById('tile-settings-specific');
        const listSection = document.getElementById('tile-settings-modal-list');

        if (commonSection) commonSection.innerHTML = '';
        if (specificSection) specificSection.innerHTML = '';
        if (listSection) listSection.innerHTML = '';

        const fields = [];

        // Date range
        if (schema.dateRange) {
            // Default to the same value the tile actually displays / the indicator shows
            const current = currentSettings.dateRange || this._defaultDateRange(this.getWidgetType(widgetId));
            fields.push(this._dateRangeField(schema, current));
        }

        // Forward horizon (bills tiles look ahead, so a past range never applied)
        if (schema.forwardHorizon) {
            const current = this._tileNumberSetting(widgetId, 'forwardHorizon', formatters.FORWARD_HORIZONS, 30);
            fields.push(this._numberChoiceField(
                'forwardHorizon',
                t('budget', 'Look ahead'),
                formatters.FORWARD_HORIZONS,
                current,
                (n) => n === 30 ? t('budget', 'Next 30 days')
                    : n === 60 ? t('budget', 'Next 60 days')
                        : t('budget', 'Next 90 days'),
            ));
        }

        // Forecast horizon (this tile projects forward, so a past range never applied)
        if (schema.forecastMonths) {
            const current = this._tileNumberSetting(widgetId, 'forecastMonths', formatters.FORECAST_MONTHS, 6);
            fields.push(this._numberChoiceField(
                'forecastMonths',
                t('budget', 'Forecast horizon'),
                formatters.FORECAST_MONTHS,
                current,
                (n) => n === 3 ? t('budget', 'Next 3 months')
                    : n === 6 ? t('budget', 'Next 6 months')
                        : t('budget', 'Next 12 months'),
            ));
        }

        // Years to compare (this tile counts years, not days)
        if (schema.yearsToCompare) {
            const current = this._tileNumberSetting(widgetId, 'yearsToCompare', formatters.YEARS_TO_COMPARE, 2);
            fields.push(this._numberChoiceField(
                'yearsToCompare',
                t('budget', 'Years to compare'),
                formatters.YEARS_TO_COMPARE,
                current,
                (n) => n === 2 ? t('budget', 'Last 2 years')
                    : n === 3 ? t('budget', 'Last 3 years')
                        : t('budget', 'Last 5 years'),
            ));
        }

        // Account selector
        if (schema.accountSelector) {
            const currentAccount = currentSettings.accountId || '';
            let options = `<option value="">${t('budget', 'All Accounts')}</option>`;
            if (this.accounts) {
                this.accounts.forEach(acc => {
                    options += `<option value="${acc.id}" ${currentAccount == acc.id ? 'selected' : ''}>${dom.escapeHtml(acc.name)}</option>`;
                });
            }
            fields.push(`
                <div class="form-group">
                    <label>${t('budget', 'Account')}</label>
                    <select aria-label="${t('budget', 'Account')}" class="tile-setting-input" data-setting="accountId">${options}</select>
                </div>
            `);
        }

        // Exclude shared accounts (checkbox) — scopes this tile to the user's own
        // accounts, dropping accounts shared to them. Only offered on account-scoped
        // tiles (schema.excludeShared) and only useful when shared accounts exist.
        if (schema.excludeShared && Array.isArray(this.accounts) && this.accounts.some(a => a._shared)) {
            const checked = currentSettings.excludeShared || false;
            fields.push(`
                <div class="form-group">
                    <label style="display: flex; align-items: center; gap: 8px; font-weight: normal; cursor: pointer;">
                        <input type="checkbox" class="tile-setting-input" data-setting="excludeShared"
                            style="width: auto; min-height: auto;" ${checked ? 'checked' : ''}>
                        ${t('budget', 'Exclude shared accounts')}
                    </label>
                </div>
            `);
        }

        for (const field of [
            this._excludeSharedBillsField(schema, currentSettings),
            this._showAllOverdueField(schema, currentSettings),
        ]) {
            if (field) fields.push(field);
        }

        // Show legend (checkbox)
        if (schema.showLegend) {
            const checked = currentSettings.showLegend !== false;
            fields.push(`
                <div class="form-group">
                    <label style="display: flex; align-items: center; gap: 8px; font-weight: normal; cursor: pointer;">
                        <input type="checkbox" class="tile-setting-input" data-setting="showLegend"
                            style="width: auto; min-height: auto;" ${checked ? 'checked' : ''}>
                        ${t('budget', 'Show legend')}
                    </label>
                </div>
            `);
        }

        // Top-level categories only
        if (schema.topLevelOnly) {
            const checked = currentSettings.topLevelOnly || false;
            fields.push(`
                <div class="form-group">
                    <label>${t('budget', 'Categories')}</label>
                    <label style="display: flex; align-items: center; gap: 8px; font-weight: normal; cursor: pointer;">
                        <input type="checkbox" class="tile-setting-input" data-setting="topLevelOnly"
                            style="width: auto; min-height: auto;" ${checked ? 'checked' : ''}>
                        ${t('budget', 'Show top-level categories only')}
                    </label>
                </div>
            `);
        }

        // Chart type
        if (schema.chartType && Array.isArray(schema.chartType)) {
            const current = currentSettings.chartType || schema.chartType[0];
            let options = schema.chartType.map(type => {
                const label = type.charAt(0).toUpperCase() + type.slice(1);
                return `<option value="${type}" ${current === type ? 'selected' : ''}>${label}</option>`;
            }).join('');
            fields.push(`
                <div class="form-group">
                    <label>${t('budget', 'Chart Type')}</label>
                    <select aria-label="${t('budget', 'Chart Type')}" class="tile-setting-input" data-setting="chartType">${options}</select>
                </div>
            `);
        }

        // Row count
        if (schema.rowCount) {
            const current = currentSettings.rowCount || schema.rowCount.default || 5;
            fields.push(`
                <div class="form-group">
                    <label>${t('budget', 'Rows to show')}</label>
                    <input aria-label="${t('budget', 'Rows to show')}" type="number" class="tile-setting-input" data-setting="rowCount"
                        value="${current}" min="${schema.rowCount.min || 3}" max="${schema.rowCount.max || 20}">
                </div>
            `);
        }

        // Low Balance Alert threshold: an amount box, so a decimal comma
        // works (#442); never a number field
        if (schema.lowBalanceThreshold) {
            const current = this._lowBalanceThreshold();
            fields.push(`
                <div class="form-group" style="grid-column: 1 / -1;">
                    <label for="tile-setting-low-balance">${t('budget', 'Alert below balance')}</label>
                    <input id="tile-setting-low-balance" type="text" inputmode="decimal" data-amount
                        class="tile-setting-input" data-setting="lowBalanceThreshold" value="${dom.escapeHtml(String(current))}">
                    <p class="tile-config-hint" style="margin-bottom: 0;">${t('budget', "Counts open accounts whose balance is below this amount, in each account's own currency. Leave it at 0 to count overdrawn accounts.")}</p>
                </div>
            `);
        }

        // Display format (hero tiles)
        if (schema.displayFormat && Array.isArray(schema.displayFormat)) {
            const current = currentSettings.displayFormat || schema.displayFormat[0];
            let options = schema.displayFormat.map(fmt => {
                const label = fmt.charAt(0).toUpperCase() + fmt.slice(1);
                return `<option value="${fmt}" ${current === fmt ? 'selected' : ''}>${label}</option>`;
            }).join('');
            fields.push(`
                <div class="form-group">
                    <label>${t('budget', 'Display Format')}</label>
                    <select aria-label="${t('budget', 'Display Format')}" class="tile-setting-input" data-setting="displayFormat">${options}</select>
                </div>
            `);
        }

        // Show change indicator (hero tiles)
        if (schema.showChangeIndicator) {
            const checked = currentSettings.showChangeIndicator !== false;
            fields.push(`
                <div class="form-group">
                    <label>
                        <input type="checkbox" class="tile-setting-input" data-setting="showChangeIndicator" ${checked ? 'checked' : ''}>
                        ${t('budget', 'Show change indicator')}
                    </label>
                </div>
            `);
        }

        // Tiles that bring their own section below rather than a schema field
        const hasOwnSection = ['accounts', 'budgetAlerts'].includes(widgetId) || !!schema.runwaySetup;

        // Render fields
        if (commonSection) {
            if (fields.length > 0) {
                commonSection.innerHTML = fields.join('');
            } else if (!hasOwnSection) {
                commonSection.innerHTML = `<p style="color: var(--color-text-maxcontrast); font-size: 13px;">${t('budget', 'No settings available for this tile.')}</p>`;
            }
        }

        // Accounts tile: render drag-to-reorder list in the list section
        if (widgetId === 'accounts') {
            if (specificSection) {
                specificSection.innerHTML = `<p class="tile-config-hint">${t('budget', 'Drag to reorder. Toggle visibility for each item.')}</p>`;
            }
            this.renderAccountsTileConfigList();
        }

        // Budget Alerts tile: which budgets may alert, and per-category muting
        // (#389). These save as user settings rather than tile settings, so
        // they are wired here instead of through the .tile-setting-input path.
        if (widgetId === 'budgetAlerts') {
            if (specificSection) {
                const { scope } = this.getBudgetAlertFilter();
                // One full-width group: .form-section lays its children out in
                // two columns, which would put the hints beside the checkbox
                specificSection.innerHTML = `
                    <div class="form-group" style="grid-column: 1 / -1;">
                        <label style="display: flex; align-items: center; gap: 8px; font-weight: normal; cursor: pointer;">
                            <input type="checkbox" id="budget-alerts-own-budgets-only"
                                style="width: auto; min-height: auto;" ${scope === 'manual' ? 'checked' : ''}>
                            ${t('budget', 'Only categories with a budget I set')}
                        </label>
                        <p class="tile-config-hint">${t('budget', 'Leaves out the budgets worked out from your bills and recurring income.')}</p>
                        <p class="tile-config-hint" style="margin-bottom: 0;">${t('budget', 'Untick a category to stop it alerting, here and in notifications.')}</p>
                    </div>
                `;

                const scopeInput = document.getElementById('budget-alerts-own-budgets-only');
                if (scopeInput) {
                    scopeInput.onchange = () => {
                        this.saveBudgetAlertFilter({ scope: scopeInput.checked ? 'manual' : 'all' });
                    };
                }
            }
            this.renderBudgetAlertsTileConfigList();
        }

        // Spending by Category: which categories this tile shows (#413). A
        // list of ticks rather than one field, so it's wired like the above.
        if (schema.categoryPicker) {
            if (specificSection) {
                specificSection.innerHTML = `
                    <div class="form-group" style="grid-column: 1 / -1;">
                        <label>${t('budget', 'Categories to show')}</label>
                        <p class="tile-config-hint" style="margin-bottom: 0;">${t('budget', 'Untick a category to leave it off this tile, along with its subcategories. Reports and totals still count it.')}</p>
                    </div>
                `;
            }
            this.renderSpendingTileCategoryList(widgetId);
        }

        // Runway tiles: one setup shared by all of them, saved as user
        // settings, which redraws every runway tile itself
        if (schema.runwaySetup && specificSection) {
            this._useRunwayContext();
            openRunwaySetup(null, specificSection);
        }

        // Wire change handlers (save immediately on change)
        modal.querySelectorAll('.tile-setting-input').forEach(input => {
            input.onchange = () => {
                this.saveTileSetting(widgetId, configCategory, input);
            };
        });

        // Close button
        const closeBtn = document.getElementById('tile-settings-close');
        if (closeBtn) closeBtn.onclick = () => { modal.style.display = 'none'; modal.setAttribute('aria-hidden', 'true'); };

        // Show
        modal.style.display = '';
        modal.setAttribute('aria-hidden', 'false');
    }

    saveTileSetting(widgetId, category, input) {
        const setting = input.dataset.setting;
        let value;
        if (input.type === 'checkbox') {
            value = input.checked;
        } else if (input.type === 'number') {
            value = parseInt(input.value) || 0;
        } else if ('amount' in input.dataset) {
            const amount = parseFloat(input.value);
            value = Number.isFinite(amount) ? amount : 0;
        } else {
            value = input.value;
        }

        // Ensure tileSettings exists
        if (!this.dashboardConfig[category].tileSettings) {
            this.dashboardConfig[category].tileSettings = {};
        }
        if (!this.dashboardConfig[category].tileSettings[widgetId]) {
            this.dashboardConfig[category].tileSettings[widgetId] = {};
        }

        this.dashboardConfig[category].tileSettings[widgetId][setting] = value;
        this.saveDashboardVisibility();

        // Refresh the tile to apply the new setting
        this.refreshTileAfterSettingsChange(widgetId, category);

        // Keep the read-only indicators in sync with the new setting
        if (setting === 'dateRange') {
            this.updateTilePeriodIndicators();
        } else if (setting === 'accountId') {
            this.updateTileAccountIndicators();
        }
    }

    refreshTileAfterSettingsChange(widgetId, _category) {
        const baseType = this.getWidgetType(widgetId);

        // Use instance-aware refresh for duplicable widgets (reads from tileSettings directly)
        if (DUPLICABLE_WIDGETS.includes(baseType)) {
            return this.refreshWidgetInstance(widgetId);
        }

        const refreshMap = {
            'upcomingBills': () => this.updateUpcomingBillsWidget?.(),
            // Stat widgets
            'accounts': () => this.updateAccountsWidget(this._allDashboardAccounts),
            'budgetProgress': () => this.refreshBudgetProgressWidget(widgetId),
            'budgetBreakdown': () => this.refreshBudgetBreakdownWidget(widgetId),
            'topCategories': () => this.refreshTopCategoriesWidget(widgetId),
            // Refetches: the alerts filter is applied server-side, and
            // repainting with no argument would blank the tile (#389)
            'budgetAlerts': () => this.refreshBudgetAlertsWidget(),
            'savingsGoals': () => this.updateSavingsGoalsWidget?.(),
            'projects': () => this.loadProjectsWidget(),
            // Debt widgets
            'debtPayoff': () => this.updateDebtPayoffWidget?.(),
            'debtChart': () => this.renderDebtChartWidget(),
            'debtProgress': () => this.renderDebtProgressWidget(),
            // Phase 2+ widgets. Scoped tiles force a refetch (their settings
            // are applied at fetch time in loadWidgetData) then re-render;
            // repainting the cached data would silently ignore the change.
            'monthlyComparison': () => this.loadWidgetData('monthlyComparison', true).then(() => this.updateMonthlyComparisonWidget?.()),
            'largeTransactions': () => this.loadWidgetData('largeTransactions', true).then(() => this.updateLargeTransactionsWidget?.()),
            'investments': () => this.updateInvestmentsWidget?.(),
            'pensionProjection': () => this.updatePensionProjectionWidget?.(),
            'weeklyTrend': () => this.loadWidgetData('weeklyTrend', true).then(() => this.updateWeeklyTrendWidget?.()),
            'categoryTrends': () => this.loadWidgetData('categoryTrends', true).then(() => this.updateCategoryTrendsWidget?.()),
            'billsDueSoon': () => this.updateBillsDueSoonWidget?.(),
            // Its account is applied at fetch time
            'incomeTracking': () => this.loadWidgetData('incomeTracking', true).then(() => this.updateIncomeTrackingWidget?.()),
            'cashFlowForecast': () => this.loadWidgetData('cashFlowForecast', true).then(() => this.updateCashFlowForecastWidget?.()),
            'yoyComparison': () => this.loadWidgetData('yoyComparison', true).then(() => this.updateYoyComparisonWidget?.()),
            // Hero widgets
            'accountIncome': () => this.updateAccountIncomeHero?.(),
            'accountExpenses': () => this.updateAccountExpensesHero?.(),
            'lowBalanceAlert': () => this.updateLowBalanceAlertHero(),
        };

        const refreshFn = refreshMap[widgetId];
        if (refreshFn) {
            try { refreshFn(); } catch (e) { console.error('Failed to refresh tile', widgetId, e); }
        }

    }


    /**
     * Aggregate subcategory data into parent categories.
     * Works with spending data ({id, name, color, total/amount}) and
     * budget data ({id, categoryName, color, budgeted, spent}).
     * Returns only top-level categories with summed values.
     */
    aggregateToTopLevel(data) {
        if (!data || !Array.isArray(data) || data.length === 0) return data;

        const categories = this.app.categories || [];
        const catById = {};
        const parentMap = {};

        for (const cat of categories) {
            catById[cat.id] = cat;
        }

        const findTopLevel = (catId) => {
            if (parentMap[catId] !== undefined) return parentMap[catId];
            const cat = catById[catId];
            if (!cat || !cat.parentId) {
                parentMap[catId] = catId;
                return catId;
            }
            parentMap[catId] = findTopLevel(cat.parentId);
            return parentMap[catId];
        };

        const aggregated = {};
        for (const item of data) {
            const catId = item.id || item.categoryId;
            const topId = findTopLevel(catId);
            const topCat = catById[topId];

            if (!aggregated[topId]) {
                aggregated[topId] = {
                    ...item,
                    id: topId,
                    categoryId: topId,
                    name: topCat?.name || item.categoryName || item.name,
                    categoryName: topCat?.name || item.categoryName || item.name,
                    color: topCat?.color || item.color,
                    total: 0,
                    amount: 0,
                    count: 0,
                    budgeted: 0,
                    budget: 0,
                    spent: 0,
                    carried: 0,
                };
            }
            aggregated[topId].total += Math.abs(parseFloat(item.total || item.amount || 0));
            aggregated[topId].amount += Math.abs(parseFloat(item.total || item.amount || 0));
            aggregated[topId].count += parseInt(item.count || 1);
            aggregated[topId].budgeted += parseFloat(item.budgeted || item.budget || 0);
            aggregated[topId].budget += parseFloat(item.budgeted || item.budget || 0);
            aggregated[topId].spent += parseFloat(item.spent || 0);
            aggregated[topId].carried += parseFloat(item.carried || 0);
        }

        return Object.values(aggregated);
    }

    resizeAllCharts() {
        const chartKeys = Object.keys(this.charts || {});
        chartKeys.forEach(key => {
            const chart = this.charts[key];
            if (!chart || typeof chart.resize !== 'function') return;
            // Skip charts whose canvas is no longer in the DOM (e.g. the tile
            // was stashed as hidden) — Chart.js resize() throws on detached
            // canvases, and one uncaught throw here left the whole widget grid
            // at opacity 0 ("dashboard only half loads", same class as #273).
            if (!chart.canvas || !chart.canvas.isConnected) return;
            try {
                chart.resize();
            } catch (e) {
                console.warn(`Chart resize failed for ${key}:`, e);
            }
        });
    }

    updateAddTilesMenu() {
        const menuList = document.getElementById('add-tiles-menu-list');
        if (!menuList) return;

        menuList.innerHTML = '';

        // Group tiles by category
        const tilesByCategory = {};

        // Collect hidden hero tiles
        Object.entries(DASHBOARD_WIDGETS.hero).forEach(([key, widget]) => {
            if (!this.dashboardConfig.hero.visibility[key]) {
                const category = widget.category || 'other';
                if (!tilesByCategory[category]) {
                    tilesByCategory[category] = [];
                }
                tilesByCategory[category].push({
                    key,
                    name: widget.name,
                    type: 'hero',
                    size: 'hero'
                });
            }
        });

        // Collect hidden widget tiles
        Object.entries(DASHBOARD_WIDGETS.widgets).forEach(([key, widget]) => {
            if (!this.dashboardConfig.widgets.visibility[key]) {
                const category = widget.category || 'other';
                if (!tilesByCategory[category]) {
                    tilesByCategory[category] = [];
                }
                tilesByCategory[category].push({
                    key,
                    name: widget.name,
                    type: 'widget',
                    size: widget.defaultSize
                });
            }
        });

        // Check if any tiles are hidden
        const totalHidden = Object.values(tilesByCategory).reduce((sum, tiles) => sum + tiles.length, 0);
        if (totalHidden === 0) {
            menuList.innerHTML = `<div class="add-tiles-empty">${t('budget', 'All tiles are visible')}</div>`;
            return;
        }

        // Category display order and labels
        const categoryOrder = [
            { key: 'insights', label: t('budget', 'Insights & Analytics') },
            { key: 'accounts', label: t('budget', 'Accounts') },
            { key: 'budgeting', label: t('budget', 'Budgeting') },
            { key: 'forecasting', label: t('budget', 'Forecasting') },
            { key: 'transactions', label: t('budget', 'Transactions') },
            { key: 'income', label: t('budget', 'Income') },
            { key: 'debts', label: t('budget', 'Debts') },
            { key: 'goals', label: t('budget', 'Goals') },
            { key: 'bills', label: t('budget', 'Bills') },
            { key: 'alerts', label: t('budget', 'Alerts') },
            { key: 'interactive', label: t('budget', 'Interactive') },
            { key: 'other', label: t('budget', 'Other') }
        ];

        // Render tiles grouped by category
        categoryOrder.forEach(({ key, label }) => {
            const tiles = tilesByCategory[key];
            if (!tiles || tiles.length === 0) return;

            // Add category header
            const categoryHeader = document.createElement('div');
            categoryHeader.className = 'add-tiles-category-header';
            categoryHeader.textContent = label;
            menuList.appendChild(categoryHeader);

            // Add tiles in this category
            tiles.forEach(tile => {
                const item = document.createElement('div');
                item.className = 'add-tiles-menu-item';

                // Add size badge for hero tiles
                const sizeBadge = tile.size === 'hero'
                    ? `<span class="tile-size-badge">${t('budget', 'Hero')}</span>`
                    : '';

                item.innerHTML = `
                    <span class="tile-name-wrapper">
                        <span class="tile-name">${tile.name}</span>
                        ${sizeBadge}
                    </span>
                    <button class="add-tile-btn" data-widget-id="${tile.key}" data-category="${tile.type}"
                            aria-label="${t('budget', 'Add {name}', { name: tile.name })}">
                        <span class="icon-add" aria-hidden="true"></span>
                    </button>
                `;
                menuList.appendChild(item);
            });
        });

        // "Add another" section for duplicable widgets that are already visible
        const duplicableItems = [];
        DUPLICABLE_WIDGETS.forEach(widgetType => {
            if (this.dashboardConfig.widgets.visibility[widgetType] !== false && this.countInstances(widgetType) < MAX_INSTANCES) {
                const widgetDef = DASHBOARD_WIDGETS.widgets[widgetType];
                if (widgetDef) {
                    duplicableItems.push({ key: widgetType, name: widgetDef.name });
                }
            }
        });

        if (duplicableItems.length > 0) {
            const dupHeader = document.createElement('div');
            dupHeader.className = 'add-tiles-category-header';
            dupHeader.textContent = t('budget', 'Add Another');
            menuList.appendChild(dupHeader);

            duplicableItems.forEach(tile => {
                const item = document.createElement('div');
                item.className = 'add-tiles-menu-item';
                item.innerHTML = `
                    <span class="tile-name-wrapper">
                        <span class="tile-name">${tile.name}</span>
                        <span class="tile-size-badge">${this.countInstances(tile.key)}/${MAX_INSTANCES}</span>
                    </span>
                    <button class="add-tile-btn add-another-btn" data-widget-type="${tile.key}"
                            aria-label="${t('budget', 'Add {name}', { name: tile.name })}">
                        <span class="icon-add" aria-hidden="true"></span>
                    </button>
                `;
                menuList.appendChild(item);
            });
        }

        // Wire up add buttons
        menuList.querySelectorAll('.add-tile-btn:not(.add-another-btn)').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const widgetId = btn.dataset.widgetId;
                const category = btn.dataset.category;
                this.showWidget(widgetId, category);
            });
        });

        // Wire up "Add another" buttons
        menuList.querySelectorAll('.add-another-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.addWidgetInstance(btn.dataset.widgetType);
            });
        });
    }

    // ===========================
    // Widget Instance Lifecycle
    // ===========================

    /** Create DOM elements for saved duplicate instances (called during load, before Gridstack init) */
    createSavedInstances() {
        const instances = this.dashboardConfig.widgets?.instances || {};
        const gridEl = document.querySelector('.dashboard-grid');
        if (!gridEl) return;

        for (const [instanceId, _widgetType] of Object.entries(instances)) {
            if (this.dashboardConfig.widgets.visibility[instanceId] === false) continue;
            if (this.getWidgetCard(instanceId)) continue; // already exists

            const card = this.createWidgetDOM(instanceId);
            if (card) {
                gridEl.appendChild(card);
            }
        }
    }

    /** Fetch data for all duplicate instances (called after Gridstack init) */
    async refreshAllInstances() {
        const instances = this.dashboardConfig.widgets?.instances || {};
        const refreshes = [];
        for (const instanceId of Object.keys(instances)) {
            if (this.dashboardConfig.widgets.visibility[instanceId] === false) continue;
            refreshes.push(this.refreshWidgetInstance(instanceId));
        }
        await Promise.all(refreshes);
    }

    async addWidgetInstance(widgetType) {
        if (!DUPLICABLE_WIDGETS.includes(widgetType)) return;
        if (this.countInstances(widgetType) >= MAX_INSTANCES) {
            showError(t('budget', 'Maximum of {max} instances reached', { max: MAX_INSTANCES }));
            return;
        }

        const instanceId = this.generateInstanceId(widgetType);

        // Register in config
        if (!this.dashboardConfig.widgets.instances) this.dashboardConfig.widgets.instances = {};
        this.dashboardConfig.widgets.instances[instanceId] = widgetType;

        // Set default visibility and size
        this.dashboardConfig.widgets.visibility[instanceId] = true;
        const defaultSize = DASHBOARD_WIDGETS.widgets[widgetType]?.defaultSize || 'm';
        if (!this.dashboardConfig.widgets.sizes) this.dashboardConfig.widgets.sizes = {};
        this.dashboardConfig.widgets.sizes[instanceId] = defaultSize;

        // Add to order
        if (!this.dashboardConfig.widgets.order) this.dashboardConfig.widgets.order = [];
        this.dashboardConfig.widgets.order.push(instanceId);

        // Create DOM
        const card = this.createWidgetDOM(instanceId);
        if (!card) return;

        const gridEl = document.querySelector('.dashboard-grid');
        if (!gridEl) return;

        // Add to Gridstack
        if (this.gridstack) {
            const mapped = GRIDSTACK_SIZE_MAP[defaultSize] || { w: 2, h: 4 };
            const w = defaultSize === 'l' ? (this.gridColumns || 3) : mapped.w;

            // Build the grid-stack-item wrapper and append to grid
            const wrapper = document.createElement('div');
            wrapper.className = 'grid-stack-item';
            wrapper.setAttribute('gs-id', instanceId);
            wrapper.setAttribute('gs-w', w);
            wrapper.setAttribute('gs-h', mapped.h);
            wrapper.setAttribute('gs-auto-position', 'true');
            const content = document.createElement('div');
            content.className = 'grid-stack-item-content';
            content.appendChild(card);
            wrapper.appendChild(content);
            gridEl.appendChild(wrapper);

            // v12 API: makeWidget registers an existing DOM element with Gridstack
            this.gridstack.makeWidget(wrapper);
        } else {
            gridEl.appendChild(card);
        }

        // Save config
        this._saveGridstackPositions();
        this.saveDashboardVisibility('widgets');

        // Add tile controls if unlocked
        if (!this.dashboardLocked) {
            this.addTileControls();
        }

        // Fetch and render data
        await this.refreshWidgetInstance(instanceId);

        // Show the period and account indicators on the new tile
        this.updateTilePeriodIndicators();
        this.updateTileAccountIndicators();

        // Update menu
        this.updateAddTilesMenu();

        showSuccess(t('budget', 'Tile added'));
    }

    removeWidgetInstance(instanceId) {
        if (!this.isDuplicateInstance(instanceId)) {
            // Base tiles just get hidden
            this.hideWidget(instanceId, 'widgets');
            return;
        }

        // Remove from Gridstack
        if (this.gridstack) {
            const el = document.querySelector(`.grid-stack-item[gs-id="${instanceId}"]`);
            if (el) this.gridstack.removeWidget(el);
        } else {
            const card = this.getWidgetCard(instanceId);
            if (card) card.remove();
        }

        // Destroy chart if exists
        if (this.charts[instanceId]) {
            this.charts[instanceId].destroy();
            delete this.charts[instanceId];
        }

        // Remove from config
        delete this.dashboardConfig.widgets.instances?.[instanceId];
        delete this.dashboardConfig.widgets.visibility?.[instanceId];
        delete this.dashboardConfig.widgets.sizes?.[instanceId];
        delete this.dashboardConfig.widgets.positions?.[instanceId];
        delete this.dashboardConfig.widgets.tileSettings?.[instanceId];

        const orderIdx = this.dashboardConfig.widgets.order?.indexOf(instanceId);
        if (orderIdx > -1) this.dashboardConfig.widgets.order.splice(orderIdx, 1);

        this.saveDashboardVisibility('widgets');
        this.updateAddTilesMenu();

        showSuccess(t('budget', 'Tile removed'));
    }

}
