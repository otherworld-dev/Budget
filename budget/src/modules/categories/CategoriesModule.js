/**
 * Categories Module - Category management, budgets, and tree visualization
 */
import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import { showSuccess, showError, showWarning } from '../../utils/notifications.js';
import { once } from '../../utils/submitGuard.js';
import { confirmDialog } from '../../utils/dialogs.js';
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import Chart from '../../utils/chart.js';
import { apiFetch, ApiError } from '../../utils/api.js';
import { expenseProgressStatus, progressBarAttrs, overBudgetText } from '../../utils/budgetProgress.js';
import { showLoadError } from '../../utils/loading.js';
import { nextCategoryColor, distinctCategoryColors } from '../../utils/colors.js';
import { parentPickerTree } from './parentPicker.js';
import EnvelopeMoves from './envelopeMoves.js';
import CombinedBudgets from './combinedBudgets.js';
import YearPlan from './yearPlan.js';
import { roundMoney } from '../../utils/money.js';
import { semanticColour } from '../../utils/amountColours.js';
import { categoryIconChoices, categoryIconColour, categoryIconSvg, resolveCategoryIcon } from '../../utils/categoryIcons.js';

// Category Details chart: 'calendar' buckets by calendar month instead of
// budget periods (#447). A view preference, so it lives in the browser.
const CHART_MONTHS_STORAGE_KEY = 'budget-category-chart-months';

// The period box's choice for a budget that applies to one month only (#507)
const ONE_MONTH = 'one-month';

export default class CategoriesModule {
    constructor(app) {
        this.app = app;
        this.selectedCategory = null;
        this.selectedCategoryIds = new Set();
        this.expandedCategories = new Set();
        this.currentCategoryType = 'expense';
        this.budgetType = 'expense';
        // YYYY-MM; the Budget view opens on the current budget month, which
        // needs the user's settings, so it is chosen on first load
        this.budgetMonth = null;
        this.budgetEventListenersSetup = false;
        this.categoryEventListenersSetup = false;
        this.categorySpending = {};
        this.categoryChart = null;
    }

    // State proxies
    get accounts() {
        return this.app.accounts;
    }

    get categories() {
        return this.app.categories;
    }

    get allCategories() {
        return this.app.allCategories;
    }

    set allCategories(value) {
        this.app.allCategories = value;
    }

    get categoryTree() {
        return this.app.categoryTree;
    }

    set categoryTree(value) {
        this.app.categoryTree = value;
    }

    get transactions() {
        return this.app.transactions;
    }

    get settings() {
        return this.app.settings;
    }

    // Helper method delegations
    formatCurrency(amount, currency = null) {
        return formatters.formatCurrency(amount, currency, this.settings);
    }

    formatDate(date) {
        return formatters.formatDate(date, this.settings);
    }


    async loadCategories() {
        // Before any fetch (and guarded inside), so a failed first load
        // leaves the tabs and Add button working.
        this.setupCategoriesEventListeners();
        try {
            let treeError = null;
            const [fullTree, counts, mutes] = await Promise.all([
                apiFetch('/apps/budget/api/categories/tree').catch((error) => {
                    treeError = error;
                    return null;
                }),
                apiFetch('/apps/budget/api/categories/transaction-counts').catch(() => null),
                apiFetch('/apps/budget/api/categories/report-mutes').catch(() => null),
            ]);
            if (!treeError) {
                // Unmerged, for the project form's own-category picker (#391)
                this.app.rawCategoryTree = fullTree;
                // Merge own + shared for dropdowns and budget view
                const mergedTree = this.mergeCategoryTree(fullTree);
                this.app.categoryTree = mergedTree;
                this.app.allCategories = this.flattenCategories(mergedTree);
                this.app.categories = this.app.allCategories;
                // Management view: own categories (editable) plus shared categories
                // that don't duplicate an own name+type, shown read-only (#306).
                this.managementTree = this.buildManagementTree(fullTree);
            }
            if (counts) {
                this.serverTransactionCounts = counts;
            }
            if (mutes) {
                // Categories this user hid from their own reports (shared ones)
                this.reportMutedIds = new Set(mutes);
            }
            if (treeError) throw treeError;
            this.renderCategoriesTree();
        } catch (error) {
            console.error('Failed to load categories:', error);
            showError(t('budget', 'Failed to load categories'));
            const emptyState = document.getElementById('empty-categories');
            if (emptyState) emptyState.style.display = 'none';
            showLoadError('categories-tree', t('budget', 'Failed to load categories'), () => this.loadCategories());
        }
    }

    renderCategoryTree(categories, level = 0) {
        return categories.map(cat => `
            <div class="category-item" style="margin-left: ${level * 20}px" data-id="${cat.id}">
                <span class="category-name">${dom.escapeHtml(cat.name)}</span>
                ${cat.children ? this.renderCategoryTree(cat.children, level + 1) : ''}
            </div>
        `).join('');
    }

    setupCategoriesEventListeners() {
        // Prevent duplicate event listeners
        if (this.categoryEventListenersSetup) {
            return;
        }
        this.categoryEventListenersSetup = true;

        // Tab switching (only this page's: Bills and Transfers have tabs too)
        document.querySelectorAll('.categories-tabs .tab-button').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const type = e.currentTarget.dataset.tab;
                this.switchCategoryType(type);
            });
        });

        // Search
        const searchInput = document.getElementById('categories-search');
        if (searchInput) {
            searchInput.addEventListener('input', (e) => {
                this.searchCategories(e.target.value);
            });
        }

        // Expand/Collapse all
        const expandBtn = document.getElementById('expand-all-btn');
        const collapseBtn = document.getElementById('collapse-all-btn');

        if (expandBtn) {
            expandBtn.addEventListener('click', () => this.expandAllCategories());
        }

        if (collapseBtn) {
            collapseBtn.addEventListener('click', () => this.collapseAllCategories());
        }

        // Add category button
        const addBtn = document.getElementById('add-category-btn');
        if (addBtn) {
            addBtn.addEventListener('click', () => this.showAddCategoryModal());
        }

        // Category tree as a file (#354)
        const exportBtn = document.getElementById('categories-export-btn');
        if (exportBtn) {
            exportBtn.addEventListener('click', () => this.exportCategories());
        }
        const importBtn = document.getElementById('categories-import-btn');
        const importInput = document.getElementById('categories-import-input');
        if (importBtn && importInput) {
            importBtn.addEventListener('click', () => {
                importInput.value = '';
                importInput.click();
            });
            importInput.addEventListener('change', (e) => this.handleCategoriesImportFile(e));
        }
        const importConfirmBtn = document.getElementById('category-import-confirm-btn');
        if (importConfirmBtn) {
            importConfirmBtn.addEventListener('click', () => this.confirmCategoryImport());
        }
        const importCancelBtn = document.getElementById('category-import-cancel-btn');
        if (importCancelBtn) {
            importCancelBtn.addEventListener('click', () => this.closeCategoryImportModal());
        }

        // Category details actions
        const editBtn = document.getElementById('edit-category-btn');
        const deleteBtn = document.getElementById('delete-category-btn');

        if (editBtn) {
            editBtn.addEventListener('click', () => this.editSelectedCategory());
        }

        if (deleteBtn) {
            deleteBtn.addEventListener('click', () => this.deleteSelectedCategory());
        }

        const viewAllBtn = document.getElementById('view-all-transactions-btn');
        if (viewAllBtn) {
            viewAllBtn.addEventListener('click', () => this.viewAllCategoryTransactions());
        }

        // Bulk action buttons
        const selectAllBtn = document.getElementById('category-select-all-btn');
        const clearSelectionBtn = document.getElementById('category-clear-selection-btn');
        const bulkDeleteBtn = document.getElementById('category-bulk-delete-btn');
        const bulkRecolorBtn = document.getElementById('category-bulk-recolor-btn');

        if (selectAllBtn) {
            selectAllBtn.addEventListener('click', () => this.selectAllCategories());
        }

        if (clearSelectionBtn) {
            clearSelectionBtn.addEventListener('click', () => this.clearCategorySelection());
        }

        if (bulkDeleteBtn) {
            bulkDeleteBtn.addEventListener('click', () => this.bulkDeleteCategories());
        }

        if (bulkRecolorBtn) {
            bulkRecolorBtn.addEventListener('click', () => this.recolorSelectedCategories());
        }

        this.setupCategoryIconPicker();
    }

    /**
     * Build the icon picker in the category form (#440): one radio button per
     * icon, writing its key to the hidden #category-icon input. The buttons
     * take the colour chosen above, so the picker previews the real circle.
     */
    setupCategoryIconPicker() {
        const picker = document.getElementById('category-icon-picker');
        const input = document.getElementById('category-icon');
        if (!picker || !input || picker.dataset.bound) return;
        picker.dataset.bound = '1';

        picker.innerHTML = categoryIconChoices().map(({ key, label }) => `
            <button type="button" role="radio" class="category-icon-choice" data-icon="${key}"
                    aria-checked="false" tabindex="-1"
                    aria-label="${dom.escapeHtml(label)}" title="${dom.escapeHtml(label)}">
                ${categoryIconSvg(key, 18)}
            </button>`).join('');

        const choose = (btn) => {
            if (!btn) return;
            input.value = btn.dataset.icon;
            this.syncCategoryIconPicker();
        };

        picker.addEventListener('click', (e) => choose(e.target.closest('button[data-icon]')));

        // Arrow keys move between the options, as in any radio group.
        picker.addEventListener('keydown', (e) => {
            if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
            e.preventDefault();
            const buttons = [...picker.querySelectorAll('button[data-icon]')];
            const i = buttons.findIndex(b => b.dataset.icon === resolveCategoryIcon(input.value));
            const step = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
            const next = buttons[(i + step + buttons.length) % buttons.length];
            choose(next);
            next.focus();
        });

        document.getElementById('category-color')
            ?.addEventListener('input', () => this.syncCategoryIconPicker());
    }

    /** Mirror the hidden input and colour onto the picker buttons. */
    syncCategoryIconPicker() {
        const picker = document.getElementById('category-icon-picker');
        const input = document.getElementById('category-icon');
        if (!picker || !input) return;
        const color = document.getElementById('category-color')?.value || '#999999';
        picker.style.setProperty('--category-icon-fill', color);
        picker.style.setProperty('--category-icon-ink', categoryIconColour(color));
        // An unknown stored key shows as the tag (as it renders) but is kept
        // as-is in the input unless the user picks something else.
        const selected = resolveCategoryIcon(input.value);
        picker.querySelectorAll('button[data-icon]').forEach(btn => {
            const chosen = btn.dataset.icon === selected;
            btn.classList.toggle('active', chosen);
            btn.setAttribute('aria-checked', chosen ? 'true' : 'false');
            // Only the chosen option is in the tab order (roving tabindex).
            btn.tabIndex = chosen ? 0 : -1;
        });
    }

    switchCategoryType(type) {
        // Update active tab. Only this page's tabs: a bare .tab-button also
        // matched the Bills, Budget and Transfers tabs and cleared theirs.
        document.querySelectorAll('.categories-tabs .tab-button').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tab === type);
            btn.setAttribute('aria-selected', btn.dataset.tab === type ? 'true' : 'false');
        });

        this.currentCategoryType = type;
        this.selectedCategory = null;
        this.renderCategoriesTree();
        this.showCategoryDetailsEmpty();
    }

    renderCategoriesTree() {
        const treeContainer = document.getElementById('categories-tree');
        const emptyState = document.getElementById('empty-categories');

        if (!treeContainer) return;

        // Use management tree (own categories only, no shared) for the management page
        const tree = this.managementTree || this.categoryTree;
        if (!tree || !Array.isArray(tree) || tree.length === 0) {
            treeContainer.innerHTML = '';
            if (emptyState) emptyState.style.display = 'block';
            return;
        }

        // Filter categories by current type
        const typedCategories = tree.filter(cat => cat.type === this.currentCategoryType);

        if (typedCategories.length === 0) {
            treeContainer.innerHTML = '';
            if (emptyState) emptyState.style.display = 'block';
            return;
        }

        if (emptyState) emptyState.style.display = 'none';
        treeContainer.innerHTML = this.renderCategoryNodes(typedCategories);

        // Setup event listeners for category items
        this.setupCategoryItemListeners();
        this.setupDragAndDrop();

        // A search still in the box holds for the tree just drawn
        const query = document.getElementById('categories-search')?.value;
        if (query) this.searchCategories(query);

        // Auto-select the first editable category — own or write-shared.
        // Read-shared categories stay read-only references and are skipped.
        const firstOwn = typedCategories.find(cat => !cat._shared || cat._canWrite);
        if (!this.selectedCategory && firstOwn) {
            this.selectCategory(firstOwn.id);
        }
    }

    renderCategoryNodes(categories, level = 0, countMap = null) {
        // Build count map once at the start (avoids O(n*m) filtering)
        if (countMap === null) {
            countMap = this.buildCategoryTransactionCountMap();
        }

        return categories.map(category => {
            const hasChildren = category.children && category.children.length > 0;
            const isExpanded = this.expandedCategories && this.expandedCategories.has(category.id);
            const isSelected = this.selectedCategory?.id === category.id;
            const isChecked = this.selectedCategoryIds && this.selectedCategoryIds.has(category.id);

            // Use pre-computed count map for O(1) lookup
            const transactionCount = countMap[category.id] || 0;
            const shared = !!category._shared;
            const canWrite = !!category._canWrite;
            const sharedOwner = category._sharedByName || category._sharedBy || '';
            const sharedOwnerHtml = dom.escapeHtml(sharedOwner);
            const mutedForMe = shared && !!this.reportMutedIds?.has(category.id);

            return `
                <div class="category-node" data-level="${level}">
                    <div class="category-item ${isSelected ? 'selected' : ''} ${isChecked ? 'checked' : ''} ${shared && !canWrite ? 'category-shared' : ''} ${shared && canWrite ? 'category-write-shared' : ''}"
                         data-category-id="${category.id}"
                         tabindex="0"
                         ${shared && !canWrite ? '' : 'aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"'}
                         ${shared && !canWrite ? 'data-shared="1"' : ''}${shared && canWrite ? 'data-write-shared="1"' : ''}
                         draggable="${shared ? 'false' : 'true'}">
                        ${shared ? '' : `<input type="checkbox"
                               class="category-checkbox"
                               data-category-id="${category.id}"
                               ${isChecked ? 'checked' : ''}>`}
                        ${hasChildren ? `
                            <button class="category-toggle ${isExpanded ? 'expanded' : ''}"
                                    data-category-id="${category.id}"
                                    aria-expanded="${isExpanded ? 'true' : 'false'}"
                                    aria-label="${isExpanded ? t('budget', 'Collapse') : t('budget', 'Expand')}">
                                <span class="icon-triangle-e" aria-hidden="true"></span>
                            </button>
                        ` : '<div style="width: 20px;"></div>'}

                        <div class="category-icon" style="background-color: ${dom.escapeHtml(category.color || '#999')}; color: ${categoryIconColour(category.color || '#999')};">
                            ${categoryIconSvg(category.icon)}
                        </div>

                        <div class="category-content">
                            <span class="category-name">${dom.escapeHtml(category.name)}</span>
                            <div class="category-meta">
                                ${shared && category._canManage
                                    ? `<span class="category-shared-badge write-shared" title="${t('budget', 'Shared by {owner} — you have full control', { owner: sharedOwner })}">${t('budget', 'Shared (full control)')} · ${sharedOwnerHtml}</span>`
                                    : shared && canWrite
                                    ? `<span class="category-shared-badge write-shared" title="${t('budget', 'Shared by {owner} — you can edit', { owner: sharedOwner })}">${t('budget', 'Shared (editable)')} · ${sharedOwnerHtml}</span>`
                                    : shared
                                    ? `<span class="category-shared-badge" title="${t('budget', 'Shared by {owner}', { owner: sharedOwner })}">${t('budget', 'Shared')} · ${sharedOwnerHtml}</span>`
                                    : ''}
                                ${mutedForMe ? `<span class="category-muted-badge" title="${t('budget', 'Hidden from your reports — the owner and other viewers are unaffected')}">${t('budget', 'Hidden from my reports')}</span>` : ''}
                                ${transactionCount > 0 ? `<span class="transaction-count">${transactionCount}</span>` : ''}
                            </div>
                        </div>

                        ${shared ? `<button class="category-mute-btn ${mutedForMe ? 'muted' : ''}"
                                data-category-id="${category.id}"
                                data-muted="${mutedForMe ? '1' : '0'}"
                                title="${mutedForMe ? t('budget', 'Show in my reports') : t('budget', 'Hide from my reports')}" aria-label="${mutedForMe ? t('budget', 'Show in my reports') : t('budget', 'Hide from my reports')}">
                            <span class="icon-toggle" aria-hidden="true"></span>
                        </button>` : `<button class="category-delete-btn"
                                data-category-id="${category.id}"
                                title="${t('budget', 'Delete {name}', { name: category.name })}" aria-label="${t('budget', 'Delete {name}', { name: category.name })}">
                            <span class="icon-delete" aria-hidden="true"></span>
                        </button>`}
                    </div>

                    ${hasChildren ? `
                        <div class="category-children ${isExpanded ? '' : 'collapsed'}">
                            ${this.renderCategoryNodes(category.children, level + 1, countMap)}
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');
    }

    buildCategoryTransactionCountMap() {
        // Use server-side counts (loaded in loadCategories), fall back to empty
        return this.serverTransactionCounts || {};
    }

    setupCategoryItemListeners() {
        // Initialize selectedCategoryIds if not exists
        if (!this.selectedCategoryIds) {
            this.selectedCategoryIds = new Set();
        }

        // Category selection
        document.querySelectorAll('.category-item').forEach(item => {
            item.addEventListener('click', (e) => {
                if (e.target.closest('.category-toggle')) return;
                if (e.target.closest('.category-checkbox')) return;
                if (e.target.closest('.category-delete-btn')) return;
                if (e.target.closest('.category-mute-btn')) return;
                // Every category — own, write-shared and read-shared — opens the
                // details panel. showCategoryDetails() hides the Edit/Delete actions
                // for read-shared items, so selecting one is a safe read-only view of
                // the owner's transactions and analytics (#328).
                const categoryId = parseInt(item.dataset.categoryId);
                this.selectCategory(categoryId);
            });
        });

        // Toggle expand/collapse
        document.querySelectorAll('.category-toggle').forEach(toggle => {
            toggle.addEventListener('click', (e) => {
                e.stopPropagation();
                const categoryId = parseInt(toggle.dataset.categoryId);
                this.toggleCategoryExpanded(categoryId);
            });
        });

        // Checkbox selection for bulk actions
        document.querySelectorAll('.category-checkbox').forEach(checkbox => {
            checkbox.addEventListener('change', (e) => {
                e.stopPropagation();
                const categoryId = parseInt(checkbox.dataset.categoryId);
                if (checkbox.checked) {
                    this.selectedCategoryIds.add(categoryId);
                } else {
                    this.selectedCategoryIds.delete(categoryId);
                }
                checkbox.closest('.category-item').classList.toggle('checked', checkbox.checked);
                this.updateBulkCategoryActions();
            });
        });

        // Inline delete buttons
        // Per-viewer report mute on shared categories: hides the category from
        // this user's reports only (owner's excluded-from-reports flag untouched)
        document.querySelectorAll('.category-mute-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const categoryId = parseInt(btn.dataset.categoryId);
                const muted = btn.dataset.muted !== '1';
                try {
                    await apiFetch(`/apps/budget/api/categories/${categoryId}/report-mute`, {
                        method: 'PUT',
                        body: { muted },
                    });
                    if (!this.reportMutedIds) this.reportMutedIds = new Set();
                    if (muted) {
                        this.reportMutedIds.add(categoryId);
                    } else {
                        this.reportMutedIds.delete(categoryId);
                    }
                    showSuccess(muted
                        ? t('budget', 'Category hidden from your reports')
                        : t('budget', 'Category shown in your reports again'));
                    this.renderCategoriesTree();
                    this.setupCategoriesEventListeners();
                } catch (error) {
                    console.error('Failed to update report mute:', error);
                    showError(t('budget', 'Failed to update report preference'));
                }
            });
        });

        document.querySelectorAll('.category-delete-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const categoryId = parseInt(btn.dataset.categoryId);
                this.deleteCategoryById(categoryId);
            });
        });
    }

    setupDragAndDrop() {
        const categoryItems = document.querySelectorAll('.category-item');

        categoryItems.forEach(item => {
            item.addEventListener('dragstart', (e) => {
                e.dataTransfer.setData('text/plain', item.dataset.categoryId);
                item.classList.add('dragging');
            });

            item.addEventListener('dragend', (_e) => {
                item.classList.remove('dragging');
                document.querySelectorAll('.drop-indicator').forEach(el => el.remove());
                document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
            });

            item.addEventListener('dragover', (e) => {
                e.preventDefault();
                this.showDropIndicator(e, item);
            });

            item.addEventListener('drop', (e) => {
                e.preventDefault();
                const draggedId = parseInt(e.dataTransfer.getData('text/plain'));
                const targetId = parseInt(item.dataset.categoryId);

                if (draggedId !== targetId && !this.isDropInOwnBranch(draggedId, item)) {
                    this.reorderCategory(draggedId, targetId, this.getDropPosition(e, item));
                }
            });

            // Keyboard equivalent of the drag, so reordering does not need a
            // pointer: Alt+Up/Down moves among siblings, Alt+Right nests under
            // the category above, Alt+Left moves out to the parent's level.
            // Same reorder endpoint (and the same shared-category rules) as a drop.
            item.addEventListener('keydown', (e) => {
                if (!e.altKey || e.target !== item) return;
                const move = this.keyboardReorderTarget(item, e.key);
                if (move === undefined) return;
                e.preventDefault();
                if (!move) return;
                const id = parseInt(item.dataset.categoryId);
                this.reorderCategory(id, move.targetId, move.position).then(() => {
                    document.querySelector(`.category-item[data-category-id="${id}"]`)?.focus();
                });
            });
        });
    }

    /**
     * Whether a drop on targetItem lands inside the dragged category's own
     * branch. Any position next to or under one of its own subcategories
     * would make it a descendant of itself, so such a drop is ignored.
     *
     * @param {number} draggedId - the category being dragged
     * @param {HTMLElement} targetItem - the .category-item dropped on
     * @returns {boolean}
     */
    isDropInOwnBranch(draggedId, targetItem) {
        const draggedNode = document
            .querySelector(`.category-item[data-category-id="${draggedId}"]`)
            ?.closest('.category-node');
        return !!draggedNode && draggedNode.contains(targetItem);
    }

    /**
     * Where an Alt+Arrow key press moves a category in the tree.
     *
     * @param {HTMLElement} item - the focused .category-item
     * @param {string} key - KeyboardEvent.key
     * @returns {{targetId: number, position: string}|null|undefined}
     *          undefined for a key that is not a move, null when there is
     *          nowhere to move (already first, last or top level)
     */
    keyboardReorderTarget(item, key) {
        const node = item.closest('.category-node');
        if (!node) return undefined;
        const idOf = (n) => parseInt(n?.querySelector(':scope > .category-item')?.dataset.categoryId);
        const sibling = (dir) => {
            let el = node[dir];
            while (el && !el.classList.contains('category-node')) el = el[dir];
            return el;
        };

        switch (key) {
            case 'ArrowUp': {
                const prev = sibling('previousElementSibling');
                return prev ? { targetId: idOf(prev), position: 'above' } : null;
            }
            case 'ArrowDown': {
                const next = sibling('nextElementSibling');
                return next ? { targetId: idOf(next), position: 'below' } : null;
            }
            case 'ArrowRight': {
                const prev = sibling('previousElementSibling');
                return prev ? { targetId: idOf(prev), position: 'child' } : null;
            }
            case 'ArrowLeft': {
                const parent = node.parentElement?.closest('.category-node');
                return parent ? { targetId: idOf(parent), position: 'below' } : null;
            }
            default:
                return undefined;
        }
    }

    showDropIndicator(e, targetItem) {
        // Remove existing indicators
        document.querySelectorAll('.drop-indicator').forEach(el => el.remove());
        document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));

        const rect = targetItem.getBoundingClientRect();
        const y = e.clientY - rect.top;
        const threshold = rect.height / 3;

        const indicator = document.createElement('div');
        indicator.className = 'drop-indicator';

        if (y < threshold) {
            // Drop above
            indicator.classList.add('top');
            targetItem.parentNode.insertBefore(indicator, targetItem);
        } else if (y > rect.height - threshold) {
            // Drop below
            indicator.classList.add('bottom');
            targetItem.parentNode.insertBefore(indicator, targetItem.nextSibling);
        } else {
            // Drop as child
            indicator.classList.add('child');
            targetItem.classList.add('drag-over');
            targetItem.appendChild(indicator);
        }
    }

    getDropPosition(e, targetItem) {
        const rect = targetItem.getBoundingClientRect();
        const y = e.clientY - rect.top;
        const threshold = rect.height / 3;

        if (y < threshold) return 'above';
        if (y > rect.height - threshold) return 'below';
        return 'child';
    }

    async reorderCategory(draggedId, targetId, position) {
        try {
            const draggedCategory = this.findCategoryById(draggedId);
            const targetCategory = this.findCategoryById(targetId);

            if (!draggedCategory || !targetCategory) return;

            // Shared categories belong to another user. A write-shared category may
            // be REORDERED among its same-owner write-shared siblings (above/below);
            // the server accepts only the sortOrder change (parentId/type stay
            // owner-only). Nesting one under another needs Full control of both.
            // Everything else — read-shared, cross-owner, or mixing own and
            // shared — is blocked for clear UX (#328).
            if (draggedCategory._shared || targetCategory._shared) {
                const sameOwnerShared =
                    draggedCategory._shared && targetCategory._shared &&
                    draggedCategory._sharedBy === targetCategory._sharedBy;
                const allowed = position === 'child'
                    ? sameOwnerShared && draggedCategory._canManage && targetCategory._canManage
                    : sameOwnerShared && draggedCategory._canWrite && targetCategory._canWrite;
                if (!allowed) {
                    showWarning(t('budget', 'Shared categories can only be reordered among themselves'));
                    return;
                }
            }

            // The server renumbers the whole sibling group from (target, position)
            // so the result is deterministic — setting a single sortOrder collided
            // with a sibling and the move was silently dropped (#328).
            await apiFetch(`/apps/budget/api/categories/${draggedId}/reorder`, {
                method: 'POST',
                body: { targetId, position },
                errorMessage: t('budget', 'Failed to reorder category'),
            });

            // Reload categories to reflect changes
            await this.loadCategories();
            showSuccess(t('budget', 'Category reordered successfully'));

        } catch (error) {
            console.error('Failed to reorder category:', error);
            showError(t('budget', 'Failed to reorder category'));
        }
    }

    selectCategory(categoryId) {
        // Update selection in tree
        document.querySelectorAll('.category-item').forEach(item => {
            item.classList.toggle('selected', parseInt(item.dataset.categoryId) === categoryId);
        });

        // Find and store selected category
        this.selectedCategory = this.findCategoryById(categoryId);

        if (this.selectedCategory) {
            this.showCategoryDetails(this.selectedCategory);
        }
    }

    async showCategoryDetails(category) {
        // Hide empty state, show details
        const emptyEl = document.getElementById('category-details-empty');
        const contentEl = document.getElementById('category-details-content');

        if (emptyEl) emptyEl.style.display = 'none';
        if (contentEl) contentEl.style.display = 'block';

        // Update category overview
        this.updateCategoryOverview(category);

        // Store current category for refresh
        this._currentCategory = category;
        // Dropped before the fetch, so a failure leaves View All falling back
        // to this category rather than reusing the last one's subtree (#359).
        this._detailScope = null;

        // Read-shared categories show tag sets read-only; write-shared and own
        // categories can edit them (#328).
        const isReadShared = !!category._shared && !category._canWrite;

        // Action button visibility by ownership/write access, set before the
        // fetch so the last category's buttons don't linger while it loads:
        //  - own category    → Edit + Delete
        //  - write-shared     → Edit only (delete is owner-only), except a
        //                       subcategory you added under Full control
        //  - read-shared      → neither (read-only details view, #328)
        const editBtn = document.getElementById('edit-category-btn');
        const deleteBtn = document.getElementById('delete-category-btn');
        const canDelete = !category._shared || !!category._canDelete;
        if (editBtn) editBtn.style.display = isReadShared ? 'none' : '';
        if (deleteBtn) deleteBtn.style.display = canDelete ? '' : 'none';

        // Load data from server in parallel
        const [detailsRes, transactions] = await Promise.all([
            this.fetchCategoryDetails(category.id),
            apiFetch(`/apps/budget/api/categories/${category.id}/transactions?limit=5`).catch(() => null),
            this.app.renderCategoryTagSetsList(category.id, isReadShared),
        ]);

        if (detailsRes) {
            // Kept for the View All button, so it opens the same categories the
            // figures above it were drawn from (#359).
            this._detailScope = detailsRes.scope || null;
            this.updateAnalyticsFromServer(detailsRes);
            this.renderCategorySpendingChartFromServer(detailsRes.monthlySpending, category.color, detailsRes.budget, detailsRes.budgetPeriod);
        }

        if (transactions) {
            this.renderRecentTransactions(transactions);
        }

        // Populate account selector
        const accountSelect = document.getElementById('category-chart-account');
        if (accountSelect && this.app.accounts) {
            const currentVal = accountSelect.value;
            accountSelect.innerHTML = `<option value="">${t('budget', 'All Accounts')}</option>`;
            this.app.accounts.forEach(acc => {
                accountSelect.innerHTML += `<option value="${acc.id}">${dom.escapeHtml(acc.name)}</option>`;
            });
            accountSelect.value = currentVal;
            accountSelect.onchange = () => this.refreshCategoryChart();
        }

        // Wire up period selector
        const periodSelect = document.getElementById('category-chart-period');
        if (periodSelect) {
            periodSelect.onchange = () => this.refreshCategoryChart();
        }

        // Budget periods or calendar months: only a choice with a start day
        const monthsSelect = document.getElementById('category-chart-months');
        if (monthsSelect) {
            monthsSelect.style.display = this._budgetStartDay() > 1 ? '' : 'none';
            monthsSelect.value = this._chartCalendarMonths() ? 'calendar' : 'budget';
            monthsSelect.onchange = () => {
                localStorage.setItem(CHART_MONTHS_STORAGE_KEY, monthsSelect.value);
                this.refreshCategoryChart();
            };
        }
    }

    /**
     * The date window and account the Category Details panel is currently
     * showing, from its period/account selectors. Shared by the details
     * fetch and the View All drill-down so the opened list covers exactly
     * the window the panel's figures were computed over (#361).
     */
    _detailWindow(months = null) {
        const periodSelect = document.getElementById('category-chart-period');
        const accountSelect = document.getElementById('category-chart-account');
        const m = months || (periodSelect ? parseInt(periodSelect.value) : 12);
        const accountId = accountSelect ? accountSelect.value : '';
        // Budget months, so a custom start day's periods arrive whole: the
        // window opens where the period m months before this one begins.
        const startDay = this._chartStartDay();
        const firstMonth = formatters.shiftMonth(formatters.currentBudgetMonth(startDay), -m);
        const startStr = formatters.budgetMonthRange(firstMonth, startDay).start;
        const endStr = formatters.formatDateForAPI(new Date());
        return { startStr, endStr, accountId };
    }

    async fetchCategoryDetails(categoryId, months = null) {
        try {
            const { startStr, endStr, accountId } = this._detailWindow(months);

            let url = `/apps/budget/api/categories/${categoryId}/details?startDate=${startStr}&endDate=${endStr}`;
            if (accountId) {
                url += `&accountId=${accountId}`;
            }
            if (this._chartCalendarMonths()) {
                url += '&calendarMonths=1';
            }

            return await apiFetch(url).catch(() => null);
        } catch (error) {
            console.error('Failed to fetch category details:', error);
            return null;
        }
    }

    async refreshCategoryChart() {
        if (!this._currentCategory) return;
        const details = await this.fetchCategoryDetails(this._currentCategory.id);
        if (details) {
            // "This month" and the trend follow the chart's months, so a
            // switch between budget and calendar months moves them too
            this.updateAnalyticsFromServer(details);
            this.renderCategorySpendingChartFromServer(details.monthlySpending, this._currentCategory.color, details.budget, details.budgetPeriod);
        }
    }

    updateCategoryOverview(category) {
        const nameEl = document.getElementById('category-display-name');
        if (nameEl) nameEl.textContent = category.name;

        const iconEl = document.getElementById('category-display-icon');
        if (iconEl) {
            iconEl.className = 'category-icon large';
            iconEl.style.backgroundColor = category.color || '#999';
            iconEl.style.color = categoryIconColour(category.color || '#999');
            iconEl.innerHTML = categoryIconSvg(category.icon, 24);
        }

        const typeEl = document.getElementById('category-display-type');
        if (typeEl) {
            const typeLabels = { expense: t('budget', 'Expense'), income: t('budget', 'Income') };
            typeEl.textContent = typeLabels[category.type] || category.type;
            typeEl.className = `category-type-badge ${category.type}`;
        }

        // An income category earns rather than spends, so its total and chart
        // say so (#422).
        const isIncome = category.type === 'income';
        const totalLabelEl = document.getElementById('category-total-label');
        if (totalLabelEl) totalLabelEl.textContent = isIncome ? t('budget', 'Total Income') : t('budget', 'Total Spent');
        const chartTitleEl = document.getElementById('category-chart-title');
        if (chartTitleEl) chartTitleEl.textContent = isIncome ? t('budget', 'Monthly Income') : t('budget', 'Monthly Spending');

        // Build category path
        const path = this.getCategoryPath(category);
        const pathEl = document.getElementById('category-display-path');
        if (pathEl) pathEl.textContent = path;
    }

    updateAnalyticsFromServer(details) {
        const countEl = document.getElementById('total-transactions-count');
        if (countEl) countEl.textContent = details.count.toLocaleString(formatters.userLocale());

        const avgEl = document.getElementById('avg-transaction-amount');
        if (avgEl) avgEl.textContent = this.formatCurrency(details.average);

        const trendEl = document.getElementById('category-trend');
        if (trendEl) {
            const trendMap = {
                increasing: '\u2197 ' + t('budget', 'Increasing'),
                decreasing: '\u2198 ' + t('budget', 'Decreasing'),
                stable: '\u2192 ' + t('budget', 'Stable'),
            };
            trendEl.textContent = trendMap[details.trend] || '\u2014';
        }

        const totalSpentEl = document.getElementById('category-total-spent-value');
        if (totalSpentEl) totalSpentEl.textContent = this.formatCurrency(details.total);

        const thisMonthEl = document.getElementById('category-this-month');
        if (thisMonthEl) thisMonthEl.textContent = this.formatCurrency(details.thisMonth);
        // With a budget start day the figure is the running budget period,
        // which isn't the calendar month (#447).
        const thisMonthLabelEl = document.getElementById('category-this-month-label');
        if (thisMonthLabelEl) {
            thisMonthLabelEl.textContent = this._chartStartDay() > 1
                ? t('budget', 'This Period')
                : t('budget', 'This Month');
        }
    }

    renderRecentTransactions(transactions) {
        const container = document.getElementById('category-recent-transactions');
        if (!container) return;

        if (!transactions || transactions.length === 0) {
            container.innerHTML = '<div class="empty-state"><p>' + t('budget', 'No transactions in this category yet.') + '</p></div>';
            return;
        }

        container.innerHTML = transactions.map(transaction => {
            // A split transaction has no category of its own, so it is listed at
            // the share that belongs to this category — the same figure the
            // total above counted — with the whole transaction named underneath
            // (#359).
            const isSplit = !!transaction.isSplit;
            const whole = transaction.transactionAmount ?? transaction.amount;
            const showsWholeToo = isSplit
                && Math.abs(Math.abs(transaction.amount) - Math.abs(whole)) > 0.005;
            // A part may be negative — a receipt's discount line — which flips
            // the row's direction, so take the sign from the share rather than
            // from the transaction's own type.
            const signed = transaction.type === 'credit' ? transaction.amount : -transaction.amount;
            const isInbound = signed >= 0;
            const partsTitle = isSplit && transaction.splitCategories
                ? transaction.splitCategories
                    .map(part => dom.escapeHtml((part.categoryName || t('budget', 'Uncategorized'))
                        + ': ' + this.formatCurrency(part.amount)))
                    .join('&#10;')
                : '';

            return `
            <div class="transaction-item"${partsTitle ? ` title="${partsTitle}"` : ''}>
                <div class="transaction-description">
                    ${dom.escapeHtml(transaction.description || '')}
                    ${isSplit ? `<span class="split-indicator" title="${t('budget', 'Part of a split transaction. The amount shown is the part in this category.')}">${t('budget', 'Split part')}</span>` : ''}
                    ${showsWholeToo ? `<span class="transaction-split-whole">${t('budget', 'Split part of {total}', { total: this.formatCurrency(Math.abs(whole)) })}</span>` : ''}
                </div>
                <div class="transaction-date">${this.formatDate(transaction.date)}</div>
                <div class="transaction-amount ${isInbound ? 'credit' : 'debit'}">
                    ${isInbound ? '+' : '-'}${this.formatCurrency(Math.abs(transaction.amount))}
                </div>
            </div>
        `;
        }).join('');
    }

    /**
     * Open the Transactions view filtered to this category — the panel lists
     * only the five most recent, and until now this button did nothing at all
     * (#359).
     */
    viewAllCategoryTransactions() {
        const category = this._currentCategory || this.selectedCategory;
        if (!category) return;

        const ids = this._detailScope?.categoryIds?.length
            ? this._detailScope.categoryIds
            : [category.id];

        // No direction filter: the netted figures and the Recent Transactions
        // list this button sits under are direction-blind, so the drill-down
        // must show refund credits too, not just the debits. And it covers
        // the same window and account the panel's figures do — an all-time
        // all-accounts list could never reconcile with them (#361).
        const { startStr, endStr, accountId } = this._detailWindow();
        this.app.openTransactionsForCategory(ids, {
            type: '', dateFrom: startStr, dateTo: endStr, accountId,
        });
    }

    renderCategorySpendingChartFromServer(monthlySpending, categoryColor, budget = 0, budgetPeriod = 'monthly') {
        const canvas = document.getElementById('category-spending-chart');
        if (!canvas) return;

        if (this.categoryChart) {
            this.categoryChart.destroy();
            this.categoryChart = null;
        }

        // Determine how many months to show from the period selector
        const periodSelect = document.getElementById('category-chart-period');
        const monthCount = periodSelect ? parseInt(periodSelect.value) : 12;

        // Build labels and amounts from server data, filling gaps for missing
        // months. The server keys them by budget month, ending with the one
        // running today.
        const startDay = this._chartStartDay();
        const currentMonth = formatters.currentBudgetMonth(startDay);
        const labels = [];
        const amounts = [];
        // With a budget start day a bar named after a month runs from one
        // start day to the next, so its tooltip gives the dates (#447).
        const ranges = [];
        const serverMap = {};
        for (const entry of (monthlySpending || [])) {
            serverMap[entry.month] = entry.total;
        }
        for (let i = monthCount - 1; i >= 0; i--) {
            const key = formatters.shiftMonth(currentMonth, -i);
            const d = formatters.parseLocalDate(`${key}-01`);
            const label = monthCount > 12
                ? d.toLocaleDateString(formatters.userLocale(), { month: 'short', year: '2-digit' })
                : d.toLocaleDateString(formatters.userLocale(), { month: 'short' });
            labels.push(label);
            amounts.push(serverMap[key] || 0);
            ranges.push(startDay > 1 ? formatters.budgetMonthRange(key, startDay).label : null);
        }

        const noteEl = document.getElementById('category-chart-note');
        if (noteEl) {
            noteEl.textContent = startDay > 1
                ? t('budget', 'Each bar is a budget month starting on day {day}, your Budget Cycle Start Day in Settings.', { day: startDay })
                : '';
            noteEl.style.display = startDay > 1 ? '' : 'none';
        }

        const chartColor = categoryColor || 'rgba(54, 162, 235, 0.7)';
        const ctx = canvas.getContext('2d');

        const seriesLabel = this._currentCategory?.type === 'income'
            ? t('budget', 'Income')
            : t('budget', 'Spending');
        const datasets = [{
            label: seriesLabel,
            data: amounts,
            backgroundColor: chartColor,
            borderRadius: 4,
            order: 2,
        }];

        // Add budget line if a budget is set
        if (budget > 0) {
            // Convert budget to monthly equivalent for display
            let monthlyBudget = budget;
            switch (budgetPeriod) {
                case 'weekly': monthlyBudget = budget * 4.33; break;
                case 'quarterly': monthlyBudget = budget / 3; break;
                case 'yearly': monthlyBudget = budget / 12; break;
            }

            datasets.push({
                label: t('budget', 'Budget'),
                data: Array(labels.length).fill(monthlyBudget),
                type: 'line',
                borderColor: semanticColour('negative', '#e9322d'),
                borderDash: [6, 3],
                borderWidth: 2,
                pointRadius: 0,
                fill: false,
                order: 1,
            });
        }

        this.categoryChart = new Chart(ctx, {
            type: 'bar',
            data: { labels, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: budget > 0, position: 'top', labels: { usePointStyle: true, padding: 10 } },
                    tooltip: {
                        callbacks: {
                            title: (items) => (items.length && ranges[items[0].dataIndex]) || (items.length ? items[0].label : ''),
                            label: (context) => `${context.dataset.label}: ${this.formatCurrency(context.raw)}`
                        }
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        ticks: { callback: v => this.formatCurrency(v) }
                    },
                    x: { grid: { display: false } }
                }
            }
        });
    }

    showCategoryDetailsEmpty() {
        const contentEl = document.getElementById('category-details-content');
        const emptyEl = document.getElementById('category-details-empty');

        if (contentEl) contentEl.style.display = 'none';
        if (emptyEl) emptyEl.style.display = 'flex';

        if (this.categoryChart) {
            this.categoryChart.destroy();
            this.categoryChart = null;
        }
    }

    toggleCategoryExpanded(categoryId) {
        if (!this.expandedCategories) this.expandedCategories = new Set();

        if (this.expandedCategories.has(categoryId)) {
            this.expandedCategories.delete(categoryId);
        } else {
            this.expandedCategories.add(categoryId);
        }
        this.renderCategoriesTree();
    }

    expandAllCategories() {
        if (!this.expandedCategories) this.expandedCategories = new Set();

        const allCategories = this.getAllCategoryIds(this.categoryTree || []);
        allCategories.forEach(id => this.expandedCategories.add(id));
        this.renderCategoriesTree();
    }

    collapseAllCategories() {
        if (!this.expandedCategories) this.expandedCategories = new Set();

        this.expandedCategories.clear();
        this.renderCategoriesTree();
    }

    searchCategories(query) {
        const lowerQuery = query.trim().toLowerCase();

        // A parent stays, opened, for a match somewhere under it: a match
        // under a collapsed one was hidden along with the rest of it
        const filterNode = (node) => {
            const item = node.querySelector(':scope > .category-item');
            const children = node.querySelector(':scope > .category-children');
            const matches = item.querySelector('.category-name').textContent.toLowerCase().includes(lowerQuery);
            const matchesBelow = children
                ? [...children.children].map(filterNode).some(Boolean)
                : false;
            item.style.display = matches || matchesBelow ? 'flex' : 'none';

            if (children) {
                const isOpen = lowerQuery
                    ? matchesBelow
                    : !!this.expandedCategories?.has(parseInt(item.dataset.categoryId));
                children.classList.toggle('collapsed', !isOpen);
                const toggle = item.querySelector('.category-toggle');
                toggle?.classList.toggle('expanded', isOpen);
                toggle?.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
            }

            return matches || matchesBelow;
        };

        document.querySelectorAll('#categories-tree > .category-node').forEach(filterNode);
    }

    // Helper methods
    findCategoryById(id) {
        const findInTree = (categories) => {
            for (const category of categories) {
                if (category.id === id) return category;
                if (category.children) {
                    const found = findInTree(category.children);
                    if (found) return found;
                }
            }
            return null;
        };

        // Search the merged tree first, then fall back to the management tree so
        // write-shared categories (which may be replaced by name in the merged
        // tree) remain resolvable with their _canWrite/_shared flags intact.
        return findInTree(this.categoryTree || [])
            || findInTree(this.managementTree || []);
    }

    getCategoryPath(category) {
        const path = [];
        let current = category;

        while (current?.parentId) {
            const parent = this.findCategoryById(current.parentId);
            if (parent) {
                path.unshift(parent.name);
                current = parent;
            } else {
                break;
            }
        }

        return path.length > 0 ? path.join(' › ') : t('budget', 'Root');
    }

    getAllCategoryIds(categories) {
        const ids = [];
        const traverse = (cats) => {
            cats.forEach(cat => {
                ids.push(cat.id);
                if (cat.children) traverse(cat.children);
            });
        };
        traverse(categories);
        return ids;
    }

    showAddCategoryModal() {
        const modal = document.getElementById('category-modal');
        const title = document.getElementById('category-modal-title');

        if (!modal || !title) {
            console.error('Category modal not found');
            return;
        }

        title.textContent = t('budget', 'Add Category');
        this.resetCategoryForm();

        // Re-enable fields that a prior write-shared edit may have locked
        const parentSelect = document.getElementById('category-parent');
        const typeSelect = document.getElementById('category-type');
        const excludedCheckbox = document.getElementById('category-excluded-from-reports');
        const notBudgetedCheckbox = document.getElementById('category-excluded-from-budget');
        if (parentSelect) parentSelect.disabled = false;
        if (typeSelect) typeSelect.disabled = false;
        if (excludedCheckbox) excludedCheckbox.disabled = false;
        if (notBudgetedCheckbox) notBudgetedCheckbox.disabled = false;

        // Set category type BEFORE populating parent dropdown so it filters correctly
        if (typeSelect && this.currentCategoryType) {
            typeSelect.value = this.currentCategoryType;
        }

        this.populateCategoryParentDropdown();

        // Show empty state for tag sets (can't add tag sets until category is saved)
        this.app.renderCategoryTagSetsUI(null);

        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');

        const nameField = document.getElementById('category-name');
        if (nameField) {
            nameField.focus();
        }
    }

    editSelectedCategory() {
        if (!this.selectedCategory) {
            return;
        }
        // Read-shared categories are not editable (they cannot be selected, but
        // guard defensively in case of unexpected state).
        if (this.selectedCategory._shared && !this.selectedCategory._canWrite) {
            return;
        }

        const modal = document.getElementById('category-modal');
        const title = document.getElementById('category-modal-title');

        if (!modal || !title) {
            console.error('Category modal not found');
            return;
        }

        const shared = !!this.selectedCategory._shared;
        const isWriteShared = shared && !!this.selectedCategory._canWrite
            && !this.selectedCategory._canManage;

        title.textContent = shared
            ? t('budget', 'Edit Shared Category')
            : t('budget', 'Edit Category');
        let parentScope = 'own';
        if (isWriteShared) {
            parentScope = 'locked';
        } else if (shared) {
            parentScope = { owner: this.selectedCategory._sharedBy };
        }
        this.populateCategoryParentDropdown(this.selectedCategory.id, this.selectedCategory.parentId, parentScope);
        this.loadCategoryData(this.selectedCategory);

        // For write-shared categories, lock fields that belong to the owner —
        // recipients may edit only name and colour. Structural fields (type,
        // parent) and the scope flags (excludedFromReports, excludedFromBudget)
        // stay with the owner, and with anyone the owner gave Full control.
        const parentSelect = document.getElementById('category-parent');
        const typeSelect = document.getElementById('category-type');
        const excludedCheckbox = document.getElementById('category-excluded-from-reports');
        const notBudgetedCheckbox = document.getElementById('category-excluded-from-budget');
        if (parentSelect) parentSelect.disabled = isWriteShared;
        if (typeSelect) typeSelect.disabled = isWriteShared;
        if (excludedCheckbox) excludedCheckbox.disabled = isWriteShared;
        if (notBudgetedCheckbox) notBudgetedCheckbox.disabled = isWriteShared;

        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');

        const nameField = document.getElementById('category-name');
        if (nameField) {
            nameField.focus();
        }
    }

    async deleteSelectedCategory() {
        if (!this.selectedCategory) {
            return;
        }
        // Only own categories can be deleted — shared categories (read or write)
        // are owner-only for deletion, bar a subcategory you added under Full
        // control, which the server allows while nothing uses it.
        const shared = !!this.selectedCategory._shared;
        if (shared && !this.selectedCategory._canDelete) {
            return;
        }

        const categoryId = this.selectedCategory.id;
        const categoryName = this.selectedCategory.name;
        if (!await confirmDialog(t('budget', 'Are you sure you want to delete the category "{name}"? This action cannot be undone.', { name: categoryName }), { destructive: true })) {
            return;
        }

        try {
            // No reassign for a shared one: moving the owner's transactions
            // is the owner's call, so the server refuses it in use instead
            const { deleted, reassigned } = shared
                ? await this._sendCategoryDelete(categoryId, false).then(() => ({ deleted: true, reassigned: false }))
                : await this._deleteCategoryWithReassign(categoryId, categoryName);
            if (!deleted) return;

            showSuccess(reassigned
                ? t('budget', 'Category deleted; its transactions are now Uncategorized')
                : t('budget', 'Category deleted successfully'));
            this.selectedCategory = null;
            await this.loadCategories();
            await this.app.loadInitialData();
            this.showCategoryDetailsEmpty();
        } catch (error) {
            showError(error.message || t('budget', 'Failed to delete category'));
        }
    }

    async deleteCategoryById(categoryId) {
        const category = this.findCategoryById(categoryId);
        // Safety: the inline delete button is never rendered for shared items
        // (own or write-shared), so this should not be reachable for them.
        if (category?._shared) {
            return;
        }
        const categoryName = category ? category.name : t('budget', 'this category');

        if (!await confirmDialog(t('budget', 'Are you sure you want to delete "{name}"? This action cannot be undone.', { name: categoryName }), { destructive: true })) {
            return;
        }

        try {
            const { deleted, reassigned } = await this._deleteCategoryWithReassign(categoryId, categoryName);
            if (!deleted) return;

            showSuccess(reassigned
                ? t('budget', 'Category deleted; its transactions are now Uncategorized')
                : t('budget', 'Category deleted successfully'));
            if (this.selectedCategory?.id === categoryId) {
                this.selectedCategory = null;
                this.showCategoryDetailsEmpty();
            }
            this.selectedCategoryIds.delete(categoryId);
            await this.loadCategories();
            await this.app.loadInitialData();
        } catch (error) {
            showError(error.message || t('budget', 'Failed to delete category'));
        }
    }

    /**
     * Send the category DELETE request. When reassign is true, the server moves
     * the category's (and descendants') transactions to No Category first (#332).
     */
    _sendCategoryDelete(categoryId, reassign) {
        return apiFetch(`/apps/budget/api/categories/${categoryId}`
            + (reassign ? '?reassign=true' : ''), {
            method: 'DELETE',
            errorMessage: t('budget', 'Failed to delete category'),
        });
    }

    /**
     * Delete a category, offering to move its transactions to No Category when
     * it (or a descendant) still has any (#332). Returns { deleted, reassigned }.
     * The transaction count is checked up front, so a category without
     * transactions is deleted with a single request. One with transactions
     * first asks GET /api/projects whether a project uses the branch (#391):
     * if one does, the plain delete goes to the server, which refuses and names
     * the project; if not, the user is asked before deleting with reassign.
     * The 409 branch is a fallback for transactions the count map does not
     * cover (e.g. in a report-excluded account).
     */
    async _deleteCategoryWithReassign(categoryId, categoryName) {
        const reassignPrompt = t('budget', 'This category still has transactions assigned to it. Move them to Uncategorized and delete "{name}"?', { name: categoryName });

        let reassign = this._categoryOrDescendantsHaveTransactions(categoryId);
        // A project on this branch makes the server refuse the delete and name
        // the project, so moving the transactions first would not help: send
        // the plain delete and show that refusal instead of asking (#391).
        if (reassign && await this._projectUsesCategoryBranch(categoryId)) {
            reassign = false;
        }
        if (reassign && !await confirmDialog(reassignPrompt, { destructive: true })) {
            return { deleted: false, reassigned: false };
        }

        try {
            await this._sendCategoryDelete(categoryId, reassign);
        } catch (error) {
            if (reassign || !(error instanceof ApiError) || error.status !== 409
                || error.data?.code !== 'has_transactions') {
                throw error;
            }
            if (!await confirmDialog(reassignPrompt, { destructive: true })) {
                return { deleted: false, reassigned: false };
            }
            reassign = true;
            await this._sendCategoryDelete(categoryId, true);
        }
        return { deleted: true, reassigned: reassign };
    }

    /** Whether a category or any of its descendants has transactions (from the count map). */
    _categoryOrDescendantsHaveTransactions(categoryId) {
        const counts = this.serverTransactionCounts || {};
        return this._selfAndDescendantIds(categoryId).some(id => (counts[id] || 0) > 0);
    }

    _selfAndDescendantIds(categoryId) {
        const ids = [categoryId];
        const walk = (node) => (node?.children || []).forEach(child => {
            ids.push(child.id);
            walk(child);
        });
        walk(this.findCategoryById(categoryId));
        return ids;
    }

    /**
     * Whether a project, or one of its subcategory amounts, uses this category
     * or one below it (#391). Only the owner can delete a category and only the
     * owner's projects can use it, so matching ids is enough. If the projects
     * cannot be loaded this answers false and the server still refuses.
     */
    async _projectUsesCategoryBranch(categoryId) {
        const ids = new Set(this._selfAndDescendantIds(categoryId));
        try {
            const projects = await apiFetch('/apps/budget/api/projects');
            return Array.isArray(projects) && projects.some(project =>
                ids.has(project.categoryId)
                || (project.allocations || []).some(allocation => ids.has(allocation.categoryId)));
        } catch {
            return false;
        }
    }

    updateBulkCategoryActions() {
        const toolbar = document.getElementById('category-bulk-toolbar');
        const countSpan = document.getElementById('category-bulk-count');
        const selectedCount = this.selectedCategoryIds ? this.selectedCategoryIds.size : 0;

        if (toolbar) {
            toolbar.style.display = selectedCount > 0 ? 'flex' : 'none';
        }
        if (countSpan) {
            countSpan.textContent = n('budget', '%n selected', '%n selected', selectedCount);
        }
    }

    async bulkDeleteCategories() {
        const count = this.selectedCategoryIds.size;
        if (count === 0) return;

        if (!await confirmDialog(n('budget', 'Are you sure you want to delete %n category? This action cannot be undone.', 'Are you sure you want to delete %n categories? This action cannot be undone.', count), { destructive: true })) {
            return;
        }

        const categoryIds = [...this.selectedCategoryIds];
        let deleted = 0;
        let errors = [];

        for (const categoryId of categoryIds) {
            // Gone already, with the parent deleted before it
            if (!this.selectedCategoryIds.has(categoryId)) continue;

            try {
                await apiFetch(`/apps/budget/api/categories/${categoryId}`, {
                    method: 'DELETE',
                    errorMessage: t('budget', 'Failed to delete'),
                });

                // Its subcategories went with it
                const category = this.findCategoryById(categoryId);
                [categoryId, ...this.getAllCategoryIds(category?.children || [])].forEach(id => {
                    if (this.selectedCategoryIds.delete(id)) deleted++;
                });
            } catch (error) {
                const category = this.findCategoryById(categoryId);
                errors.push(`${category?.name || categoryId}: ${error.message}`);
            }
        }

        if (deleted > 0) {
            showSuccess(n('budget', '%n category deleted successfully', '%n categories deleted successfully', deleted));
            this.selectedCategory = null;
            this.showCategoryDetailsEmpty();
            await this.loadCategories();
            await this.app.loadInitialData();
        }

        if (errors.length > 0) {
            showError(t('budget', 'Failed to delete: {errors}', { errors: errors.join(', ') }));
        }

        this.updateBulkCategoryActions();
    }

    /**
     * Give the selected categories a colour each, different from one another
     * and from the categories left unselected while the palette lasts (#392).
     */
    async recolorSelectedCategories() {
        const categoryIds = [...this.selectedCategoryIds];
        const count = categoryIds.length;
        if (count === 0) return;

        if (!await confirmDialog(n('budget', 'Give %n category a new color? Its current color will be replaced.', 'Give %n categories new colors? Their current colors will be replaced.', count))) {
            return;
        }

        const selected = new Set(categoryIds);
        const keptColors = (this.allCategories || [])
            .filter(category => !selected.has(category.id))
            .map(category => category.color);
        const colors = distinctCategoryColors(count, keptColors);

        let recolored = 0;
        const errors = [];

        for (const [index, categoryId] of categoryIds.entries()) {
            const category = this.findCategoryById(categoryId);
            try {
                await apiFetch(`/apps/budget/api/categories/${categoryId}`, {
                    method: 'PUT',
                    body: { color: colors[index] },
                    errorMessage: t('budget', 'Failed to update category'),
                });

                recolored++;
            } catch (error) {
                errors.push(`${category?.name || categoryId}: ${error.message}`);
            }
        }

        if (recolored > 0) {
            showSuccess(n('budget', '%n category recolored', '%n categories recolored', recolored));
            await this.loadCategories();
            await this.app.loadInitialData();
        }

        if (errors.length > 0) {
            showError(t('budget', 'Failed to recolor: {errors}', { errors: errors.join(', ') }));
        }
    }

    clearCategorySelection() {
        this.selectedCategoryIds.clear();
        document.querySelectorAll('.category-checkbox').forEach(cb => {
            cb.checked = false;
        });
        document.querySelectorAll('.category-item.checked').forEach(item => {
            item.classList.remove('checked');
        });
        this.updateBulkCategoryActions();
    }

    selectAllCategories() {
        const checkboxes = document.querySelectorAll('.category-checkbox');
        checkboxes.forEach(cb => {
            const categoryId = parseInt(cb.dataset.categoryId);
            cb.checked = true;
            this.selectedCategoryIds.add(categoryId);
            cb.closest('.category-item').classList.add('checked');
        });
        this.updateBulkCategoryActions();
    }

    resetCategoryForm() {
        const form = document.getElementById('category-form');
        if (form) {
            form.reset();
        }

        const categoryId = document.getElementById('category-id');
        if (categoryId) categoryId.value = '';

        const colorInput = document.getElementById('category-color');
        if (colorInput) colorInput.value = nextCategoryColor((this.allCategories || []).map(c => c.color));

        const iconInput = document.getElementById('category-icon');
        if (iconInput) iconInput.value = 'icon-tag';
        this.syncCategoryIconPicker();

        const excludedCheckbox = document.getElementById('category-excluded-from-reports');
        if (excludedCheckbox) excludedCheckbox.checked = false;

        const notBudgetedCheckbox = document.getElementById('category-excluded-from-budget');
        if (notBudgetedCheckbox) notBudgetedCheckbox.checked = false;
    }

    loadCategoryData(category) {
        document.getElementById('category-id').value = category.id;
        document.getElementById('category-name').value = category.name;
        document.getElementById('category-type').value = category.type;
        document.getElementById('category-parent').value = category.parentId || '';
        document.getElementById('category-color').value = category.color || '#3b82f6';

        const iconInput = document.getElementById('category-icon');
        if (iconInput) iconInput.value = category.icon || 'icon-tag';
        this.syncCategoryIconPicker();

        const excludedCheckbox = document.getElementById('category-excluded-from-reports');
        if (excludedCheckbox) {
            excludedCheckbox.checked = category.excludedFromReports || false;
        }

        const notBudgetedCheckbox = document.getElementById('category-excluded-from-budget');
        if (notBudgetedCheckbox) {
            notBudgetedCheckbox.checked = category.excludedFromBudget || false;
        }

        // Load tag sets for this category
        this.app.renderCategoryTagSetsUI(category.id);
    }

    /**
     * Fill the parent picker for the category being saved. scope is 'add',
     * 'own' or { owner } (see parentPickerTree), or 'locked' for a
     * write-shared category, whose picker is disabled but must still show its
     * current parent from the merged tree.
     */
    populateCategoryParentDropdown(excludeId = null, selectedId = null, scope = 'add') {
        this._parentPickerArgs = [excludeId, selectedId, scope];
        const parentSelect = document.getElementById('category-parent');
        if (!parentSelect) return;

        const typeSelect = document.getElementById('category-type');
        const currentType = typeSelect ? typeSelect.value : 'expense';

        parentSelect.innerHTML = `<option value="">${t('budget', 'None (Top Level)')}</option>`;

        if (this.categoryTree) {
            const tree = scope === 'locked'
                ? this.categoryTree
                : parentPickerTree(this.app.rawCategoryTree, scope);
            dom.populateCategorySelect(parentSelect, tree, {
                typeFilter: currentType,
                excludeId: excludeId ? parseInt(excludeId) : null,
                selectedId: selectedId ? parseInt(selectedId) : null,
            });
        }
    }

    /** Refill the parent picker for the form as it was opened (type changed). */
    refreshCategoryParentDropdown() {
        const [excludeId, selectedId] = this._parentPickerArgs || [];
        const scope = this._parentPickerArgs?.[2] ?? 'add';
        this.populateCategoryParentDropdown(excludeId ?? null, selectedId ?? null, scope);
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveCategory() {
        return once('category-save', document.querySelector('#category-form [type="submit"]'), () => this._saveCategory());
    }

    async _saveCategory() {
        const categoryId = document.getElementById('category-id').value;
        const name = document.getElementById('category-name').value.trim();
        const type = document.getElementById('category-type').value;
        const parentId = document.getElementById('category-parent').value || null;
        const color = document.getElementById('category-color').value;
        const icon = document.getElementById('category-icon')?.value || null;

        if (!name) {
            showWarning(t('budget', 'Category name is required'));
            return;
        }

        const excludedFromReports = document.getElementById('category-excluded-from-reports')?.checked || false;
        const excludedFromBudget = document.getElementById('category-excluded-from-budget')?.checked || false;

        // When editing a write-shared category, the recipient may change only
        // cosmetic fields (name, colour, icon). Structural fields (type, parent), budget
        // fields and the scope flags (excludedFromReports, excludedFromBudget)
        // belong to the owner and are stripped server-side too. Guard precisely on
        // the category being edited so creating a new category is never affected
        // by a stale selection.
        const isEditingWriteShared = !!categoryId
            && this.selectedCategory
            && String(this.selectedCategory.id) === String(categoryId)
            && !!this.selectedCategory._shared
            && !!this.selectedCategory._canWrite
            && !this.selectedCategory._canManage;

        const categoryData = { name, color, icon };
        if (!isEditingWriteShared) {
            categoryData.type = type;
            categoryData.parentId = parentId ? parseInt(parentId) : null;
            categoryData.excludedFromReports = excludedFromReports;
            categoryData.excludedFromBudget = excludedFromBudget;
        }

        try {
            const isEdit = !!categoryId;
            const url = isEdit
                ? `/apps/budget/api/categories/${categoryId}`
                : '/apps/budget/api/categories';
            const method = isEdit ? 'PUT' : 'POST';

            const savedCategory = await apiFetch(url, {
                method,
                body: categoryData,
                errorMessage: t('budget', 'Failed to save category'),
            });

            showSuccess(isEdit ? t('budget', 'Category updated successfully') : t('budget', 'Category created successfully'));
            this.app.hideModals();
            await this.loadCategories();
            await this.app.loadInitialData();

            // Re-select the category to update the details panel
            const categoryIdToSelect = isEdit ? parseInt(categoryId) : savedCategory.id;
            if (categoryIdToSelect) {
                this.selectCategory(categoryIdToSelect);
            }
        } catch (error) {
            console.error('Failed to save category:', error);
            showError(error.message || t('budget', 'Failed to save category'));
        }
    }

    async createDefaultCategories() {
        // A second click while the seed request is in flight would race the
        // duplicate checks server-side and can create doubled categories (#348).
        if (this._creatingDefaults) {
            return;
        }
        this._creatingDefaults = true;
        try {
            await apiFetch('/apps/budget/api/setup/initialize', {
                method: 'POST',
                body: {},
                errorMessage: t('budget', 'Failed to create default categories'),
            });

            showSuccess(t('budget', 'Default categories created successfully'));
            await this.loadCategories();
            await this.app.loadInitialData();
        } catch (error) {
            console.error('Failed to create default categories:', error);
            showError(error.message || t('budget', 'Failed to create default categories'));
        } finally {
            this._creatingDefaults = false;
        }
    }

    // ===================================
    // Category tree import / export (#354)
    // ===================================

    /** Download the user's own category tree as a JSON file. */
    async exportCategories() {
        try {
            const blob = await apiFetch('/apps/budget/api/categories/export', {
                responseType: 'blob',
                errorMessage: t('budget', 'Failed to export categories'),
            });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `budget-categories-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        } catch (error) {
            console.error('Failed to export categories:', error);
            showError(error.message || t('budget', 'Failed to export categories'));
        }
    }

    /**
     * A file was chosen via the Import button: send it for a dry run and
     * show what would be created before anything is written.
     */
    async handleCategoriesImportFile(event) {
        const file = event.target.files && event.target.files[0];
        if (!file) return;

        let content;
        try {
            content = await file.text();
        } catch (e) {
            showError(t('budget', 'Could not read that file: {error}', { error: e.message }));
            return;
        }

        try {
            const data = await apiFetch('/apps/budget/api/categories/import/preview', {
                method: 'POST',
                body: { content },
                errorMessage: t('budget', 'Failed to read the category file'),
            });
            this.pendingCategoryImport = content;
            this.showCategoryImportModal(data || {});
        } catch (error) {
            console.error('Failed to preview category import:', error);
            showError(error.message || t('budget', 'Failed to read the category file'));
        }
    }

    showCategoryImportModal(plan) {
        const modal = document.getElementById('category-import-modal');
        if (!modal) return;
        const counts = plan.counts || { create: 0, exists: 0, total: 0 };

        const summary = document.getElementById('category-import-summary');
        if (summary) {
            summary.textContent = counts.exists > 0
                ? t('budget', '{create} new categories will be created. {exists} already exist and will be left unchanged.', { create: counts.create, exists: counts.exists })
                : n('budget', '%n new category will be created.', '%n new categories will be created.', counts.create);
        }

        const warningsEl = document.getElementById('category-import-warnings');
        if (warningsEl) {
            const warnings = Array.isArray(plan.warnings) ? plan.warnings : [];
            warningsEl.innerHTML = warnings.map(w => `<li>${dom.escapeHtml(w)}</li>`).join('');
            warningsEl.style.display = warnings.length ? '' : 'none';
        }

        const treeEl = document.getElementById('category-import-tree');
        if (treeEl) {
            treeEl.innerHTML = this.renderCategoryImportNodes(plan.categories || [], 0);
        }

        const confirmBtn = document.getElementById('category-import-confirm-btn');
        if (confirmBtn) {
            confirmBtn.disabled = counts.create === 0;
            confirmBtn.textContent = counts.create > 0
                ? n('budget', 'Import %n category', 'Import %n categories', counts.create)
                : t('budget', 'Nothing to import');
        }

        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
    }

    renderCategoryImportNodes(nodes, depth) {
        return nodes.map(node => {
            const badge = node.action === 'exists'
                ? `<span class="category-import-badge exists">${t('budget', 'Exists')}</span>`
                : `<span class="category-import-badge new">${t('budget', 'New')}</span>`;
            const type = depth === 0
                ? `<span class="category-import-type">${node.type === 'income' ? t('budget', 'Income') : t('budget', 'Expense')}</span>`
                : '';
            return `<div class="category-import-node" style="--depth: ${depth}">` +
                `<span class="category-import-name">${dom.escapeHtml(node.name)}</span>${type}${badge}</div>` +
                this.renderCategoryImportNodes(node.children || [], depth + 1);
        }).join('');
    }

    closeCategoryImportModal() {
        dom.closeModal(document.getElementById('category-import-modal'));
        this.pendingCategoryImport = null;
    }

    async confirmCategoryImport() {
        if (!this.pendingCategoryImport || this._importingCategories) return;
        this._importingCategories = true;
        const confirmBtn = document.getElementById('category-import-confirm-btn');
        if (confirmBtn) confirmBtn.disabled = true;
        try {
            const data = await apiFetch('/apps/budget/api/categories/import', {
                method: 'POST',
                body: { content: this.pendingCategoryImport },
                errorMessage: t('budget', 'Failed to import categories'),
            });
            this.closeCategoryImportModal();
            showSuccess(n('budget', 'Imported %n category', 'Imported %n categories', data?.created || 0));
            await this.loadCategories();
            await this.app.loadInitialData();
        } catch (error) {
            console.error('Failed to import categories:', error);
            showError(error.message || t('budget', 'Failed to import categories'));
            if (confirmBtn) confirmBtn.disabled = false;
        } finally {
            this._importingCategories = false;
        }
    }

    // ===================================
    // Budget View Methods
    // ===================================

    async loadBudgetView() {
        // Initialize budget state
        this.budgetType = this.budgetType || 'expense';
        this.budgetMonth = this.budgetMonth || this._currentBudgetMonth();
        this._snapshotMonths = this._snapshotMonths || [];
        this._effectiveBudgets = null;

        // Setup event listeners on first load
        if (!this.budgetEventListenersSetup) {
            this.setupBudgetEventListeners();
            this.budgetEventListenersSetup = true;
        }

        // Populate month selector
        this.populateBudgetMonthSelector();

        // Always fetch fresh with shared categories for budget view
        try {
            const rawTree = await apiFetch('/apps/budget/api/categories/tree');
            // Unmerged, for the project form's own-category picker (#391)
            this.app.rawCategoryTree = rawTree;
            // Merge own + shared: shared takes priority, children merged
            const mergedTree = this.mergeCategoryTree(rawTree);
            this.categoryTree = mergedTree;
            this.allCategories = this.flattenCategories(mergedTree);
        } catch (error) {
            console.error('Failed to load categories for budget:', error);
        }

        // Fetch effective budgets for this month (snapshot-aware)
        await this.fetchEffectiveBudgets();

        // Fetch recurring-derived budgets (auto fallback when no manual budget)
        await this.fetchRecurringBudgets();

        // Calculate spending for each category
        await this.calculateCategorySpending();

        // Render the budget tree
        this.renderBudgetTree();

        // Update summary
        this.updateBudgetSummary();

        // Render snapshot controls
        this.renderSnapshotControls();

        // Left on the year plan, whose bills or budgets may have changed since
        if (this.yearPlan.visible) this.yearPlan.load();

        await this._loadBudgetSections();
    }

    /** The year plan tab (#507). */
    get yearPlan() {
        this._yearPlan = this._yearPlan || new YearPlan(this);
        return this._yearPlan;
    }

    /** The sections under the budgets, for the month shown. */
    async _loadBudgetSections() {
        await Promise.all([this.envelopeMoves.load(), this.combinedBudgets.load()]);
    }

    /** Combined budgets over several categories (#503). */
    get combinedBudgets() {
        this._combinedBudgets = this._combinedBudgets || new CombinedBudgets(this);
        return this._combinedBudgets;
    }

    /** Moving money between envelopes, and the list of moves (#495). */
    get envelopeMoves() {
        this._envelopeMoves = this._envelopeMoves || new EnvelopeMoves(this);
        return this._envelopeMoves;
    }

    /** Load the month's figures again and redraw, after something changed them. */
    async refreshBudgetFigures() {
        await this.fetchEffectiveBudgets();
        await this.calculateCategorySpending();
        this._renderBudgetTreeKeepingInput();
        this.updateBudgetSummary();
        await this.envelopeMoves.load();
    }

    async fetchEffectiveBudgets() {
        // Month changes can overlap; only the newest request may replace the
        // budgets, or a slow load for the old month lands on the new one.
        const generation = (this._budgetsGeneration || 0) + 1;
        this._budgetsGeneration = generation;
        const month = this.budgetMonth;

        // A failed load clears the budgets rather than leaving another
        // month's in place.
        let budgets = null;
        let hasSnapshot = false;
        let readyToAssign = null;
        try {
            const data = await apiFetch(`/apps/budget/api/budget-snapshots/${month}/budgets`);
            budgets = data.budgets || {};
            hasSnapshot = data.hasSnapshot || false;
            readyToAssign = data.readyToAssign || null;
        } catch (error) {
            console.error('Failed to fetch effective budgets:', error);
        }

        // Also fetch snapshot months list
        let snapshotMonths = null;
        try {
            // A refused request keeps the list already shown; only an
            // unreachable server empties it.
            snapshotMonths = await apiFetch('/apps/budget/api/budget-snapshots').catch((error) => {
                if (error instanceof ApiError) return null;
                throw error;
            });
        } catch (error) {
            snapshotMonths = [];
        }

        if (generation !== this._budgetsGeneration) return;
        this._effectiveBudgets = budgets;
        this._readyToAssign = readyToAssign;
        this._currentMonthHasSnapshot = hasSnapshot;
        if (snapshotMonths !== null) {
            this._snapshotMonths = snapshotMonths;
        }
    }

    /**
     * Show another budget month. If the month changes again mid-load, the
     * newer change loads and renders its own month; this one stops.
     */
    async changeBudgetMonth(month) {
        this.budgetMonth = month;
        await this.fetchEffectiveBudgets();
        if (this.budgetMonth !== month) return;
        // The auto budgets are the month's own: the bills running in it
        await this.fetchRecurringBudgets();
        if (this.budgetMonth !== month) return;
        await this.calculateCategorySpending();
        if (this.budgetMonth !== month) return;
        this.renderBudgetTree();
        this.updateBudgetSummary();
        this.renderSnapshotControls();
        await this._loadBudgetSections();
    }

    /**
     * Fetch the monthly-normalized recurring total committed per category (#269)
     * for the month shown: the bills running in it, so a bill ending this
     * month stops budgeting the next and its replacement starts. Used as an
     * automatic fallback budget for categories with no manual budget; a
     * category shared with the user carries its owner's figure.
     */
    async fetchRecurringBudgets() {
        const month = this.budgetMonth;
        try {
            const query = month ? `?month=${encodeURIComponent(month)}` : '';
            const data = await apiFetch(`/apps/budget/api/categories/recurring-budgets${query}`);
            if (this.budgetMonth !== month) return;
            this._recurringBudgets = data.budgets || {};
        } catch (error) {
            console.error('Failed to fetch recurring budgets:', error);
            if (this.budgetMonth === month) this._recurringBudgets = {};
        }
    }

    /**
     * Recurring-derived budget for a category, converted from the monthly total
     * to the category's budget period. Returns 0 when there's no recurring item.
     * Past months never get the fallback, as on the server: applying it
     * retroactively would rewrite history (including overriding budgets the
     * user explicitly zeroed back then).
     */
    _getRecurringBudgetAmount(categoryId, period) {
        if (this.budgetMonth && this.budgetMonth < this._currentBudgetMonth()) return 0;
        const monthly = this._recurringBudgets ? parseFloat(this._recurringBudgets[categoryId]) : 0;
        if (!monthly) return 0;
        return this._convertMonthlyToPeriod(monthly, period || 'monthly');
    }

    /**
     * The budget month running today (YYYY-MM). With a budget start day that
     * can be last or next calendar month: start day 28 on 29 September is
     * already October's period.
     */
    _currentBudgetMonth() {
        return formatters.currentBudgetMonth(this._budgetStartDay());
    }

    /** The user's budget start day; 1 means calendar months. */
    _budgetStartDay() {
        return parseInt(this.app.settings?.budget_start_day || '1', 10);
    }

    /**
     * Whether the Category Details chart is switched to calendar months,
     * which only means anything with a budget start day (#447).
     */
    _chartCalendarMonths() {
        return this._budgetStartDay() > 1 && localStorage.getItem(CHART_MONTHS_STORAGE_KEY) === 'calendar';
    }

    /** The start day the Category Details chart buckets by. */
    _chartStartDay() {
        return this._chartCalendarMonths() ? 1 : this._budgetStartDay();
    }

    /** Convert a monthly amount into the equivalent amount for a budget period. */
    _convertMonthlyToPeriod(monthly, period) {
        switch (period) {
            case 'weekly': return monthly * 12 / 52;
            case 'quarterly': return monthly * 3;
            case 'yearly': return monthly * 12;
            case 'monthly':
            default: return monthly;
        }
    }

    /**
     * Budget used for calculations (spent/remaining/progress and aggregation):
     * the manually-set/snapshot budget when present, otherwise the recurring-
     * derived fallback (#269). Variable amounts typed in always win.
     */
    _getEffectiveBudgetForCalc(categoryId, fallback, period) {
        // Server-composed value (manual/snapshot + recurring fallback + envelope
        // carryover) — the single source of truth so every surface agrees
        const eb = this._effectiveBudgets && this._effectiveBudgets[categoryId];
        if (eb && eb.available != null) {
            return parseFloat(eb.available) || 0;
        }
        const manual = this._getEffectiveBudgetAmount(categoryId, fallback);
        if (manual > 0) return manual;
        return this._getRecurringBudgetAmount(categoryId, period);
    }

    /** Envelope carryover into the selected month (0 unless rollover is on). */
    _getCarriedAmount(categoryId) {
        const eb = this._effectiveBudgets && this._effectiveBudgets[categoryId];
        return eb && eb.carried != null ? (parseFloat(eb.carried) || 0) : 0;
    }

    /** The part of the carryover moved between envelopes this month (#495). */
    _movedText(categoryId) {
        const moved = parseFloat(this._effectiveBudgets?.[categoryId]?.moved) || 0;
        if (Math.abs(moved) < 0.005) return '';
        const amount = this.formatCurrency(Math.abs(moved));
        return ' ' + (moved > 0
            ? t('budget', '({amount} of it moved in this month)', { amount })
            : t('budget', '({amount} moved out this month)', { amount }));
    }

    /** Whether the envelope (rollover) flag is on for this category. */
    _getRolloverEnabled(categoryId) {
        const eb = this._effectiveBudgets && this._effectiveBudgets[categoryId];
        return !!(eb && eb.rollover);
    }

    renderSnapshotControls() {
        const container = document.getElementById('budget-snapshot-controls');
        if (!container) return;

        const monthLabel = formatters.parseLocalDate(this.budgetMonth + '-01').toLocaleDateString(formatters.userLocale(), { month: 'long', year: 'numeric' });

        if (this._currentMonthHasSnapshot) {
            // Show notice that this month has adjusted budgets
            container.innerHTML = `
                <div class="budget-snapshot-notice">
                    <span class="icon-info" aria-hidden="true"></span>
                    <span>${t('budget', 'Budgets adjusted from {month}', { month: monthLabel })}</span>
                    <button class="budget-snapshot-remove" title="${t('budget', 'Remove adjustment')}" aria-label="${t('budget', 'Remove adjustment')}">
                        <span class="icon-close" aria-hidden="true"></span>
                    </button>
                </div>
            `;
            container.querySelector('.budget-snapshot-remove')?.addEventListener('click', () => {
                this.deleteSnapshot(this.budgetMonth);
            });
        } else {
            // Show button to create snapshot
            container.innerHTML = `
                <button class="budget-snapshot-btn" id="budget-snapshot-create-btn">
                    <span class="icon-edit" aria-hidden="true"></span>
                    ${t('budget', 'Adjust budgets from this month')}
                </button>
            `;
            container.querySelector('#budget-snapshot-create-btn')?.addEventListener('click', () => {
                this.confirmCreateSnapshot();
            });
        }
    }

    async confirmCreateSnapshot() {
        const monthLabel = formatters.parseLocalDate(this.budgetMonth + '-01').toLocaleDateString(formatters.userLocale(), { month: 'long', year: 'numeric' });

        // Not a destructive action (earlier months keep their values), so the
        // app's own dialog with a normal confirm button, not the deprecated
        // OC.dialogs.confirmDestructive and its red one.
        const confirmed = await confirmDialog(
            t('budget', 'This will save the current budget values as a new baseline from {month} onwards. Previous months will keep their existing values. You can edit the new values after confirming.', { month: monthLabel }),
            {
                title: t('budget', 'Adjust budgets from {month}?', { month: monthLabel }),
                confirmLabel: t('budget', 'Confirm'),
                cancelLabel: t('budget', 'Cancel'),
            }
        );
        if (!confirmed) return;
        await this.createSnapshot(this.budgetMonth);
    }

    async createSnapshot(month) {
        try {
            await apiFetch(`/apps/budget/api/budget-snapshots/${month}`, {
                method: 'POST',
                errorMessage: t('budget', 'Failed to create budget adjustment'),
            });

            this._currentMonthHasSnapshot = true;
            if (!this._snapshotMonths.includes(month)) {
                this._snapshotMonths.push(month);
                this._snapshotMonths.sort().reverse();
            }
            await this.fetchEffectiveBudgets();
            this.renderBudgetTree();
            this.updateBudgetSummary();
            this.renderSnapshotControls();

            const monthLabel = formatters.parseLocalDate(month + '-01').toLocaleDateString(formatters.userLocale(), { month: 'long', year: 'numeric' });
            showSuccess(t('budget', 'Budget adjusted from {month}. You can now edit values for this month onwards.', { month: monthLabel }));

            // Undo toast
            this._showSnapshotUndo(month);
        } catch (error) {
            console.error('Failed to create snapshot:', error);
            showError(error instanceof ApiError ? error.message : t('budget', 'Failed to create budget adjustment'));
        }
    }

    _showSnapshotUndo(month) {
        // Create undo notification
        const undoEl = document.createElement('div');
        undoEl.className = 'budget-snapshot-undo-toast';
        undoEl.innerHTML = `
            <span>${t('budget', 'Budget adjustment created.')}</span>
            <button class="undo-btn">${t('budget', 'Undo')}</button>
        `;
        document.body.appendChild(undoEl);

        // Show with animation
        requestAnimationFrame(() => undoEl.classList.add('visible'));

        const cleanup = () => {
            undoEl.classList.remove('visible');
            setTimeout(() => undoEl.remove(), 300);
        };

        undoEl.querySelector('.undo-btn').addEventListener('click', async () => {
            cleanup();
            await this.deleteSnapshot(month);
        });

        // Auto-dismiss after 8 seconds
        setTimeout(cleanup, 8000);
    }

    async deleteSnapshot(month) {
        try {
            await apiFetch(`/apps/budget/api/budget-snapshots/${month}`, {
                method: 'DELETE',
            });

            this._currentMonthHasSnapshot = false;
            this._snapshotMonths = this._snapshotMonths.filter(m => m !== month);
            await this.fetchEffectiveBudgets();
            this.renderBudgetTree();
            this.updateBudgetSummary();
            this.renderSnapshotControls();
            showSuccess(t('budget', 'Budget adjustment removed'));
        } catch (error) {
            console.error('Failed to delete snapshot:', error);
            showError(t('budget', 'Failed to remove budget adjustment'));
        }
    }

    setupBudgetEventListeners() {
        // Budget type tabs
        document.querySelectorAll('.budget-tabs .tab-button').forEach(btn => {
            btn.addEventListener('click', (e) => {
                document.querySelectorAll('.budget-tabs .tab-button').forEach(b => {
                    b.classList.remove('active');
                    b.setAttribute('aria-selected', 'false');
                });
                e.currentTarget.classList.add('active');
                e.currentTarget.setAttribute('aria-selected', 'true');
                const tab = e.currentTarget.dataset.budgetType;
                this.yearPlan.toggle(tab === 'year');
                if (tab === 'year') return; // the month's budgets wait behind it
                this.budgetType = tab;
                this.renderBudgetTree();
                this.updateBudgetSummary();
                this.envelopeMoves.render();
                this.combinedBudgets.render();
            });
        });

        // Month selector
        const monthSelect = document.getElementById('budget-month');
        if (monthSelect) {
            monthSelect.addEventListener('change', (e) => this.changeBudgetMonth(e.target.value));
        }

        // Month navigation arrows
        const prevBtn = document.getElementById('budget-month-prev');
        const nextBtn = document.getElementById('budget-month-next');
        if (prevBtn && monthSelect) {
            prevBtn.addEventListener('click', () => {
                const idx = monthSelect.selectedIndex;
                if (idx > 0) {
                    monthSelect.selectedIndex = idx - 1;
                    monthSelect.dispatchEvent(new Event('change'));
                }
            });
        }
        if (nextBtn && monthSelect) {
            nextBtn.addEventListener('click', () => {
                const idx = monthSelect.selectedIndex;
                if (idx < monthSelect.options.length - 1) {
                    monthSelect.selectedIndex = idx + 1;
                    monthSelect.dispatchEvent(new Event('change'));
                }
            });
        }

        // Go to categories button (empty state)
        const goToCategoriesBtn = document.getElementById('empty-budget-go-categories-btn');
        if (goToCategoriesBtn) {
            goToCategoriesBtn.addEventListener('click', () => {
                this.app.router.showView('categories');
            });
        }
    }

    populateBudgetMonthSelector() {
        const monthSelect = document.getElementById('budget-month');
        if (!monthSelect) return;

        // Generate last 12 months + next 3 months
        const options = [];
        const now = new Date();

        for (let i = -12; i <= 3; i++) {
            const date = new Date(now.getFullYear(), now.getMonth() + i, 1);
            const value = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
            const label = date.toLocaleDateString(formatters.userLocale(), { month: 'long', year: 'numeric' });
            options.push({ value, label });
        }

        monthSelect.innerHTML = options.map(opt =>
            `<option value="${opt.value}" ${opt.value === this.budgetMonth ? 'selected' : ''}>${opt.label}</option>`
        ).join('');
    }

    /**
     * Categories shown in the Budget view: the tree with categories that are
     * excluded from reports removed (and their subtrees). Budgets/spend for
     * excluded categories must not appear or count here (#266/#267).
     *
     * Categories flagged "exclude from budgeting" drop out the same way — they
     * still count everywhere else, they're just not budgeted against.
     */
    filterBudgetCategories(categories) {
        return (categories || [])
            .filter(cat => !cat.excludedFromReports && !cat.excludedFromBudget)
            .map(cat => ({ ...cat, children: this.filterBudgetCategories(cat.children || []) }));
    }

    async calculateCategorySpending() {
        // Month changes can overlap; only the newest request may replace the view.
        const generation = (this._spendingGeneration || 0) + 1;
        this._spendingGeneration = generation;
        const categorySpending = {};
        // Read once: every group must measure the same month, even if the
        // selection changes while earlier groups are loading.
        const budgetMonth = this.budgetMonth;

        // Budget view excludes categories flagged "excluded from reports" or
        // "excluded from budgeting".
        const budgetTree = this.filterBudgetCategories(this.categoryTree || []);

        // Get all categories (not just ones with budgets — parents need children's spending)
        const allCategories = this.flattenCategories(budgetTree);

        // Income categories need credit transactions, expense categories need debit
        const idsByType = {};
        allCategories.forEach(cat => {
            const txType = cat.type === 'income' ? 'credit' : 'debit';
            (idsByType[txType] = idsByType[txType] || []).push(cat.id);
        });

        // Every row counts the month's spending, whatever its budget's
        // period: a weekly or yearly budget is compared as its share of the
        // month. A quarterly or yearly row also shows its period so far.
        const startDay = this._budgetStartDay();
        const month = budgetMonth || this._currentBudgetMonth();
        const monthRange = formatters.budgetMonthRange(month, startDay);
        const periodRanges = {};
        allCategories.forEach(cat => {
            for (const period of [cat.budgetPeriod, this._getEffectiveBudgetPeriod(cat.id, cat.budgetPeriod)]) {
                const range = formatters.periodToDateRange(period || 'monthly', month, startDay);
                if (range) periodRanges[period] = range;
            }
        });

        // One request per date range and direction; the first month of a
        // quarter is also its quarter so far
        const answers = {};
        const spendingOver = async (range, txType) => {
            const key = `${range.start}|${range.end}|${txType}`;
            if (!(key in answers)) {
                answers[key] = await apiFetch(
                    `/apps/budget/api/categories/spending?startDate=${range.start}&endDate=${range.end}&transactionType=${txType}&forBudget=1`
                ).catch(() => null);
            }
            return answers[key];
        };
        const collect = async (range, into) => {
            for (const [txType, categoryIds] of Object.entries(idsByType)) {
                const spendingData = await spendingOver(range, txType);
                (spendingData || []).forEach(item => {
                    if (categoryIds.includes(item.categoryId)) {
                        into[item.categoryId] = parseFloat(item.spent) || 0;
                    }
                });
            }
        };

        const periodSpending = {};
        try {
            await collect(monthRange, categorySpending);
            for (const [period, range] of Object.entries(periodRanges)) {
                periodSpending[period] = { range, spent: {} };
                await collect(range, periodSpending[period].spent);
            }
        } catch (error) {
            console.error('Failed to fetch category spending:', error);
        }

        if (generation !== this._spendingGeneration) return;
        this.categorySpending = categorySpending;
        this._periodSpending = periodSpending;
        this._ownSpending = {};
        this._budgetTree = budgetTree;

        // Aggregate children's spending into parent categories (excluded-from-
        // reports categories are already removed from the budget tree).
        this.aggregateParentSpending(this._budgetTree);
    }

    /**
     * Recursively sum children's spending and budgets into parent categories.
     * Safe to call multiple times — uses _ownSpending baseline to avoid double-counting.
     */
    aggregateParentSpending(categories) {
        for (const category of categories) {
            if (category.children && category.children.length > 0) {
                // Recurse into children first
                this.aggregateParentSpending(category.children);

                // Save own spending on first pass, reuse on subsequent calls
                if (this._ownSpending == null) {
                    this._ownSpending = {};
                }
                if (!(category.id in this._ownSpending)) {
                    this._ownSpending[category.id] = this.categorySpending[category.id] || 0;
                }

                // Sum all children's spending and budgets into this parent.
                // Budgets fall back to the recurring-derived amount when unset
                // (#269), and count as their share of the month as the
                // spending is the month's.
                let childSpentTotal = 0;
                let childBudgetTotal = 0;
                for (const child of category.children) {
                    childSpentTotal += this.categorySpending[child.id] || 0;
                    childBudgetTotal += this._getBudgetFor(child, 'monthly');
                }

                // Own spending + children's spending (idempotent)
                this.categorySpending[category.id] = this._ownSpending[category.id] + childSpentTotal;

                // Store aggregated budget: parent's own budget + children's budgets
                category._aggregatedBudget = this._getBudgetFor(category, 'monthly') + childBudgetTotal;
            }
        }
    }

    /**
     * A category's own budget (as _getEffectiveBudgetForCalc) as an amount
     * for another period, by the yearly ratios: a yearly 1,200 is 100 a
     * month, and a weekly 20 is 86.67. In a quarter or year, what belongs to
     * this month alone (a budget for this month only, money moved) counts
     * once, and bills by their average.
     */
    _getBudgetFor(category, period) {
        const ownPeriod = this._getEffectiveBudgetPeriod(category.id, category.budgetPeriod);
        const budget = this._getEffectiveBudgetForCalc(category.id, category.budgetAmount, ownPeriod);
        const total = formatters.prorateBudget(budget, ownPeriod, period);
        if (ownPeriod === period || (period !== 'quarterly' && period !== 'yearly')) return total;
        const entry = this._effectiveBudgets?.[category.id];
        const once = parseFloat(entry?.thisMonthOnly) || 0;
        const notUsual = once + (parseFloat(entry?.billsOverAverage) || 0);
        return total - formatters.prorateBudget(notUsual, 'monthly', period) + once;
    }

    /**
     * What a quarterly or yearly row shows beside the month's figures, "400
     * of 1,200 this year": its budget for the whole period (a parent's adds
     * its direct children's, as the month's does) and the spending of its
     * branch from the period's start to the end of the month. Null for a
     * weekly or monthly row, or before the spending has loaded.
     */
    _getPeriodToDate(category) {
        const period = this._getEffectiveBudgetPeriod(category.id, category.budgetPeriod);
        const loaded = this._periodSpending?.[period];
        if (!loaded) return null;
        const branchSpent = (cat) => (cat.children || [])
            .reduce((sum, child) => sum + branchSpent(child), loaded.spent[cat.id] || 0);
        const budget = (category.children || [])
            .reduce((sum, child) => sum + this._getBudgetFor(child, period), this._getBudgetFor(category, period));
        return { period, budget, spent: branchSpent(category), start: loaded.range.start, end: loaded.range.end };
    }

    /**
     * Get the effective budget amount for a category, considering snapshots.
     */
    _getEffectiveBudgetAmount(categoryId, fallback) {
        if (this._effectiveBudgets && this._effectiveBudgets[categoryId]) {
            return parseFloat(this._effectiveBudgets[categoryId].amount) || 0;
        }
        return parseFloat(fallback) || 0;
    }

    /**
     * Get the effective budget period for a category, considering snapshots.
     */
    _getEffectiveBudgetPeriod(categoryId, fallback) {
        if (this._effectiveBudgets && this._effectiveBudgets[categoryId]) {
            return this._effectiveBudgets[categoryId].period || 'monthly';
        }
        return fallback || 'monthly';
    }

    /**
     * The category's bills this month, when they come on top of what is
     * typed in (#507); null when they don't. A shared category follows its
     * owner's setting.
     */
    _billsOnTop(categoryId) {
        const bills = this._effectiveBudgets?.[categoryId]?.bills;
        return bills == null ? null : parseFloat(bills) || 0;
    }

    _billsColumnName() {
        return this.budgetType === 'income' ? t('budget', 'Recurring') : t('budget', 'Bills');
    }

    /** Whether the Bills column is on, for this user or a shared category. */
    _hasBillsColumn() {
        return Object.values(this._effectiveBudgets || {}).some(entry => entry?.bills != null);
    }

    renderBudgetTree() {
        const treeContainer = document.getElementById('budget-tree');
        const emptyState = document.getElementById('empty-budget');
        const headerEl = document.querySelector('.budget-tree-header');

        if (!treeContainer) return;

        // Filter categories by type (excluded-from-reports categories are kept
        // out of the budget view entirely — see filterBudgetCategories).
        const budgetTree = this._budgetTree || this.filterBudgetCategories(this.categoryTree || []);
        const filteredCategories = budgetTree.filter(cat => cat.type === this.budgetType);

        if (filteredCategories.length === 0) {
            treeContainer.innerHTML = '';
            if (headerEl) headerEl.style.display = 'none';
            if (emptyState) emptyState.style.display = 'block';
            return;
        }

        // Left to the stylesheet, which hides the column header on phones:
        // an inline 'grid' showed it there, cut off at the screen's edge
        if (headerEl) headerEl.style.display = '';
        if (emptyState) emptyState.style.display = 'none';

        treeContainer.parentElement?.classList.toggle('with-bills', this._hasBillsColumn());
        const billsHeader = document.getElementById('budget-col-bills');
        if (billsHeader) billsHeader.textContent = this._billsColumnName();

        treeContainer.innerHTML = this.renderBudgetCategoryNodes(filteredCategories, 0);

        // Setup inline editing listeners
        this.setupBudgetInlineEditing();
    }

    renderBudgetCategoryNodes(categories, level = 0) {
        const billsColumn = this._hasBillsColumn();
        return categories.map(category => {
            const hasChildren = category.children && category.children.length > 0;

            // Manually-set/snapshot budget (what populates the input box)
            const manualBudgetAmount = this._getEffectiveBudgetAmount(category.id, category.budgetAmount);
            const effectivePeriod = this._getEffectiveBudgetPeriod(category.id, category.budgetPeriod);

            // Recurring-derived fallback used when no manual budget is set (#269)
            const recurringBudgetAmount = this._getRecurringBudgetAmount(category.id, effectivePeriod);
            // With bills on top (#507) they have a column of their own and
            // are added to the amount typed in, never a stand-in for it
            const bills = this._billsOnTop(category.id);
            const isAutoBudget = bills === null && manualBudgetAmount <= 0 && recurringBudgetAmount > 0;
            const baseBudgetAmount = bills !== null
                ? Math.max(manualBudgetAmount, 0) + this._convertMonthlyToPeriod(bills, effectivePeriod)
                : (manualBudgetAmount > 0 ? manualBudgetAmount : recurringBudgetAmount);

            // Envelope carryover (rollover budgets): available = base + carried
            const rolloverEnabled = this._getRolloverEnabled(category.id);
            const carried = this._getCarriedAmount(category.id);
            const effectiveBudgetAmount = this._getEffectiveBudgetForCalc(category.id, category.budgetAmount, effectivePeriod);
            // A budget for this month only (#507), and the one it stands in for
            const normal = this._oneMonthNormal(category.id);
            const rolloverEligible = category.type === 'expense' && (normal?.period || effectivePeriod) === 'monthly';
            // The budget shown in the Bills Calendar as estimated spending
            // (#459): an expense budget the user set, as the calendar counts
            // no recurring fallback (those bills are there already). Still
            // offered once on, so it can be turned off.
            const inCalendar = !!category.showInCalendar;
            const calendarEligible = category.type === 'expense' && (manualBudgetAmount > 0 || inCalendar);
            const carriedProjected = this.budgetMonth && this.budgetMonth > this._currentBudgetMonth();

            // Get spending for this category (the month's, already calculated)
            const spent = this.categorySpending[category.id] || 0;

            // The month's spending is compared with the budget's share of the
            // month: a weekly 20 is 86.67, a yearly 1,200 is 100
            const monthlyBudgetAmount = formatters.prorateBudget(effectiveBudgetAmount, effectivePeriod, 'monthly');

            // For parents, use aggregated budget (own + children's); for leaves, use effective budget
            const budget = (hasChildren && category._aggregatedBudget != null)
                ? category._aggregatedBudget
                : monthlyBudgetAmount;

            const remaining = budget - spent;
            // An envelope whose overspend has used up this month's budget has
            // nothing left, not no budget: it still shows what it owes and
            // counts as over once anything more is spent.
            const hasBudget = budget > 0 || (rolloverEnabled && Math.abs(carried) >= 0.005);
            // Spent is netted and can be negative (refunds exceeded spending,
            // #361). A negative width is invalid CSS — the declaration would
            // be dropped and the fill would paint FULL — so clamp at zero.
            const percentage = budget > 0
                ? Math.min(Math.max((spent / budget) * 100, 0), 100)
                : (spent > 0 && rolloverEnabled && carried !== 0 ? 100 : 0);
            const isIncome = category.type === 'income';

            let progressStatus = 'good';
            if (isIncome) {
                // For income: exceeding target is good, under target is concerning
                if (percentage >= 100) progressStatus = 'good';
                else if (percentage >= 80) progressStatus = 'good';
                else if (percentage >= 60) progressStatus = 'warning';
                else progressStatus = 'danger';
            } else {
                // For expenses: under budget is good, over is bad. Shared with
                // project budgets so the two never colour a figure differently
                progressStatus = expenseProgressStatus(percentage);
            }

            // What the row is measured against when it isn't the amount typed
            // in: a parent's total, or a weekly, quarterly or yearly budget's
            // share of the month
            const perMonth = (amount) => t('budget', '{amount} a month', { amount: this.formatCurrency(amount) });
            let budgetHint = '';
            if (hasChildren && budget > monthlyBudgetAmount) {
                budgetHint = `<span class="budget-aggregate-hint">${t('budget', 'Total')}: ${effectivePeriod === 'monthly' ? this.formatCurrency(budget) : perMonth(budget)}</span>`;
            } else if (effectivePeriod !== 'monthly' && budget > 0) {
                budgetHint = `<span class="budget-aggregate-hint budget-monthly-hint">${perMonth(budget)}</span>`;
            } else if (bills > 0 && manualBudgetAmount > 0) {
                budgetHint = `<span class="budget-aggregate-hint">${t('budget', 'Total')}: ${this.formatCurrency(baseBudgetAmount)}</span>`;
            }

            // A quarterly or yearly row also shows its whole period so far
            const toDate = hasBudget ? this._getPeriodToDate(category) : null;
            let toDateHint = '';
            if (toDate && toDate.budget > 0) {
                const day = (date) => formatters.parseLocalDate(date).toLocaleDateString(formatters.userLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
                const figures = { spent: this.formatCurrency(toDate.spent), budget: this.formatCurrency(toDate.budget) };
                toDateHint = `<span class="budget-period-to-date" title="${dom.escapeHtml(day(toDate.start) + ' \u2013 ' + day(toDate.end))}">${toDate.period === 'yearly'
                    ? t('budget', '{spent} of {budget} this year', figures)
                    : t('budget', '{spent} of {budget} this quarter', figures)}</span>`;
            }

            // A shared category's budget is its owner's: only they, or someone
            // they gave Full control, can change it. The server refuses anyone
            // else, so the controls are read-only rather than failing on save.
            const budgetLocked = !!category._shared && !category._canManage;
            const oneMonthHint = normal ? `<span class="budget-one-month-hint">${dom.escapeHtml(this._normalText(normal))}${budgetLocked ? '' : ` <button type="button"
                    class="budget-one-month-clear" data-category-id="${category.id}">${t('budget', 'Go back')}<span class="visually-hidden"> ${dom.escapeHtml(t('budget', 'to the normal budget for {category}', { category: category.name }))}</span></button>`}</span>` : '';

            // For income, negative remaining = exceeded target (good), positive = not yet reached (neutral)
            const remainingClass = isIncome
                ? (remaining <= 0 ? 'positive' : 'zero')
                : (remaining > 0 ? 'positive' : (remaining < 0 ? 'negative' : 'zero'));

            const lockedAttrs = budgetLocked
                ? `disabled title="${t('budget', 'Only the owner can change the budget of a shared category')}"`
                : '';

            return `
                <div class="budget-category-row ${hasChildren ? 'parent-row' : ''}" data-category-id="${category.id}">
                    <div class="budget-category-name level-${level}" data-label="">
                        <span class="category-color" style="background-color: ${dom.escapeHtml(category.color || '#3b82f6')}"></span>
                        <span class="category-label">${dom.escapeHtml(category.name)}</span>
                        ${rolloverEligible ? `<button class="budget-rollover-toggle ${rolloverEnabled ? 'active' : ''}"
                                data-category-id="${category.id}"
                                data-enabled="${rolloverEnabled ? '1' : '0'}"
                                title="${rolloverEnabled ? t('budget', 'Envelope budgeting on: unspent budget carries to next month. Click to turn off.') : t('budget', 'Turn on envelope budgeting: unspent budget carries to next month')}"
                                aria-label="${t('budget', 'Envelope budgeting')}"
                                aria-pressed="${rolloverEnabled ? 'true' : 'false'}"
                                ${budgetLocked ? 'disabled' : ''}>&#8635;</button>` : ''}
                        ${this._effectiveBudgets?.[category.id]?.envelope && !budgetLocked ? this.envelopeMoves.buttonHtml(category) : ''}
                        ${calendarEligible ? `<button class="budget-calendar-toggle ${inCalendar ? 'active' : ''}"
                                data-category-id="${category.id}"
                                data-enabled="${inCalendar ? '1' : '0'}"
                                title="${inCalendar ? t('budget', 'Shown in the Bills Calendar as estimated spending. Click to hide it.') : t('budget', 'Show in Bills Calendar')}"
                                aria-label="${t('budget', 'Show in Bills Calendar')}"
                                aria-pressed="${inCalendar ? 'true' : 'false'}"
                                ${budgetLocked ? 'disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 16H5V10h14v10zm0-12H5V6h14v2zM7 12h5v5H7z"/></svg></button>` : ''}
                    </div>
                    ${billsColumn ? `<div class="budget-bills ${bills ? '' : 'zero'}" data-label="${dom.escapeHtml(this._billsColumnName())}">${bills ? this.formatCurrency(bills) : '\u2014'}</div>` : ''}
                    <div class="budget-input-wrapper" data-label="${t('budget', 'Budget')}">
                        <input type="text" inputmode="decimal" data-amount
                               class="budget-input ${isAutoBudget ? 'auto-budget' : ''}"
                               aria-label="${t('budget', 'Budget for {category}', { category: category.name })}"
                               data-category-id="${category.id}"
                               value="${manualBudgetAmount ? Math.round(manualBudgetAmount * 100) / 100 : ''}"
                               placeholder="${isAutoBudget ? Math.round(recurringBudgetAmount * 100) / 100 : '0.00'}"
                               min="0"
                               ${lockedAttrs}>
                        ${isAutoBudget ? `<span class="budget-auto-hint" title="${t('budget', 'Auto-calculated from recurring bills/income. Enter a value to override.')}">${t('budget', 'auto')}</span>` : ''}
                        ${rolloverEnabled && Math.abs(carried) >= 0.005 ? `<span class="budget-carried-hint ${carried < 0 ? 'negative' : 'positive'}" title="${(carried < 0
                            ? t('budget', '{base} − {over} overspent = {available} available', { base: this.formatCurrency(baseBudgetAmount), over: this.formatCurrency(Math.abs(carried)), available: this.formatCurrency(effectiveBudgetAmount) })
                            : t('budget', '{base} + {carried} carried = {available} available', { base: this.formatCurrency(baseBudgetAmount), carried: this.formatCurrency(carried), available: this.formatCurrency(effectiveBudgetAmount) })
                        ) + this._movedText(category.id) + (carriedProjected ? ' ' + t('budget', '(projected)') : '')}">${carried < 0 ? '\u2212' : '+'}${this.formatCurrency(Math.abs(carried))}${carriedProjected ? '*' : ''}</span>` : ''}
                        ${budgetHint}
                        ${oneMonthHint}
                    </div>
                    <div data-label="${t('budget', 'Period')}">
                        <select class="budget-period-select" data-category-id="${category.id}" aria-label="${t('budget', 'Budget period for {category}', { category: category.name })}" ${lockedAttrs}>
                            <option value="monthly" ${effectivePeriod === 'monthly' && !normal ? 'selected' : ''}>${t('budget', 'Monthly')}</option>
                            <option value="weekly" ${effectivePeriod === 'weekly' ? 'selected' : ''}>${t('budget', 'Weekly')}</option>
                            <option value="quarterly" ${effectivePeriod === 'quarterly' ? 'selected' : ''}>${t('budget', 'Quarterly')}</option>
                            <option value="yearly" ${effectivePeriod === 'yearly' ? 'selected' : ''}>${t('budget', 'Yearly')}</option>
                            <option value="${ONE_MONTH}" ${normal ? 'selected' : ''} title="${t('budget', 'A budget for this month only. The normal one applies again after it.')}">${t('budget', 'This month')}</option>
                        </select>
                    </div>
                    <div class="budget-spent ${Math.abs(spent) < 0.005 ? 'zero' : ''}" data-label="${t('budget', 'Spent')}">
                        ${this.formatCurrency(spent)}
                    </div>
                    <div class="budget-remaining ${remainingClass}" data-label="${t('budget', 'Remaining')}">
                        ${hasBudget ? this.formatCurrency(remaining) : '<span class="no-budget">—</span>'}
                    </div>
                    <div class="budget-progress-wrapper" data-label="${t('budget', 'Progress')}">
                        ${hasBudget ? `
                            <div class="budget-progress-bar" ${progressBarAttrs(budget > 0 ? (spent / budget) * 100 : percentage, category.name)}>
                                <div class="budget-progress-fill ${progressStatus}" style="width: ${percentage}%"></div>
                            </div>
                            <span class="budget-progress-text">${Math.round(percentage)}%</span>
                            ${overBudgetText(!isIncome && spent - budget > 0.005)}
                            ${toDateHint}
                        ` : `<span class="no-budget">${t('budget', 'No budget set')}</span>`}
                    </div>
                </div>
                ${hasChildren ? this.renderBudgetCategoryNodes(category.children, level + 1) : ''}
            `;
        }).join('');
    }

    setupBudgetInlineEditing() {
        // Budget amount inputs
        document.querySelectorAll('.budget-input').forEach(input => {
            let debounceTimer;
            input.addEventListener('change', (e) => {
                clearTimeout(debounceTimer);
                debounceTimer = setTimeout(() => {
                    this.saveCategoryBudget(e.target.dataset.categoryId, {
                        budgetAmount: e.target.value || null
                    });
                }, 300);
            });
        });

        // Period selects
        document.querySelectorAll('.budget-period-select').forEach(select => {
            select.addEventListener('change', async (e) => {
                const categoryId = parseInt(e.target.dataset.categoryId);
                const newPeriod = e.target.value;

                // Find the category to get current budget amount
                const category = this.findCategoryById(categoryId);
                if (!category) return;

                if (newPeriod === ONE_MONTH) {
                    // Starts from what the month has now, to be changed
                    await this.saveOneMonthBudget(categoryId, this._monthsShare(category));
                    return;
                }
                const normal = this._oneMonthNormal(categoryId);
                if (normal) {
                    await this.saveOneMonthBudget(categoryId, null);
                    if (newPeriod === normal.period || this._oneMonthNormal(categoryId)) return;
                }

                const currentBudget = this._getEffectiveBudgetAmount(categoryId, category.budgetAmount);
                const currentPeriod = this._getEffectiveBudgetPeriod(categoryId, category.budgetPeriod);

                // Pro-rate budget from current period to new period
                const proratedBudget = formatters.prorateBudget(currentBudget, currentPeriod, newPeriod);

                // Save both the new period and pro-rated amount. The save
                // loads the page's figures again, the month's spending and
                // the new period's so far with them.
                await this.saveCategoryBudget(categoryId, {
                    budgetPeriod: newPeriod,
                    budgetAmount: proratedBudget
                });

                // Update old period data attribute for next change
                e.target.dataset.oldPeriod = newPeriod;
            });
        });

        // Envelope (rollover) toggles
        document.querySelectorAll('.budget-rollover-toggle').forEach(button => {
            button.addEventListener('click', async (e) => {
                const btn = e.currentTarget;
                const categoryId = parseInt(btn.dataset.categoryId);
                const enable = btn.dataset.enabled !== '1';
                if (!enable && !await this.envelopeMoves.confirmSwitchOff(categoryId)) return;
                btn.disabled = true;
                try {
                    await apiFetch(`/apps/budget/api/categories/${categoryId}`, {
                        method: 'PUT',
                        body: { budgetRollover: enable },
                    });
                    const category = this.findCategoryById(categoryId);
                    if (category) {
                        category.budgetRollover = enable;
                    }
                    // Re-fetch composed budgets (carried/available) and re-render
                    await this.fetchEffectiveBudgets();
                    await this.calculateCategorySpending();
                    this.renderBudgetTree();
                    this.updateBudgetSummary();
                    this.envelopeMoves.load();
                    showSuccess(enable
                        ? t('budget', 'Envelope budgeting enabled — unspent budget now carries to next month')
                        : t('budget', 'Envelope budgeting disabled'));
                } catch (error) {
                    console.error('Failed to toggle rollover:', error);
                    showError(t('budget', 'Failed to update envelope setting'));
                    btn.disabled = false;
                }
            });
        });

        // Back to the normal budget (#507)
        document.querySelectorAll('.budget-one-month-clear').forEach(button => {
            button.addEventListener('click', () => {
                button.disabled = true;
                this.saveOneMonthBudget(parseInt(button.dataset.categoryId), null);
            });
        });

        // Move money buttons (#495)
        this.envelopeMoves.bindRows();

        // Bills Calendar toggles (#459)
        document.querySelectorAll('.budget-calendar-toggle').forEach(button => {
            button.addEventListener('click', (e) => this.toggleCalendarBudget(e.currentTarget));
        });
    }

    /**
     * Show a category's budget in the Bills Calendar, or stop (#459). Only
     * the flag changes, so the row's figures stay as they are; the button
     * is redrawn in place.
     */
    async toggleCalendarBudget(btn) {
        const categoryId = parseInt(btn.dataset.categoryId);
        const enable = btn.dataset.enabled !== '1';
        btn.disabled = true;
        try {
            await apiFetch(`/apps/budget/api/categories/${categoryId}`, {
                method: 'PUT',
                body: { showInCalendar: enable },
            });
            // The page draws from its own copy of the tree (_budgetTree), so
            // the flag is set there as well as on the category itself
            const category = this.findCategoryById(categoryId);
            if (category) {
                category.showInCalendar = enable;
            }
            const inBudgetTree = this.flattenCategories(this._budgetTree || []).find(c => c.id === categoryId);
            if (inBudgetTree) {
                inBudgetTree.showInCalendar = enable;
            }
            this.renderBudgetTree();
            showSuccess(enable
                ? t('budget', 'This budget now shows in the Bills Calendar')
                : t('budget', 'This budget no longer shows in the Bills Calendar'));
        } catch (error) {
            console.error('Failed to toggle Bills Calendar budget:', error);
            showError(t('budget', 'Failed to update the Bills Calendar setting'));
            btn.disabled = false;
        }
    }

    /** The normal budget a one-month budget stands in for, or null (#507). */
    _oneMonthNormal(categoryId) {
        const entry = this._effectiveBudgets?.[categoryId];
        return entry?.oneMonth ? entry.normal : null;
    }

    _normalText(normal) {
        const amount = parseFloat(normal.amount) || 0;
        if (amount <= 0) return t('budget', 'Normally no budget');
        const figures = { amount: this.formatCurrency(amount) };
        switch (normal.period) {
            case 'weekly': return t('budget', 'Normally {amount} a week', figures);
            case 'quarterly': return t('budget', 'Normally {amount} a quarter', figures);
            case 'yearly': return t('budget', 'Normally {amount} a year', figures);
            default: return t('budget', 'Normally {amount}', figures);
        }
    }

    /** The category's own budget as the month's share, without any carryover. */
    _monthsShare(category) {
        const period = this._getEffectiveBudgetPeriod(category.id, category.budgetPeriod);
        const base = this._billsOnTop(category.id) !== null
            ? this._getEffectiveBudgetAmount(category.id, category.budgetAmount)
            : this._getEffectiveBudgetForCalc(category.id, category.budgetAmount, period) - this._getCarriedAmount(category.id);
        const currency = formatters.getPrimaryCurrency([], this.settings);
        return roundMoney(formatters.prorateBudget(base, period, 'monthly'), formatters.currencyDecimals(currency, this.settings));
    }

    /** Budget the month shown only, or with null go back to the normal budget (#507). */
    async saveOneMonthBudget(categoryId, amount) {
        try {
            await apiFetch(`/apps/budget/api/categories/${categoryId}/month-budget/${this.budgetMonth}`, {
                method: 'PUT',
                body: { amount },
            });
            await this.fetchEffectiveBudgets();
            await this.calculateCategorySpending();
            showSuccess(amount === null
                ? t('budget', 'Back to the normal budget')
                : t('budget', 'Budget set for this month only'));
        } catch (error) {
            console.error('Failed to save one-month budget:', error);
            showError(t('budget', 'Failed to update budget: {message}', { message: error.message }));
        }
        // After a failure too: the period box shows what was picked
        this._renderBudgetTreeKeepingInput();
        this.updateBudgetSummary();
    }

    async saveCategoryBudget(categoryId, updates) {
        if ('budgetAmount' in updates && !('budgetPeriod' in updates) && this._oneMonthNormal(categoryId)) {
            await this.saveOneMonthBudget(categoryId, parseFloat(updates.budgetAmount) || 0);
            return;
        }
        try {
            // Convert empty string or null to 0 for budgetAmount
            if ('budgetAmount' in updates && (updates.budgetAmount === null || updates.budgetAmount === '')) {
                updates.budgetAmount = 0;
            } else if ('budgetAmount' in updates) {
                updates.budgetAmount = parseFloat(updates.budgetAmount) || 0;
            }

            // No errorMessage: the toast below already says "Failed to update
            // budget: …", so a failure without a server message shows its
            // HTTP status there.
            const shared = !!this.findCategoryById(parseInt(categoryId))?._shared;
            let savedToCategory = !this._currentMonthHasSnapshot;
            if (shared) {
                // The owner's budget: the server puts it in their adjustment
                // for this month if they have one, otherwise on the category.
                // This user's own adjustment never holds it.
                const payload = {};
                if ('budgetAmount' in updates) payload.amount = updates.budgetAmount;
                if ('budgetPeriod' in updates) payload.period = updates.budgetPeriod;
                const result = await apiFetch(
                    `/apps/budget/api/categories/${categoryId}/budget/${this.budgetMonth}`,
                    { method: 'PUT', body: payload }
                );
                savedToCategory = result?.target === 'category';
            } else if (this._currentMonthHasSnapshot) {
                // Save to snapshot API
                const snapshotPayload = {};
                if ('budgetAmount' in updates) snapshotPayload.amount = updates.budgetAmount;
                if ('budgetPeriod' in updates) snapshotPayload.period = updates.budgetPeriod;

                await apiFetch(
                    `/apps/budget/api/budget-snapshots/${this.budgetMonth}/categories/${categoryId}`,
                    {
                        method: 'PUT',
                        body: snapshotPayload,
                    }
                );
            } else {
                // Save to category directly (default behaviour)
                await apiFetch(`/apps/budget/api/categories/${categoryId}`, {
                    method: 'PUT',
                    body: updates,
                });
            }

            // Update local data
            const category = this.findCategoryById(parseInt(categoryId));
            if (category && savedToCategory) {
                Object.assign(category, updates);
            }

            // Every figure on the page reads the budget available as the
            // server composed it (with any carryover), so patching the amount
            // here left Remaining, the parent's total and the summary on the
            // old budget. Fetch the composed budgets again and redraw, as the
            // envelope toggle does; that also moves "Ready to assign".
            await this.fetchEffectiveBudgets();
            await this.calculateCategorySpending();
            this._renderBudgetTreeKeepingInput();
            this.updateBudgetSummary();

            // Refresh dashboard if currently viewing it
            if (window.location.hash === '' || window.location.hash === '#/dashboard') {
                await this.app.loadDashboard();
            }

            showSuccess(t('budget', 'Budget updated'));
        } catch (error) {
            console.error('Failed to save budget:', error);
            showError(t('budget', 'Failed to update budget: {message}', { message: error.message }));
        }
    }

    /**
     * Redraw the budget rows, keeping the budget box being typed in: a save
     * redraws every row, and after Tab the typing has already moved on to
     * the next box.
     */
    _renderBudgetTreeKeepingInput() {
        const active = document.activeElement;
        const typing = active?.classList?.contains('budget-input')
            ? { id: active.dataset.categoryId, value: active.value }
            : null;
        this.renderBudgetTree();
        if (!typing) return;
        const input = document.querySelector(`.budget-input[data-category-id="${typing.id}"]`);
        if (!input || input.disabled) return;
        input.value = typing.value;
        input.focus();
    }

    updateBudgetSummary() {
        const budgetTree = this._budgetTree || this.filterBudgetCategories(this.categoryTree || []);
        const categories = this.flattenCategories(budgetTree)
            .filter(cat => cat.type === this.budgetType);

        let totalBudgeted = 0;
        let totalSpent = 0;
        let categoriesWithBudget = 0;

        categories.forEach(cat => {
            const period = this._getEffectiveBudgetPeriod(cat.id, cat.budgetPeriod);
            // Manual budget, falling back to the recurring-derived amount (#269)
            const budget = this._getEffectiveBudgetForCalc(cat.id, cat.budgetAmount, period);
            // Normalize to monthly so the summary cards stay consistent
            const monthlyBudget = formatters.prorateBudget(budget, period, 'monthly');
            // Use own spending (not aggregated) to avoid double-counting
            // children's spending that's already rolled into parent totals
            const spent = this._ownSpending?.[cat.id] ?? this.categorySpending[cat.id] ?? 0;

            if (budget > 0) {
                totalBudgeted += monthlyBudget;
                categoriesWithBudget++;
            }
            totalSpent += spent;
        });

        // Whole pennies, as the server adds them: monthly equivalents of
        // weekly budgets carry fractions, and a float sum dropped a penny
        // from Remaining against Budgeted - Spent (and v1's budget status)
        const decimals = formatters.currencyDecimals(formatters.getPrimaryCurrency([], this.settings), this.settings);
        totalBudgeted = roundMoney(totalBudgeted, decimals);
        totalSpent = roundMoney(totalSpent, decimals);
        const totalRemaining = roundMoney(totalBudgeted - totalSpent, decimals);

        // Update DOM
        const budgetedEl = document.getElementById('budget-total-budgeted');
        const spentEl = document.getElementById('budget-total-spent');
        const remainingEl = document.getElementById('budget-total-remaining');
        const countEl = document.getElementById('budget-categories-count');

        if (budgetedEl) budgetedEl.textContent = this.formatCurrency(totalBudgeted);
        if (spentEl) spentEl.textContent = this.formatCurrency(totalSpent);
        if (remainingEl) remainingEl.textContent = this.formatCurrency(totalRemaining);
        if (countEl) countEl.textContent = categoriesWithBudget;

        this.renderReadyToAssign();
    }

    /**
     * The "Ready to assign" card: the selected month's income minus its
     * expense budgets, as the server worked it out for that month
     * (readyToAssign on the effective-budgets response).
     */
    renderReadyToAssign() {
        const valueEl = document.getElementById('budget-ready-to-assign');
        const hintEl = document.getElementById('budget-ready-to-assign-hint');
        if (!valueEl) return;

        const figure = this._readyToAssign;
        valueEl.classList.remove('positive', 'negative');
        if (!figure || figure.amount == null) {
            valueEl.textContent = '--';
            return;
        }

        const amount = parseFloat(figure.amount) || 0;
        valueEl.textContent = this.formatCurrency(amount);
        if (amount > 0) valueEl.classList.add('positive');
        if (amount < 0) valueEl.classList.add('negative');

        if (hintEl) {
            const income = this.formatCurrency(parseFloat(figure.income) || 0);
            const budgeted = this.formatCurrency(parseFloat(figure.budgeted) || 0);
            if (amount < 0) {
                hintEl.textContent = t('budget', 'Over-assigned: {income} in, {budgeted} budgeted', { income, budgeted });
            } else {
                hintEl.textContent = t('budget', '{income} in, {budgeted} budgeted', { income, budgeted });
            }
        }
    }

    flattenCategories(categories, result = []) {
        categories.forEach(cat => {
            result.push(cat);
            if (cat.children && cat.children.length > 0) {
                this.flattenCategories(cat.children, result);
            }
        });
        return result;
    }

    /**
     * Build the Categories management tree: the user's own categories (editable),
     * plus write-shared categories (editable by the recipient, #306 phase 2) and
     * read-shared categories (read-only references). Unlike mergeCategoryTree this
     * gives OWN priority, so a user's own category is never hidden behind a
     * same-named shared one. Write-shared categories are always surfaced (their
     * badge distinguishes them); read-shared ones are deduped against own to avoid
     * clutter. Recipients with no own categories see the full shared tree.
     */
    buildManagementTree(tree) {
        const own = tree.filter(cat => !cat._shared);
        const shared = tree.filter(cat => cat._shared);
        if (shared.length === 0) return own;
        const writeShared = shared.filter(c => c._canWrite);
        const readShared = shared.filter(c => !c._canWrite);
        const ownKeys = new Set(own.map(c => `${c.name}|${c.type}`));
        const readToShow = readShared.filter(c => !ownKeys.has(`${c.name}|${c.type}`));
        return [...own, ...writeShared, ...readToShow];
    }

    /**
     * Merge own and shared category trees intelligently.
     * - Shared categories take priority over own categories with the same name+type
     * - Children are merged: shared children replace own children with same name,
     *   own-only children are kept alongside shared children
     * - Unmatched shared parents are appended
     *
     * @param {Array} tree - Full tree containing both own and shared categories
     * @returns {Array} Merged tree without duplicates
     */
    mergeCategoryTree(tree) {
        const own = tree.filter(cat => !cat._shared);
        const shared = tree.filter(cat => cat._shared);

        if (shared.length === 0) return own;
        if (own.length === 0) return shared;

        const merged = [];
        const usedSharedIds = new Set();

        for (const ownCat of own) {
            // Find matching shared category by name + type
            const match = shared.find(s =>
                s.name === ownCat.name && s.type === ownCat.type && !usedSharedIds.has(s.id)
            );

            if (match) {
                usedSharedIds.add(match.id);
                // Use the shared version (has budget amounts etc) but merge children
                const mergedCat = { ...match };
                mergedCat.children = this.mergeChildren(
                    ownCat.children || [],
                    match.children || []
                );
                merged.push(mergedCat);
            } else {
                // No shared match — keep own category as-is
                merged.push(ownCat);
            }
        }

        // Append any shared categories that didn't match an own category
        for (const sharedCat of shared) {
            if (!usedSharedIds.has(sharedCat.id)) {
                merged.push(sharedCat);
            }
        }

        return merged;
    }

    /**
     * Merge children arrays: shared children replace own children with same name,
     * own-only children are kept.
     */
    mergeChildren(ownChildren, sharedChildren) {
        if (sharedChildren.length === 0) return ownChildren;
        if (ownChildren.length === 0) return sharedChildren;

        const merged = [];
        const usedSharedIds = new Set();

        for (const ownChild of ownChildren) {
            const match = sharedChildren.find(s =>
                s.name === ownChild.name && !usedSharedIds.has(s.id)
            );

            if (match) {
                usedSharedIds.add(match.id);
                // Use shared version, recursively merge grandchildren
                const mergedChild = { ...match };
                mergedChild.children = this.mergeChildren(
                    ownChild.children || [],
                    match.children || []
                );
                merged.push(mergedChild);
            } else {
                // Own child not shared — keep it
                merged.push(ownChild);
            }
        }

        // Append shared children that didn't match any own child
        for (const sharedChild of sharedChildren) {
            if (!usedSharedIds.has(sharedChild.id)) {
                merged.push(sharedChild);
            }
        }

        return merged;
    }
}
