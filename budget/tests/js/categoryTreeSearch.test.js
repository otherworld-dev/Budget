/**
 * Searching the category tree, and deleting a parent together with its
 * subcategory.
 *
 * The search only showed and hid rows, so a match under a collapsed parent
 * stayed out of sight. The delete asked for the subcategory once more after
 * it had gone with its parent, and reported that as a failure.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural),
}));

vi.mock('../../src/utils/notifications.js', () => ({
    showSuccess: vi.fn(),
    showError: vi.fn(),
    showWarning: vi.fn(),
    showInfo: vi.fn(),
    showUndoNotification: vi.fn(),
}));

vi.mock('../../src/utils/dialogs.js', () => ({
    confirmDialog: vi.fn(async () => true),
    promptDialog: vi.fn(async () => null),
}));

import CategoriesModule from '../../src/modules/categories/CategoriesModule.js';
import { showSuccess, showError } from '../../src/utils/notifications.js';

const cat = (id, name, children = []) => ({ id, name, type: 'expense', children });
const TREE = [cat(1, 'Food', [cat(2, 'Shops', [cat(3, 'Groceries')]), cat(4, 'Eating out')]), cat(5, 'Travel')];

function makeModule() {
    const mod = Object.create(CategoriesModule.prototype);
    mod.app = { settings: {}, categoryTree: TREE, categories: [], loadInitialData: vi.fn(async () => {}) };
    mod.managementTree = TREE;
    mod.currentCategoryType = 'expense';
    mod.selectedCategory = TREE[0];
    mod.expandedCategories = new Set();
    mod.selectedCategoryIds = new Set();
    return mod;
}

/** The names a person can see: not hidden, nor in a collapsed parent */
const seen = () => [...document.querySelectorAll('.category-item')]
    .filter(i => i.style.display !== 'none' && !i.closest('.category-children.collapsed'))
    .map(i => i.querySelector('.category-name').textContent);

beforeEach(() => {
    document.body.innerHTML = '<input id="categories-search"><div id="categories-tree"></div><div id="empty-categories"></div>';
    global.OC = { generateUrl: (u) => u, requestToken: 'tok' };
});

afterEach(() => {
    document.body.innerHTML = '';
    delete global.OC;
    delete global.fetch;
    vi.clearAllMocks();
});

describe('searching the category tree', () => {
    it('opens the way to a match under collapsed parents, and closes it again', () => {
        const mod = makeModule();
        mod.renderCategoriesTree();
        expect(seen()).toEqual(['Food', 'Travel']);

        mod.searchCategories('grocer');
        expect(seen()).toEqual(['Food', 'Shops', 'Groceries']);

        mod.searchCategories('');
        expect(seen()).toEqual(['Food', 'Travel']);
    });

    it('still holds when the tree is drawn again', () => {
        const mod = makeModule();
        document.getElementById('categories-search').value = 'EATING';
        mod.renderCategoriesTree();
        expect(seen()).toEqual(['Food', 'Eating out']);
    });
});

describe('deleting a parent and its subcategory together', () => {
    it('asks for the parent only, and counts both', async () => {
        const mod = makeModule();
        mod.selectedCategoryIds = new Set([1, 3, 5]);
        mod.showCategoryDetailsEmpty = vi.fn();
        mod.loadCategories = vi.fn(async () => {});
        mod.updateBulkCategoryActions = vi.fn();
        const deleted = [];
        global.fetch = vi.fn(async (url) => {
            deleted.push(url);
            return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
        });

        await mod.bulkDeleteCategories();

        expect(deleted).toEqual(['/apps/budget/api/categories/1', '/apps/budget/api/categories/5']);
        expect(mod.selectedCategoryIds.size).toBe(0);
        expect(showError).not.toHaveBeenCalled();
        expect(showSuccess).toHaveBeenCalledTimes(1);
    });
});
