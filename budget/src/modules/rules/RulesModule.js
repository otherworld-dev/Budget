/**
 * Rules Module - Transaction auto-categorization rules
 */
import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import { CriteriaBuilder, patternText } from './components/CriteriaBuilder.js';
import { ActionBuilder } from './components/ActionBuilder.js';
import { showSuccess, showError, showWarning, showInfo } from '../../utils/notifications.js';
import { once } from '../../utils/submitGuard.js';
import { confirmDialog } from '../../utils/dialogs.js';
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import { showLoadError } from '../../utils/loading.js';
import { apiFetch } from '../../utils/api.js';

/**
 * Priority a new rule starts at: above the 0 that the rules "Create default
 * categories" adds get (ImportRuleService::DEFAULT_RULE_PRIORITY), so a rule
 * the user makes outranks them. 0 is the lowest the form accepts.
 */
export const NEW_RULE_PRIORITY = 1;

export default class RulesModule {
    constructor(app) {
        this.app = app;
        this.criteriaBuilder = null; // Instance of CriteriaBuilder for v2 rules
        this.actionBuilder = null; // Instance of ActionBuilder for v2 actions
        this.currentRule = null; // Currently editing rule
        this.sortColumn = 'priority'; // Default sort column
        this.sortDirection = 'asc'; // 'asc' or 'desc'
        this.searchQuery = '';
        this.statusFilter = 'all'; // 'all', 'active', 'inactive'
        this.expandedGroups = new Set(); // Track which groups are expanded
        this.ruleGroups = []; // Available group names
        this.ruleViewMode = 'builder'; // 'builder' | 'json' — rule editor view (#318)
    }

    // Getters for app state
    get rules() {
        return this.app.rules;
    }

    set rules(value) {
        this.app.rules = value;
    }

    get categories() {
        return this.app.categories;
    }

    get accounts() {
        return this.app.accounts;
    }

    get currentView() {
        return this.app.currentView;
    }

    get settings() {
        return this.app.settings;
    }

    get tagSets() {
        return this.app.tagSets || [];
    }

    // Helper method delegations
    formatCurrency(amount, currency = null) {
        return formatters.formatCurrency(amount, currency, this.settings);
    }

    formatDate(dateStr) {
        return formatters.formatDate(dateStr, this.settings);
    }


    hideModals() {
        return this.app.hideModals();
    }

    async loadTransactions() {
        return this.app.loadTransactions();
    }

    async loadRulesView() {
        // Always setup event listeners first, even if data load fails
        this.setupRulesEventListeners();

        // Tags for the action builder: global ones and every category's
        // tag sets (#452; nothing else loads the sets on this page)
        const [globalTags, tagSets] = await Promise.all([
            apiFetch('/apps/budget/api/tags/global').catch(() => null),
            apiFetch('/apps/budget/api/tag-sets').catch(() => null)
        ]);
        if (globalTags) this.app.globalTags = globalTags;
        if (tagSets) this.app.tagSets = tagSets;

        try {
            await this.loadRules();
        } catch (error) {
            console.error('Failed to load rules view:', error);
            showError(t('budget', 'Failed to load rules'));
            const emptyRules = document.getElementById('empty-rules');
            if (emptyRules) emptyRules.style.display = 'none';
            showLoadError('rules-list', t('budget', 'Failed to load rules'), () => this.loadRulesView());
        }
    }

    async loadRules() {
        try {
            this.rules = await apiFetch('/apps/budget/api/import-rules');
            this.applyFilterAndSort();
            this.updateRulesSummary();
        } catch (error) {
            console.error('Failed to load rules:', error);
            throw error;
        }
    }

    renderRuleRow(rule) {
        const actions = rule.actions || {};
        const actionBadges = this.getRuleActionBadges(rule, actions);

        // Get criteria display text based on schema version
        let criteriaText;
        if (rule.schemaVersion === 2 && rule.criteria) {
            criteriaText = this.formatCriteriaTreeSummary(rule.criteria);
        } else {
            const matchTypeLabels = {
                'contains': t('budget', 'contains'),
                'exact': t('budget', 'equals'),
                'starts_with': t('budget', 'starts with'),
                'ends_with': t('budget', 'ends with'),
                'regex': t('budget', 'matches')
            };
            criteriaText = `${rule.field} ${matchTypeLabels[rule.matchType] || rule.matchType} "${dom.escapeHtml(rule.pattern)}"`;
        }

        // Shared rules: read-only unless the owner granted write. Only the owner
        // may delete; recipients can run and (with write) edit.
        const isShared = rule._shared === true;
        const canWrite = !isShared || rule._canWrite === true;
        const ownerLabel = rule._sharedByName || rule._sharedBy || '';
        const sharedBadge = isShared
            ? `<span class="rule-shared-badge" title="${t('budget', 'Shared by {owner}', { owner: ownerLabel })}">${t('budget', 'Shared')}</span>`
            : '';

        return `
            <tr class="rule-row ${rule.active ? '' : 'inactive'}" data-rule-id="${rule.id}">
                <td class="rules-col-priority">${rule.priority}</td>
                <td class="rules-col-name">${dom.escapeHtml(rule.name)}${sharedBadge}</td>
                <td class="rules-col-status">
                    <label class="rule-toggle" title="${rule.active ? t('budget', 'Click to disable') : t('budget', 'Click to enable')}">
                        <input type="checkbox" class="rule-active-toggle" data-rule-id="${rule.id}" ${rule.active ? 'checked' : ''} ${canWrite ? '' : 'disabled'}>
                        <span class="rule-toggle-slider"></span>
                    </label>
                    ${rule.applyOnImport ? `<span class="status-badge import">${t('budget', 'Import')}</span>` : ''}
                </td>
                <td class="rules-col-criteria"><code>${criteriaText}</code></td>
                <td class="rules-col-actions">${actionBadges}</td>
                <td class="rules-col-buttons">
                    <button class="icon-play rule-run-btn" data-rule-id="${rule.id}" title="${t('budget', 'Run rule')}" aria-label="${t('budget', 'Run rule')}"></button>
                    ${canWrite ? `<button class="icon-rename rule-edit-btn" data-rule-id="${rule.id}" title="${t('budget', 'Edit rule')}" aria-label="${t('budget', 'Edit rule')}"></button>` : ''}
                    ${isShared ? '' : `<button class="icon-delete rule-delete-btn" data-rule-id="${rule.id}" title="${t('budget', 'Delete rule')}" aria-label="${t('budget', 'Delete rule')}"></button>`}
                </td>
            </tr>
        `;
    }

    renderRules(rules) {
        const rulesList = document.getElementById('rules-list');
        const emptyRules = document.getElementById('empty-rules');

        if (!rulesList) return;

        if (!rules || rules.length === 0) {
            rulesList.innerHTML = '';
            if (emptyRules) emptyRules.style.display = 'flex';
            return;
        }

        if (emptyRules) emptyRules.style.display = 'none';

        rulesList.innerHTML = rules.map(rule => this.renderRuleRow(rule)).join('');
    }

    formatCriteriaTreeSummary(criteria) {
        if (!criteria || !criteria.root) return t('budget', 'Complex criteria');

        const root = criteria.root;

        // If root is a simple condition, format it
        if (root.type === 'condition') {
            return this.formatConditionSummary(root);
        }

        // If root is a group, show operator and condition count
        if (root.operator) {
            const conditionCount = this.countConditions(root);
            const operator = root.operator === 'AND' ? t('budget', 'All') : t('budget', 'Any');
            return t('budget', '{operator} of {count} conditions', { operator, count: conditionCount });
        }

        return t('budget', 'Complex criteria');
    }

    formatConditionSummary(condition) {
        const matchTypeLabels = {
            'contains': t('budget', 'contains'),
            'starts_with': t('budget', 'starts with'),
            'ends_with': t('budget', 'ends with'),
            'equals': t('budget', 'equals'),
            'regex': t('budget', 'matches'),
            'greater_than': '>',
            'less_than': '<',
            'between': t('budget', 'between'),
            'before': t('budget', 'before'),
            'after': t('budget', 'after')
        };

        const negate = condition.negate ? t('budget', 'NOT') + ' ' : '';
        const field = condition.field || 'field';
        const matchType = matchTypeLabels[condition.matchType] || condition.matchType;
        // A 'between' range is stored as a {min, max} object
        const pattern = patternText(condition.pattern);

        return `${negate}${field} ${matchType} "${dom.escapeHtml(pattern)}"`;
    }

    countConditions(node) {
        if (!node) return 0;

        if (node.type === 'condition') {
            return 1;
        }

        if (node.operator && node.conditions) {
            return node.conditions.reduce((sum, child) => sum + this.countConditions(child), 0);
        }

        return 0;
    }

    getRuleActionBadges(rule, actions) {
        const badges = [];

        // Handle v2 nested actions format: {version: 2, actions: [{type, value}, ...]}
        if (actions.version === 2 && Array.isArray(actions.actions)) {
            for (const action of actions.actions) {
                // The builder saves set_category, add_tags and so on
                const kind = String(action.type || '').replace(/^(set_|add_)/, '');
                switch (kind) {
                    case 'category': {
                        const cat = this.categories?.find(c => String(c.id) === String(action.value));
                        const name = cat?.name || t('budget', 'Category #{id}', { id: action.value });
                        badges.push(`<span class="action-badge category">→ ${dom.escapeHtml(name)}</span>`);
                        break;
                    }
                    case 'vendor':
                        badges.push(`<span class="action-badge vendor">${t('budget', 'Vendor:')} ${dom.escapeHtml(action.value)}</span>`);
                        break;
                    case 'description':
                        badges.push(`<span class="action-badge description">${t('budget', 'Set description')}</span>`);
                        break;
                    case 'notes':
                        badges.push(`<span class="action-badge notes">${t('budget', 'Set notes')}</span>`);
                        break;
                    case 'tags':
                        badges.push(`<span class="action-badge tags">${t('budget', 'Set tags')}</span>`);
                        break;
                    case 'type':
                        badges.push(`<span class="action-badge type">${t('budget', 'Type:')} ${dom.escapeHtml(action.value)}</span>`);
                        break;
                    case 'account':
                        badges.push(`<span class="action-badge account">${t('budget', 'Move account')}</span>`);
                        break;
                    case 'reference':
                        badges.push(`<span class="action-badge reference">${t('budget', 'Set reference')}</span>`);
                        break;
                    case 'regex_replace': {
                        const sourceField = action.field || 'description';
                        const targetField = action.target || sourceField;
                        badges.push(`<span class="action-badge replace">${t('budget', 'Regular expression: {source} → {target}', { source: sourceField, target: targetField })}</span>`);
                        break;
                    }
                    case 'change_case':
                        badges.push(`<span class="action-badge case">${t('budget', 'Case change on {field}', { field: action.field || 'description' })}</span>`);
                        break;
                    case 'replace_text':
                        badges.push(`<span class="action-badge replace">${t('budget', 'Replace in {field}', { field: action.field || 'description' })}</span>`);
                        break;
                }
            }
        } else {
            // Legacy flat format
            const categoryId = actions.categoryId || rule.categoryId;
            if (categoryId) {
                const category = this.categories?.find(c => c.id === categoryId);
                const categoryName = category?.name || t('budget', 'Category #{id}', { id: categoryId });
                badges.push(`<span class="action-badge category">→ ${dom.escapeHtml(categoryName)}</span>`);
            }

            const vendor = actions.vendor || rule.vendorName;
            if (vendor) {
                badges.push(`<span class="action-badge vendor">${t('budget', 'Vendor:')} ${dom.escapeHtml(vendor)}</span>`);
            }

            if (actions.notes) {
                badges.push(`<span class="action-badge notes">${t('budget', 'Set notes')}</span>`);
            }
        }

        return badges.length > 0 ? badges.join('') : `<span class="action-badge none">${t('budget', 'No actions')}</span>`;
    }

    updateRulesSummary() {
        const totalCount = document.getElementById('rules-total-count');
        const activeCount = document.getElementById('rules-active-count');

        if (totalCount && this.rules) {
            totalCount.textContent = this.rules.length;
        }
        if (activeCount && this.rules) {
            activeCount.textContent = this.rules.filter(r => r.active).length;
        }
    }

    applyFilterAndSort() {
        if (!this.rules) return;

        let filtered = [...this.rules];

        // Apply status filter
        if (this.statusFilter === 'active') {
            filtered = filtered.filter(r => r.active);
        } else if (this.statusFilter === 'inactive') {
            filtered = filtered.filter(r => !r.active);
        }

        // Apply search
        if (this.searchQuery) {
            filtered = filtered.filter(r => {
                const name = (r.name || '').toLowerCase();
                const pattern = (r.pattern || '').toLowerCase();
                return name.includes(this.searchQuery) || pattern.includes(this.searchQuery);
            });
        }

        // Apply sort
        this.sortRules(filtered);

        // Check if any rules have groups
        const hasGroups = this.rules.some(r => r.groupName);

        if (hasGroups) {
            this.renderGroupedRules(filtered);
        } else {
            this.renderRules(filtered);
        }
        this.updateSortIndicators();
    }

    sortRules(rules) {
        rules.sort((a, b) => {
            let valA, valB;
            switch (this.sortColumn) {
                case 'priority':
                    valA = a.priority || 0;
                    valB = b.priority || 0;
                    break;
                case 'name':
                    valA = (a.name || '').toLowerCase();
                    valB = (b.name || '').toLowerCase();
                    break;
                case 'status':
                    valA = a.active ? 1 : 0;
                    valB = b.active ? 1 : 0;
                    break;
                default:
                    return 0;
            }

            if (valA < valB) return this.sortDirection === 'asc' ? -1 : 1;
            if (valA > valB) return this.sortDirection === 'asc' ? 1 : -1;
            return 0;
        });
    }

    renderGroupedRules(filteredRules) {
        const rulesList = document.getElementById('rules-list');
        const emptyRules = document.getElementById('empty-rules');

        if (!rulesList) return;

        if (!filteredRules || filteredRules.length === 0) {
            rulesList.innerHTML = '';
            if (emptyRules) emptyRules.style.display = 'flex';
            return;
        }
        if (emptyRules) emptyRules.style.display = 'none';

        // Group rules by groupName
        const groups = new Map();
        const ungrouped = [];

        for (const rule of filteredRules) {
            if (rule.groupName) {
                if (!groups.has(rule.groupName)) {
                    groups.set(rule.groupName, []);
                }
                groups.get(rule.groupName).push(rule);
            } else {
                ungrouped.push(rule);
            }
        }

        // On first render, expand all groups
        if (this.expandedGroups.size === 0) {
            for (const groupName of groups.keys()) {
                this.expandedGroups.add(groupName);
            }
            if (ungrouped.length > 0) {
                this.expandedGroups.add('__ungrouped__');
            }
        }

        let html = '';

        // Render named groups (sorted alphabetically)
        const sortedGroupNames = [...groups.keys()].sort((a, b) => a.localeCompare(b));
        for (const groupName of sortedGroupNames) {
            const groupRules = groups.get(groupName);
            const isExpanded = this.expandedGroups.has(groupName);
            const activeCount = groupRules.filter(r => r.active).length;

            html += `<tr class="rules-group-header" data-group="${dom.escapeHtml(groupName)}" tabindex="0">
                <td colspan="6">
                    <div class="group-header-content">
                        <span class="group-toggle ${isExpanded ? 'expanded' : ''}">&#9656;</span>
                        <span class="group-name">${dom.escapeHtml(groupName)}</span>
                        <span class="group-count">${groupRules.length} ${groupRules.length === 1 ? t('budget', 'rule') : t('budget', 'rules')} · ${activeCount} ${t('budget', 'active')}</span>
                        <button class="group-run-btn" data-group="${dom.escapeHtml(groupName)}" title="${t('budget', 'Run all rules in this group')}">${t('budget', 'Run Group')}</button>
                    </div>
                </td>
            </tr>`;

            if (isExpanded) {
                html += groupRules.map(rule => this.renderRuleRow(rule)).join('');
            }
        }

        // Render ungrouped rules
        if (ungrouped.length > 0) {
            const isExpanded = this.expandedGroups.has('__ungrouped__');
            html += `<tr class="rules-group-header" data-group="__ungrouped__" tabindex="0">
                <td colspan="6">
                    <div class="group-header-content">
                        <span class="group-toggle ${isExpanded ? 'expanded' : ''}">&#9656;</span>
                        <span class="group-name">${t('budget', 'Ungrouped')}</span>
                        <span class="group-count">${ungrouped.length} ${ungrouped.length === 1 ? t('budget', 'rule') : t('budget', 'rules')}</span>
                    </div>
                </td>
            </tr>`;

            if (isExpanded) {
                html += ungrouped.map(rule => this.renderRuleRow(rule)).join('');
            }
        }

        rulesList.innerHTML = html;
    }

    updateSortIndicators() {
        const headers = document.querySelectorAll('#rules-table th.sortable');
        headers.forEach(th => {
            const indicator = th.querySelector('.sort-indicator');
            if (!indicator) return;
            if (th.dataset.sort === this.sortColumn) {
                indicator.textContent = this.sortDirection === 'asc' ? ' ▲' : ' ▼';
                th.classList.add('sorted');
                th.setAttribute('aria-sort', this.sortDirection === 'asc' ? 'ascending' : 'descending');
            } else {
                indicator.textContent = '';
                th.classList.remove('sorted');
                th.setAttribute('aria-sort', 'none');
            }
        });
    }

    setupRulesEventListeners() {
        // Add Rule button in view header
        const addRuleBtn = document.getElementById('rules-add-btn');
        if (addRuleBtn && !addRuleBtn.dataset.listenerAttached) {
            addRuleBtn.addEventListener('click', () => {
                this.showRuleModal();
            });
            addRuleBtn.dataset.listenerAttached = 'true';
        }

        // Empty state add button
        const emptyAddBtn = document.getElementById('empty-rules-add-btn');
        if (emptyAddBtn && !emptyAddBtn.dataset.listenerAttached) {
            emptyAddBtn.addEventListener('click', () => this.showRuleModal());
            emptyAddBtn.dataset.listenerAttached = 'true';
        }

        // Column sorting
        const sortableHeaders = document.querySelectorAll('#rules-table th.sortable');
        sortableHeaders.forEach(th => {
            if (!th.dataset.listenerAttached) {
                th.addEventListener('click', () => {
                    const column = th.dataset.sort;
                    if (this.sortColumn === column) {
                        this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
                    } else {
                        this.sortColumn = column;
                        this.sortDirection = 'asc';
                    }
                    this.applyFilterAndSort();
                });
                th.dataset.listenerAttached = 'true';
            }
        });

        // Search input
        const searchInput = document.getElementById('rules-search');
        if (searchInput && !searchInput.dataset.listenerAttached) {
            searchInput.addEventListener('input', (e) => {
                this.searchQuery = e.target.value.trim().toLowerCase();
                this.applyFilterAndSort();
            });
            searchInput.dataset.listenerAttached = 'true';
        }

        // Status filter chips
        const filterChips = document.querySelectorAll('.rules-filter-chips .filter-chip');
        filterChips.forEach(chip => {
            if (!chip.dataset.listenerAttached) {
                chip.addEventListener('click', () => {
                    filterChips.forEach(c => c.classList.remove('active'));
                    chip.classList.add('active');
                    this.statusFilter = chip.dataset.filter;
                    this.applyFilterAndSort();
                });
                chip.dataset.listenerAttached = 'true';
            }
        });

        // Apply Rules button
        const applyRulesBtn = document.getElementById('apply-rules-btn');
        if (applyRulesBtn && !applyRulesBtn.dataset.listenerAttached) {
            applyRulesBtn.addEventListener('click', () => this.showApplyRulesModal());
            applyRulesBtn.dataset.listenerAttached = 'true';
        }

        // Export Rules button
        const exportRulesBtn = document.getElementById('rules-export-btn');
        if (exportRulesBtn && !exportRulesBtn.dataset.listenerAttached) {
            exportRulesBtn.addEventListener('click', () => this.exportAllRules());
            exportRulesBtn.dataset.listenerAttached = 'true';
        }

        // Import Rules button (opens the hidden file picker)
        const importRulesBtn = document.getElementById('rules-import-btn');
        if (importRulesBtn && !importRulesBtn.dataset.listenerAttached) {
            importRulesBtn.addEventListener('click', () => {
                const input = document.getElementById('rules-import-input');
                if (input) { input.value = ''; input.click(); }
            });
            importRulesBtn.dataset.listenerAttached = 'true';
        }
        const importRulesInput = document.getElementById('rules-import-input');
        if (importRulesInput && !importRulesInput.dataset.listenerAttached) {
            importRulesInput.addEventListener('change', (e) => this.handleRulesImportFile(e));
            importRulesInput.dataset.listenerAttached = 'true';
        }

        // Rule form submit
        const ruleForm = document.getElementById('rule-form');
        if (ruleForm && !ruleForm.dataset.listenerAttached) {
            ruleForm.addEventListener('submit', (e) => {
                e.preventDefault();
                this.saveRule();
            });
            ruleForm.dataset.listenerAttached = 'true';
        }

        // Preview rule button in rule modal
        const previewRuleBtn = document.getElementById('preview-rule-btn');
        if (previewRuleBtn && !previewRuleBtn.dataset.listenerAttached) {
            previewRuleBtn.addEventListener('click', () => this.previewRule());
            previewRuleBtn.dataset.listenerAttached = 'true';
        }

        // Run rule now button in rule modal
        const runRuleNowBtn = document.getElementById('run-rule-now-btn');
        if (runRuleNowBtn && !runRuleNowBtn.dataset.listenerAttached) {
            runRuleNowBtn.addEventListener('click', () => this.runRuleNow());
            runRuleNowBtn.dataset.listenerAttached = 'true';
        }

        // Builder / JSON view toggle (#318)
        const ruleViewBuilderBtn = document.getElementById('rule-view-builder-btn');
        if (ruleViewBuilderBtn && !ruleViewBuilderBtn.dataset.listenerAttached) {
            ruleViewBuilderBtn.addEventListener('click', () => this.switchRuleView('builder'));
            ruleViewBuilderBtn.dataset.listenerAttached = 'true';
        }
        const ruleViewJsonBtn = document.getElementById('rule-view-json-btn');
        if (ruleViewJsonBtn && !ruleViewJsonBtn.dataset.listenerAttached) {
            ruleViewJsonBtn.addEventListener('click', () => this.switchRuleView('json'));
            ruleViewJsonBtn.dataset.listenerAttached = 'true';
        }
        const ruleJsonCopyBtn = document.getElementById('rule-json-copy-btn');
        if (ruleJsonCopyBtn && !ruleJsonCopyBtn.dataset.listenerAttached) {
            ruleJsonCopyBtn.addEventListener('click', () => this.copyRuleJson());
            ruleJsonCopyBtn.dataset.listenerAttached = 'true';
        }

        // Execute apply button
        const executeBtn = document.getElementById('execute-apply-rules-btn');
        if (executeBtn && !executeBtn.dataset.listenerAttached) {
            executeBtn.addEventListener('click', () => this.executeApplyRules());
            executeBtn.dataset.listenerAttached = 'true';
        }

        // Rule modal cancel button
        const ruleModal = document.getElementById('rule-modal');
        if (ruleModal) {
            const cancelBtn = ruleModal.querySelector('.cancel-btn');
            if (cancelBtn && !cancelBtn.dataset.listenerAttached) {
                cancelBtn.addEventListener('click', () => this.hideModals());
                cancelBtn.dataset.listenerAttached = 'true';
            }
        }

        // Apply Rules modal cancel button
        const applyRulesModal = document.getElementById('apply-rules-modal');
        if (applyRulesModal) {
            const cancelBtn = applyRulesModal.querySelector('.cancel-btn');
            if (cancelBtn && !cancelBtn.dataset.listenerAttached) {
                cancelBtn.addEventListener('click', () => this.hideModals());
                cancelBtn.dataset.listenerAttached = 'true';
            }
        }

        // Run Rule modal buttons
        const runRuleModal = document.getElementById('run-rule-modal');
        if (runRuleModal) {
            const confirmBtn = document.getElementById('run-rule-confirm-btn');
            if (confirmBtn && !confirmBtn.dataset.listenerAttached) {
                confirmBtn.addEventListener('click', () => this.executeSingleRule());
                confirmBtn.dataset.listenerAttached = 'true';
            }
            const cancelBtn = runRuleModal.querySelector('.cancel-btn');
            if (cancelBtn && !cancelBtn.dataset.listenerAttached) {
                cancelBtn.addEventListener('click', () => this.hideModals());
                cancelBtn.dataset.listenerAttached = 'true';
            }
        }

        // Delegate click events for rule cards
        const rulesList = document.getElementById('rules-list');
        if (rulesList && !rulesList.dataset.listenerAttached) {
            rulesList.addEventListener('click', (e) => {
                // Group header interactions
                const groupHeader = e.target.closest('.rules-group-header');
                const groupRunBtn = e.target.closest('.group-run-btn');

                if (groupRunBtn) {
                    e.stopPropagation();
                    const groupName = groupRunBtn.dataset.group;
                    this.runGroupRules(groupName);
                    return;
                }

                if (groupHeader && !e.target.closest('button')) {
                    const groupName = groupHeader.dataset.group;
                    if (this.expandedGroups.has(groupName)) {
                        this.expandedGroups.delete(groupName);
                    } else {
                        this.expandedGroups.add(groupName);
                    }
                    this.applyFilterAndSort();
                    return;
                }

                // Rule row interactions
                const runBtn = e.target.closest('.rule-run-btn');
                const editBtn = e.target.closest('.rule-edit-btn');
                const deleteBtn = e.target.closest('.rule-delete-btn');

                if (runBtn) {
                    const ruleId = parseInt(runBtn.dataset.ruleId);
                    this.showRunRuleModal(ruleId);
                } else if (editBtn) {
                    const ruleId = parseInt(editBtn.dataset.ruleId);
                    this.editRule(ruleId);
                } else if (deleteBtn) {
                    const ruleId = parseInt(deleteBtn.dataset.ruleId);
                    this.deleteRule(ruleId);
                }
            });

            // Toggle active state
            rulesList.addEventListener('change', (e) => {
                if (e.target.classList.contains('rule-active-toggle')) {
                    const ruleId = parseInt(e.target.dataset.ruleId);
                    const active = e.target.checked;
                    this.toggleRuleActive(ruleId, active);
                }
            });

            rulesList.dataset.listenerAttached = 'true';
        }
    }

    async showRuleModal(rule = null) {
        const modal = document.getElementById('rule-modal');
        const title = document.getElementById('rule-modal-title');
        const form = document.getElementById('rule-form');

        if (!modal || !form) {
            return;
        }

        form.reset();
        document.getElementById('rule-id').value = '';

        // Always open in Builder view (#318)
        this.resetRuleView();

        // Populate group datalist
        this.populateGroupDatalist();

        // Check if criteria has broken structure (root is a condition instead of a group)
        const hasBrokenStructure = rule && rule.schemaVersion === 2 && rule.criteria &&
            rule.criteria.root && rule.criteria.root.type === 'condition' && !rule.criteria.root.operator;

        // Auto-migrate v1 rules OR broken v2 rules
        const needsMigration = rule && (
            !rule.schemaVersion ||
            rule.schemaVersion === 1 ||
            (rule.schemaVersion === 2 && (!rule.criteria || Object.keys(rule.criteria).length === 0)) ||
            hasBrokenStructure
        );

        if (needsMigration) {
            try {
                rule = await apiFetch(`/apps/budget/api/import-rules/${rule.id}/migrate`, { method: 'POST' });
                showSuccess(t('budget', 'This rule has been upgraded to the new format with advanced features'));
            } catch (error) {
                console.error('Failed to migrate rule:', error);
                showError(t('budget', 'Failed to upgrade rule format'));
                return;
            }
        }

        // Store current rule reference
        this.currentRule = rule;

        // Populate category dropdown
        await this.populateRuleCategoryDropdown();

        // Get UI sections
        const v1Section = document.getElementById('rule-criteria-v1');
        const v2Section = document.getElementById('rule-criteria-v2');

        if (rule) {
            title.textContent = t('budget', 'Edit Rule');
            document.getElementById('rule-id').value = rule.id;
            document.getElementById('rule-name').value = rule.name || '';
            document.getElementById('rule-group-name').value = rule.groupName || '';
            document.getElementById('rule-priority').value = rule.priority || 0;
            document.getElementById('rule-active').checked = rule.active !== false;
            document.getElementById('rule-apply-on-import').checked = rule.applyOnImport !== false;

            // Show appropriate criteria UI based on schema version
            if (rule.schemaVersion === 2 && rule.criteria) {
                // v2 format - show CriteriaBuilder
                if (v1Section) v1Section.style.display = 'none';
                if (v2Section) v2Section.style.display = 'block';
                this.initializeCriteriaBuilder(rule.criteria);
            } else {
                // v1 format (should not happen after migration, but fallback)
                console.warn('Showing v1 fallback UI - schemaVersion:', rule.schemaVersion, 'hasCriteria:', !!rule.criteria);
                if (v1Section) v1Section.style.display = 'block';
                if (v2Section) v2Section.style.display = 'none';
                document.getElementById('rule-field').value = rule.field || 'description';
                document.getElementById('rule-match-type').value = rule.matchType || 'contains';
                document.getElementById('rule-pattern').value = rule.pattern || '';
            }

            // Initialize ActionBuilder with rule actions
            this.initializeActionBuilder(rule.actions);
        } else {
            // New rule - use v2 format with empty criteria
            title.textContent = t('budget', 'Add Rule');
            // One above the rules "Create default categories" adds (0), so
            // a rule the user makes wins when both match. An existing rule
            // keeps its own priority, 0 included.
            document.getElementById('rule-priority').value = String(NEW_RULE_PRIORITY);
            if (v1Section) v1Section.style.display = 'none';
            if (v2Section) v2Section.style.display = 'block';
            this.initializeCriteriaBuilder(null);
            this.initializeActionBuilder(null);
        }

        // Hide preview and results sections (from previous actions)
        const previewSection = document.getElementById('rule-preview-section');
        if (previewSection) previewSection.style.display = 'none';

        const runResults = document.getElementById('rule-run-results');
        if (runResults) runResults.style.display = 'none';

        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');

        // Focus on name field
        const nameField = document.getElementById('rule-name');
        if (nameField) nameField.focus();
    }

    initializeCriteriaBuilder(initialCriteria) {
        const container = document.getElementById('criteria-builder-container');
        if (!container) {
            console.error('CriteriaBuilder container not found');
            return;
        }

        // Clear previous instance
        container.innerHTML = '';

        // Create new CriteriaBuilder instance (accounts power the Account /
        // Account Type condition pickers)
        this.criteriaBuilder = new CriteriaBuilder(container, initialCriteria, {
            accounts: this.accounts,
        });
    }

    initializeActionBuilder(initialActions) {
        const container = document.getElementById('action-builder-container');
        if (!container) {
            console.error('ActionBuilder container not found');
            return;
        }

        // Clear previous instance
        container.innerHTML = '';

        // Include global tags as a virtual tag set alongside category tag
        // sets, each named with its category: a set name alone is ambiguous
        const tagSetsWithGlobal = this.tagSets.map(set => {
            const category = (this.categories || []).find(c => c.id === set.categoryId);
            return category ? { ...set, name: `${category.name} → ${set.name}` } : set;
        });
        const globalTags = this.app.globalTags || [];
        if (globalTags.length > 0) {
            tagSetsWithGlobal.unshift({ id: 'global', name: t('budget', 'Tags'), tags: globalTags });
        }

        // Create new ActionBuilder instance with app data. Set Account may
        // only name the rule owner's own accounts (a new rule is yours).
        this.actionBuilder = new ActionBuilder(container, initialActions, {
            categories: this.categories,
            categoryTree: this.app.categoryTree,
            accounts: this.accounts,
            accountOwner: this.currentRule?.userId || null,
            tagSets: tagSetsWithGlobal
        });
    }

    populateGroupDatalist() {
        const datalist = document.getElementById('rule-group-list');
        if (!datalist) return;

        // Derive groups from loaded rules
        const groups = new Set();
        if (this.rules) {
            for (const rule of this.rules) {
                if (rule.groupName) groups.add(rule.groupName);
            }
        }

        datalist.innerHTML = [...groups].sort().map(g =>
            `<option value="${dom.escapeHtml(g)}">`
        ).join('');
    }

    async populateRuleCategoryDropdown() {
        const select = document.getElementById('rule-action-category');
        if (!select) return;

        // Keep first option (-- Don't change --)
        const firstOption = select.options[0];
        select.innerHTML = '';
        select.appendChild(firstOption);

        // Add categories
        if (this.categories) {
            this.categories.forEach(cat => {
                const option = document.createElement('option');
                option.value = cat.id;
                option.textContent = cat.name;
                select.appendChild(option);
            });
        }
    }

    async previewRule() {
        // Validate criteria from CriteriaBuilder
        if (!this.criteriaBuilder) {
            showError(t('budget', 'Error: CriteriaBuilder not initialized'));
            return;
        }

        const validation = this.criteriaBuilder.validate();
        if (!validation.valid) {
            showError(t('budget', 'Invalid criteria: {errors}', { errors: validation.errors.join(', ') }));
            return;
        }

        const criteria = this.criteriaBuilder.getCriteria();

        // Show loading state
        const previewSection = document.getElementById('rule-preview-section');
        const previewCount = document.getElementById('rule-preview-count');
        const previewTable = document.getElementById('rule-preview-table');
        const previewBtn = document.getElementById('preview-rule-btn');

        if (!previewSection || !previewTable) return;

        previewBtn.disabled = true;
        previewBtn.textContent = t('budget', 'Loading...');
        previewSection.style.display = 'block';
        previewCount.textContent = '...';

        try {
            const result = await apiFetch('/apps/budget/api/import-rules/test-unsaved', {
                method: 'POST',
                body: {
                    criteria,
                    schemaVersion: 2,
                    uncategorizedOnly: false,
                    limit: 50
                },
                errorMessage: 'Failed to preview rule',
            });
            this.displayRulePreview(result);

        } catch (error) {
            console.error('Failed to preview rule:', error);
            showError(t('budget', 'Failed to preview rule: {error}', { error: error.message }));
            previewSection.style.display = 'none';
        } finally {
            previewBtn.disabled = false;
            previewBtn.textContent = t('budget', 'Preview Matches');
        }
    }

    displayRulePreview(result) {
        const previewSection = document.getElementById('rule-preview-section');
        const previewCount = document.getElementById('rule-preview-count');
        const previewLimitNote = document.getElementById('rule-preview-limit-note');
        const previewTable = document.getElementById('rule-preview-table');
        const tbody = previewTable.querySelector('tbody');

        if (!previewSection || !previewCount || !tbody) return;

        // Update table header for preview mode
        const thead = previewTable.querySelector('thead tr');
        if (thead) {
            thead.innerHTML = `
                <th>${t('budget', 'Date')}</th>
                <th>${t('budget', 'Description')}</th>
                <th>${t('budget', 'Amount')}</th>
                <th>${t('budget', 'Current Category')}</th>
            `;
        }

        // Update count
        previewCount.textContent = result.totalMatches;

        // Show limit note if applicable
        if (result.limitReached) {
            previewLimitNote.style.display = 'inline';
        } else {
            previewLimitNote.style.display = 'none';
        }

        // Clear previous results
        tbody.innerHTML = '';

        if (result.totalMatches === 0) {
            tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; padding: 20px; color: var(--color-text-maxcontrast);">${t('budget', 'No matching transactions found')}</td></tr>`;
            return;
        }

        // Render matches
        result.matches.forEach(match => {
            const categoryName = this._ruleCategoryLabel(match);

            const row = document.createElement('tr');
            row.innerHTML = `
                <td>${dom.escapeHtml(this.formatDate(match.date))}</td>
                <td>${this._ruleRowDescription(match)}</td>
                ${this._ruleAmountCell(match)}
                <td>${categoryName}</td>
            `;
            tbody.appendChild(row);
        });

        previewSection.style.display = 'block';
    }

    /**
     * The Category cell for a row in the rule preview and run-result tables.
     *
     * A split transaction's categories live on its parts, so its own is NULL
     * and a rule leaves it that way (#360) — calling it "Uncategorized" both
     * misreads the row and implies a change that is not coming.
     */
    _ruleCategoryLabel(row) {
        if (row.isSplit || row.is_split) {
            return `<span class="split-category">${dom.escapeHtml(t('budget', 'Split'))}</span>`;
        }
        const category = row.categoryId ? this.categories.find(c => c.id === row.categoryId) : null;
        return category
            ? dom.escapeHtml(category.name)
            : `<em>${dom.escapeHtml(t('budget', 'Uncategorized'))}</em>`;
    }

    /** The Amount cell: amounts are stored unsigned, the type says which way. */
    _ruleAmountCell(row) {
        const amount = row.type === 'debit' ? 0 - Number(row.amount) : Number(row.amount);
        return `<td class="${amount >= 0 ? 'amount-positive' : 'amount-negative'}">${this.formatCurrency(amount)}</td>`;
    }

    /**
     * The Description cell for a row in those tables. A row for one part of
     * a split transaction (#506) is marked as one and shows the part's own
     * description, with the transaction it belongs to underneath.
     */
    _ruleRowDescription(row) {
        const transaction = dom.escapeHtml(row.description || '');
        if (row.splitId == null) return transaction;
        return `${row.partDescription ? dom.escapeHtml(row.partDescription) : `<em>${t('budget', 'No description')}</em>`}
            <span class="split-indicator">${t('budget', 'Split part')}</span>
            <small class="rule-part-of">${transaction}</small>`;
    }

    /**
     * Tell how a run went. A transaction counts once, whether the rules
     * changed it or parts of it, so changed parts are named as well.
     *
     * @param {object} result - The run's answer
     * @param {string} message - What to say about the updated transactions
     */
    _showRunMessage(result, message) {
        const parts = this._splitPartsText(result);
        showSuccess(parts ? `${message} (${parts})` : message);
    }

    _splitPartsText(result) {
        return result.splitParts > 0
            ? n('budget', '%n split part changed', '%n split parts changed', result.splitParts)
            : '';
    }

    async runRuleNow() {
        const runBtn = document.getElementById('run-rule-now-btn');
        const resultsSection = document.getElementById('rule-run-results');

        if (!runBtn || !resultsSection) return;

        // Always save the rule first to ensure any edits are persisted
        runBtn.disabled = true;
        runBtn.textContent = t('budget', 'Saving...');

        try {
            // Save the rule (creates new or updates existing)
            const savedRule = await this.saveRuleForRunNow();
            const ruleId = savedRule.id || document.getElementById('rule-id').value;

            if (!ruleId) {
                throw new Error(t('budget', 'Failed to save rule'));
            }

            // Now run the saved rule on all matching transactions
            runBtn.textContent = t('budget', 'Running...');
            resultsSection.style.display = 'none';

            const result = await apiFetch('/apps/budget/api/import-rules/apply', {
                method: 'POST',
                body: {
                    ruleIds: [parseInt(ruleId)],
                    uncategorizedOnly: false
                },
                errorMessage: 'Failed to run rule',
            });
            this.displayRunResults(result);

            if (result.success > 0) {
                this._showRunMessage(result, n('budget', 'Rule applied: %n transaction updated', 'Rule applied: %n transactions updated', result.success));
                // Reload transactions if we're on the transactions view
                if (this.currentView === 'transactions') {
                    await this.loadTransactions();
                }
            } else {
                showInfo(t('budget', 'No transactions were updated'));
            }

        } catch (error) {
            console.error('Failed to run rule:', error);
            showError(t('budget', 'Failed to run rule: {error}', { error: error.message }));
        } finally {
            runBtn.disabled = false;
            runBtn.textContent = t('budget', 'Run Rule Now');
        }
    }

    async saveRuleForRunNow() {
        const ruleId = document.getElementById('rule-id').value;
        const isEdit = !!ruleId;

        // Collect form data
        const name = document.getElementById('rule-name').value.trim();
        const groupName = document.getElementById('rule-group-name').value.trim();
        const priority = parseInt(document.getElementById('rule-priority').value) || 0;
        const active = document.getElementById('rule-active').checked;
        const applyOnImport = document.getElementById('rule-apply-on-import').checked;

        // Validate criteria from CriteriaBuilder
        if (!this.criteriaBuilder) {
            throw new Error(t('budget', 'CriteriaBuilder not initialized'));
        }

        const validation = this.criteriaBuilder.validate();
        if (!validation.valid) {
            throw new Error(t('budget', 'Invalid criteria: {errors}', { errors: validation.errors.join(', ') }));
        }

        const criteria = this.criteriaBuilder.getCriteria();

        // Validate actions from ActionBuilder
        if (!this.actionBuilder) {
            throw new Error(t('budget', 'ActionBuilder not initialized'));
        }

        const actionsValidation = this.actionBuilder.validate();
        if (!actionsValidation.valid) {
            throw new Error(t('budget', 'Invalid actions: {errors}', { errors: actionsValidation.errors.join(', ') }));
        }

        const actions = this.actionBuilder.getActions();

        const url = isEdit
            ? `/apps/budget/api/import-rules/${ruleId}`
            : '/apps/budget/api/import-rules';

        const requestBody = {
            name,
            groupName,
            priority,
            active,
            applyOnImport,
            schemaVersion: 2,
            criteria,
            actions: actions,
            stopProcessing: actions.stopProcessing
        };

        const savedRule = await apiFetch(url, {
            method: isEdit ? 'PUT' : 'POST',
            body: requestBody,
            errorMessage: 'Failed to save rule',
        });

        // Update the rule ID in the form (for new rules)
        if (!isEdit && savedRule.id) {
            document.getElementById('rule-id').value = savedRule.id;
        }

        return savedRule;
    }

    displayRunResults(result) {
        // Show results in the preview section with updated values
        const previewSection = document.getElementById('rule-preview-section');
        const previewCount = document.getElementById('rule-preview-count');
        const previewLimitNote = document.getElementById('rule-preview-limit-note');
        const previewTable = document.getElementById('rule-preview-table');
        const tbody = previewTable.querySelector('tbody');
        const resultsSection = document.getElementById('rule-run-results');
        const successCount = document.getElementById('rule-run-success-count');
        const skippedCount = document.getElementById('rule-run-skipped-count');
        const failedCount = document.getElementById('rule-run-failed-count');

        if (!previewSection || !previewCount || !tbody) return;

        // Update summary counts
        if (resultsSection && successCount && skippedCount && failedCount) {
            successCount.textContent = result.success || 0;
            skippedCount.textContent = result.skipped || 0;
            failedCount.textContent = result.failed || 0;
            document.getElementById('rule-run-split-parts').textContent = this._splitPartsText(result);
            resultsSection.style.display = 'block';
        }

        // Keep the same table header as preview
        const thead = previewTable.querySelector('thead tr');
        if (thead) {
            thead.innerHTML = `
                <th>${t('budget', 'Date')}</th>
                <th>${t('budget', 'Description')}</th>
                <th>${t('budget', 'Amount')}</th>
                <th>${t('budget', 'Current Category')}</th>
            `;
        }

        // Update count text
        previewCount.textContent = t('budget', '{count} updated', { count: result.success });
        previewLimitNote.style.display = 'none';

        // Clear previous results
        tbody.innerHTML = '';

        if (!result.applied || result.applied.length === 0) {
            tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; padding: 20px; color: var(--color-text-maxcontrast);">${t('budget', 'No transactions were updated')}</td></tr>`;
            previewSection.style.display = 'block';
            return;
        }

        // Display all updated transactions with their new values
        result.applied.forEach(item => {
            // Use the updated categoryId from the backend
            const categoryName = this._ruleCategoryLabel(item);

            const row = document.createElement('tr');
            row.innerHTML = `
                <td>${dom.escapeHtml(this.formatDate(item.date))}</td>
                <td>${this._ruleRowDescription(item)}</td>
                ${this._ruleAmountCell(item)}
                <td>${categoryName}</td>
            `;
            tbody.appendChild(row);
        });

        previewSection.style.display = 'block';
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveRule() {
        return once('rule-save', document.querySelector('#rule-form [type="submit"]'), () => this._saveRule());
    }

    async _saveRule() {
        const ruleId = document.getElementById('rule-id').value;
        const isEdit = !!ruleId;

        // Build the request body from whichever editor is active (#318).
        // Both go to the same endpoint; the server validates criteria/actions
        // and returns readable errors either way.
        const requestBody = this.ruleViewMode === 'json'
            ? this.parseRuleJsonInput()
            : this.collectBuilderPayload();
        if (!requestBody) {
            return; // a syntax/validation error was already surfaced to the user
        }

        try {
            const url = isEdit
                ? `/apps/budget/api/import-rules/${ruleId}`
                : '/apps/budget/api/import-rules';

            await apiFetch(url, {
                method: isEdit ? 'PUT' : 'POST',
                body: requestBody,
                errorMessage: 'Failed to save rule',
            });

            showSuccess(isEdit ? t('budget', 'Rule updated successfully') : t('budget', 'Rule created successfully'));
            this.hideModals();
            await this.loadRules();
        } catch (error) {
            console.error('Failed to save rule:', error);
            // In JSON mode, surface save errors inline next to the JSON too
            if (this.ruleViewMode === 'json') {
                this.showRuleJsonError(error.message);
            }
            showError(t('budget', 'Failed to save rule: {error}', { error: error.message }));
        }
    }

    /**
     * Assemble the rule payload from the visual builder, validating criteria
     * and actions first. Returns null (after showing an error) if invalid.
     */
    collectBuilderPayload() {
        const name = document.getElementById('rule-name').value.trim();
        const groupName = document.getElementById('rule-group-name').value.trim();
        const priority = parseInt(document.getElementById('rule-priority').value) || 0;
        const active = document.getElementById('rule-active').checked;
        const applyOnImport = document.getElementById('rule-apply-on-import').checked;

        if (!this.criteriaBuilder) {
            showError(t('budget', 'Error: CriteriaBuilder not initialized'));
            return null;
        }
        const validation = this.criteriaBuilder.validate();
        if (!validation.valid) {
            showError(t('budget', 'Invalid criteria: {errors}', { errors: validation.errors.join(', ') }));
            return null;
        }
        const criteria = this.criteriaBuilder.getCriteria();

        if (!this.actionBuilder) {
            showError(t('budget', 'Error: ActionBuilder not initialized'));
            return null;
        }
        const actionsValidation = this.actionBuilder.validate();
        if (!actionsValidation.valid) {
            showError(t('budget', 'Invalid actions: {errors}', { errors: actionsValidation.errors.join(', ') }));
            return null;
        }
        const actions = this.actionBuilder.getActions();

        return {
            name,
            groupName,
            priority,
            active,
            applyOnImport,
            schemaVersion: 2,
            criteria,
            actions,
            stopProcessing: actions.stopProcessing
        };
    }

    /**
     * The rule as a plain, portable object built from the current builder
     * state — shown in the JSON view. No hard validation so the user can see
     * and fix an in-progress rule as JSON. Field order is chosen for reading.
     */
    ruleExportFromBuilder() {
        const criteria = this.criteriaBuilder
            ? this.criteriaBuilder.getCriteria()
            : { version: 2, root: { operator: 'AND', conditions: [] } };
        const actions = this.actionBuilder
            ? this.actionBuilder.getActions()
            : { version: 2, stopProcessing: true, actions: [] };
        return {
            name: document.getElementById('rule-name').value.trim(),
            groupName: document.getElementById('rule-group-name').value.trim(),
            priority: parseInt(document.getElementById('rule-priority').value) || 0,
            active: document.getElementById('rule-active').checked,
            applyOnImport: document.getElementById('rule-apply-on-import').checked,
            schemaVersion: 2,
            stopProcessing: actions.stopProcessing,
            criteria,
            actions
        };
    }

    /**
     * A saved rule (from the list) as a portable, instance-independent object —
     * the same shape the JSON editor produces, minus ids/timestamps. Used by the
     * bulk "Export" action.
     */
    ruleToExportObject(rule) {
        const out = {
            name: rule.name || '',
            groupName: rule.groupName || '',
            priority: rule.priority || 0,
            active: rule.active !== false,
            applyOnImport: rule.applyOnImport !== false,
            schemaVersion: rule.schemaVersion || 1,
            stopProcessing: rule.stopProcessing !== false,
        };
        // v2 rules carry a criteria tree + structured actions
        if (rule.criteria) {
            out.criteria = rule.criteria;
        }
        if (rule.actions && typeof rule.actions === 'object' && Object.keys(rule.actions).length) {
            out.actions = rule.actions;
        }
        // v1 legacy rules match on a single field/pattern
        if (!rule.criteria) {
            out.pattern = rule.pattern || '';
            out.field = rule.field || 'description';
            out.matchType = rule.matchType || 'contains';
        }
        return out;
    }

    /**
     * Export all of the user's own rules as a downloadable JSON file. Shared
     * rules are excluded — they belong to their owner and reference the owner's
     * categories/accounts. The file can be re-imported one rule at a time via
     * the JSON editor (paste), or kept as a backup.
     */
    exportAllRules() {
        const own = (this.rules || []).filter(r => !r._shared);
        if (own.length === 0) {
            showInfo(t('budget', 'You have no rules to export.'));
            return;
        }

        const payload = {
            app: 'budget',
            type: 'import_rules',
            version: 1,
            exportedAt: new Date().toISOString(),
            rules: own.map(r => this.ruleToExportObject(r)),
        };

        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `budget-rules-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);

        showSuccess(n('budget', 'Exported %n rule', 'Exported %n rules', own.length));
    }

    /**
     * Handle a file chosen via the "Import" button: parse an exported rules file
     * (or a bare array of rules) and create each one. Rules that reference
     * categories/accounts that don't exist here are rejected by the server and
     * counted as failures, so nothing is silently mis-created.
     */
    async handleRulesImportFile(event) {
        const file = event.target.files && event.target.files[0];
        if (!file) return;

        let data;
        try {
            data = JSON.parse(await file.text());
        } catch (e) {
            showError(t('budget', 'Could not read that file: {error}', { error: e.message }));
            return;
        }

        // Accept the export wrapper { rules: [...] } or a bare array
        const rules = Array.isArray(data)
            ? data
            : (data && Array.isArray(data.rules) ? data.rules : null);
        if (!rules || rules.length === 0) {
            showError(t('budget', 'No rules found in that file.'));
            return;
        }

        let imported = 0;
        let failed = 0;
        for (const rule of rules) {
            try {
                await this.createRuleFromImport(rule);
                imported++;
            } catch (e) {
                failed++;
            }
        }

        await this.loadRules();

        if (imported === 0) {
            showError(t('budget', 'No rules could be imported. They may reference categories or accounts that don\'t exist here.'));
        } else if (failed > 0) {
            showWarning(t('budget', 'Imported {imported}; {failed} could not be imported (they may reference categories or accounts that don\'t exist here).', { imported, failed }));
        } else {
            showSuccess(n('budget', 'Imported %n rule', 'Imported %n rules', imported));
        }
    }

    /**
     * Create a single rule from an exported/portable rule object. Rejects (so the
     * caller counts a failure) when the server refuses it. Preserves a disabled
     * state, which the create endpoint doesn't set.
     */
    async createRuleFromImport(rule) {
        if (!rule || typeof rule !== 'object' || !rule.name) {
            throw new Error('Invalid rule');
        }

        const body = {
            name: rule.name,
            groupName: rule.groupName || '',
            priority: rule.priority || 0,
            applyOnImport: rule.applyOnImport !== false,
            stopProcessing: rule.stopProcessing !== false,
            schemaVersion: rule.schemaVersion || (rule.criteria ? 2 : 1),
        };
        if (rule.criteria) {
            body.criteria = rule.criteria;
        }
        if (rule.actions && typeof rule.actions === 'object') {
            body.actions = rule.actions;
        }
        // v1 legacy rules match on a single field/pattern
        if (!rule.criteria) {
            body.pattern = rule.pattern || '';
            body.field = rule.field || 'description';
            body.matchType = rule.matchType || 'contains';
        }

        const created = await apiFetch('/apps/budget/api/import-rules', {
            method: 'POST',
            body,
            errorMessage: 'Failed to create rule',
        });

        // The create endpoint always makes new rules active; restore a disabled
        // state so an exported inactive rule doesn't start running on import.
        if (rule.active === false) {
            if (created && created.id) {
                await apiFetch(`/apps/budget/api/import-rules/${created.id}`, {
                    method: 'PUT',
                    body: { active: false },
                }).catch(() => {});
            }
        }
    }

    /**
     * Parse the JSON textarea into a save payload. Returns null (after showing
     * an inline error) on invalid JSON or a non-object.
     */
    parseRuleJsonInput() {
        const textarea = document.getElementById('rule-json-input');
        if (!textarea) return null;
        let parsed;
        try {
            parsed = JSON.parse(textarea.value);
        } catch (e) {
            this.showRuleJsonError(t('budget', 'Invalid JSON: {error}', { error: e.message }));
            return null;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            this.showRuleJsonError(t('budget', 'Rule JSON must be a single object.'));
            return null;
        }
        this.hideRuleJsonError();
        // Safe defaults so a hand-written or pasted rule saves cleanly. The
        // server still validates the criteria/actions structure.
        const body = { ...parsed };
        if (body.schemaVersion === undefined) body.schemaVersion = 2;
        if (body.stopProcessing === undefined && body.actions && typeof body.actions === 'object' && !Array.isArray(body.actions)) {
            body.stopProcessing = body.actions.stopProcessing ?? true;
        }
        return body;
    }

    /** Switch the rule editor between the visual builder and the JSON view. */
    switchRuleView(mode) {
        if (mode === this.ruleViewMode) return;
        const builderView = document.getElementById('rule-builder-view');
        const jsonView = document.getElementById('rule-json-view');
        const previewBtn = document.getElementById('preview-rule-btn');
        const runBtn = document.getElementById('run-rule-now-btn');

        if (mode === 'json') {
            const textarea = document.getElementById('rule-json-input');
            if (textarea) textarea.value = JSON.stringify(this.ruleExportFromBuilder(), null, 2);
            this.hideRuleJsonError();
            if (builderView) builderView.style.display = 'none';
            if (jsonView) jsonView.style.display = 'block';
            // #rule-name is `required` and now hidden; a hidden required field
            // blocks native form submit (and can't be focused), so drop the
            // constraint in JSON mode — the JSON path validates its own name.
            document.getElementById('rule-name').removeAttribute('required');
            // Preview / Run operate on the builder — not meaningful in JSON mode
            if (previewBtn) previewBtn.style.display = 'none';
            if (runBtn) runBtn.style.display = 'none';
        } else {
            // JSON -> Builder: parse and repopulate the widgets. Stay in JSON
            // view (with the error shown) if the JSON can't be parsed.
            const parsed = this.parseRuleJsonInput();
            if (!parsed) return;
            // Repopulating the builders from arbitrary JSON can still throw on
            // deeply malformed input the builders don't normalize; keep the
            // user in JSON view with an inline message rather than a blank UI.
            try {
                this.applyRuleJsonToForm(parsed);
            } catch (e) {
                console.error('Failed to load rule JSON into the builder:', e);
                this.showRuleJsonError(t('budget', 'This JSON could not be loaded into the builder. Fix the structure, or save directly from JSON.'));
                return;
            }
            if (builderView) builderView.style.display = 'block';
            if (jsonView) jsonView.style.display = 'none';
            document.getElementById('rule-name').setAttribute('required', 'required');
            if (previewBtn) previewBtn.style.display = '';
            if (runBtn) runBtn.style.display = '';
        }
        this.ruleViewMode = mode;
        this.updateRuleViewTabs(mode);
    }

    /** Populate the builder + meta inputs from a parsed rule JSON object. */
    applyRuleJsonToForm(obj) {
        document.getElementById('rule-name').value = obj.name || '';
        document.getElementById('rule-group-name').value = obj.groupName || '';
        const priority = parseInt(obj.priority, 10);
        document.getElementById('rule-priority').value = Number.isFinite(priority) ? priority : 0;
        document.getElementById('rule-active').checked = obj.active !== false;
        document.getElementById('rule-apply-on-import').checked = obj.applyOnImport !== false;
        // Re-init the builders from the JSON; both tolerate null/missing input
        this.initializeCriteriaBuilder(obj.criteria || null);
        this.initializeActionBuilder(obj.actions || null);
    }

    updateRuleViewTabs(mode) {
        const builderBtn = document.getElementById('rule-view-builder-btn');
        const jsonBtn = document.getElementById('rule-view-json-btn');
        if (builderBtn) {
            builderBtn.classList.toggle('active', mode === 'builder');
            builderBtn.setAttribute('aria-selected', mode === 'builder' ? 'true' : 'false');
        }
        if (jsonBtn) {
            jsonBtn.classList.toggle('active', mode === 'json');
            jsonBtn.setAttribute('aria-selected', mode === 'json' ? 'true' : 'false');
        }
    }

    /** Reset the editor to Builder view — called each time the modal opens. */
    resetRuleView() {
        this.ruleViewMode = 'builder';
        const builderView = document.getElementById('rule-builder-view');
        const jsonView = document.getElementById('rule-json-view');
        if (builderView) builderView.style.display = 'block';
        if (jsonView) jsonView.style.display = 'none';
        // Restore the name-required constraint (JSON mode drops it)
        const nameField = document.getElementById('rule-name');
        if (nameField) nameField.setAttribute('required', 'required');
        const previewBtn = document.getElementById('preview-rule-btn');
        const runBtn = document.getElementById('run-rule-now-btn');
        if (previewBtn) previewBtn.style.display = '';
        if (runBtn) runBtn.style.display = '';
        this.updateRuleViewTabs('builder');
        this.hideRuleJsonError();
    }

    showRuleJsonError(message) {
        const box = document.getElementById('rule-json-error');
        if (box) {
            box.textContent = message;
            box.style.display = 'block';
        }
    }

    hideRuleJsonError() {
        const box = document.getElementById('rule-json-error');
        if (box) {
            box.textContent = '';
            box.style.display = 'none';
        }
    }

    async copyRuleJson() {
        const textarea = document.getElementById('rule-json-input');
        if (!textarea) return;
        try {
            await navigator.clipboard.writeText(textarea.value);
            showSuccess(t('budget', 'Rule JSON copied to clipboard'));
        } catch (e) {
            // Clipboard API unavailable (e.g. non-HTTPS) — select for manual copy
            textarea.focus();
            textarea.select();
            showError(t('budget', 'Could not copy automatically — the text is selected, press Ctrl+C'));
        }
    }

    async editRule(ruleId) {
        try {
            const rule = await apiFetch(`/apps/budget/api/import-rules/${ruleId}`);
            this.showRuleModal(rule);
        } catch (error) {
            console.error('Failed to load rule:', error);
            showError(t('budget', 'Failed to load rule'));
        }
    }

    async deleteRule(ruleId) {
        if (!await confirmDialog(t('budget', 'Are you sure you want to delete this rule?'), { destructive: true })) return;

        try {
            await apiFetch(`/apps/budget/api/import-rules/${ruleId}`, { method: 'DELETE' });

            showSuccess(t('budget', 'Rule deleted successfully'));
            await this.loadRules();
        } catch (error) {
            console.error('Failed to delete rule:', error);
            showError(t('budget', 'Failed to delete rule'));
        }
    }

    async toggleRuleActive(ruleId, active) {
        try {
            // Find the rule data
            const rule = this.rules.find(r => r.id === ruleId);
            if (!rule) throw new Error('Rule not found');

            await apiFetch(`/apps/budget/api/import-rules/${ruleId}`, {
                method: 'PUT',
                body: { active },
                errorMessage: 'Failed to update rule',
            });

            // Update local state
            rule.active = active;

            // Update the row styling
            const row = document.querySelector(`.rule-row[data-rule-id="${ruleId}"]`);
            if (row) {
                row.classList.toggle('inactive', !active);
            }
            this.updateRulesSummary();

            showSuccess(active ? t('budget', 'Rule enabled') : t('budget', 'Rule disabled'));
        } catch (error) {
            console.error('Failed to toggle rule:', error);
            showError(t('budget', 'Failed to update rule: {error}', { error: error.message }));
            // Revert the checkbox
            await this.loadRules();
        }
    }

    showRunRuleModal(ruleId) {
        const rule = this.rules.find(r => r.id === ruleId);
        if (!rule) return;

        const modal = document.getElementById('run-rule-modal');
        const text = document.getElementById('run-rule-modal-text');
        const idInput = document.getElementById('run-rule-modal-id');
        const checkbox = document.getElementById('run-rule-uncategorized-only');

        if (!modal) return;

        text.textContent = t('budget', 'Run rule "{name}" on matching transactions?', { name: rule.name });
        idInput.value = ruleId;
        checkbox.checked = false;

        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
    }

    async executeSingleRule() {
        const ruleId = parseInt(document.getElementById('run-rule-modal-id').value);
        const uncategorizedOnly = document.getElementById('run-rule-uncategorized-only').checked;
        const confirmBtn = document.getElementById('run-rule-confirm-btn');

        if (!ruleId) return;

        confirmBtn.disabled = true;
        confirmBtn.textContent = t('budget', 'Running...');

        try {
            const result = await apiFetch('/apps/budget/api/import-rules/apply', {
                method: 'POST',
                body: {
                    ruleIds: [ruleId],
                    uncategorizedOnly
                },
                errorMessage: 'Failed to run rule',
            });

            this.hideModals();

            if (result.success > 0) {
                this._showRunMessage(result, n('budget', 'Rule applied: %n transaction updated', 'Rule applied: %n transactions updated', result.success));
                if (this.currentView === 'transactions') {
                    await this.loadTransactions();
                }
            } else {
                showInfo(t('budget', 'No transactions were updated'));
            }
        } catch (error) {
            console.error('Failed to run rule:', error);
            showError(t('budget', 'Failed to run rule: {error}', { error: error.message }));
        } finally {
            confirmBtn.disabled = false;
            confirmBtn.textContent = t('budget', 'Run');
        }
    }

    async runGroupRules(groupName) {
        const groupRules = this.rules.filter(r => r.groupName === groupName && r.active);
        if (groupRules.length === 0) {
            showWarning(t('budget', 'No active rules in this group'));
            return;
        }

        if (!await confirmDialog(t('budget', 'Run {count} active rules in group "{name}"?', { count: groupRules.length, name: groupName }))) {
            return;
        }

        try {
            const ruleIds = groupRules.map(r => r.id);
            const result = await apiFetch('/apps/budget/api/import-rules/apply', {
                method: 'POST',
                body: {
                    ruleIds,
                    uncategorizedOnly: false
                },
                errorMessage: 'Failed to run group rules',
            });

            if (result.success > 0) {
                this._showRunMessage(result, n('budget', 'Group applied: %n transaction updated', 'Group applied: %n transactions updated', result.success));
                if (this.currentView === 'transactions') {
                    await this.loadTransactions();
                }
            } else {
                showInfo(t('budget', 'No transactions were updated'));
            }
        } catch (error) {
            console.error('Failed to run group rules:', error);
            showError(t('budget', 'Failed to run group rules: {error}', { error: error.message }));
        }
    }

    async showApplyRulesModal() {
        const modal = document.getElementById('apply-rules-modal');
        if (!modal) return;

        // Reset state
        const resultsDiv = document.getElementById('apply-rules-results');
        if (resultsDiv) resultsDiv.style.display = 'none';

        // Populate account filter
        await this.populateApplyRulesFilters();

        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
    }

    async populateApplyRulesFilters() {
        const accountSelect = document.getElementById('apply-account-filter');
        if (!accountSelect) return;

        // Keep first option (All Accounts)
        const firstOption = accountSelect.options[0];
        accountSelect.innerHTML = '';
        accountSelect.appendChild(firstOption);

        // Add accounts
        if (this.accounts) {
            this.accounts.forEach(account => {
                const option = document.createElement('option');
                option.value = account.id;
                option.textContent = account.name;
                accountSelect.appendChild(option);
            });
        }
    }

    collectApplyRulesFilters() {
        const accountId = document.getElementById('apply-account-filter')?.value || null;
        const startDate = document.getElementById('apply-date-start')?.value || null;
        const endDate = document.getElementById('apply-date-end')?.value || null;
        const uncategorizedOnly = document.getElementById('apply-uncategorized-only')?.checked || false;

        return {
            accountId: accountId ? parseInt(accountId) : null,
            startDate,
            endDate,
            uncategorizedOnly
        };
    }

    collectSelectedRuleIds() {
        // Return empty array to apply all active rules
        return [];
    }

    async executeApplyRules() {
        const resultsDiv = document.getElementById('apply-rules-results');
        const executeBtn = document.getElementById('execute-apply-rules-btn');

        if (!await confirmDialog(t('budget', 'Apply rules to matching transactions? This will modify the selected transactions.'))) {
            return;
        }

        // Collect filters and rules
        const filters = this.collectApplyRulesFilters();
        const ruleIds = this.collectSelectedRuleIds();

        executeBtn.disabled = true;
        executeBtn.textContent = t('budget', 'Applying...');

        try {
            const result = await apiFetch('/apps/budget/api/import-rules/apply', {
                method: 'POST',
                body: {
                    ruleIds,
                    ...filters
                },
            });

            // Show results summary
            document.getElementById('result-success-count').textContent = result.success;
            document.getElementById('result-skipped-count').textContent = result.skipped;
            document.getElementById('result-failed-count').textContent = result.failed;
            document.getElementById('result-split-parts').textContent = this._splitPartsText(result);

            if (resultsDiv) resultsDiv.style.display = 'block';

            this._showRunMessage(result, t('budget', 'Rules applied: {success} updated, {skipped} skipped, {failed} failed', { success: result.success, skipped: result.skipped, failed: result.failed }));

            // Refresh transactions if we're on that view
            if (this.currentView === 'transactions') {
                await this.loadTransactions();
            }

        } catch (error) {
            console.error('Failed to apply rules:', error);
            showError(t('budget', 'Failed to apply rules'));
        } finally {
            executeBtn.disabled = false;
            executeBtn.textContent = t('budget', 'Apply Rules');
        }
    }
}
