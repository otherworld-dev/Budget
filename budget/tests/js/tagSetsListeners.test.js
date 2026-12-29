/**
 * The tag buttons of the category form and of the category details each do
 * their own thing: both were found with document-wide selectors, so after
 * the form had been opened once, + in the details opened two dialogs.
 * And "Most Used" is the tag on the most transactions, not the first one.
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
    confirmDialog: vi.fn(async () => false),
    promptDialog: vi.fn(async () => null),
}));

import TagSetsModule from '../../src/modules/tagsets/TagSetsModule.js';
import { promptDialog } from '../../src/utils/dialogs.js';

function makeModule(globalTags = []) {
    const mod = Object.create(TagSetsModule.prototype);
    mod.app = { settings: {}, globalTags };
    mod.showAddTagModal = vi.fn();
    return mod;
}

beforeEach(() => {
    const button = '<button class="add-tag-btn" data-tag-set-id="7">+</button>';
    document.body.innerHTML = `
        <div id="category-tag-sets-list">${button}</div>
        <div id="category-tag-sets-container">${button}</div>
        <span id="tags-most-used"></span>`;
});

afterEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
});

describe('add tag buttons', () => {
    it('open one dialog each, wherever they are', () => {
        const mod = makeModule();
        mod.setupCategoryTagSetsListeners(3);
        mod.setupCategoryTagSetsModalListeners(3);

        document.querySelector('#category-tag-sets-list .add-tag-btn').click();
        expect(mod.showAddTagModal).toHaveBeenCalledTimes(1);
        expect(promptDialog).not.toHaveBeenCalled();

        document.querySelector('#category-tag-sets-container .add-tag-btn').click();
        expect(mod.showAddTagModal).toHaveBeenCalledTimes(1);
        expect(promptDialog).toHaveBeenCalledTimes(1);
    });
});

describe('Most Used', () => {
    const mostUsed = (tags) => {
        makeModule(tags).updateTagsSummary();
        return document.getElementById('tags-most-used').textContent;
    };

    it('is the tag on the most transactions', () => {
        expect(mostUsed([
            { name: 'Aardvark', transactionCount: 0 },
            { name: 'Mole', transactionCount: 2 },
            { name: 'Zebra', transactionCount: 5 },
        ])).toBe('Zebra');
    });

    it('is nothing while no tag is used', () => {
        expect(mostUsed([{ name: 'Aardvark', transactionCount: 0 }])).toBe('--');
    });
});
