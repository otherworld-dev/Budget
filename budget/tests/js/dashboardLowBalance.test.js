/**
 * The Low Balance Alert hero tile had no writer and no threshold, so it sat
 * at "--". It now counts open asset accounts below a threshold set on the
 * tile, 0 by default (overdrawn), each in its own currency. Liabilities are
 * negative by design and closed accounts are done with, so neither counts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@nextcloud/l10n', () => ({
    translate: (_app, text, params = {}) =>
        String(text).replace(/\{(\w+)\}/g, (m, k) => (k in params ? params[k] : m)),
    translatePlural: (_app, singular, plural, count) => (count === 1 ? singular : plural).replace('%n', count),
}));

import DashboardModule from '../../src/modules/dashboard/DashboardModule.js';

const ACCOUNTS = [
    { id: 1, name: 'Current', type: 'checking', balance: -40, currency: 'GBP' },
    { id: 2, name: 'Savings', type: 'savings', balance: 80, currency: 'GBP' },
    { id: 3, name: 'Card', type: 'credit_card', balance: -500, currency: 'GBP' },
    { id: 4, name: 'Old & closed', type: 'checking', balance: -10, currency: 'GBP', closed: true },
    { id: 5, name: 'Wallet', type: 'cash', balance: 0, currency: 'GBP' },
];

function makeDashboard(threshold) {
    const mod = Object.create(DashboardModule.prototype);
    mod.app = {
        settings: { default_currency: 'GBP' },
        accounts: ACCOUNTS,
        categories: [],
        dashboardConfig: {
            hero: { tileSettings: threshold === undefined ? {} : { lowBalanceAlert: { lowBalanceThreshold: threshold } } },
            widgets: { tileSettings: {} },
        },
        getPrimaryCurrency: () => 'GBP',
    };
    return mod;
}

const value = () => document.getElementById('hero-low-balance-value');
const sub = () => document.getElementById('hero-low-balance-change').textContent;

beforeEach(() => {
    document.body.innerHTML = `
        <span id="hero-low-balance-value">--</span>
        <span id="hero-low-balance-change"></span>
    `;
});

afterEach(() => {
    document.body.innerHTML = '';
});

describe('Low Balance Alert tile', () => {
    it('counts overdrawn asset accounts by default, leaving out liabilities and closed accounts', () => {
        makeDashboard().updateLowBalanceAlertHero();

        expect(value().textContent).toBe('1');
        expect(value().classList.contains('expenses')).toBe(true);
        expect(sub()).toBe('Lowest: Current at -£40.00');
    });

    it('counts accounts below a threshold set on the tile, lowest first', () => {
        makeDashboard(100).updateLowBalanceAlertHero();

        expect(value().textContent).toBe('3');
        expect(sub()).toBe('Lowest: Current at -£40.00');
        expect(value().title.split('\n')).toEqual(['Current: -£40.00', 'Wallet: £0.00', 'Savings: £80.00']);
    });

    it('says nothing is overdrawn when no account is below zero', () => {
        const mod = makeDashboard();
        mod.app.accounts = ACCOUNTS.filter(a => a.id !== 1);
        mod.updateLowBalanceAlertHero();

        expect(value().textContent).toBe('0');
        expect(value().classList.contains('expenses')).toBe(false);
        expect(sub()).toBe('No accounts overdrawn');
    });

    it('names the threshold when nothing is below it', () => {
        makeDashboard(-100).updateLowBalanceAlertHero();

        expect(value().textContent).toBe('0');
        expect(sub()).toBe('No accounts below -£100.00');
    });

    it("takes this load's summary balance over the account list's", () => {
        const mod = makeDashboard();
        mod._lowBalanceSummaryAccounts = [{ id: 1, balance: 25 }, { id: 2, balance: -5 }];
        mod.updateLowBalanceAlertHero();

        expect(value().textContent).toBe('1');
        expect(sub()).toBe('Lowest: Savings at -£5.00');
    });

    it('saves a decimal-comma threshold typed into the amount box as a number', () => {
        const mod = makeDashboard();
        mod.saveDashboardVisibility = vi.fn();
        mod.refreshTileAfterSettingsChange = vi.fn();
        const input = document.createElement('input');
        input.type = 'text';
        input.dataset.amount = '';
        input.dataset.setting = 'lowBalanceThreshold';
        input.value = '250.50';

        mod.saveTileSetting('lowBalanceAlert', 'hero', input);

        expect(mod.app.dashboardConfig.hero.tileSettings.lowBalanceAlert.lowBalanceThreshold).toBe(250.5);
        expect(mod._lowBalanceThreshold()).toBe(250.5);
    });
});
