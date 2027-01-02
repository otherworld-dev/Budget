/**
 * Reports Module - Financial reporting and analysis
 */
import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import Chart from '../../utils/chart.js';
import { color } from 'chart.js/helpers';
import { Flow } from 'chartjs-chart-sankey';
import { showSuccess, showError, showWarning } from '../../utils/notifications.js';
import { confirmDialog, promptDialog } from '../../utils/dialogs.js';
import { setDateValue } from '../../utils/datepicker.js';
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import MultiSelect from '../../utils/multiselect.js';
import { buildMoneyFlows, moneyFlowRows, CENTER_KEY } from './moneyFlow.js';
import { layoutMoneyFlow, MoneyFlowController, SPACINGS, ZOOM } from './moneyFlowLayout.js';
import { apiFetch } from '../../utils/api.js';
import { semanticColour } from '../../utils/amountColours.js';
import { calendarCell, budgetTotalsByMonth } from '../../utils/billsCalendarCell.js';
import { roundMoney } from '../../utils/money.js';

/**
 * A category row's label. The server flags the row for money with no
 * category and leaves its name to us to translate.
 */
const categoryRowName = (row) => (row.uncategorized ? t('budget', 'Uncategorized') : (row.name || ''));

Chart.register(MoneyFlowController, Flow);

/** How this browser last had the Money Flow chart set */
const MONEY_FLOW_VIEW_KEY = 'budget-money-flow-view';

export default class ReportsModule {
    constructor(app) {
        this.app = app;
        this.reportCharts = {};
        this.reportEventListenersSetup = false;
        this.yoyControlsSetup = false;
        this._yoyGenerated = false;
    }

    // Getters for app state
    get accounts() {
        return this.app.accounts;
    }

    get settings() {
        return this.app.settings;
    }

    get allTagSetsForReports() {
        return this.app.allTagSetsForReports;
    }

    set allTagSetsForReports(value) {
        this.app.allTagSetsForReports = value;
    }

    get categories() {
        return this.app.categories;
    }

    // Helper method delegations
    formatCurrency(amount, currency = null) {
        return formatters.formatCurrency(amount, currency, this.settings);
    }

    formatCurrencyCompact(amount, currency = null) {
        return formatters.formatCurrencyCompact(amount, currency, this.settings);
    }

    getPrimaryCurrency() {
        return formatters.getPrimaryCurrency(this.accounts, this.settings);
    }

    /**
     * The currency a report's money is in, as the server sent it: the picked
     * account's own, or the base currency across several currencies.
     */
    getReportCurrency(report) {
        return report?.currency || this.getPrimaryCurrency();
    }

    setupReportEventListeners() {
        // Period preset change
        const presetSelect = document.getElementById('report-period-preset');
        if (presetSelect) {
            presetSelect.addEventListener('change', (e) => {
                const customRange = document.getElementById('custom-date-range');
                if (customRange) {
                    customRange.style.display = e.target.value === 'custom' ? 'flex' : 'none';
                }
                if (e.target.value !== 'custom') {
                    this.setReportDateRange(e.target.value);
                }
            });
        }

        // Generate report button
        const generateBtn = document.getElementById('generate-report-btn');
        if (generateBtn) {
            generateBtn.addEventListener('click', () => this.generateReport());
        }

        // Report type change
        const typeSelect = document.getElementById('report-type');
        if (typeSelect) {
            typeSelect.addEventListener('change', () => this.generateReport());
        }

        // Account multi-select (checklist) — wires its own change handlers (#299)
        this.setupReportAccountMultiselect();

        // Saved reports (#299)
        this.setupSavedReports();

        // Export buttons
        document.getElementById('export-csv-btn')?.addEventListener('click', () => this.exportReport('csv'));
        document.getElementById('export-pdf-btn')?.addEventListener('click', () => this.exportReport('pdf'));

        // Category-by-month report: sort toggle (alphabetical / by total)
        const cmSort = document.getElementById('category-monthly-sort');
        if (cmSort) {
            cmSort.addEventListener('change', (e) => {
                this.categoryMonthlySort = e.target.value;
                this.generateReport();
            });
        }

        this.setupMoneyFlowControls();

        // "Exclude shared accounts" toggle — shown only when the user has shared
        // accounts (see syncExcludeSharedToggle); drives the whole reports page.
        const exclShared = document.getElementById('report-exclude-shared');
        if (exclShared) {
            exclShared.addEventListener('change', (e) => {
                this.excludeShared = e.target.checked;
                this.generateReport();
            });
        }

        // Initialize charts object for reports
        this.reportCharts = {};
    }

    setReportDateRange(preset) {
        const monthStartDay = formatters.reportMonthStartDay(this.settings);
        if (monthStartDay > 1) {
            this.setBudgetMonthReportDateRange(preset, monthStartDay);
            return;
        }

        const now = new Date();
        let startDate, endDate;

        switch (preset) {
            case 'this-month':
                startDate = new Date(now.getFullYear(), now.getMonth(), 1);
                endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);
                break;
            case 'last-3-months':
                startDate = new Date(now.getFullYear(), now.getMonth() - 2, 1);
                endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);
                break;
            case 'ytd':
                startDate = new Date(now.getFullYear(), 0, 1);
                endDate = now;
                break;
            case 'last-year':
                startDate = new Date(now.getFullYear() - 1, 0, 1);
                endDate = new Date(now.getFullYear() - 1, 11, 31);
                break;
            default:
                startDate = new Date(now.getFullYear(), now.getMonth() - 2, 1);
                endDate = now;
        }

        setDateValue('report-start-date', formatters.formatDateForAPI(startDate));
        setDateValue('report-end-date', formatters.formatDateForAPI(endDate));
    }

    /**
     * The presets in whole budget months, when the user chose budget months
     * for the reports (#457). "This Month" as a calendar month would span
     * two budget months: with start day 26, 1-25 October is October's and
     * 26-31 October already November's.
     *
     * @param {string} preset - The period selector's value
     * @param {number} startDay - The budget start day (2-31)
     */
    setBudgetMonthReportDateRange(preset, startDay) {
        const today = formatters.formatDateForAPI(new Date());
        const current = formatters.currentBudgetMonth(startDay);
        const year = parseInt(current.slice(0, 4), 10);
        const range = (first, last) => [
            formatters.budgetMonthRange(first, startDay).start,
            last === null ? today : formatters.budgetMonthRange(last, startDay).end,
        ];

        let startDate, endDate;
        switch (preset) {
            case 'this-month':
                [startDate, endDate] = range(current, current);
                break;
            case 'last-3-months':
                [startDate, endDate] = range(formatters.shiftMonth(current, -2), current);
                break;
            case 'ytd':
                [startDate, endDate] = range(`${year}-01`, null);
                break;
            case 'last-year':
                [startDate, endDate] = range(`${year - 1}-01`, `${year - 1}-12`);
                break;
            default:
                [startDate, endDate] = range(formatters.shiftMonth(current, -2), null);
        }

        setDateValue('report-start-date', startDate);
        setDateValue('report-end-date', endDate);
    }

    async loadReportsView() {
        // Setup event listeners on first load
        if (!this.reportEventListenersSetup) {
            this.setupReportEventListeners();
            this.reportEventListenersSetup = true;
        }

        // Populate account dropdown
        this.populateReportAccountDropdown();

        // Load saved reports list
        await this.loadSavedReports();

        // Load and populate tags dropdown
        await this.loadAllTagsForReports();

        // Reflect the period selector's current value, which persists the user's
        // last choice across reopening the tab. Show the custom-range inputs when
        // a custom range is selected; otherwise generateReport() derives the dates
        // from the preset so the report matches what the selector shows (#300).
        const customRange = document.getElementById('custom-date-range');
        if (customRange) {
            const preset = document.getElementById('report-period-preset')?.value;
            customRange.style.display = preset === 'custom' ? 'flex' : 'none';
        }

        // Generate initial report
        await this.generateReport();
    }

    /** Selected report account IDs (empty = all accounts). #299 */
    getSelectedReportAccountIds() {
        if (!this.accountMultiSelect) return [];
        return this.accountMultiSelect.getValue().map(v => Number(v));
    }

    /** Append the selected account IDs to a URLSearchParams as accountIds[]. */
    appendAccountIds(params) {
        this.getSelectedReportAccountIds().forEach(id => params.append('accountIds[]', id));
        if (this.excludeShared) params.append('excludeShared', '1');
    }

    /** Build a query-string fragment (&accountIds[]=...) for the selected accounts. */
    accountIdsQuery() {
        const ids = this.getSelectedReportAccountIds().map(id => `&accountIds[]=${id}`).join('');
        return ids + (this.excludeShared ? '&excludeShared=1' : '');
    }

    setupReportAccountMultiselect() {
        const wrapper = document.getElementById('report-account-multiselect');
        if (!wrapper) return;
        if (!this.accountMultiSelect) {
            this.accountMultiSelect = new MultiSelect(wrapper, {
                placeholder: t('budget', 'All Accounts'),
                labelledBy: 'report-account-label',
                hasAllOption: true,
                allOptionLabel: t('budget', 'All Accounts'),
                summaryFormatter: (count, selectedValues, optionsList) => {
                    if (count === 0) return t('budget', 'All Accounts');
                    if (count === 1) {
                        const val = selectedValues[0];
                        const opt = optionsList.find(o => String(o.value) === String(val));
                        return opt ? opt.label : t('budget', '1 account');
                    }
                    return t('budget', '{count} accounts', { count });
                },
                onChange: () => this.generateReport()
            });
        }
    }

    /**
     * Show the "Exclude shared accounts" toggle only when the user actually has
     * shared accounts, and keep the checkbox in step with this.excludeShared.
     */
    syncExcludeSharedToggle() {
        const hasShared = Array.isArray(this.accounts) && this.accounts.some(a => a._shared);
        this.excludeShared = hasShared ? !!this.excludeShared : false;
        const wrap = document.getElementById('report-exclude-shared-wrap');
        if (wrap) wrap.style.display = hasShared ? '' : 'none';
        const cb = document.getElementById('report-exclude-shared');
        if (cb) cb.checked = this.excludeShared;
    }

    /**
     * (Re)build the account checklist from this.accounts. The current
     * selection is kept unless `selectedIds` is given (restoring a saved
     * report); ids of accounts that no longer exist are dropped by the widget.
     * The widget is the only holder of the selection — read it through
     * getSelectedReportAccountIds().
     */
    populateReportAccountDropdown(selectedIds = null) {
        this.setupReportAccountMultiselect();

        if (this.accountMultiSelect) {
            const options = (this.accounts || []).map(a => ({ value: a.id, label: a.name }));
            this.accountMultiSelect.setOptions(options);
            if (Array.isArray(selectedIds)) {
                this.accountMultiSelect.setValue(selectedIds);
            }
        }

        this.syncExcludeSharedToggle();
    }

    // ===== Saved reports (#299) =====

    setupSavedReports() {
        const select = document.getElementById('report-saved-select');
        const saveBtn = document.getElementById('report-save-btn');
        const delBtn = document.getElementById('report-delete-saved-btn');
        if (select && !select.dataset.wired) {
            select.dataset.wired = '1';
            select.addEventListener('change', () => this.onSavedReportSelect());
        }
        if (saveBtn && !saveBtn.dataset.wired) {
            saveBtn.dataset.wired = '1';
            saveBtn.addEventListener('click', () => this.saveCurrentReport());
        }
        if (delBtn && !delBtn.dataset.wired) {
            delBtn.dataset.wired = '1';
            delBtn.addEventListener('click', () => this.deleteSavedReport());
        }
    }

    async loadSavedReports() {
        try {
            const reports = await apiFetch('/apps/budget/api/reports/saved').catch(() => null);
            if (!reports) return;
            this.savedReports = reports;
            this.renderSavedReportsSelect();
        } catch (e) {
            console.error('Failed to load saved reports:', e);
        }
    }

    renderSavedReportsSelect(selectedId = '') {
        const select = document.getElementById('report-saved-select');
        if (!select) return;
        const reports = Array.isArray(this.savedReports) ? this.savedReports : [];
        select.innerHTML = `<option value="">${t('budget', 'Saved reports…')}</option>`;
        reports.forEach(r => {
            const opt = document.createElement('option');
            opt.value = r.id;
            opt.textContent = r.name;
            select.appendChild(opt);
        });
        select.value = selectedId ? String(selectedId) : '';
        const delBtn = document.getElementById('report-delete-saved-btn');
        if (delBtn) delBtn.disabled = !select.value;
    }

    /** Capture the current report filter state for saving. */
    getReportConfig() {
        const preset = document.getElementById('report-period-preset')?.value || 'last-3-months';
        const config = {
            reportType: document.getElementById('report-type')?.value || 'summary',
            periodPreset: preset,
            accountIds: this.getSelectedReportAccountIds(),
            tagIds: this.selectedReportTags ? Array.from(this.selectedReportTags) : [],
            includeUntagged: document.getElementById('report-include-untagged')?.checked || false,
            yoyComparisonType: document.getElementById('yoy-comparison-type')?.value || 'years',
            yoyYears: document.getElementById('yoy-years')?.value || '3',
            yoyMonth: document.getElementById('yoy-month')?.value || '',
            categoryMonthlySort: this.categoryMonthlySort || 'alpha',
            excludeShared: !!this.excludeShared,
        };
        if (preset === 'custom') {
            config.startDate = document.getElementById('report-start-date')?.value || '';
            config.endDate = document.getElementById('report-end-date')?.value || '';
        }
        return config;
    }

    /** Apply a saved config to the controls, then run the report. */
    applyReportConfig(config) {
        if (!config) return;
        const setVal = (id, val) => { const el = document.getElementById(id); if (el && val != null) el.value = val; };

        setVal('report-type', config.reportType);
        // NB: don't dispatch a synthetic 'change' here — its only listener is
        // generateReport(), which would fire with stale scope before excludeShared
        // and account selection are restored below. The generateReport() at the end
        // regenerates once all state is in place.

        const preset = config.periodPreset || 'last-3-months';
        setVal('report-period-preset', preset);
        const customRange = document.getElementById('custom-date-range');
        if (preset === 'custom') {
            if (customRange) customRange.style.display = '';
            if (config.startDate) setDateValue('report-start-date', config.startDate);
            if (config.endDate) setDateValue('report-end-date', config.endDate);
        } else {
            if (customRange) customRange.style.display = 'none';
            this.setReportDateRange(preset);
        }

        // Restore account selection (then re-render the checklist)
        this.excludeShared = !!config.excludeShared; // checkbox synced by populateReportAccountDropdown
        this.populateReportAccountDropdown(Array.isArray(config.accountIds) ? config.accountIds : []);

        // Restore tags
        this.selectedReportTags = new Set(Array.isArray(config.tagIds) ? config.tagIds : []);
        this.populateReportTagsDropdown();
        const inc = document.getElementById('report-include-untagged');
        if (inc) inc.checked = !!config.includeUntagged;

        // Report-specific options
        setVal('yoy-comparison-type', config.yoyComparisonType);
        setVal('yoy-years', config.yoyYears);
        if (config.yoyMonth) setVal('yoy-month', config.yoyMonth);
        if (config.categoryMonthlySort) {
            this.categoryMonthlySort = config.categoryMonthlySort;
            setVal('category-monthly-sort', config.categoryMonthlySort);
        }

        this.generateReport();
    }

    async saveCurrentReport() {
        const name = await promptDialog(t('budget', 'Name this report:'));
        if (name === null) return;
        if (!name.trim()) {
            showWarning(t('budget', 'Please enter a name for the report'));
            return;
        }
        try {
            const data = await apiFetch('/apps/budget/api/reports/saved', {
                method: 'POST',
                body: { name: name.trim(), config: this.getReportConfig() },
                errorMessage: t('budget', 'Failed to save report'),
            });
            showSuccess(t('budget', 'Report saved'));
            await this.loadSavedReports();
            this.renderSavedReportsSelect(data.id);
        } catch (e) {
            showError(e.message || t('budget', 'Failed to save report'));
        }
    }

    onSavedReportSelect() {
        const select = document.getElementById('report-saved-select');
        const delBtn = document.getElementById('report-delete-saved-btn');
        if (delBtn) delBtn.disabled = !select?.value;
        if (!select?.value) return;
        const report = (this.savedReports || []).find(r => String(r.id) === select.value);
        if (report) this.applyReportConfig(report.config);
    }

    async deleteSavedReport() {
        const select = document.getElementById('report-saved-select');
        const id = select?.value;
        if (!id) return;
        const report = (this.savedReports || []).find(r => String(r.id) === id);
        if (!await confirmDialog(t('budget', 'Delete saved report "{name}"?', { name: report?.name || '' }), { destructive: true })) return;
        try {
            await apiFetch(`/apps/budget/api/reports/saved/${id}`, { method: 'DELETE' });
            showSuccess(t('budget', 'Saved report deleted'));
            await this.loadSavedReports();
        } catch (e) {
            showError(t('budget', 'Failed to delete saved report'));
        }
    }

    async loadAllTagsForReports() {
        try {
            const failed = Symbol('failed');
            const [tagSets, globalTags] = await Promise.all([
                apiFetch('/apps/budget/api/tag-sets').catch(() => failed),
                apiFetch('/apps/budget/api/tags/global').catch(() => failed)
            ]);

            if (tagSets !== failed) {
                this.allTagSetsForReports = tagSets;
            }

            if (globalTags !== failed) {
                if (globalTags.length > 0) {
                    this.allTagSetsForReports = this.allTagSetsForReports || [];
                    this.allTagSetsForReports.unshift({
                        id: 'global',
                        name: t('budget', 'Tags'),
                        tags: globalTags
                    });
                }
            }

            this.populateReportTagsDropdown();
        } catch (error) {
            console.error('Failed to load tags for reports:', error);
        }
    }

    populateReportTagsDropdown() {
        const container = document.getElementById('report-tags-filter');
        if (!container) return;

        // Remove previous document-level close listener to prevent stacking
        if (this._closeTagDropdown) {
            document.removeEventListener('click', this._closeTagDropdown);
            this._closeTagDropdown = null;
        }

        container.innerHTML = '';

        if (!this.allTagSetsForReports || this.allTagSetsForReports.length === 0) {
            container.innerHTML = `<div style="padding: 8px; color: var(--color-text-lighter); font-style: italic;">${t('budget', 'No tags available')}</div>`;
            return;
        }

        // Track selected tags
        this.selectedReportTags = this.selectedReportTags || new Set();

        // Create input field
        const input = document.createElement('input');
        input.type = 'text';
        input.id = 'report-tags-input';
        input.className = 'tags-autocomplete-input';
        input.placeholder = t('budget', 'Type to filter tags...');

        // Create dropdown
        const dropdown = document.createElement('div');
        dropdown.className = 'tags-autocomplete-dropdown';
        dropdown.style.display = 'none';

        container.appendChild(input);
        container.appendChild(dropdown);

        // Build flat list of all tags
        const allTags = [];
        this.allTagSetsForReports.forEach(tagSet => {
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

        // Render dropdown function
        const renderDropdown = (filter = '') => {
            const filtered = filter
                ? allTags.filter(tg =>
                    tg.name.toLowerCase().includes(filter.toLowerCase()) ||
                    tg.tagSetName.toLowerCase().includes(filter.toLowerCase())
                )
                : allTags;

            // Group by tag set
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
                    const isSelected = this.selectedReportTags.has(tag.id);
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

        // Event listeners
        input.addEventListener('focus', () => renderDropdown(input.value));
        input.addEventListener('input', () => renderDropdown(input.value));

        // Handle tag selection on mousedown (Safari/WebKit may suppress click
        // events on non-interactive elements inside absolutely positioned containers
        // when mousedown default is prevented, so we handle selection here instead)
        dropdown.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();

            const item = e.target.closest('.tags-autocomplete-item');
            if (item) {
                const tagId = parseInt(item.dataset.tagId);
                const clickedTag = allTags.find(tg => tg.id === tagId);
                if (!clickedTag) return;

                // Remove other tags from same tag set (single selection per set)
                const tagsFromSameSet = allTags.filter(tg => tg.tagSetId === clickedTag.tagSetId);
                tagsFromSameSet.forEach(tg => {
                    if (tg.id !== tagId) {
                        this.selectedReportTags.delete(tg.id);
                    }
                });

                // Toggle selection
                if (this.selectedReportTags.has(tagId)) {
                    this.selectedReportTags.delete(tagId);
                } else {
                    this.selectedReportTags.add(tagId);
                }

                renderDropdown(input.value);
            }
        });

        // Prevent clicks inside dropdown from closing it via document handler
        dropdown.addEventListener('click', (e) => {
            e.stopPropagation();
        });

        // Close dropdown when clicking outside
        this._closeTagDropdown = (e) => {
            if (!container.contains(e.target)) {
                dropdown.style.display = 'none';
            }
        };

        document.addEventListener('click', this._closeTagDropdown);
    }

    async generateReport() {
        const reportType = document.getElementById('report-type')?.value || 'summary';

        // The Money Flow diagram has no server-side export — the export
        // endpoint's type switch doesn't know it, so the buttons would fail
        // with an opaque error. Hide them for this type (#366).
        const exportable = reportType !== 'moneyflow';
        const csvBtn = document.getElementById('export-csv-btn');
        const pdfBtn = document.getElementById('export-pdf-btn');
        if (csvBtn) csvBtn.style.display = exportable ? '' : 'none';
        if (pdfBtn) pdfBtn.style.display = exportable ? '' : 'none';

        // The Bills Calendar has its own Year and Account: Period, the
        // account checklist and the tag filter did nothing for it, yet stayed
        // on screen (#399). css/style.css hides them for it by this attribute.
        const controls = document.querySelector('.reports-controls');
        if (controls) controls.dataset.reportType = reportType;

        // Keep the date range in step with the period selector so the report
        // always matches the shown period (the selector persists the user's last
        // choice on reopen); a custom range keeps its own dates (#300).
        const periodPreset = document.getElementById('report-period-preset')?.value || 'last-3-months';
        if (periodPreset !== 'custom') {
            this.setReportDateRange(periodPreset);
        }

        const startDate = document.getElementById('report-start-date')?.value;
        const endDate = document.getElementById('report-end-date')?.value;

        // Get selected tags from dropdown state
        const selectedTags = this.selectedReportTags ? Array.from(this.selectedReportTags) : [];

        // Get include untagged checkbox
        const includeUntaggedCheckbox = document.getElementById('report-include-untagged');
        const includeUntagged = includeUntaggedCheckbox ? includeUntaggedCheckbox.checked : true;

        // Show loading
        const loadingEl = document.getElementById('report-loading');
        if (loadingEl) loadingEl.style.display = 'flex';

        // Hide all report sections
        document.querySelectorAll('.report-section').forEach(el => el.style.display = 'none');

        try {
            const params = new URLSearchParams({
                startDate,
                endDate
            });
            // Multi-select account scope (#299)
            this.appendAccountIds(params);

            // Add tag filters if any tags are selected
            if (selectedTags.length > 0) {
                selectedTags.forEach(tagId => {
                    params.append('tagIds[]', tagId);
                });
                // Only add includeUntagged if tags are selected (otherwise it's irrelevant)
                params.append('includeUntagged', includeUntagged.toString());
            }

            switch (reportType) {
                case 'summary':
                    await this.generateSummaryReport(params);
                    break;
                case 'spending':
                    await this.generateSpendingReport(params);
                    break;
                case 'income-expense':
                    await this.generateIncomeExpenseReport(params);
                    break;
                case 'cashflow':
                    await this.generateCashFlowReport(params);
                    break;
                case 'moneyflow':
                    await this.generateMoneyFlowReport(params);
                    break;
                case 'yoy':
                    this.showYoYReport();
                    // Re-run the comparison so control changes (date range,
                    // accounts, exclude-shared) re-scope an already-shown YoY
                    // report; first selection still waits for the Compare click.
                    if (this._yoyGenerated) this.generateYoYComparison();
                    break;
                case 'bills-calendar':
                    this.showBillsCalendarReport();
                    break;
                case 'category-monthly':
                    await this.generateCategoryMonthlyReport(params);
                    break;
            }
        } catch (error) {
            console.error('Failed to generate report:', error);
            showError(t('budget', 'Failed to generate report'));
        } finally {
            if (loadingEl) loadingEl.style.display = 'none';
        }
    }

    async generateSummaryReport(params) {
        const data = await apiFetch(`/apps/budget/api/reports/summary-comparison?${params}`);

        const section = document.getElementById('report-summary');
        if (section) section.style.display = 'block';

        const currency = this.getReportCurrency(data);
        const totals = data.totals || {};
        const comparison = data.comparison?.changes || {};

        // Update summary cards
        this.updateReportCard('report-total-income', totals.totalIncome, currency, 'report-income-change', comparison.income);
        this.updateReportCard('report-total-expenses', totals.totalExpenses, currency, 'report-expenses-change', comparison.expenses, false);
        this.updateReportCard('report-net-income', totals.netIncome, currency, 'report-net-change', comparison.netIncome);

        // Savings rate
        const savingsRateEl = document.getElementById('report-savings-rate');
        if (savingsRateEl && totals.totalIncome > 0) {
            const rate = ((totals.netIncome / totals.totalIncome) * 100).toFixed(1);
            savingsRateEl.textContent = `${rate}%`;
        } else if (savingsRateEl) {
            savingsRateEl.textContent = '--';
        }

        // Render trend chart
        this.renderReportTrendChart(data.trends, currency);

        // Render accounts table
        this.renderReportAccountsTable(data.accounts || [], currency);
    }

    updateReportCard(valueId, value, currency, changeId, change, moreIsBetter = true) {
        const valueEl = document.getElementById(valueId);
        if (valueEl) {
            valueEl.textContent = this.formatCurrency(value || 0, currency);
        }

        const changeEl = document.getElementById(changeId);
        if (changeEl && change) {
            const arrow = change.direction === 'up' ? '↑' : change.direction === 'down' ? '↓' : '';
            const better = change.direction === (moreIsBetter ? 'up' : 'down');
            const colorClass = arrow ? (better ? 'positive' : 'negative') : '';
            changeEl.innerHTML = `${arrow} ${t('budget', '{percentage}% vs prior period', { percentage: change.percentage })}`;
            changeEl.className = `summary-change ${colorClass}`;
        } else if (changeEl) {
            changeEl.innerHTML = '';
        }
    }

    renderReportTrendChart(trends, currency) {
        const canvas = document.getElementById('report-trend-chart');
        if (!canvas || !trends) return;
        formatters.showMonthGroupingNote(document.getElementById('report-trend-month-note'), trends.monthStartDay || 1);

        if (this.reportCharts.trend) {
            this.reportCharts.trend.destroy();
        }

        const ctx = canvas.getContext('2d');

        this.reportCharts.trend = new Chart(ctx, {
            type: 'bar',
            data: {
                // Y-m keys formatted in the user's language; the English
                // labels only if the server did not send them
                labels: Array.isArray(trends.months) && trends.months.length
                    ? trends.months.map(m => formatters.formatYearMonth(m))
                    : (trends.labels || []),
                datasets: [
                    {
                        label: t('budget', 'Income'),
                        data: trends.income || [],
                        backgroundColor: semanticColour('positive', 'rgba(46, 125, 50, 0.7)', 0.7),
                        borderColor: semanticColour('positive', 'rgba(46, 125, 50, 1)', 1),
                        borderWidth: 1
                    },
                    {
                        label: t('budget', 'Expenses'),
                        data: trends.expenses || [],
                        backgroundColor: semanticColour('negative', 'rgba(198, 40, 40, 0.7)', 0.7),
                        borderColor: semanticColour('negative', 'rgba(198, 40, 40, 1)', 1),
                        borderWidth: 1
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { position: 'top' },
                    tooltip: {
                        callbacks: {
                            label: (context) => `${context.dataset.label}: ${this.formatCurrency(context.raw, currency)}`
                        }
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        ticks: {
                            callback: (value) => this.formatCurrencyCompact(value, currency)
                        }
                    }
                }
            }
        });
    }

    renderReportAccountsTable(accounts, currency) {
        const tbody = document.querySelector('#report-accounts-table tbody');
        if (!tbody) return;

        tbody.innerHTML = accounts.map(account => {
            // Each account reports its amounts in its own currency (the backend
            // keeps native values per account); fall back to the report currency.
            const accountCurrency = account.currency || currency;
            return `
            <tr>
                <td>${dom.escapeHtml(account.name)}</td>
                <td class="text-right positive">${this.formatCurrency(account.income || 0, accountCurrency)}</td>
                <td class="text-right negative">${this.formatCurrency(account.expenses || 0, accountCurrency)}</td>
                <td class="text-right ${(account.net || 0) >= 0 ? 'positive' : 'negative'}">${this.formatCurrency(account.net || 0, accountCurrency)}</td>
                <td class="text-right">${this.formatCurrency(account.balance || 0, accountCurrency)}</td>
            </tr>
        `;
        }).join('');
    }

    async generateSpendingReport(params) {
        const [categoryData, vendorData] = await Promise.all([
            apiFetch(`/apps/budget/api/reports/spending?${params}&groupBy=category`),
            apiFetch(`/apps/budget/api/reports/spending?${params}&groupBy=vendor`)
        ]);

        const section = document.getElementById('report-spending');
        if (section) section.style.display = 'block';

        const currency = this.getReportCurrency(categoryData);
        const totalSpending = categoryData.totals?.amount || 0;

        // Render category chart
        this.renderReportSpendingChart(categoryData.data || [], totalSpending, currency, {
            dateFrom: params.get('startDate') || '',
            dateTo: params.get('endDate') || '',
            // What the slices counted, for the list a click on one opens
            report: {
                accountIds: params.getAll('accountIds[]'),
                excludeShared: params.has('excludeShared'),
                tagIds: params.getAll('tagIds[]').map(Number),
                includeUntagged: params.get('includeUntagged') === 'true',
            },
        });

        // Render category table
        this.renderReportCategoryTable(categoryData.data || [], totalSpending, currency);

        // Render vendor table
        this.renderReportVendorTable(vendorData.data || [], currency);
    }

    renderReportSpendingChart(data, totalSpending, currency, range = null) {
        const canvas = document.getElementById('report-spending-chart');
        if (!canvas) return;

        if (this.reportCharts.spending) {
            this.reportCharts.spending.destroy();
        }

        const ctx = canvas.getContext('2d');
        const sortedData = [...data].sort((a, b) => b.total - a.total).slice(0, 10);

        const defaultColors = [
            '#4CAF50', '#2196F3', '#FF9800', '#9C27B0', '#F44336',
            '#00BCD4', '#FFEB3B', '#795548', '#607D8B', '#E91E63'
        ];
        const colors = sortedData.map((d, i) => d.color || defaultColors[i % defaultColors.length]);

        // Slice click → transactions view filtered to that category and the
        // report's date range (#317). Account scope carries over only when
        // the report is limited to exactly one account — the transactions
        // filter is single-account.
        const selectedAccounts = this.getSelectedReportAccountIds();
        const singleAccountId = selectedAccounts.length === 1 ? selectedAccounts[0] : '';

        this.reportCharts.spending = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: sortedData.map(d => categoryRowName(d)),
                datasets: [{
                    data: sortedData.map(d => d.total),
                    backgroundColor: colors,
                    borderWidth: 2,
                    borderColor: '#fff'
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                cutout: '60%',
                onClick: (event, elements) => {
                    if (!elements || elements.length === 0) return;
                    const item = sortedData[elements[0].index];
                    if (!item) return;
                    this.app.openTransactionsForCategory(item.id ?? item.categoryId ?? null, {
                        dateFrom: range?.dateFrom || '',
                        dateTo: range?.dateTo || '',
                        accountId: singleAccountId,
                        report: range?.report || {},
                    });
                },
                onHover: (event, elements) => {
                    const target = event.native?.target;
                    if (target) target.style.cursor = elements.length ? 'pointer' : 'default';
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: (context) => {
                                const value = context.raw;
                                const pct = totalSpending > 0 ? ((value / totalSpending) * 100).toFixed(1) : 0;
                                return `${context.label}: ${this.formatCurrency(value, currency)} (${pct}%)`;
                            },
                            footer: () => t('budget', 'Click to view transactions')
                        }
                    }
                }
            }
        });

        // Render custom legend
        this.renderSpendingLegend(sortedData, totalSpending, 'report-spending-legend', currency);
    }

    renderSpendingLegend(data, totalSpending, containerId, currency) {
        const container = document.getElementById(containerId);
        if (!container) return;

        const defaultColors = [
            '#4CAF50', '#2196F3', '#FF9800', '#9C27B0', '#F44336',
            '#00BCD4', '#FFEB3B', '#795548', '#607D8B', '#E91E63'
        ];

        container.innerHTML = data.slice(0, 8).map((item, i) => {
            const pct = totalSpending > 0 ? ((item.total / totalSpending) * 100).toFixed(1) : 0;
            const color = item.color || defaultColors[i % defaultColors.length];
            return `
                <div class="spending-legend-item">
                    <span class="spending-legend-color" style="background: ${dom.escapeHtml(color)}"></span>
                    <span class="spending-legend-name">${dom.escapeHtml(categoryRowName(item))}</span>
                    <span class="spending-legend-value">${this.formatCurrency(item.total, currency)}</span>
                    <span class="spending-legend-pct">${pct}%</span>
                </div>
            `;
        }).join('');
    }

    renderReportCategoryTable(data, totalSpending, currency) {
        const tbody = document.querySelector('#report-categories-table tbody');
        if (!tbody) return;

        const sortedData = [...data].sort((a, b) => b.total - a.total);

        tbody.innerHTML = sortedData.map(cat => {
            const pct = totalSpending > 0 ? ((cat.total / totalSpending) * 100).toFixed(1) : 0;
            return `
                <tr>
                    <td>
                        <span class="category-color" style="background: ${dom.escapeHtml(cat.color || '#888')}"></span>
                        ${dom.escapeHtml(categoryRowName(cat))}
                    </td>
                    <td class="text-right">${this.formatCurrency(cat.total, currency)}</td>
                    <td class="text-right">${pct}%</td>
                    <td class="text-right">${cat.count}</td>
                </tr>
            `;
        }).join('');
    }

    /**
     * Income and expenses for the period, each by category, in two tables plus
     * a net line — the shape a club treasurer needs at year end (#344).
     */
    async generateIncomeExpenseReport(params) {
        const data = await apiFetch(`/apps/budget/api/reports/income-expense?${params}`);

        const section = document.getElementById('report-income-expense');
        if (section) section.style.display = 'block';

        const currency = this.getReportCurrency(data);
        this.renderIncomeExpenseTable('#report-income-table tbody', data.income?.data || [], currency);
        this.renderIncomeExpenseTable('#report-expenses-table tbody', data.expenses?.data || [], currency);

        const totalsBody = document.querySelector('#report-income-expense-totals tbody');
        if (totalsBody) {
            const totals = data.totals || {};
            const net = totals.net || 0;
            totalsBody.innerHTML = `
                <tr>
                    <td>${dom.escapeHtml(t('budget', 'Total Income'))}</td>
                    <td class="text-right">${this.formatCurrency(totals.income || 0, currency)}</td>
                </tr>
                <tr>
                    <td>${dom.escapeHtml(t('budget', 'Total Expenses'))}</td>
                    <td class="text-right">${this.formatCurrency(totals.expenses || 0, currency)}</td>
                </tr>
                <tr class="${net < 0 ? 'negative' : 'positive'}">
                    <td><strong>${dom.escapeHtml(t('budget', 'Net'))}</strong></td>
                    <td class="text-right"><strong>${this.formatCurrency(net, currency)}</strong></td>
                </tr>
            `;
        }
    }

    renderIncomeExpenseTable(selector, data, currency) {
        const tbody = document.querySelector(selector);
        if (!tbody) return;

        if (data.length === 0) {
            tbody.innerHTML = `<tr><td colspan="3">${dom.escapeHtml(t('budget', 'Nothing in this period'))}</td></tr>`;
            return;
        }

        const sorted = [...data].sort((a, b) => b.total - a.total);
        tbody.innerHTML = sorted.map(item => `
            <tr>
                <td>
                    <span class="category-color" style="background: ${dom.escapeHtml(item.color || '#888')}"></span>
                    ${dom.escapeHtml(categoryRowName(item))}
                </td>
                <td class="text-right">${this.formatCurrency(item.total, currency)}</td>
                <td class="text-right">${item.count || 0}</td>
            </tr>
        `).join('');
    }

    renderReportVendorTable(data, currency) {
        const tbody = document.querySelector('#report-vendors-table tbody');
        if (!tbody) return;

        tbody.innerHTML = data.map(vendor => `
            <tr>
                <td>${dom.escapeHtml(vendor.name)}</td>
                <td class="text-right">${this.formatCurrency(vendor.total, currency)}</td>
                <td class="text-right">${vendor.count}</td>
            </tr>
        `).join('');
    }

    async generateCashFlowReport(params) {
        const data = await apiFetch(`/apps/budget/api/reports/cashflow?${params}`);

        const section = document.getElementById('report-cashflow');
        if (section) section.style.display = 'block';

        const currency = this.getReportCurrency(data);
        const averages = data.averageMonthly || {};

        // Update average cards
        const avgIncomeEl = document.getElementById('report-avg-income');
        const avgExpensesEl = document.getElementById('report-avg-expenses');
        const avgNetEl = document.getElementById('report-avg-net');

        if (avgIncomeEl) avgIncomeEl.textContent = this.formatCurrency(averages.income || 0, currency);
        if (avgExpensesEl) avgExpensesEl.textContent = this.formatCurrency(averages.expenses || 0, currency);
        if (avgNetEl) avgNetEl.textContent = this.formatCurrency(averages.net || 0, currency);

        // Render chart
        formatters.showMonthGroupingNote(document.getElementById('report-cashflow-month-note'), data.period?.monthStartDay || 1);
        this.renderCashFlowChart(data.data || [], currency);

        // Render table
        this.renderCashFlowTable(data.data || [], currency);
    }

    async generateCategoryMonthlyReport(params) {
        const sort = this.categoryMonthlySort || 'alpha';
        const data = await apiFetch(`/apps/budget/api/reports/categories/monthly?${params}&sort=${sort}`);

        const section = document.getElementById('report-category-monthly');
        if (section) section.style.display = 'block';

        // Keep the sort control in sync with the active sort
        const sortSel = document.getElementById('category-monthly-sort');
        if (sortSel && sortSel.value !== sort) sortSel.value = sort;

        formatters.showMonthGroupingNote(document.getElementById('category-monthly-month-note'), data.period?.monthStartDay || 1);
        this.renderCategoryMonthlyMatrix(data);
    }

    renderCategoryMonthlyMatrix(data) {
        const container = document.getElementById('category-monthly-table');
        if (!container) return;

        const months = data.period?.months || [];
        const currency = this.getReportCurrency(data);
        const rows = data.rows || [];

        if (rows.length === 0 || months.length === 0) {
            container.innerHTML = `<div class="empty-state"><p>${t('budget', 'No data for the selected period.')}</p></div>`;
            return;
        }

        const monthLabel = (m) => {
            const d = new Date(`${m}-01T00:00:00`);
            return isNaN(d.getTime()) ? m : d.toLocaleDateString(formatters.userLocale(), { month: 'short', year: '2-digit' });
        };
        const cell = (v) => {
            const val = v || 0;
            if (val === 0) return '<td class="text-right cm-zero">—</td>';
            const cls = val < 0 ? 'negative' : 'positive';
            return `<td class="text-right ${cls}">${dom.escapeHtml(this.formatCurrency(val, currency))}</td>`;
        };

        const headCells = months.map(m => `<th class="text-right">${dom.escapeHtml(monthLabel(m))}</th>`).join('');
        const bodyRows = rows.map(row => {
            const indent = (row.depth || 0) * 16;
            const monthCells = months.map(m => cell(row.monthly?.[m])).join('');
            const name = categoryRowName(row);
            return `<tr class="${row.isParent ? 'cm-parent' : ''}">
                <td class="cm-name" style="padding-left:${8 + indent}px">${dom.escapeHtml(name)}</td>
                ${monthCells}
                ${cell(row.total)}
            </tr>`;
        }).join('');

        const totals = data.totals || {};
        const totalCells = months.map(m => cell(totals.monthly?.[m])).join('');
        const totalRow = `<tr class="cm-total">
            <td class="cm-name">${t('budget', 'Net total')}</td>
            ${totalCells}
            ${cell(totals.total)}
        </tr>`;

        const notice = data.mixedCurrency
            ? `<div class="report-hint cm-currency-notice">${dom.escapeHtml(t('budget', 'You have accounts in more than one currency. Amounts are summed in their original currency without conversion.'))}</div>`
            : '';

        container.innerHTML = `
            ${notice}
            <div class="cm-table-scroll">
                <table class="report-table category-monthly-matrix">
                    <thead>
                        <tr>
                            <th class="cm-name">${t('budget', 'Category')}</th>
                            ${headCells}
                            <th class="text-right">${t('budget', 'Overall')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${bodyRows}
                        ${totalRow}
                    </tbody>
                </table>
            </div>`;
    }

    renderCashFlowChart(data, currency) {
        const canvas = document.getElementById('report-cashflow-chart');
        if (!canvas) return;

        if (this.reportCharts.cashflow) {
            this.reportCharts.cashflow.destroy();
        }

        const ctx = canvas.getContext('2d');

        this.reportCharts.cashflow = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: data.map(d => this.formatReportMonthLabel(d.month)),
                datasets: [
                    {
                        label: t('budget', 'Income'),
                        data: data.map(d => d.income),
                        backgroundColor: semanticColour('positive', 'rgba(46, 125, 50, 0.7)', 0.7),
                        borderColor: semanticColour('positive', 'rgba(46, 125, 50, 1)', 1),
                        borderWidth: 1,
                        order: 2
                    },
                    {
                        label: t('budget', 'Expenses'),
                        data: data.map(d => d.expenses),
                        backgroundColor: semanticColour('negative', 'rgba(198, 40, 40, 0.7)', 0.7),
                        borderColor: semanticColour('negative', 'rgba(198, 40, 40, 1)', 1),
                        borderWidth: 1,
                        order: 2
                    },
                    {
                        label: t('budget', 'Net Cash Flow'),
                        data: data.map(d => d.net),
                        borderColor: 'rgba(33, 150, 243, 1)',
                        backgroundColor: 'rgba(33, 150, 243, 0.1)',
                        borderWidth: 2,
                        type: 'line',
                        tension: 0.3,
                        pointRadius: 4,
                        fill: true,
                        order: 1
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                    mode: 'index',
                    intersect: false
                },
                plugins: {
                    legend: { position: 'top' },
                    tooltip: {
                        callbacks: {
                            label: (context) => `${context.dataset.label}: ${this.formatCurrency(context.raw, currency)}`
                        }
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        ticks: {
                            callback: (value) => this.formatCurrencyCompact(value, currency)
                        }
                    }
                }
            }
        });
    }

    renderCashFlowTable(data, currency) {
        const tbody = document.querySelector('#report-cashflow-table tbody');
        if (!tbody) return;

        let cumulative = 0;
        tbody.innerHTML = data.map(row => {
            cumulative += row.net;
            return `
                <tr>
                    <td>${this.formatReportMonthLabel(row.month)}</td>
                    <td class="text-right positive">${this.formatCurrency(row.income, currency)}</td>
                    <td class="text-right negative">${this.formatCurrency(row.expenses, currency)}</td>
                    <td class="text-right ${row.net >= 0 ? 'positive' : 'negative'}">${this.formatCurrency(row.net, currency)}</td>
                    <td class="text-right ${cumulative >= 0 ? 'positive' : 'negative'}">${this.formatCurrency(cumulative, currency)}</td>
                </tr>
            `;
        }).join('');
    }

    /**
     * Money Flow (Sankey) report (#366): income categories on the left flow
     * into a central "Cash Flow" node, which fans out on the right into
     * expense parent categories and their subcategories, with the gap
     * becoming a Surplus or Deficit node. The Income & Expenses report's
     * figures feed the pure transform in moneyFlow.js, so the dates,
     * accounts and tags chosen apply here as they do there and the surplus
     * is the one Cash Flow gives.
     */
    async generateMoneyFlowReport(params) {
        const [report, freshCategories] = await Promise.all([
            apiFetch(`/apps/budget/api/reports/income-expense?${params}`),
            // The transform filters every spending row by its category's
            // type, so a category the app-level list doesn't know yet (made
            // after page load, or by another client) would silently drop its
            // flows. Fetch the list fresh; fall back to app state on failure.
            apiFetch('/apps/budget/api/categories').catch(() => null)
        ]);

        const categories = freshCategories ?? (this.categories || []);

        const section = document.getElementById('report-moneyflow');
        if (section) section.style.display = 'block';

        const rows = moneyFlowRows(report, categories);
        this.renderMoneyFlowChart(buildMoneyFlows(rows.income, rows.expenses, categories), this.getReportCurrency(report));
    }

    /** Order, spacing and zoom of the Money Flow chart (#519), kept in this browser. */
    moneyFlowView() {
        if (!this._moneyFlowView) {
            let saved = {};
            try {
                saved = JSON.parse(localStorage.getItem(MONEY_FLOW_VIEW_KEY)) || {};
            } catch {
                // Unreadable or blocked storage: start from the defaults
            }
            const zoom = Number(saved.zoom);
            this._moneyFlowView = {
                order: saved.order === 'alpha' ? 'alpha' : 'amount',
                spacing: Object.hasOwn(SPACINGS, saved.spacing ?? '') ? saved.spacing : 'normal',
                zoom: zoom >= ZOOM.min && zoom <= ZOOM.max ? zoom : 1,
            };
        }
        return this._moneyFlowView;
    }

    setMoneyFlowView(change) {
        this._moneyFlowView = { ...this.moneyFlowView(), ...change };
        try {
            localStorage.setItem(MONEY_FLOW_VIEW_KEY, JSON.stringify(this._moneyFlowView));
        } catch {
            // Still applies until the page is reloaded
        }
        if (this._moneyFlowData) this.renderMoneyFlowChart(...this._moneyFlowData);
    }

    setupMoneyFlowControls() {
        const on = (id, event, handler) => document.getElementById(id)?.addEventListener(event, handler);
        const zoomBy = (step) => this.setMoneyFlowView({
            zoom: Math.min(ZOOM.max, Math.max(ZOOM.min, this.moneyFlowView().zoom + step)),
        });
        on('moneyflow-order', 'change', (e) => this.setMoneyFlowView({ order: e.target.value }));
        on('moneyflow-spacing', 'change', (e) => this.setMoneyFlowView({ spacing: e.target.value }));
        on('moneyflow-zoom-out', 'click', () => zoomBy(-ZOOM.step));
        on('moneyflow-zoom-in', 'click', () => zoomBy(ZOOM.step));
        on('moneyflow-zoom-reset', 'click', () => this.setMoneyFlowView({ zoom: 1 }));
    }

    showMoneyFlowView({ order, spacing, zoom }) {
        const set = (id, props) => Object.assign(document.getElementById(id) || {}, props);
        set('moneyflow-order', { value: order });
        set('moneyflow-spacing', { value: spacing });
        set('moneyflow-zoom-reset', { textContent: `${Math.round(zoom * 100)}%` });
        set('moneyflow-zoom-out', { disabled: zoom <= ZOOM.min });
        set('moneyflow-zoom-in', { disabled: zoom >= ZOOM.max });
    }

    renderMoneyFlowChart(result, currency) {
        this._moneyFlowData = [result, currency];
        const canvas = document.getElementById('report-moneyflow-chart');
        const chartContainer = document.getElementById('report-moneyflow-chart-container');
        const emptyEl = document.getElementById('report-moneyflow-empty');
        const controls = document.getElementById('moneyflow-controls');
        if (!canvas) return;

        if (this.reportCharts.moneyflow) {
            this.reportCharts.moneyflow.destroy();
            this.reportCharts.moneyflow = null;
        }

        const flows = Array.isArray(result?.flows) ? result.flows : [];
        const hasFlows = flows.length > 0;
        if (emptyEl) emptyEl.style.display = hasFlows ? 'none' : '';
        if (chartContainer) chartContainer.style.display = hasFlows ? '' : 'none';
        if (controls) controls.style.display = hasFlows ? '' : 'none';
        if (!hasFlows) return;

        const { labels, colors } = result;

        // Each node's own amount is its total inflow, or -- for a pure source
        // node like an income category or the deficit node, which has no
        // inflow -- its total outflow.
        const nodeAmount = (key) => {
            const inflow = flows.filter(f => f.to === key).reduce((sum, f) => sum + f.flow, 0);
            if (inflow > 0) return inflow;
            return flows.filter(f => f.from === key).reduce((sum, f) => sum + f.flow, 0);
        };

        const displayLabels = {};
        Object.keys(labels || {}).forEach(key => {
            const name = labels[key];
            displayLabels[key] = key === CENTER_KEY
                ? name
                : `${name} — ${this.formatCurrency(nodeAmount(key), currency)}`;
        });

        const textColor = getComputedStyle(document.documentElement).getPropertyValue('--color-main-text').trim() || '#222';
        const borderColor = getComputedStyle(document.documentElement).getPropertyValue('--color-border').trim() || '#999';

        const ctx = canvas.getContext('2d');
        const view = this.moneyFlowView();
        const { zoom } = view;
        this.showMoneyFlowView(view);
        const padding = { left: 12, right: 12, top: 28 * zoom, bottom: 16 };
        const layout = layoutMoneyFlow(flows, { ...view, labels, minHeight: 440 });
        const font = { family: Chart.defaults.font.family, size: 12 * zoom };
        // A band thinner than its name would strike it through
        const backdrop = color(getComputedStyle(chartContainer).backgroundColor).alpha(0.75).rgbString();
        const labelBackgrounds = {};
        Object.keys(displayLabels).forEach(key => {
            if (nodeAmount(key) * layout.scale < font.size * 1.5) labelBackgrounds[key] = backdrop;
        });

        // As tall as the categories need, and wide enough for the longest
        // name to fit between two columns. What doesn't fit the page scrolls.
        ctx.font = `${font.size}px ${font.family}`;
        const longest = Math.max(...Object.values(displayLabels).map(label => ctx.measureText(label).width));
        const columnWidth = Math.min(longest, 300 * zoom) + 48 * zoom;
        const height = Math.ceil(layout.height + padding.top + padding.bottom);
        const minWidth = Math.ceil(columnWidth * (layout.columns - 1));
        const sizer = canvas.parentElement;
        sizer.style.height = `${height}px`;
        sizer.style.width = `${Math.max(100, zoom * 100)}%`;
        sizer.style.minWidth = `${minWidth}px`;
        // Browsers draw nothing on a canvas past about 16,000 pixels a side
        const devicePixelRatio = Math.min(window.devicePixelRatio || 1, 16000 / Math.max(height, sizer.clientWidth));

        this.reportCharts.moneyflow = new Chart(ctx, {
            type: 'moneyFlow',
            data: {
                datasets: [{
                    label: t('budget', 'Money Flow'),
                    data: flows,
                    colorFrom: (c) => colors[c.dataset.data[c.dataIndex].from] || '#888',
                    colorTo: (c) => colors[c.dataset.data[c.dataIndex].to] || '#888',
                    colorMode: 'gradient',
                    labels: displayLabels,
                    moneyFlowLayout: layout,
                    // Every band one column long, so they stay in order
                    modeX: 'even',
                    // The center's name goes above it, clear of the next column's
                    nodeLabels: { color: textColor, font, position: { [CENTER_KEY]: 'top' }, backgroundColor: labelBackgrounds, borderRadius: 4 },
                    borderColor,
                    borderWidth: 1,
                    nodeWidth: 14 * zoom
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                devicePixelRatio,
                // Keep edge labels off the container walls
                layout: { padding },
                // The exact range: left to itself the scale rounds it up,
                // which left up to half of the chart empty
                scales: {
                    x: { max: layout.columns - 1 },
                    y: { max: layout.height / layout.scale }
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: (context) => {
                                const raw = context.raw;
                                const fromLabel = labels?.[raw.from] || raw.from;
                                const toLabel = labels?.[raw.to] || raw.to;
                                return `${fromLabel} → ${toLabel}: ${this.formatCurrency(raw.flow, currency)}`;
                            }
                        }
                    }
                }
            }
        });
    }

    formatReportMonthLabel(yearMonth) {
        if (!yearMonth) return '';
        const [year, month] = yearMonth.split('-');
        const date = new Date(year, month - 1);
        return date.toLocaleDateString(formatters.userLocale(), { month: 'short', year: 'numeric' });
    }

    // ==========================================
    // Year over Year Report Functions
    // ==========================================

    showYoYReport() {
        const section = document.getElementById('report-yoy');
        if (section) section.style.display = 'block';

        // Setup YoY controls if not already done
        if (!this.yoyControlsSetup) {
            this.setupYoYControls();
            this.yoyControlsSetup = true;

            // Default the month to the current month, but only on first setup so a
            // user's chosen month isn't reset when the view is re-shown/re-fetched.
            const monthSelect = document.getElementById('yoy-month');
            if (monthSelect) {
                monthSelect.value = new Date().getMonth() + 1;
            }
        }
    }

    setupYoYControls() {
        const comparisonType = document.getElementById('yoy-comparison-type');
        const generateBtn = document.getElementById('generate-yoy-btn');
        const monthSelect = document.querySelector('.yoy-month-select');

        if (comparisonType) {
            comparisonType.addEventListener('change', (e) => {
                if (monthSelect) {
                    monthSelect.style.display = e.target.value === 'month' ? '' : 'none';
                }
            });
        }

        if (generateBtn) {
            generateBtn.addEventListener('click', () => this.generateYoYComparison());
        }
    }

    async generateYoYComparison() {
        this._yoyGenerated = true;
        const comparisonType = document.getElementById('yoy-comparison-type')?.value || 'years';
        const years = document.getElementById('yoy-years')?.value || 3;
        const month = document.getElementById('yoy-month')?.value || new Date().getMonth() + 1;

        // Show loading
        const loadingEl = document.getElementById('report-loading');
        if (loadingEl) loadingEl.style.display = 'flex';

        // Hide all YoY sections
        document.getElementById('yoy-summary')?.style.setProperty('display', 'none');
        document.getElementById('yoy-chart-container')?.style.setProperty('display', 'none');
        document.getElementById('yoy-category-table-container')?.style.setProperty('display', 'none');

        try {
            const accountParam = this.accountIdsQuery(); // multi-select account scope (#299)
            let endpoint;
            switch (comparisonType) {
                case 'month':
                    endpoint = `/apps/budget/api/yoy/month?month=${month}&years=${years}${accountParam}`;
                    break;
                case 'categories':
                    endpoint = `/apps/budget/api/yoy/categories?years=${years}${accountParam}`;
                    break;
                default:
                    endpoint = `/apps/budget/api/yoy/years?years=${years}${accountParam}`;
            }

            const data = await apiFetch(endpoint);

            if (comparisonType === 'categories') {
                this.displayYoYCategories(data);
            } else {
                this.displayYoYComparison(data);
            }

        } catch (error) {
            console.error('Failed to generate YoY comparison:', error);
            showError(t('budget', 'Failed to generate comparison'));
        } finally {
            if (loadingEl) loadingEl.style.display = 'none';
        }
    }

    displayYoYComparison(data) {
        const currency = this.getReportCurrency(data);
        const summaryEl = document.getElementById('yoy-summary');
        const cardsEl = document.getElementById('yoy-year-cards');
        const chartContainer = document.getElementById('yoy-chart-container');
        const chartTitle = document.getElementById('yoy-chart-title');

        if (!summaryEl || !cardsEl) return;

        summaryEl.style.display = '';
        if (chartContainer) chartContainer.style.display = '';

        // Build year cards
        cardsEl.innerHTML = data.years.map(year => {
            const changeHtml = year.incomeChange !== undefined ? `
                <div class="yoy-change-indicators">
                    <span class="yoy-change ${year.incomeChange >= 0 ? 'positive' : 'negative'}">
                        ${t('budget', 'Income')}: ${year.incomeChange >= 0 ? '+' : ''}${year.incomeChange?.toFixed(1) || '0'}%
                    </span>
                    <span class="yoy-change ${year.expenseChange <= 0 ? 'positive' : 'negative'}">
                        ${t('budget', 'Expenses')}: ${year.expenseChange >= 0 ? '+' : ''}${year.expenseChange?.toFixed(1) || '0'}%
                    </span>
                </div>
            ` : '';

            return `
                <div class="yoy-year-card ${year.isCurrent ? 'current-year' : ''}">
                    <div class="yoy-year-header">
                        <span class="yoy-year-label">${year.year}${year.isCurrent ? ` (${t('budget', 'YTD')})` : ''}</span>
                        ${year.monthName ? `<span class="yoy-month-label">${year.monthName}</span>` : ''}
                    </div>
                    <div class="yoy-year-stats">
                        <div class="yoy-stat">
                            <span class="yoy-stat-label">${t('budget', 'Income')}</span>
                            <span class="yoy-stat-value positive">${this.formatCurrency(year.income, currency)}</span>
                        </div>
                        <div class="yoy-stat">
                            <span class="yoy-stat-label">${t('budget', 'Expenses')}</span>
                            <span class="yoy-stat-value negative">${this.formatCurrency(year.expenses, currency)}</span>
                        </div>
                        <div class="yoy-stat">
                            <span class="yoy-stat-label">${t('budget', 'Savings')}</span>
                            <span class="yoy-stat-value ${year.savings >= 0 ? 'positive' : 'negative'}">${this.formatCurrency(year.savings, currency)}</span>
                        </div>
                    </div>
                    ${changeHtml}
                </div>
            `;
        }).join('');

        // Update chart title
        if (chartTitle) {
            chartTitle.textContent = data.type === 'month'
                ? t('budget', '{monthName} - Year over Year Comparison', { monthName: data.monthName })
                : t('budget', 'Annual Income & Expenses');
        }

        // Render chart
        this.renderYoYChart(data.years, currency);
    }

    renderYoYChart(years, currency) {
        const canvas = document.getElementById('yoy-chart');
        if (!canvas) return;

        if (this.reportCharts.yoy) {
            this.reportCharts.yoy.destroy();
        }

        const ctx = canvas.getContext('2d');

        this.reportCharts.yoy = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: years.map(y => y.year.toString()),
                datasets: [
                    {
                        label: t('budget', 'Income'),
                        data: years.map(y => y.income),
                        backgroundColor: semanticColour('positive', 'rgba(46, 125, 50, 0.7)', 0.7),
                        borderColor: semanticColour('positive', 'rgba(46, 125, 50, 1)', 1),
                        borderWidth: 1
                    },
                    {
                        label: t('budget', 'Expenses'),
                        data: years.map(y => y.expenses),
                        backgroundColor: semanticColour('negative', 'rgba(198, 40, 40, 0.7)', 0.7),
                        borderColor: semanticColour('negative', 'rgba(198, 40, 40, 1)', 1),
                        borderWidth: 1
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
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
                        beginAtZero: true,
                        ticks: {
                            callback: (value) => this.formatCurrencyCompact(value, currency)
                        }
                    }
                }
            }
        });
    }

    displayYoYCategories(data) {
        const tableContainer = document.getElementById('yoy-category-table-container');
        const headerRow = document.getElementById('yoy-category-header');
        const tbody = document.getElementById('yoy-category-body');

        if (!tableContainer || !headerRow || !tbody) return;

        tableContainer.style.display = '';
        const currency = this.getReportCurrency(data);

        // Build header with year columns
        const years = data.categories[0]?.years || [];
        headerRow.innerHTML = `<th>${t('budget', 'Category')}</th>` +
            years.map(y => `<th class="text-right">${y.year}</th>`).join('') +
            `<th class="text-right">${t('budget', 'Change')}</th>`;

        // Build table rows
        tbody.innerHTML = data.categories.map(cat => {
            const changeHtml = cat.change !== null
                ? `<span class="${cat.change <= 0 ? 'positive' : 'negative'}">${cat.change >= 0 ? '+' : ''}${cat.change.toFixed(1)}%</span>`
                : t('budget', 'N/A');

            return `
                <tr>
                    <td>${dom.escapeHtml(cat.name)}</td>
                    ${cat.years.map(y => `<td class="text-right">${this.formatCurrency(y.spending, currency)}</td>`).join('')}
                    <td class="text-right">${changeHtml}</td>
                </tr>
            `;
        }).join('');
    }

    async exportReport(format) {
        const reportType = document.getElementById('report-type')?.value || 'summary';

        try {
            let blob;

            if (reportType === 'yoy') {
                blob = await this.exportYoYReport(format);
            } else if (reportType === 'bills-calendar') {
                blob = await this.exportBillsCalendarReport(format);
            } else {
                blob = await this.exportStandardReport(format, reportType);
            }

            const filename = `${reportType}_report_${formatters.getTodayDateString()}.${format}`;

            // Trigger download
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);

            showSuccess(t('budget', 'Report exported as {format}', { format: format.toUpperCase() }));
        } catch (error) {
            console.error('Export failed:', error);
            showError(t('budget', 'Failed to export report'));
        }
    }

    async exportStandardReport(format, reportType) {
        const startDate = document.getElementById('report-start-date')?.value;
        const endDate = document.getElementById('report-end-date')?.value;
        const tagIds = this.selectedReportTags ? Array.from(this.selectedReportTags) : [];

        return apiFetch('/apps/budget/api/reports/export', {
            method: 'POST',
            body: {
                type: reportType,
                format,
                startDate,
                endDate,
                accountIds: this.getSelectedReportAccountIds(), // multi-select scope (#299)
                excludeShared: !!this.excludeShared,
                ...(tagIds.length && {
                    tagIds,
                    includeUntagged: document.getElementById('report-include-untagged')?.checked ?? true,
                })
            },
            responseType: 'blob',
        });
    }

    async exportYoYReport(format) {
        const comparisonType = document.getElementById('yoy-comparison-type')?.value || 'years';
        const years = document.getElementById('yoy-years')?.value || 3;
        const month = document.getElementById('yoy-month')?.value || new Date().getMonth() + 1;

        return apiFetch('/apps/budget/api/yoy/export', {
            method: 'POST',
            body: {
                comparisonType,
                format,
                years: parseInt(years),
                month: parseInt(month),
                accountIds: this.getSelectedReportAccountIds(), // multi-select scope (#299)
                excludeShared: !!this.excludeShared
            },
            responseType: 'blob',
        });
    }

    async exportBillsCalendarReport(format) {
        const year = document.getElementById('bills-calendar-year')?.value || new Date().getFullYear();
        const billStatus = document.getElementById('bills-calendar-status')?.value || 'active';
        const includeTransfers = document.getElementById('bills-calendar-include-transfers')?.checked || false;
        const accountId = document.getElementById('bills-calendar-account')?.value || '';
        const includeBudgets = document.getElementById('bills-calendar-include-budgets')?.checked || false;

        return apiFetch('/apps/budget/api/bills/export-calendar', {
            method: 'POST',
            body: {
                format,
                year: parseInt(year),
                billStatus,
                includeTransfers: includeTransfers.toString(),
                includeBudgets: includeBudgets.toString(),
                ...(accountId && { accountId: parseInt(accountId) })
            },
            responseType: 'blob',
        });
    }

    // ==========================================
    // Bills Calendar Report Functions
    // ==========================================

    showBillsCalendarReport() {
        const section = document.getElementById('report-bills-calendar');
        if (section) section.style.display = 'block';

        // Setup controls if not already done
        if (!this.billsCalendarControlsSetup) {
            this.setupBillsCalendarControls();
            this.billsCalendarControlsSetup = true;
        }

        // Populate year dropdown
        this.populateBillsCalendarYears();

        // Populate account dropdown
        this.populateBillsCalendarAccountDropdown();

        // Auto-generate on first load (like other reports)
        this.generateBillsCalendar();
    }

    populateBillsCalendarAccountDropdown() {
        const dropdown = document.getElementById('bills-calendar-account');
        if (!dropdown) return;

        // Rebuilt each time the report is shown, for accounts added since;
        // the account the user picked stays picked (#399)
        const picked = dropdown.value;
        dropdown.innerHTML = '';
        const allOption = document.createElement('option');
        allOption.value = '';
        allOption.textContent = t('budget', 'All Accounts');
        dropdown.appendChild(allOption);

        if (Array.isArray(this.accounts)) {
            this.accounts.forEach(account => {
                const option = document.createElement('option');
                option.value = account.id;
                option.textContent = account.name;
                dropdown.appendChild(option);
            });
        }
        if ([...dropdown.options].some(o => o.value === picked)) {
            dropdown.value = picked;
        }
    }

    setupBillsCalendarControls() {
        const generateBtn = document.getElementById('generate-bills-calendar-btn');
        const viewSelect = document.getElementById('bills-calendar-view');
        const accountSelect = document.getElementById('bills-calendar-account');
        const yearSelect = document.getElementById('bills-calendar-year');
        const statusSelect = document.getElementById('bills-calendar-status');
        const transfersCheckbox = document.getElementById('bills-calendar-include-transfers');
        const budgetsCheckbox = document.getElementById('bills-calendar-include-budgets');

        if (generateBtn) {
            generateBtn.addEventListener('click', () => this.generateBillsCalendar());
        }

        // Auto-regenerate when any filter changes
        if (accountSelect) accountSelect.addEventListener('change', () => this.generateBillsCalendar());
        if (yearSelect) yearSelect.addEventListener('change', () => this.generateBillsCalendar());
        if (statusSelect) statusSelect.addEventListener('change', () => this.generateBillsCalendar());
        if (transfersCheckbox) transfersCheckbox.addEventListener('change', () => this.generateBillsCalendar());
        if (budgetsCheckbox) budgetsCheckbox.addEventListener('change', () => this.generateBillsCalendar());

        // Switching the view only swapped the containers, and the heatmap
        // stayed empty until Generate was pressed (#399): draw the chosen
        // view from the report already loaded, or load it
        if (viewSelect) {
            viewSelect.addEventListener('change', () => {
                if (this.billsCalendarData) {
                    this.renderBillsCalendarView(this.billsCalendarData);
                } else {
                    this.generateBillsCalendar();
                }
            });
        }
    }

    populateBillsCalendarYears() {
        const yearSelect = document.getElementById('bills-calendar-year');
        if (!yearSelect) return;

        const currentYear = new Date().getFullYear();
        // Generate Report shows the calendar again, and put a user looking
        // at another year back on this one (#399)
        const picked = Number(yearSelect.value) || currentYear;
        yearSelect.innerHTML = '';

        // 2 past, current, 5 future
        for (let year = currentYear - 2; year <= currentYear + 5; year++) {
            const option = document.createElement('option');
            option.value = year;
            option.textContent = year;
            yearSelect.appendChild(option);
        }
        yearSelect.value = String(picked >= currentYear - 2 && picked <= currentYear + 5 ? picked : currentYear);
    }

    async generateBillsCalendar() {
        const year = document.getElementById('bills-calendar-year')?.value || new Date().getFullYear();
        const billStatus = document.getElementById('bills-calendar-status')?.value || 'active';
        const includeTransfers = document.getElementById('bills-calendar-include-transfers')?.checked || false;
        const accountId = document.getElementById('bills-calendar-account')?.value || '';
        const includeBudgets = document.getElementById('bills-calendar-include-budgets')?.checked || false;

        // Budgets have no account, and are never inactive bills: the server
        // leaves them out then, and the hint says why (#459)
        const budgetHint = document.getElementById('bills-calendar-budget-hint');
        if (budgetHint) {
            budgetHint.style.display = includeBudgets && (accountId || billStatus === 'inactive') ? '' : 'none';
        }

        // Show loading
        const loadingEl = document.getElementById('report-loading');
        if (loadingEl) loadingEl.style.display = 'flex';

        try {
            const params = new URLSearchParams({
                year: year.toString(),
                billStatus,
                includeTransfers: includeTransfers.toString(),
                includeBudgets: includeBudgets.toString(),
                ...(accountId && { accountId })
            });

            const data = await apiFetch(`/apps/budget/api/bills/annual-overview?${params}`);
            this.billsCalendarData = data;

            // Render monthly totals chart
            this.renderBillsCalendarChart(data.monthlyTotals, data.bills);
            document.getElementById('bills-calendar-chart-container').style.display = '';

            this.renderBillsCalendarView(data);
        } catch (error) {
            console.error('Failed to generate bills calendar:', error);
            showError(t('budget', 'Failed to generate bills calendar'));
        } finally {
            if (loadingEl) loadingEl.style.display = 'none';
        }
    }

    /** The table or the heatmap, whichever View is set to, and only that one shown. */
    renderBillsCalendarView(data) {
        const view = document.getElementById('bills-calendar-view')?.value || 'table';
        const tableContainer = document.getElementById('bills-calendar-table-container');
        const heatmapContainer = document.getElementById('bills-calendar-heatmap-container');

        if (view === 'table') {
            this.renderBillsCalendarTable(data.bills, data.monthlyTotals, data.account || null, data.projectedBalance || null, data.projectedFlows || null);
        } else {
            this.renderBillsCalendarHeatmap(data.bills, data.monthlyTotals);
        }
        if (tableContainer) tableContainer.style.display = view === 'table' ? '' : 'none';
        if (heatmapContainer) heatmapContainer.style.display = view === 'table' ? 'none' : '';
    }

    renderBillsCalendarChart(monthlyTotals, rows = []) {
        const canvas = document.getElementById('bills-calendar-chart');
        if (!canvas) return;

        if (this.reportCharts.billsCalendar) {
            this.reportCharts.billsCalendar.destroy();
        }

        const ctx = canvas.getContext('2d');
        const currency = this.getPrimaryCurrency();

        const months = Array.from({ length: 12 }, (_, i) => formatters.monthName(i + 1, 'short'));
        // Budgets put in the calendar (#459) are stacked on the bills in a
        // bar of their own, so the estimate never reads as a bill
        const decimals = formatters.currencyDecimals(currency, this.settings);
        const budgets = budgetTotalsByMonth(rows, decimals);
        const hasBudgets = Object.values(budgets).some(amount => amount !== 0);
        const data = [];
        const budgetData = [];
        for (let i = 1; i <= 12; i++) {
            data.push(hasBudgets ? roundMoney((monthlyTotals[i] || 0) - budgets[i], decimals) : (monthlyTotals[i] || 0));
            budgetData.push(budgets[i]);
        }

        const datasets = [{
            label: hasBudgets ? t('budget', 'Bills') : t('budget', 'Total Bills'),
            data: data,
            backgroundColor: semanticColour('negative', 'rgba(198, 40, 40, 0.7)', 0.7),
            borderColor: semanticColour('negative', 'rgba(198, 40, 40, 1)', 1),
            borderWidth: 1
        }];
        if (hasBudgets) {
            datasets.push({
                label: t('budget', 'Budgeted spending (estimate)'),
                data: budgetData,
                backgroundColor: semanticColour('negative', 'rgba(198, 40, 40, 0.25)', 0.25),
                borderColor: semanticColour('negative', 'rgba(198, 40, 40, 1)', 1),
                borderWidth: 1,
            });
        }

        this.reportCharts.billsCalendar = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: months,
                datasets
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: hasBudgets },
                    tooltip: {
                        callbacks: {
                            label: (context) => `${hasBudgets ? context.dataset.label : t('budget', 'Total')}: ${this.formatCurrency(context.raw, currency)}`
                        }
                    }
                },
                scales: {
                    x: { stacked: hasBudgets },
                    y: {
                        stacked: hasBudgets,
                        beginAtZero: true,
                        ticks: {
                            callback: (value) => this.formatCurrencyCompact(value, currency)
                        }
                    }
                }
            }
        });
    }

    renderBillsCalendarTable(bills, monthlyTotals, account = null, projectedBalance = null, projectedFlows = null) {
        const tbody = document.getElementById('bills-calendar-table-body');
        const tfoot = document.getElementById('bills-calendar-table-footer');
        if (!tbody || !tfoot) return;

        const currency = this.getPrimaryCurrency();

        // How each kind of cell is drawn: paid struck through, a month moved
        // past with no payment recorded muted but never struck through, so it
        // can't pass for a payment (#333, #399), still owed as due
        const cellClasses = {
            paid: 'has-bill paid',
            owed: 'has-bill',
            unrecorded: 'has-bill unrecorded',
            expected: 'has-bill',
            budget: 'has-bill budget-estimate',
            none: 'no-bill',
        };

        // Render bills rows
        tbody.innerHTML = bills.map(bill => {
            // Each cell comes from what the server found recorded against the
            // bill (#375), and lists the payments behind it (#399)
            const months = [];
            for (let month = 1; month <= 12; month++) {
                const cell = calendarCell(bill, month, this.settings, currency);
                const formatted = cell.amount === null ? '' : this.formatCurrency(cell.amount, bill.currency || currency);
                let content = dom.escapeHtml(formatted);
                if (cell.marker) {
                    // No space after the pill: a paid cell's line-through ran
                    // under it, reading "2× -969.50" (#399). Its margin spaces
                    // it. Read out, "2×969.50" was two times 969.50, so the
                    // pill and the amount are hidden from screen readers and
                    // one sentence out of sight stands in for both.
                    const times = bill.paidMoreThanOnce?.[month] ?? 0;
                    // The amount is what the cell holds, this month's money:
                    // one of the payments counted can be in another year (a
                    // date paid either side of New Year), so "in all" read
                    // as less than was paid
                    // TRANSLATORS: {amount} is a placeholder, do NOT translate it. It is what was paid in this month of the calendar.
                    const spoken = n('budget', 'Paid once, {amount} this month', 'Paid %n times, {amount} this month', times, { amount: formatted }, { escape: false, sanitize: false });
                    content = `<span class="visually-hidden">${dom.escapeHtml(spoken)}</span><span aria-hidden="true"><span class="payments-marker">${cell.marker}</span>${content}</span>`;
                }
                months.push(`<td class="month-cell ${cellClasses[cell.state]}" title="${dom.escapeHtml(cell.title)}">${content}</td>`);
            }

            const transferBadge = bill.isTransfer ? ` <span class="transfer-badge">${t('budget', 'Transfer')}</span>` : '';
            // A budget put in the calendar is an estimate, not a bill (#459)
            const budgetBadge = bill.isBudget
                ? ` <span class="budget-estimate-badge" title="${dom.escapeHtml(t('budget', 'Budgeted spending (estimate)'))}">${t('budget', 'Budget')}</span>`
                : '';

            return `
                <tr${bill.isBudget ? ' class="budget-estimate-row"' : ''}>
                    <td class="bill-name-col">${dom.escapeHtml(bill.name)}${transferBadge}${budgetBadge}</td>
                    ${months.join('')}
                </tr>
            `;
        }).join('');

        // Render totals row
        const totals = [];
        for (let month = 1; month <= 12; month++) {
            totals.push(`<td class="total-cell">${this.formatCurrency(monthlyTotals[month] || 0, currency)}</td>`);
        }

        tfoot.innerHTML = `
            <tr class="totals-row">
                <td class="bill-name-col"><strong>${t('budget', 'Monthly Totals')}</strong></td>
                ${totals.join('')}
            </tr>
            ${this.renderProjectedBalanceRow(account, projectedBalance, projectedFlows)}
        `;
    }

    /**
     * Second footer row: the picked account's balance carried from month to
     * month through the rest of this year, worked out by the server from
     * today's balance, less the bills and plus the transfers and recurring
     * income still due (#393). Drawn in the account's own currency; the
     * months already gone are blank. Each cell's tooltip breaks the month
     * down and the row's gives the starting balance and the lowest point.
     * A later year opens on the balance the year before it ends on (#501).
     * With no account picked, or a past year, there is no balance to start
     * from, so a hint stands in for the row. An account shared with the user
     * gets none either: the server knows only the user's own bills and
     * income, so the other person's bills on it would be missing.
     */
    renderProjectedBalanceRow(account, projectedBalance, projectedFlows) {
        if (!account) {
            const pickedId = document.getElementById('bills-calendar-account')?.value || '';
            const picked = pickedId ? (this.accounts || []).find(a => String(a.id) === String(pickedId)) : null;
            if (picked && picked._shared) {
                return `<tr class="balance-hint-row"><td colspan="13">${t('budget', 'The projected balance is only shown for your own accounts, not ones shared with you.')}</td></tr>`;
            }
            return `<tr class="balance-hint-row"><td colspan="13">${t('budget', 'Pick an account above to see its projected balance.')}</td></tr>`;
        }
        if (!projectedBalance) {
            return `<tr class="balance-hint-row"><td colspan="13">${t('budget', 'The projected balance is only shown for this year and later years.')}</td></tr>`;
        }

        const monthNames = Array.from({ length: 12 }, (_, i) => formatters.monthName(i + 1));
        const money = value => this.formatCurrency(value, account.currency);
        const cells = [];
        let lowest = null;
        for (let month = 1; month <= 12; month++) {
            const balance = projectedBalance[month];
            if (balance === null || balance === undefined) {
                cells.push('<td class="balance-cell"></td>');
                continue;
            }
            if (lowest === null || balance < lowest.balance) {
                lowest = { balance, month };
            }
            const flows = projectedFlows?.[month];
            const title = flows
                ? t('budget', 'Bills {bills}, transfers in {transfers}, income {income}', {
                    bills: money(flows.bills),
                    transfers: money(flows.transfersIn),
                    income: money(flows.income),
                })
                : '';
            cells.push(`<td class="balance-cell${balance < 0 ? ' negative' : ''}" title="${dom.escapeHtml(title)}">${money(balance)}</td>`);
        }

        const laterYear = this.billsCalendarData?.year > new Date().getFullYear();
        let title = laterYear
            ? t('budget', '{account} at the start of {year}: {balance}, as projected from today. Each month carries on from the month before, less the bills and plus the transfers and recurring income still due.', {
                account: account.name,
                year: this.billsCalendarData.year,
                balance: money(account.openingBalance),
            })
            : t('budget', '{account} today: {balance}. Each month carries on from the month before, less the bills and plus the transfers and recurring income still due.', {
                account: account.name,
                balance: money(account.balance),
            });
        if (lowest !== null) {
            title += ' ' + t('budget', 'Lowest: {balance} in {month}.', {
                balance: money(lowest.balance),
                month: monthNames[lowest.month - 1],
            });
        }
        return `
            <tr class="totals-row balance-after-row" title="${dom.escapeHtml(title)}">
                <td class="bill-name-col"><strong>${t('budget', 'Projected balance')}</strong></td>
                ${cells.join('')}
            </tr>
        `;
    }

    renderBillsCalendarHeatmap(bills, monthlyTotals) {
        const container = document.getElementById('bills-calendar-heatmap');
        if (!container) return;

        const currency = this.getPrimaryCurrency();
        const months = Array.from({ length: 12 }, (_, i) => formatters.monthName(i + 1));

        // Find max total for color scaling
        const maxTotal = Math.max(...Object.values(monthlyTotals));
        const budgets = budgetTotalsByMonth(bills, formatters.currencyDecimals(currency, this.settings));

        let html = '<div class="heatmap-grid">';

        for (let month = 1; month <= 12; month++) {
            const total = monthlyTotals[month] || 0;
            // The bills that make up the total: a month moved past with no
            // payment recorded adds nothing to it, nor does a transfer into
            // the picked account (#399)
            const billsThisMonth = bills.filter(b => b.inTotals !== false && !b.isBudget
                && !['none', 'unrecorded'].includes(calendarCell(b, month).state)).length;
            // The budgets put in the calendar are in the total, and said so (#459)
            const budgeted = budgets[month];
            const budgetLine = budgeted ? t('budget', '{amount} budgeted', { amount: this.formatCurrency(budgeted, currency) }) : '';
            // How deep the box's tint is (css/style.css). The text on the
            // old red fill was barely readable on the busiest months (#399).
            const heat = maxTotal > 0 ? Math.max(0, Math.min(1, total / maxTotal)) : 0;

            html += `
                <div class="heatmap-month" style="--heat: ${Number(heat.toFixed(3))};" title="${months[month - 1]}: ${n('budget', '%n bill', '%n bills', billsThisMonth)}, ${this.formatCurrency(total, currency)}${budgetLine ? dom.escapeHtml(` (${budgetLine})`) : ''}">
                    <div class="heatmap-month-name">${months[month - 1]}</div>
                    <div class="heatmap-month-count">${n('budget', '%n bill', '%n bills', billsThisMonth)}</div>
                    <div class="heatmap-month-total">${this.formatCurrency(total, currency)}</div>
                    ${budgetLine ? `<div class="heatmap-month-budget">${dom.escapeHtml(budgetLine)}</div>` : ''}
                </div>
            `;
        }

        html += '</div>';

        container.innerHTML = html;
    }
}
