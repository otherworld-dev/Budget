/**
 * The Investments page (#500): what the dialog asks for and sends, the
 * preview of a trade, and names that must not run as markup.
 *
 * The dialogs come from the real template, so an id the module looks for and
 * the page doesn't have fails here.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural).replace('%n', count),
    getLanguage: () => 'en',
    getLocale: () => 'en',
}));
vi.mock('../../src/utils/notifications.js', () => ({ showSuccess: vi.fn(), showError: vi.fn() }));
vi.mock('../../src/utils/dialogs.js', () => ({ confirmDialog: vi.fn(() => Promise.resolve(true)) }));
vi.mock('../../src/utils/chart.js', () => ({ default: class { destroy() {} } }));
vi.mock('../../src/utils/api.js', () => ({ apiFetch: vi.fn(), ApiError: class extends Error {} }));

import InvestmentsModule from '../../src/modules/investments/InvestmentsModule.js';
import { cashChoices, cashPreview, fieldsFor, forInput, formatUnits, gainPercent } from '../../src/modules/investments/investmentMath.js';
import DashboardModule from '../../src/modules/dashboard/DashboardModule.js';
import { apiFetch } from '../../src/utils/api.js';
import { showError } from '../../src/utils/notifications.js';
import { confirmDialog } from '../../src/utils/dialogs.js';

const template = readFileSync(resolve(process.cwd(), 'templates/index.php'), 'utf8')
    .replace(/<\?php p\(\$l->t\('((?:[^'\\]|\\.)*)'\)\); \?>/g, (m, text) => text.replace(/\\'/g, "'").replace(/%%/g, '%'))
    .replace(/<\?php[\s\S]*?\?>/g, '');

const SETTINGS = { default_currency: 'GBP', number_format_decimals: '2', number_format_decimal_sep: '.', number_format_thousands_sep: ',', date_format: 'Y-m-d' };

function portfolio(overrides = {}) {
    return {
        id: 7, name: 'Shares', currency: 'GBP', accountId: 3, notes: null, inNetWorth: true,
        value: '1120.00', cost: '960.00', unrealisedGain: '160.00', realisedGain: '320.00', dividends: '0.00', fees: '0.00', tax: '0.00', totalReturn: '480.00',
        securityCount: 1, unpricedCount: 0, history: [], transactions: [],
        holdings: [{
            id: 11, name: 'World <b>ETF</b>', isin: 'IE00B4L5Y983', ticker: null, exchange: null,
            quantity: '8.00000000', cost: '960.00', averagePrice: '120.00000000', price: '140.00000000', priceDate: '2026-04-01', priced: true,
            value: '1120.00', unrealisedGain: '160.00', realisedGain: '320.00', dividends: '0.00', fees: '0.00', tax: '0.00', totalReturn: '480.00',
            lots: [{ id: 2, date: '2026-02-10', quantity: '8.00000000', price: '120.00000000', cost: '960.00', averagePrice: '120.00000000' }],
            sales: [{ id: 3, date: '2026-03-10', quantity: '12.00000000', proceeds: '1560.00', cost: '1240.00', gain: '320.00', lots: [
                { buyId: 1, buyDate: '2026-01-10', quantity: '10.00000000', proceeds: '1300.00', cost: '1000.00', gain: '300.00' },
                { buyId: 2, buyDate: '2026-02-10', quantity: '2.00000000', proceeds: '260.00', cost: '240.00', gain: '20.00' },
            ] }],
            prices: [{ id: 5, date: '2026-04-01', price: '140.00000000' }],
        }],
        ...overrides,
    };
}

const el = id => document.getElementById(id);
const shown = id => el(id).style.display !== 'none';

function make(current = portfolio()) {
    const module = new InvestmentsModule({
        settings: SETTINGS, charts: {}, currentView: 'investments',
        accounts: [
            { id: 3, name: 'Current', currency: 'GBP' },
            { id: 4, name: 'Euro', currency: 'EUR' },
            { id: 5, name: 'Old', currency: 'GBP', closed: true },
        ],
        loadAccounts: vi.fn(),
    });
    module.setupListeners();
    module.current = current;
    return module;
}

beforeEach(() => {
    document.body.innerHTML = template;
    apiFetch.mockReset();
    showError.mockReset();
    confirmDialog.mockClear();
});

afterEach(() => {
    document.body.innerHTML = '';
});

describe('working out what the page shows', () => {
    it('previews what each type does to the cash account', () => {
        expect(cashPreview({ type: 'buy', quantity: '10', price: '100', fees: '9.9', tax: '' })).toBeCloseTo(-1009.9);
        expect(cashPreview({ type: 'sell', quantity: '2', price: '50', fees: '1', tax: '4' })).toBeCloseTo(95);
        expect(cashPreview({ type: 'dividend', amount: '20', tax: '5' })).toBe(15);
        expect(cashPreview({ type: 'fee', amount: '3' })).toBe(-3);
        expect(cashPreview({ type: 'buy', quantity: '', price: '100' })).toBeNull();
        expect(cashPreview({ type: 'split' })).toBeNull();
    });

    it('writes quantities with the user\'s separators and no spare zeros', () => {
        expect(formatUnits('1234.50000000', SETTINGS)).toBe('1,234.5');
        expect(formatUnits('0.12345678', { number_format_decimal_sep: ',', number_format_thousands_sep: '.' })).toBe('0,12345678');
        expect(formatUnits('100.00000000', SETTINGS, 2)).toBe('100.00');
        expect(formatUnits(null, SETTINGS)).toBe('--');
        expect(forInput('100.00000000')).toBe('100');
        expect(forInput('100')).toBe('100');
        expect(forInput('0.50')).toBe('0.5');
    });

    it('has no percentage for something that cost nothing', () => {
        expect(gainPercent('5', '0.00')).toBeNull();
        expect(gainPercent('5', '50')).toBe(10);
    });

    it('offers to keep, never to book again, once there is a cash row', () => {
        expect(cashChoices(null).map(c => c.mode)).toEqual(['none', 'create', 'link']);
        expect(cashChoices({ transactionId: 1, cashCreated: true }).map(c => c.mode)).toEqual(['keep', 'none', 'link']);
        expect(fieldsFor('split').cash).toBe(false);
    });
});

describe('the portfolio page', () => {
    it('escapes names, and shows the lots a sale used', () => {
        const module = make();
        module.renderDetails();
        const holdings = el('investment-holdings');
        expect(holdings.querySelector('b')).toBeNull();
        expect(holdings.textContent).toContain('World <b>ETF</b>');

        holdings.querySelector('[data-action="unfold"]').click();
        const lots = [...holdings.querySelectorAll('.invest-sale-lot')].map(row => row.textContent);
        expect(lots).toHaveLength(2);
        expect(lots[0]).toContain('+£300.00');
        expect(lots[1]).toContain('+£20.00');
    });

    it('says when a holding is valued at cost', () => {
        const current = portfolio();
        Object.assign(current.holdings[0], { priced: false, price: null, priceDate: null });
        const module = make(current);
        module.renderDetails();
        expect(el('investment-holdings').textContent).toContain('No price, valued at cost');
    });
});

describe('values a tampered backup could hold', () => {
    const HOSTILE = '"><img src=x onerror=alert(1)>';

    it('are never put on the page as markup', async () => {
        const current = portfolio({
            currency: HOSTILE,
            transactions: [{ id: 1, type: HOSTILE, date: HOSTILE, securityId: 11, quantity: '1', price: '2', fees: '1', tax: '1', cashEffect: '-4', notes: HOSTILE, transactionId: 9, cashCreated: true }],
        });
        current.holdings[0].lots[0].date = HOSTILE;
        current.holdings[0].priceDate = HOSTILE;
        const module = make(current);
        module.unfolded.add(11);
        module.portfolios = [current];
        module.renderList();
        module.renderSummary({ baseCurrency: HOSTILE, totalValue: 1, totalCost: 1, totalUnrealisedGain: 1, totalReturn: 1, unpricedCount: 0, unconvertedCurrencies: [HOSTILE] });
        module.renderDetails();
        expect(document.querySelector('img')).toBeNull();
        expect(document.querySelector('[onerror]')).toBeNull();
        expect(el('investment-transactions').textContent).toContain('Unknown');
    });

    it('nor on the dashboard tile', () => {
        document.body.innerHTML = '<div id="investments-widget-content"></div>';
        const tile = Object.create(DashboardModule.prototype);
        Object.defineProperty(tile, 'widgetData', { value: { investments: {
            portfolioCount: 1, baseCurrency: HOSTILE, totalValue: 1, totalUnrealisedGain: 1,
            portfolios: [{ name: HOSTILE, currency: HOSTILE, value: '1' }],
        } } });
        tile.formatCurrency = (amount, currency) => `${currency} ${amount}`;
        tile.updateInvestmentsWidget();
        expect(document.querySelector('img')).toBeNull();
        expect(document.querySelector('.widget-item-name').textContent).toBe(HOSTILE);
    });
});

describe('the dialogs', () => {
    it('offers only open accounts in the portfolio\'s currency', () => {
        const module = make();
        module.showPortfolioModal();
        el('investment-portfolio-currency').innerHTML = '<option>GBP</option><option>EUR</option>';
        el('investment-portfolio-currency').value = 'GBP';
        module.fillCashAccounts(null);
        expect([...el('investment-portfolio-account').options].map(o => o.textContent)).toEqual(['None', 'Current']);
    });

    it('shows only the boxes a type uses, and requires only those', () => {
        const module = make();
        module.showTransactionModal();
        expect(shown('investment-tx-quantity-group')).toBe(true);
        expect(shown('investment-tx-amount-group')).toBe(false);
        expect(el('investment-tx-amount').required).toBe(false);
        expect(el('investment-tx-security').value).toBe('11');

        el('investment-tx-type').value = 'split';
        module.updateTransactionFields();
        expect(shown('investment-tx-ratio-group')).toBe(true);
        expect(shown('investment-tx-quantity-group')).toBe(false);
        expect(el('investment-tx-quantity').required).toBe(false);
        expect(shown('investment-tx-cash-block')).toBe(false);
        expect(module.readTransaction()).toMatchObject({ type: 'split', cash: 'none' });
        expect(module.readTransaction()).not.toHaveProperty('quantity');
    });

    it('cannot book cash without a cash account', () => {
        const module = make(portfolio({ accountId: null }));
        module.showTransactionModal();
        expect(el('investment-tx-cash').disabled).toBe(true);
        expect(module.readTransaction().cash).toBe('none');
    });

    it('adds a new security once, even when the transaction is then refused', async () => {
        const module = make(portfolio({ holdings: [] }));
        module.showTransactionModal();
        expect(el('investment-tx-security').value).toBe('new');
        el('investment-tx-new-name').value = 'Tom & Co';
        el('investment-tx-quantity').value = '1';
        el('investment-tx-price').value = '2';
        apiFetch.mockResolvedValueOnce({ id: 21, name: 'Tom & Co' }).mockRejectedValueOnce(new Error('No'));
        await module.saveTransaction();
        expect(showError).toHaveBeenCalledWith('No');
        expect(el('investment-tx-security').value).toBe('21');
        expect(apiFetch.mock.calls[1][1].body).toMatchObject({ securityId: 21, quantity: '1', price: '2', type: 'buy' });
    });

    it('offers rows from the cash account to link', async () => {
        const module = make();
        module.showTransactionModal();
        el('investment-tx-quantity').value = '10';
        el('investment-tx-price').value = '100';
        el('investment-tx-cash').value = 'link';
        module.updateTransactionFields();
        expect(shown('investment-tx-cash-row-group')).toBe(true);
        apiFetch.mockResolvedValueOnce([{ id: 90, date: '2026-01-10', description: '<i>x</i>', vendor: null, amount: '1000.00' }]);
        await module.offerCashRows();
        expect(el('investment-tx-cash-row').value).toBe('90');
        expect(module.readTransaction().cashTransactionId).toBe('90');
    });

    it('says what happens to the cash when deleting', async () => {
        const module = make();
        module.refresh = vi.fn();
        await module.deleteTransaction({ id: 1, transactionId: 9, cashCreated: true });
        expect(confirmDialog.mock.calls[0][0]).toContain('is deleted too');
        await module.deleteTransaction({ id: 1, transactionId: 9, cashCreated: false });
        expect(confirmDialog.mock.calls[1][0]).toContain('stays');
        expect(module.refresh).toHaveBeenCalledWith({ accounts: true });
    });
});
