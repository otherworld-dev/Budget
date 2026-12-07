/**
 * Category pickers list only the categories of the transaction's type (#497).
 *
 * The type is chosen before the category, yet every picker listed income
 * and expense categories together: long lists, and two "Donations" (one
 * received, one given) with nothing to tell them apart. An expense now
 * lists expense categories and income lists income ones, in the
 * transaction form, the list's inline category editor, the dashboard's
 * Quick Add tile and the standalone Quick Add page, and the list follows
 * the type when it changes. "No category" is offered for both types, and a
 * transfer lists every category, as before.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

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
}));

import { categoryTreeOf } from '../../src/utils/accounts.js';
import { categoryTypeFor } from '../../src/utils/formSelects.js';
import { populateCategorySelect } from '../../src/utils/dom.js';
import TransactionsModule from '../../src/modules/transactions/TransactionsModule.js';
import AccountsModule from '../../src/modules/accounts/AccountsModule.js';

const OWN = { id: 1, name: 'Current', userId: 'wendy' };
const CATEGORIES = [
    { id: 10, name: 'Food', type: 'expense', parentId: null },
    { id: 11, name: 'Groceries', type: 'expense', parentId: 10 },
    { id: 12, name: 'Donations', type: 'expense', parentId: null },
    { id: 20, name: 'Salary', type: 'income', parentId: null },
    { id: 21, name: 'Donations', type: 'income', parentId: null },
];
const EXPENSE = [10, 11, 12];
const INCOME = [20, 21];
const ALL = [10, 11, 12, 20, 21];

const offeredIn = (selector) => [...document.querySelectorAll(`${selector} option`)]
    .filter(o => /^\d+$/.test(o.value) && !o.disabled).map(o => parseInt(o.value, 10));
const $ = (id) => document.getElementById(id);
const change = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('change'));
};

afterEach(() => {
    document.body.innerHTML = '';
});

describe('categoryTypeFor', () => {
    it('files income under income categories and spending under expense ones', () => {
        expect(categoryTypeFor('credit')).toBe('income');
        expect(categoryTypeFor('debit')).toBe('expense');
    });

    it('lists every category for a transfer or no type yet', () => {
        expect(categoryTypeFor('transfer')).toBeNull();
        expect(categoryTypeFor('')).toBeNull();
        expect(categoryTypeFor(undefined)).toBeNull();
    });
});

describe('populateCategorySelect', () => {
    const fill = (options) => {
        document.body.innerHTML = '<select id="s"></select>';
        populateCategorySelect($('s'), categoryTreeOf(CATEGORIES), options);
        return offeredIn('#s');
    };

    it('lists only the type asked for', () => {
        expect(fill({ typeFilter: 'expense' })).toEqual(EXPENSE);
        expect(fill({ typeFilter: 'income' })).toEqual(INCOME);
        expect(fill({})).toEqual(ALL);
    });

    it('keeps the one category asked for, whatever its type', () => {
        expect(fill({ typeFilter: 'income', keepId: '12' })).toEqual([12, 20, 21]);
    });
});

function mountForm() {
    document.body.innerHTML = `
        <div id="transaction-modal" style="display: none;">
            <h2 id="transaction-modal-title"></h2>
            <form id="transaction-form">
                <input type="hidden" id="transaction-id">
                <input type="text" id="transaction-date">
                <select id="transaction-account"></select>
                <select id="transaction-type"><option value="debit">Expense</option><option value="credit">Income</option></select>
                <div id="transfer-to-account-wrapper" style="display: none;"><select id="transaction-to-account"></select></div>
                <input type="number" id="transaction-amount">
                <input type="text" id="transaction-description">
                <input type="text" id="transaction-vendor">
                <div id="transaction-category-group"><select id="transaction-category"></select></div>
                <textarea id="transaction-notes"></textarea>
                <input type="checkbox" id="transaction-excluded-from-forecast">
                <div id="split-toggle-group"><input type="checkbox" id="transaction-split-toggle"></div>
                <div id="inline-splits-section" style="display: none;">
                    <span id="inline-split-remaining"></span>
                    <div id="inline-splits-container"></div>
                    <button type="button" id="inline-add-split-btn"></button>
                </div>
                <div id="transaction-tags-container"></div>
                <button type="submit">Save</button>
            </form>
        </div>`;
}

function makeTransactions() {
    const mod = Object.create(TransactionsModule.prototype);
    mod.app = {
        transactions: [],
        accounts: [OWN],
        categories: CATEGORIES,
        categoryTree: categoryTreeOf(CATEGORIES),
        renderTransactionTagSelectors: vi.fn(),
        getCategoryOptions: vi.fn(() => ''),
    };
    mod._pendingAttachments = [];
    mod._allowNegativeRemainder = false;
    mod.setupAttachmentsSection = () => {};
    mod.setupReceiptScan = () => {};
    mod._bindTransferAmountFields = () => {};
    mod._updateAmountStep = () => {};
    mod._checkCrossCurrencyTransfer = () => {};
    mod.loadExistingSplits = vi.fn();
    return mod;
}

describe('the transaction form', () => {
    it('starts a new transaction on Expense with only expense categories', () => {
        mountForm();
        makeTransactions().showTransactionModal(null, OWN.id);

        expect($('transaction-type').value).toBe('debit');
        expect(offeredIn('#transaction-category')).toEqual(EXPENSE);
        expect($('transaction-category').options[0].value).toBe('');
    });

    it('lists income categories when the type changes, and clears an expense category', () => {
        mountForm();
        makeTransactions().showTransactionModal(null, OWN.id);
        $('transaction-category').value = '12';

        change($('transaction-type'), 'credit');

        expect(offeredIn('#transaction-category')).toEqual(INCOME);
        expect($('transaction-category').value).toBe('');
    });

    it('keeps a category of the new type picked before the change back', () => {
        mountForm();
        makeTransactions().showTransactionModal(null, OWN.id);
        change($('transaction-type'), 'credit');
        $('transaction-category').value = '21';

        change($('transaction-account'), String(OWN.id));

        expect($('transaction-category').value).toBe('21');
    });

    it('opens a saved row with its own category of the other type, so a save keeps it', () => {
        mountForm();
        makeTransactions().showTransactionModal({ id: 5, accountId: OWN.id, type: 'credit', amount: 4, description: 'Refund', date: '2026-10-01', categoryId: 12 });

        expect($('transaction-category').value).toBe('12');
        expect(offeredIn('#transaction-category')).toEqual([12, 20, 21]);
    });

    it('lists every category for a transfer, as before', () => {
        mountForm();
        $('transaction-type').appendChild(new Option('Transfer', 'transfer'));
        makeTransactions().showTransactionModal(null, OWN.id);

        change($('transaction-type'), 'transfer');

        expect(offeredIn('#transaction-category')).toEqual(ALL);
    });
});

describe('the inline category editor', () => {
    function picker(transaction) {
        document.body.innerHTML = '<table><tr><td id="cell" class="editable-cell"></td></tr></table>';
        const mod = makeTransactions();
        mod.cancelInlineEdit = vi.fn();
        mod.saveInlineEdit = vi.fn();
        mod.createCategoryEditor($('cell'), transaction.categoryId ? String(transaction.categoryId) : '', transaction);
        const input = $('cell').querySelector('.category-autocomplete-input');
        input.value = '';
        input.dispatchEvent(new Event('input'));
        return [...$('cell').querySelectorAll('.category-autocomplete-item')].map(i => i.dataset.categoryId);
    }

    it('lists the categories of the row\'s type, with Uncategorized', () => {
        expect(picker({ id: 1, accountId: OWN.id, type: 'debit', categoryId: null })).toEqual(['', '10', '11', '12']);
        expect(picker({ id: 1, accountId: OWN.id, type: 'credit', categoryId: null })).toEqual(['', '20', '21']);
    });

    it('keeps the row\'s own category when it is of the other type', () => {
        expect(picker({ id: 1, accountId: OWN.id, type: 'credit', categoryId: 12 })).toEqual(['', '12', '20', '21']);
    });

    it('lists every category on a linked transfer', () => {
        expect(picker({ id: 1, accountId: OWN.id, type: 'debit', categoryId: null, linkedTransactionId: 2 }))
            .toEqual(['', '10', '11', '12', '20', '21']);
    });
});

describe('the dashboard Quick Add tile', () => {
    function mountTile() {
        document.body.innerHTML = `
            <form id="quick-add-form">
                <input id="quick-add-date">
                <select id="quick-add-account"></select>
                <select id="quick-add-type"><option value="">Select type</option><option value="debit">Expense</option><option value="credit">Income</option></select>
                <select id="quick-add-category"></select>
            </form>
            <div id="quick-add-message"></div>`;
        $('quick-add-date').value = '2026-10-04';
        const mod = Object.create(AccountsModule.prototype);
        mod.app = { accounts: [OWN], categories: CATEGORIES, categoryTree: categoryTreeOf(CATEGORIES), settings: {} };
        mod.initQuickAddForm();
        return mod;
    }

    it('follows the type picked, listing every category while none is', () => {
        mountTile();
        expect(offeredIn('#quick-add-category')).toEqual(ALL);

        change($('quick-add-type'), 'debit');
        expect(offeredIn('#quick-add-category')).toEqual(EXPENSE);

        $('quick-add-category').value = '12';
        change($('quick-add-type'), 'credit');
        expect(offeredIn('#quick-add-category')).toEqual(INCOME);
        expect($('quick-add-category').value).toBe('');
    });

    it('lists every category again after Clear', () => {
        const mod = mountTile();
        change($('quick-add-type'), 'credit');

        mod.resetQuickAddForm();

        expect(offeredIn('#quick-add-category')).toEqual(ALL);
    });
});

describe('the Quick Add page', () => {
    const TEMPLATE = fs.readFileSync(path.resolve(__dirname, '../../templates/quick-add.php'), 'utf8');
    const phpString = (literal) => literal.replace(/\\(['\\])/g, '$1');
    const render = (template) => template
        .replace(/^<\?php[\s\S]*?\?>/, '')
        .replace(/<\?php foreach[\s\S]*?<\?php endforeach; \?>/g, '')
        .replace(/<\?php echo \$js\(\$l->t\('((?:[^'\\]|\\.)*)'\)\); \?>/g, (m, s) => JSON.stringify(phpString(s)))
        .replace(/<\?php p\(\$l->t\('((?:[^'\\]|\\.)*)'\)\); \?>/g, (m, s) => phpString(s))
        .replace(/<\?php echo date\('Y-m-d'\); \?>/g, '2026-10-05')
        .replace(/<\?php[\s\S]*?\?>/g, '');
    const SCRIPT_SOURCE = TEMPLATE.match(/<script\b(?:[^>"]|"[^"]*")*>([\s\S]*?)<\/script>/)[1];

    function mountPage() {
        globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ available: false, mimeTypes: [] }) }));
        globalThis.OC = { generateUrl: (url) => url, requestToken: 'token' };
        document.body.innerHTML = render(TEMPLATE).replace(/<script[\s\S]*?<\/script>/, '');
        $('qa-account').insertAdjacentHTML('beforeend', `
            <option value="1" data-owner="">Current account</option>
            <option value="2" data-owner="sam">Joint account</option>`);
        $('qa-category').insertAdjacentHTML('beforeend', `
            <option value="10" data-type="expense" data-owner="">Food</option>
            <option value="12" data-type="expense" data-owner="">Donations</option>
            <option value="20" data-type="income" data-owner="">Salary</option>
            <option value="21" data-type="income" data-owner="">Donations</option>
            <option value="30" data-type="income" data-owner="sam">Sam's pay</option>`);
        new Function(render(SCRIPT_SOURCE))();
    }

    const listed = () => [...$('qa-category').options].map(o => o.value);

    afterEach(() => {
        delete globalThis.fetch;
        delete globalThis.OC;
    });

    it('takes the other type\'s categories out of the list, not just hides them', () => {
        mountPage();
        expect(listed()).toEqual(['', '10', '12']);
    });

    it('rebuilds the list when the type changes, clearing a category of the old type', () => {
        mountPage();
        $('qa-category').value = '12';

        change($('qa-type'), 'credit');

        // (your own account takes a category shared with you, of either type)
        expect(listed()).toEqual(['', '20', '21', '30']);
        expect($('qa-category').value).toBe('');

        change($('qa-type'), 'debit');
        expect(listed()).toEqual(['', '10', '12']);
    });

    it('still follows the account\'s owner within the type', () => {
        mountPage();
        change($('qa-type'), 'credit');
        change($('qa-account'), '2');

        expect(listed()).toEqual(['', '30']);
    });

    it('goes back to the expense categories after Clear', async () => {
        mountPage();
        change($('qa-type'), 'credit');

        $('quick-add-form').reset();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect($('qa-type').value).toBe('debit');
        expect(listed()).toEqual(['', '10', '12']);
    });
});
