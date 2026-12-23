/**
 * Investments Module - securities portfolios with their holdings, lots,
 * sales and prices (#500)
 *
 * Every figure comes worked out from the server (LotCalculator). Amounts are
 * in the portfolio's currency; only the totals at the top are converted.
 */
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import { showSuccess, showError } from '../../utils/notifications.js';
import { once } from '../../utils/submitGuard.js';
import { confirmDialog } from '../../utils/dialogs.js';
import { setDateValue } from '../../utils/datepicker.js';
import { pickableAccounts, accountOptionLabel, selectAccountValue } from '../../utils/accounts.js';
import Chart from '../../utils/chart.js';
import { apiFetch } from '../../utils/api.js';
import { showLoading, showLoadError } from '../../utils/loading.js';
import { AS_TEXT, cashChoices, cashPreview, fieldsFor, forInput, formatUnits, gainPercent, typeLabel } from './investmentMath.js';

const API = '/apps/budget/api/investments';
const NEW_SECURITY = 'new';

const byId = id => document.getElementById(id);
const esc = value => dom.escapeHtml(String(value ?? ''));

export default class InvestmentsModule {
    constructor(app) {
        this.app = app;
        this.portfolios = [];
        /** The open portfolio as GET /investments/{id} answers it */
        this.current = null;
        /** Holdings whose lots, sales and prices are unfolded */
        this.unfolded = new Set();
        this.lastCashMode = 'none';
        this.offerRequest = 0;
    }

    get settings() { return this.app.settings; }
    get charts() { return this.app.charts; }

    // =====================
    // Loading
    // =====================

    async loadInvestmentsView() {
        // Before any fetch, so a failed first load leaves working buttons
        this.setupListeners();
        this.current = null;
        showLoading('investments-list');
        try {
            await this.loadPortfolios();
        } catch (error) {
            console.error('Failed to load investments:', error);
            byId('empty-investments').style.display = 'none';
            showLoadError('investments-list', t('budget', 'Failed to load investments'), () => this.loadInvestmentsView());
        }
    }

    async loadPortfolios() {
        const [portfolios, summary] = await Promise.all([
            apiFetch(API, { errorMessage: t('budget', 'Failed to load investments') }),
            apiFetch(`${API}/summary`, { errorMessage: t('budget', 'Failed to load investments') }),
        ]);
        this.portfolios = portfolios;
        this.renderList();
        this.renderSummary(summary);
    }

    async openPortfolio(id) {
        try {
            const portfolio = await apiFetch(`${API}/${id}`, { errorMessage: t('budget', 'Failed to load investments') });
            if (this.current?.id !== portfolio.id) {
                this.unfolded.clear();
            }
            this.current = portfolio;
        } catch (error) {
            showError(error.message);
            return;
        }
        // The user may have moved on while it loaded
        if (this.app.currentView !== 'investments') {
            return;
        }
        byId('investments-view').style.display = 'none';
        byId('investment-details-view').style.display = 'block';
        this.renderDetails();
    }

    /** After a change: the open portfolio and, underneath, the list. */
    async refresh({ accounts = false } = {}) {
        if (accounts && this.app.loadAccounts) {
            // Booking, changing or deleting a cash transaction moves a balance
            await this.app.loadAccounts();
        }
        const open = this.current?.id;
        await Promise.all([
            this.loadPortfolios(),
            open ? this.openPortfolio(open) : null,
        ]);
    }

    closeDetails() {
        byId('investment-details-view').style.display = 'none';
        byId('investments-view').style.display = 'block';
        this.current = null;
    }

    // =====================
    // Formatting
    // =====================

    money(amount, currency) {
        return formatters.formatCurrency(Number(amount), currency, this.settings);
    }

    /** Money with its sign spelt out, coloured, and the percentage beside it */
    gain(amount, currency, cost = null) {
        const value = Number(amount);
        const sign = value > 0 ? '+' : '';
        const percent = cost === null ? null : gainPercent(amount, cost);
        const suffix = percent === null ? '' : ` (${sign}${percent.toFixed(1)}%)`;
        const colour = value > 0 ? 'positive' : (value < 0 ? 'negative' : '');
        return `<span class="invest-gain ${colour}">${esc(sign + this.money(amount, currency) + suffix)}</span>`;
    }

    units(value) {
        return formatUnits(value, this.settings);
    }

    price(value, currency) {
        return formatUnits(value, this.settings, Math.min(formatters.currencyDecimals(currency, this.settings), 8));
    }

    date(value) {
        return esc(formatters.formatDate(value, this.settings));
    }

    // =====================
    // The list of portfolios
    // =====================

    renderSummary(summary) {
        const currency = summary.baseCurrency;
        byId('investments-total-value').textContent = this.money(summary.totalValue, currency);
        byId('investments-total-gain').innerHTML = this.gain(summary.totalUnrealisedGain, currency, summary.totalCost);
        byId('investments-total-return').innerHTML = this.gain(summary.totalReturn, currency);

        const warnings = [];
        if (summary.unconvertedCurrencies?.length > 0) {
            warnings.push(t('budget', 'Portfolios in {currencies} are not in these totals because there is no exchange rate for them. Add one under Exchange Rates.', { currencies: summary.unconvertedCurrencies.join(', ') }, undefined, AS_TEXT));
        }
        if (summary.unpricedCount > 0) {
            warnings.push(n('budget',
                '%n holding has no price yet and counts at what it cost.',
                '%n holdings have no price yet and count at what they cost.',
                summary.unpricedCount));
        }
        const warning = byId('investments-warning');
        warning.textContent = warnings.join(' ');
        warning.style.display = warnings.length > 0 ? 'block' : 'none';
    }

    renderList() {
        const list = byId('investments-list');
        const none = this.portfolios.length === 0;
        byId('empty-investments').style.display = none ? 'block' : 'none';
        byId('investments-totals').style.display = none ? 'none' : '';
        list.innerHTML = this.portfolios.map(portfolio => this.renderCard(portfolio)).join('');
    }

    renderCard(portfolio) {
        const { currency } = portfolio;
        const badges = [n('budget', '%n holding', '%n holdings', portfolio.securityCount)];
        if (!portfolio.inNetWorth) {
            badges.push(t('budget', 'Not in net worth'));
        }
        return `
            <div class="asset-card investment-card" data-id="${Number(portfolio.id)}" tabindex="0">
                <div class="asset-card-header">
                    <div class="asset-card-title">
                        <span class="asset-type-icon investment-icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16,11.78L20.24,4.45L21.97,5.45L16.74,14.5L10.23,10.75L5.46,19H22V21H2V3H4V17.54L9.5,8L16,11.78Z"/></svg></span>
                        <div class="invest-min0">
                            <h4 class="asset-name">${esc(portfolio.name)}</h4>
                            <span class="asset-type-badge">${esc(badges.join(' · '))}</span>
                        </div>
                    </div>
                    <div class="asset-card-actions">
                        <button class="investment-edit-btn icon-button" title="${t('budget', 'Edit')}" aria-label="${t('budget', 'Edit')}"><span class="icon-rename" aria-hidden="true"></span></button>
                        <button class="investment-delete-btn icon-button delete-btn" title="${t('budget', 'Delete')}" aria-label="${t('budget', 'Delete')}"><span class="icon-delete" aria-hidden="true"></span></button>
                    </div>
                </div>
                <div class="asset-card-body">
                    <div class="asset-value-section">
                        <span class="asset-value-label">${t('budget', 'Current Value')}</span>
                        <div class="asset-value">${esc(this.money(portfolio.value, currency))}</div>
                    </div>
                    <dl class="invest-facts">
                        <div><dt>${t('budget', 'Unrealised gain')}</dt><dd>${this.gain(portfolio.unrealisedGain, currency, portfolio.cost)}</dd></div>
                        <div><dt>${t('budget', 'Total return')}</dt><dd>${this.gain(portfolio.totalReturn, currency)}</dd></div>
                    </dl>
                </div>
                <div class="asset-card-footer">
                    <div class="asset-description">${esc(portfolio.notes)}</div>
                    <button class="asset-view-btn">${t('budget', 'View Details')} &rarr;</button>
                </div>
            </div>
        `;
    }

    // =====================
    // One portfolio
    // =====================

    renderDetails() {
        const portfolio = this.current;
        const { currency } = portfolio;
        byId('investment-detail-name').textContent = portfolio.name;

        const account = (this.app.accounts || []).find(a => a.id === portfolio.accountId);
        const facts = [
            [t('budget', 'Paid for holdings'), esc(this.money(portfolio.cost, currency))],
            [t('budget', 'Unrealised gain'), this.gain(portfolio.unrealisedGain, currency, portfolio.cost)],
            [t('budget', 'Realised gain'), this.gain(portfolio.realisedGain, currency)],
            [t('budget', 'Dividends'), esc(this.money(portfolio.dividends, currency))],
            [t('budget', 'Separate fees'), esc(this.money(portfolio.fees, currency))],
            [t('budget', 'Tax withheld'), esc(this.money(portfolio.tax, currency))],
        ];
        const meta = [
            account ? t('budget', 'Cash account: {account}', { account: account.name }, undefined, AS_TEXT) : null,
            portfolio.inNetWorth ? null : t('budget', 'Not in net worth'),
            portfolio.notes,
        ].filter(Boolean);
        byId('investment-overview').innerHTML = `
            <div class="invest-overview-head">
                <div>
                    <div class="asset-value-label">${t('budget', 'Current Value')}</div>
                    <div class="invest-overview-value">${esc(this.money(portfolio.value, currency))}</div>
                </div>
                <div>
                    <div class="asset-value-label">${t('budget', 'Total return')}</div>
                    <div class="invest-overview-value">${this.gain(portfolio.totalReturn, currency)}</div>
                </div>
            </div>
            <dl class="invest-facts invest-facts-wide">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
            <p class="invest-note">${t('budget', 'Total return is unrealised gain, realised gain and dividends, less separate fees and tax withheld. Fees on a trade are already in the gains.')}</p>
            ${meta.length > 0 ? `<p class="invest-note">${esc(meta.join(' · '))}</p>` : ''}
        `;

        this.renderHoldings();
        this.renderTransactions();
        this.renderChart();
        byId('investment-add-transaction-btn').disabled = false;
    }

    renderHoldings() {
        const { holdings, currency } = this.current;
        const container = byId('investment-holdings');
        if (holdings.length === 0) {
            container.innerHTML = `<p class="invest-empty">${t('budget', 'No securities yet. Add a transaction, and the security with it.')}</p>`;
            return;
        }
        // What is still held first, then what was sold
        const ordered = [...holdings].sort((a, b) => (Number(b.quantity) > 0) - (Number(a.quantity) > 0) || a.name.localeCompare(b.name));
        const heads = [
            t('budget', 'Security'), t('budget', 'Quantity'),
            t('budget', 'Average price ({currency})', { currency }, undefined, AS_TEXT), t('budget', 'Latest price ({currency})', { currency }, undefined, AS_TEXT),
            t('budget', 'Cost'), t('budget', 'Value'), t('budget', 'Unrealised gain'),
        ];
        container.innerHTML = `
            <table class="data-table invest-table">
                <thead><tr>${heads.map((head, i) => `<th${i > 0 ? ' class="text-right"' : ''}>${esc(head)}</th>`).join('')}<th></th></tr></thead>
                <tbody>${ordered.map(holding => this.renderHolding(holding, heads)).join('')}</tbody>
            </table>`;
    }

    renderHolding(holding, heads) {
        const { currency } = this.current;
        const id = Number(holding.id);
        const held = Number(holding.quantity) > 0;
        const open = this.unfolded.has(id);
        const codes = [holding.isin, holding.ticker, holding.exchange].filter(Boolean).join(' · ');
        const price = holding.priced
            ? `<span>${esc(this.price(holding.price, currency))}<small>${this.date(holding.priceDate)}</small></span>`
            : (held ? `<span class="invest-unpriced" title="${t('budget', 'Add a price to see what it is worth')}">${t('budget', 'No price, valued at cost')}</span>` : '--');
        const cells = [
            esc(this.units(holding.quantity)),
            held ? esc(this.price(holding.averagePrice, currency)) : '--',
            price,
            esc(this.money(holding.cost, currency)),
            esc(this.money(holding.value, currency)),
            held ? this.gain(holding.unrealisedGain, currency, holding.cost) : '--',
        ];
        return `
            <tr data-security="${id}">
                <td data-label="${esc(heads[0])}">
                    <button class="invest-unfold" aria-expanded="${open}" data-action="unfold">
                        <span class="invest-arrow" aria-hidden="true">${open ? '▾' : '▸'}</span>
                        <span><strong>${esc(holding.name)}</strong>${codes ? `<small>${esc(codes)}</small>` : ''}</span>
                    </button>
                </td>
                ${cells.map((cell, i) => `<td class="text-right" data-label="${esc(heads[i + 1])}">${cell}</td>`).join('')}
                <td class="invest-actions">
                    <button class="secondary" data-action="price">${t('budget', 'Add price')}</button>
                    <button class="icon-button" data-action="edit-security" title="${t('budget', 'Edit security')}" aria-label="${t('budget', 'Edit security')}"><span class="icon-rename" aria-hidden="true"></span></button>
                </td>
            </tr>
            ${open ? `<tr class="invest-unfolded" data-security="${id}"><td colspan="${heads.length + 1}">${this.renderHoldingDetails(holding)}</td></tr>` : ''}
        `;
    }

    renderHoldingDetails(holding) {
        const { currency } = this.current;
        const right = ' class="text-right"';
        const table = (heads, rows) => `
            <table class="data-table invest-table invest-subtable">
                <thead><tr>${heads.map((head, i) => `<th${i > 0 ? right : ''}>${esc(head)}</th>`).join('')}</tr></thead>
                <tbody>${rows.map(({ cells, cls = '' }) => `<tr class="${cls}">${cells.map((cell, i) => `<td${i > 0 ? right : ''} data-label="${esc(heads[i])}">${cell}</td>`).join('')}</tr>`).join('')}</tbody>
            </table>`;

        const lots = holding.lots.length === 0 ? '' : `
            <h5>${t('budget', 'Open lots')}</h5>
            ${table(
        [t('budget', 'Bought'), t('budget', 'Quantity left'), t('budget', 'Price paid ({currency})', { currency }, undefined, AS_TEXT), t('budget', 'Cost with fees'), t('budget', 'Average price ({currency})', { currency }, undefined, AS_TEXT)],
        holding.lots.map(lot => ({ cells: [
            this.date(lot.date),
            esc(this.units(lot.quantity)),
            esc(this.price(lot.price, currency)),
            esc(this.money(lot.cost, currency)),
            esc(this.price(lot.averagePrice, currency)),
        ] })))}`;

        const sales = holding.sales.length === 0 ? '' : `
            <h5>${t('budget', 'Sales')}</h5>
            <p class="invest-note">${t('budget', 'Each sale uses up the shares bought first.')}</p>
            ${table(
        [t('budget', 'Sold'), t('budget', 'Quantity'), t('budget', 'Proceeds after fees'), t('budget', 'Cost'), t('budget', 'Realised gain')],
        holding.sales.flatMap(sale => [
            { cls: 'invest-sale', cells: [
                this.date(sale.date), esc(this.units(sale.quantity)), esc(this.money(sale.proceeds, currency)),
                esc(this.money(sale.cost, currency)), this.gain(sale.gain, currency, sale.cost),
            ] },
            ...sale.lots.map(lot => ({ cls: 'invest-sale-lot', cells: [
                lot.buyDate
                    ? esc(t('budget', 'From {date}', { date: formatters.formatDate(lot.buyDate, this.settings) }, undefined, AS_TEXT))
                    : t('budget', 'Not covered by any purchase'),
                esc(this.units(lot.quantity)), esc(this.money(lot.proceeds, currency)),
                esc(this.money(lot.cost, currency)), this.gain(lot.gain, currency, lot.cost),
            ] })),
        ]))}`;

        const prices = holding.prices.length === 0 ? '' : `
            <h5>${t('budget', 'Prices')}</h5>
            <ul class="invest-prices">${holding.prices.map(price => `
                <li><span>${this.date(price.date)}</span><strong>${esc(this.price(price.price, currency))}</strong>
                    <button class="icon-button" data-action="delete-price" data-price="${Number(price.id)}" title="${t('budget', 'Delete price')}" aria-label="${t('budget', 'Delete price')}"><span class="icon-delete" aria-hidden="true"></span></button></li>`).join('')}
            </ul>`;

        const earned = `<p class="invest-note">${t('budget', 'Realised gain')}: ${this.gain(holding.realisedGain, currency)} · ${t('budget', 'Dividends')}: ${esc(this.money(holding.dividends, currency))} · ${t('budget', 'Total return')}: ${this.gain(holding.totalReturn, currency)}</p>`;
        return earned + lots + sales + prices;
    }

    renderTransactions() {
        const { transactions, currency, holdings } = this.current;
        const container = byId('investment-transactions');
        if (transactions.length === 0) {
            container.innerHTML = `<p class="invest-empty">${t('budget', 'No transactions yet.')}</p>`;
            return;
        }
        const names = new Map(holdings.map(holding => [holding.id, holding.name]));
        const heads = [t('budget', 'Date'), t('budget', 'Type'), t('budget', 'Security'), t('budget', 'Details'), t('budget', 'Amount')];
        const rows = transactions.map(entry => {
            const details = this.describeEntry(entry, currency);
            const cash = entry.transactionId
                ? `<span class="pension-indicator" title="${entry.cashCreated
                    ? t('budget', 'Has its own transaction in the cash account')
                    : t('budget', 'Linked to a transaction in the cash account')}">${t('budget', 'Cash')}</span>`
                : '';
            return `
                <tr data-entry="${Number(entry.id)}">
                    <td data-label="${esc(heads[0])}">${this.date(entry.date)}</td>
                    <td data-label="${esc(heads[1])}">${esc(typeLabel(entry.type))} ${cash}</td>
                    <td data-label="${esc(heads[2])}">${entry.securityId ? esc(names.get(entry.securityId)) : t('budget', 'Whole portfolio')}</td>
                    <td data-label="${esc(heads[3])}">${esc(details)}${entry.notes ? `<small>${esc(entry.notes)}</small>` : ''}</td>
                    <td class="text-right" data-label="${esc(heads[4])}">${entry.type === 'split' ? '--' : esc(this.money(entry.cashEffect, currency))}</td>
                    <td class="invest-actions">
                        <button class="icon-button" data-action="edit" title="${t('budget', 'Edit')}" aria-label="${t('budget', 'Edit')}"><span class="icon-rename" aria-hidden="true"></span></button>
                        <button class="icon-button" data-action="delete" title="${t('budget', 'Delete')}" aria-label="${t('budget', 'Delete')}"><span class="icon-delete" aria-hidden="true"></span></button>
                    </td>
                </tr>`;
        });
        container.innerHTML = `
            <table class="data-table invest-table">
                <thead><tr>${heads.map((head, i) => `<th${i === 4 ? ' class="text-right"' : ''}>${esc(head)}</th>`).join('')}<th></th></tr></thead>
                <tbody>${rows.join('')}</tbody>
            </table>`;
    }

    /** "10 at 100.00, fees £5.00", as plain text */
    describeEntry(entry, currency) {
        if (entry.type === 'split') {
            // TRANSLATORS: a stock split, e.g. "4 new for 1 old"
            return t('budget', '{new} new for {old} old', { new: this.units(entry.ratioNew), old: this.units(entry.ratioOld) }, undefined, AS_TEXT);
        }
        const parts = [];
        if (entry.quantity) {
            // TRANSLATORS: a number of shares and the price of each, e.g. "10 at 25.50"
            parts.push(t('budget', '{quantity} at {price}', { quantity: this.units(entry.quantity), price: this.price(entry.price, currency) }, undefined, AS_TEXT));
        }
        if (entry.type === 'dividend') {
            parts.push(t('budget', 'before tax {amount}', { amount: this.money(entry.amount, currency) }, undefined, AS_TEXT));
        }
        if (Number(entry.fees) > 0) {
            parts.push(t('budget', 'fees {amount}', { amount: this.money(entry.fees, currency) }, undefined, AS_TEXT));
        }
        if (Number(entry.tax) > 0) {
            parts.push(t('budget', 'tax {amount}', { amount: this.money(entry.tax, currency) }, undefined, AS_TEXT));
        }
        return parts.join(', ');
    }

    renderChart() {
        const { history, currency } = this.current;
        const section = byId('investment-chart-section');
        this.charts.investmentValue?.destroy();
        this.charts.investmentValue = null;
        // One day is a dot, not a line
        section.style.display = history.length > 1 ? '' : 'none';
        if (history.length < 2) {
            return;
        }
        // Real distances between the dates: prices are typed in now and then
        const time = date => formatters.parseLocalDate(date).getTime();
        const label = ms => formatters.formatDate(formatters.formatDateForAPI(new Date(ms)), this.settings);
        const points = key => history.map(point => ({ x: time(point.date), y: Number(point[key]) }));
        // Straight lines: a curve shows values between two prices that never were
        const line = { tension: 0, cubicInterpolationMode: 'default', pointRadius: history.length > 40 ? 0 : 3, pointHitRadius: 8 };
        this.charts.investmentValue = new Chart(byId('investment-value-chart').getContext('2d'), {
            type: 'line',
            data: {
                datasets: [
                    { ...line, label: t('budget', 'Value'), data: points('value'), borderColor: '#0082c9', backgroundColor: 'rgba(0, 130, 201, 0.1)', fill: true },
                    { ...line, label: t('budget', 'Paid for holdings'), data: points('cost'), borderColor: '#8a8a8a', backgroundColor: 'transparent', borderDash: [5, 4], stepped: true, pointRadius: 0 },
                ],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    legend: { position: 'bottom' },
                    tooltip: {
                        callbacks: {
                            title: items => (items.length > 0 ? label(items[0].parsed.x) : ''),
                            label: item => `${item.dataset.label}: ${this.money(item.parsed.y, currency)}`,
                        },
                    },
                },
                scales: {
                    x: { type: 'linear', min: time(history[0].date), max: time(history[history.length - 1].date), ticks: { maxTicksLimit: 6, maxRotation: 0, callback: value => label(value) } },
                    y: { ticks: { callback: value => formatters.formatCurrencyCompact(value, currency, this.settings) } },
                },
            },
        });
    }

    // =====================
    // Buttons
    // =====================

    setupListeners() {
        byId('add-investment-btn').onclick = () => this.showPortfolioModal();
        byId('empty-investments-add-btn').onclick = () => this.showPortfolioModal();
        byId('back-to-investments-btn').onclick = () => this.closeDetails();
        byId('investment-edit-btn').onclick = () => this.current && this.showPortfolioModal(this.current);
        byId('investment-add-transaction-btn').onclick = () => this.current && this.showTransactionModal();

        byId('investments-list').onclick = (e) => {
            const card = e.target.closest('.investment-card');
            if (!card) return;
            const portfolio = this.portfolios.find(p => p.id === Number(card.dataset.id));
            if (!portfolio) return;
            if (e.target.closest('.investment-edit-btn')) {
                this.showPortfolioModal(portfolio);
            } else if (e.target.closest('.investment-delete-btn')) {
                this.deletePortfolio(portfolio);
            } else {
                this.openPortfolio(portfolio.id);
            }
        };

        byId('investment-holdings').onclick = (e) => {
            const button = e.target.closest('[data-action]');
            const row = e.target.closest('tr[data-security]');
            const holding = row && this.current?.holdings.find(h => h.id === Number(row.dataset.security));
            if (!button || !holding) return;
            switch (button.dataset.action) {
            case 'unfold':
                if (!this.unfolded.delete(holding.id)) {
                    this.unfolded.add(holding.id);
                }
                this.renderHoldings();
                byId('investment-holdings').querySelector(`tr[data-security="${holding.id}"] [data-action="unfold"]`)?.focus();
                break;
            case 'price':
                this.showPriceModal(holding);
                break;
            case 'edit-security':
                this.showSecurityModal(holding);
                break;
            case 'delete-price':
                this.deletePrice(Number(button.dataset.price));
                break;
            }
        };

        byId('investment-transactions').onclick = (e) => {
            const button = e.target.closest('[data-action]');
            const row = e.target.closest('tr[data-entry]');
            const entry = row && this.current?.transactions.find(tx => tx.id === Number(row.dataset.entry));
            if (!button || !entry) return;
            if (button.dataset.action === 'edit') {
                this.showTransactionModal(entry);
            } else {
                this.deleteTransaction(entry);
            }
        };

        const submits = {
            'investment-portfolio': () => this.savePortfolio(),
            'investment-security': () => this.saveSecurity(),
            'investment-price': () => this.savePrice(),
            'investment-tx': () => this.saveTransaction(),
        };
        Object.entries(submits).forEach(([prefix, save]) => {
            const form = byId(`${prefix}-form`);
            form.onsubmit = (e) => {
                e.preventDefault();
                once(`${prefix}-save`, form.querySelector('[type="submit"]'), save);
            };
            byId(`${prefix}-modal`).querySelectorAll('.cancel-btn').forEach(button => {
                button.onclick = () => this.closeModal(`${prefix}-modal`);
            });
        });

        byId('investment-portfolio-currency').onchange = () => this.fillCashAccounts(byId('investment-portfolio-account').value);
        byId('investment-security-delete-btn').onclick = () => this.deleteSecurity();
        const txForm = byId('investment-tx-form');
        txForm.oninput = () => this.updatePreview();
        txForm.onchange = (e) => {
            this.updateTransactionFields();
            if (['investment-tx-cash', 'investment-tx-type', 'investment-tx-date'].includes(e.target.id) || 'amount' in e.target.dataset) {
                this.offerCashRows();
            }
        };
    }

    openModal(id) {
        const modal = byId(id);
        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
    }

    closeModal(id) {
        const modal = byId(id);
        modal.style.display = 'none';
        modal.setAttribute('aria-hidden', 'true');
    }

    // =====================
    // Portfolios
    // =====================

    showPortfolioModal(portfolio = null) {
        this.editing = portfolio;
        byId('investment-portfolio-form').reset();
        byId('investment-portfolio-title').textContent = portfolio ? t('budget', 'Edit Portfolio') : t('budget', 'Add Portfolio');
        byId('investment-portfolio-name').value = portfolio?.name || '';
        byId('investment-portfolio-notes').value = portfolio?.notes || '';
        byId('investment-portfolio-networth').checked = portfolio ? portfolio.inNetWorth : true;
        byId('investment-portfolio-currency').value = portfolio?.currency || formatters.getPrimaryCurrency(this.app.accounts, this.settings);
        this.fillCashAccounts(portfolio?.accountId ?? null);
        this.openModal('investment-portfolio-modal');
    }

    /** The accounts in the portfolio's currency; it can't use another */
    fillCashAccounts(selected) {
        const currency = byId('investment-portfolio-currency').value;
        const accounts = pickableAccounts(this.app.accounts, this.editing?.accountId)
            .filter(account => (account.currency || '').toUpperCase() === currency.toUpperCase());
        const select = byId('investment-portfolio-account');
        select.innerHTML = `<option value="">${t('budget', 'None')}</option>`
            + accounts.map(account => `<option value="${Number(account.id)}">${esc(accountOptionLabel(account))}</option>`).join('');
        selectAccountValue(select, accounts, selected);
    }

    async savePortfolio() {
        const id = this.editing?.id;
        const account = byId('investment-portfolio-account').value;
        try {
            const saved = await apiFetch(id ? `${API}/${id}` : API, {
                method: id ? 'PUT' : 'POST',
                body: {
                    name: byId('investment-portfolio-name').value,
                    currency: byId('investment-portfolio-currency').value,
                    accountId: account ? Number(account) : null,
                    inNetWorth: byId('investment-portfolio-networth').checked,
                    notes: byId('investment-portfolio-notes').value,
                },
                errorMessage: t('budget', 'Failed to save the portfolio'),
            });
            this.closeModal('investment-portfolio-modal');
            await this.refresh();
            showSuccess(id ? t('budget', 'Portfolio updated') : t('budget', 'Portfolio added'));
            if (!id) {
                await this.openPortfolio(saved.id);
            }
        } catch (error) {
            showError(error.message);
        }
    }

    async deletePortfolio(portfolio) {
        const message = t('budget', 'Delete {name} with all its securities, prices and transactions? This cannot be undone.', { name: portfolio.name }, undefined, AS_TEXT)
            + '\n\n' + t('budget', 'Transactions already in your cash account stay there.');
        if (!await confirmDialog(message, { destructive: true })) return;
        try {
            await apiFetch(`${API}/${portfolio.id}`, { method: 'DELETE', errorMessage: t('budget', 'Failed to delete the portfolio') });
            await this.refresh();
            showSuccess(t('budget', 'Portfolio deleted'));
        } catch (error) {
            showError(error.message);
        }
    }

    // =====================
    // Securities and prices
    // =====================

    showSecurityModal(holding) {
        this.editingSecurity = holding;
        byId('investment-security-form').reset();
        ['name', 'isin', 'ticker', 'exchange'].forEach(key => {
            byId(`investment-security-${key}`).value = holding[key] || '';
        });
        this.openModal('investment-security-modal');
    }

    readSecurity(prefix) {
        return Object.fromEntries(['name', 'isin', 'ticker', 'exchange'].map(key => [key, byId(`${prefix}-${key}`).value.trim()]));
    }

    async saveSecurity() {
        try {
            await apiFetch(`${API}/securities/${this.editingSecurity.id}`, {
                method: 'PUT',
                body: this.readSecurity('investment-security'),
                errorMessage: t('budget', 'Failed to save the security'),
            });
            this.closeModal('investment-security-modal');
            await this.refresh();
            showSuccess(t('budget', 'Security updated'));
        } catch (error) {
            showError(error.message);
        }
    }

    async deleteSecurity() {
        const holding = this.editingSecurity;
        if (!await confirmDialog(t('budget', 'Delete {name} and its prices?', { name: holding.name }, undefined, AS_TEXT), { destructive: true })) return;
        try {
            await apiFetch(`${API}/securities/${holding.id}`, { method: 'DELETE', errorMessage: t('budget', 'Failed to delete the security') });
            this.closeModal('investment-security-modal');
            await this.refresh();
            showSuccess(t('budget', 'Security deleted'));
        } catch (error) {
            showError(error.message);
        }
    }

    showPriceModal(holding) {
        this.pricing = holding;
        byId('investment-price-form').reset();
        byId('investment-price-security').textContent = holding.name;
        byId('investment-price-label').textContent = t('budget', 'Price of one ({currency})', { currency: this.current.currency }, undefined, AS_TEXT);
        setDateValue('investment-price-date', formatters.getTodayDateString());
        this.openModal('investment-price-modal');
        byId('investment-price-value').focus();
    }

    async savePrice() {
        try {
            await apiFetch(`${API}/securities/${this.pricing.id}/prices`, {
                method: 'POST',
                body: { date: byId('investment-price-date').value, price: byId('investment-price-value').value },
                errorMessage: t('budget', 'Failed to save the price'),
            });
            this.closeModal('investment-price-modal');
            await this.refresh();
            showSuccess(t('budget', 'Price saved'));
        } catch (error) {
            showError(error.message);
        }
    }

    async deletePrice(id) {
        if (!await confirmDialog(t('budget', 'Delete this price?'), { destructive: true })) return;
        try {
            await apiFetch(`${API}/prices/${id}`, { method: 'DELETE', errorMessage: t('budget', 'Failed to delete the price') });
            await this.refresh();
        } catch (error) {
            showError(error.message);
        }
    }

    // =====================
    // Transactions
    // =====================

    showTransactionModal(entry = null) {
        this.editingEntry = entry;
        byId('investment-tx-form').reset();
        byId('investment-tx-title').textContent = entry ? t('budget', 'Edit Transaction') : t('budget', 'Add Transaction');
        const type = byId('investment-tx-type');
        type.value = entry?.type || 'buy';
        // What a saved transaction is can't change; delete it and add another
        type.disabled = !!entry;
        setDateValue('investment-tx-date', entry?.date || formatters.getTodayDateString());
        this.fillSecurities(entry ? entry.securityId : (this.current.holdings.length === 1 ? this.current.holdings[0].id : null));
        ['quantity', 'price', 'fees', 'tax', 'amount'].forEach(key => {
            byId(`investment-tx-${key}`).value = forInput(entry?.[key]);
        });
        byId('investment-tx-ratio-new').value = forInput(entry?.ratioNew);
        byId('investment-tx-ratio-old').value = forInput(entry?.ratioOld);
        byId('investment-tx-notes').value = entry?.notes || '';
        byId('investment-tx-currency-hint').textContent = t('budget', 'All prices and amounts are in {currency}, the portfolio\'s currency.', { currency: this.current.currency }, undefined, AS_TEXT);

        const choices = cashChoices(entry);
        const cash = byId('investment-tx-cash');
        cash.innerHTML = choices.map(({ mode, label }) => `<option value="${mode}">${esc(label)}</option>`).join('');
        cash.value = entry ? choices[0].mode : this.lastCashMode;
        byId('investment-tx-cash-row').innerHTML = '';

        this.updateTransactionFields();
        this.openModal('investment-tx-modal');
    }

    fillSecurities(selected) {
        const type = byId('investment-tx-type').value;
        const { holdings } = this.current;
        const select = byId('investment-tx-security');
        const first = fieldsFor(type).securityOptional
            ? t('budget', 'Whole portfolio')
            : t('budget', 'Choose a security');
        select.innerHTML = `<option value="">${esc(first)}</option>`
            + holdings.map(holding => `<option value="${Number(holding.id)}">${esc(holding.name)}</option>`).join('')
            + `<option value="${NEW_SECURITY}">${esc(t('budget', 'Add a new security…'))}</option>`;
        select.value = selected ? String(selected) : (holdings.length === 0 && type === 'buy' ? NEW_SECURITY : '');
    }

    /** Show the boxes the chosen type uses, and only those. */
    updateTransactionFields() {
        const type = byId('investment-tx-type').value;
        const fields = fieldsFor(type);
        const security = byId('investment-tx-security');
        const empty = security.options[0];
        empty.textContent = fields.securityOptional ? t('budget', 'Whole portfolio') : t('budget', 'Choose a security');
        security.required = !fields.securityOptional;

        const show = (id, visible) => {
            const group = byId(id);
            group.style.display = visible ? '' : 'none';
            // A hidden required box would block the save with no word why
            group.querySelectorAll('[data-required]').forEach(input => { input.required = visible; });
        };
        show('investment-tx-new-security', security.value === NEW_SECURITY);
        ['quantity', 'price', 'fees', 'tax', 'amount', 'ratio'].forEach(key => show(`investment-tx-${key}-group`, fields[key]));
        byId('investment-tx-amount-label').textContent = type === 'dividend' ? t('budget', 'Dividend before tax') : t('budget', 'Fee');

        const hasAccount = !!this.current.accountId;
        const hasCash = !!this.editingEntry?.transactionId;
        show('investment-tx-cash-block', fields.cash);
        byId('investment-tx-cash').disabled = !hasAccount && !hasCash;
        const linking = fields.cash && byId('investment-tx-cash').value === 'link';
        show('investment-tx-cash-row-group', linking);

        const hint = byId('investment-tx-cash-hint');
        const account = (this.app.accounts || []).find(a => a.id === this.current.accountId);
        if (!hasAccount && !hasCash) {
            byId('investment-tx-cash').value = 'none';
            hint.textContent = t('budget', 'Choose a cash account for this portfolio to add or link transactions there.');
        } else if (type === 'buy' || type === 'sell') {
            hint.textContent = t('budget', 'In {account}. Buying and selling only moves money, so it does not count as spending or income.', { account: account?.name ?? t('budget', 'the cash account') }, undefined, AS_TEXT);
        } else {
            hint.textContent = type === 'dividend'
                ? t('budget', 'In {account}. A dividend counts as income there.', { account: account?.name ?? t('budget', 'the cash account') }, undefined, AS_TEXT)
                : t('budget', 'In {account}. A fee counts as spending there.', { account: account?.name ?? t('budget', 'the cash account') }, undefined, AS_TEXT);
        }
        const reconciled = byId('investment-tx-reconciled');
        reconciled.style.display = this.editingEntry?.cashReconciled ? '' : 'none';
        this.updatePreview();
    }

    readTransaction() {
        const value = id => byId(`investment-tx-${id}`).value;
        const fields = fieldsFor(value('type'));
        const data = { type: value('type'), date: value('date'), notes: value('notes'), securityId: value('security') || null };
        ['quantity', 'price', 'fees', 'tax', 'amount'].filter(key => fields[key]).forEach(key => { data[key] = value(key); });
        if (fields.ratio) {
            data.ratioNew = value('ratio-new');
            data.ratioOld = value('ratio-old');
        }
        data.cash = fields.cash ? value('cash') : 'none';
        if (data.cash === 'link') {
            data.cashTransactionId = value('cash-row') || null;
        }
        return data;
    }

    updatePreview() {
        const total = cashPreview(this.readTransaction());
        const preview = byId('investment-tx-total');
        preview.style.display = total === null ? 'none' : '';
        if (total !== null) {
            preview.textContent = total < 0
                ? t('budget', 'You pay {amount}', { amount: this.money(-total, this.current.currency) }, undefined, AS_TEXT)
                : t('budget', 'You receive {amount}', { amount: this.money(total, this.current.currency) }, undefined, AS_TEXT);
        }
    }

    /** The rows in the cash account that could be this one's other side. */
    async offerCashRows() {
        const data = this.readTransaction();
        const select = byId('investment-tx-cash-row');
        if (data.cash !== 'link') return;
        const request = ++this.offerRequest;
        const say = text => { select.innerHTML = `<option value="">${esc(text)}</option>`; };
        if (cashPreview(data) === null) {
            say(t('budget', 'Fill in the transaction first'));
            return;
        }
        const chosen = select.value;
        say(t('budget', 'Loading...'));
        try {
            const rows = await apiFetch(`${API}/${this.current.id}/cash-candidates`, {
                method: 'POST', body: data, errorMessage: t('budget', 'Failed to load the account\'s transactions'),
            });
            if (request !== this.offerRequest) return;
            if (rows.length === 0) {
                say(t('budget', 'No transaction of about this amount within two weeks of the date'));
                return;
            }
            select.innerHTML = `<option value="">${esc(t('budget', 'Choose a transaction'))}</option>` + rows.map(row => {
                const text = [formatters.formatDate(row.date, this.settings), this.money(row.amount, this.current.currency), row.vendor || row.description].filter(Boolean).join(' · ');
                return `<option value="${Number(row.id)}">${esc(text)}</option>`;
            }).join('');
            select.value = rows.some(row => String(row.id) === chosen) ? chosen : (rows.length === 1 ? String(rows[0].id) : '');
        } catch (error) {
            if (request === this.offerRequest) {
                say(error.message);
            }
        }
    }

    async saveTransaction() {
        const data = this.readTransaction();
        const id = this.editingEntry?.id;
        const hadCash = !!this.editingEntry?.transactionId;
        const portfolioId = this.current.id;
        try {
            if (data.securityId === NEW_SECURITY) {
                const security = await apiFetch(`${API}/${portfolioId}/securities`, {
                    method: 'POST',
                    body: this.readSecurity('investment-tx-new'),
                    errorMessage: t('budget', 'Failed to save the security'),
                });
                data.securityId = security.id;
                // Listed and chosen from here on, so a refused transaction
                // doesn't add the security again on the next try
                this.current.holdings.push({ ...security, quantity: '0', lots: [], sales: [], prices: [] });
                this.fillSecurities(security.id);
                this.updateTransactionFields();
            }
            await apiFetch(id ? `${API}/${portfolioId}/transactions/${id}` : `${API}/${portfolioId}/transactions`, {
                method: id ? 'PUT' : 'POST',
                body: data,
                errorMessage: t('budget', 'Failed to save the transaction'),
            });
            if (!id && data.type !== 'split') {
                this.lastCashMode = data.cash;
            }
            this.closeModal('investment-tx-modal');
            await this.refresh({ accounts: hadCash || data.cash !== 'none' });
            showSuccess(id ? t('budget', 'Transaction updated') : t('budget', 'Transaction added'));
        } catch (error) {
            showError(error.message);
        }
    }

    async deleteTransaction(entry) {
        let message = t('budget', 'Delete this transaction?');
        if (entry.transactionId) {
            message += '\n\n' + (entry.cashCreated
                ? t('budget', 'Its transaction in the cash account is deleted too.')
                : t('budget', 'The linked transaction in the cash account stays, and counts as an ordinary one again.'));
        }
        if (entry.cashCreated && entry.cashReconciled) {
            message += '\n\n' + t('budget', 'This transaction was reconciled against a bank statement. Deleting it will make past reconciliations no longer match.');
        }
        if (!await confirmDialog(message, { destructive: true })) return;
        try {
            await apiFetch(`${API}/transactions/${entry.id}`, { method: 'DELETE', errorMessage: t('budget', 'Failed to delete the transaction') });
            await this.refresh({ accounts: !!entry.transactionId });
            showSuccess(t('budget', 'Transaction deleted'));
        } catch (error) {
            showError(error.message);
        }
    }
}
