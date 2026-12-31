/**
 * Shared Expenses Module - Split expenses and settlements tracking
 */
import { translate as t, translatePlural as n } from '@nextcloud/l10n';
import * as formatters from '../../utils/formatters.js';
import * as dom from '../../utils/dom.js';
import { showSuccess, showError, showWarning } from '../../utils/notifications.js';
import { once } from '../../utils/submitGuard.js';
import { confirmDialog } from '../../utils/dialogs.js';
import { setDateValue } from '../../utils/datepicker.js';
import { computeSplit, toUnits } from './splitMath.js';
import { apiFetch, ApiError } from '../../utils/api.js';
import { attachUserPicker } from '../../utils/userPicker.js';

/** For a t() written with textContent, or into a dialog, which escape for themselves */
const AS_TEXT = { escape: false, sanitize: false };

export default class SharedExpensesModule {
    constructor(app) {
        this.app = app;
        this._sharedEventsSetup = false;
    }

    // Getters for app state
    get settings() { return this.app.settings; }
    get contacts() { return this.app.contacts; }
    set contacts(value) { this.app.contacts = value; }
    get splitContacts() { return this.app.splitContacts; }
    set splitContacts(value) { this.app.splitContacts = value; }
    get currentContactDetails() { return this.app.currentContactDetails; }
    set currentContactDetails(value) { this.app.currentContactDetails = value; }

    async loadSharedExpensesView() {
        await this.loadBalanceSummary();
        await this.loadContacts();
        await this.loadSharedWithMe();

        // Setup event listeners (only once)
        if (!this._sharedEventsSetup) {
            this.setupSharedExpenseEventListeners();
            this._sharedEventsSetup = true;
        }
    }

    /**
     * Load and render expenses other users have split with the current user.
     * Read-only — the owner of each split manages settlement (#248).
     */
    async loadSharedWithMe() {
        const section = document.getElementById('shared-with-me-section');
        const list = document.getElementById('shared-with-me-list');
        if (!section || !list) return;

        try {
            const shares = await apiFetch('/apps/budget/api/shared/shared-with-me');

            if (!Array.isArray(shares) || shares.length === 0) {
                section.style.display = 'none';
                list.innerHTML = '';
                return;
            }

            section.style.display = 'block';
            list.innerHTML = shares.map(s => {
                const desc = dom.escapeHtml(s.transactionDescription || t('budget', 'Shared expense'));
                const owner = dom.escapeHtml(s.ownerName || s.ownerUserId || '');
                const date = s.transactionDate ? dom.escapeHtml(formatters.formatDate(s.transactionDate, this.settings)) : '';
                // Negative is money the person who split it owes you
                const amount = s.amount < 0 && !s.isSettled
                    ? t('budget', 'Owes you {amount}', { amount: this.formatCurrency(Math.abs(s.amount), s.currency) })
                    : this._moneyHtml(s.amount, s.currency);
                const paid = s.paidByMe ? ' · ' + t('budget', 'you paid') : '';
                const statusBadge = s.isSettled
                    ? `<span class="status-badge badge-settled">${t('budget', 'Settled')}</span>`
                    : `<span class="status-badge badge-outstanding">${t('budget', 'Outstanding')}</span>`;
                return `
                    <div class="shared-with-me-item">
                        <div class="shared-with-me-main">
                            <span class="shared-with-me-desc">${desc}</span>
                            <span class="shared-with-me-meta">${t('budget', 'from {owner}', { owner }, undefined, { escape: false })}${date ? ' · ' + date : ''}${paid}</span>
                        </div>
                        <div class="shared-with-me-right">
                            <span class="shared-with-me-amount">${amount}</span>
                            ${statusBadge}
                        </div>
                    </div>
                `;
            }).join('');
        } catch (error) {
            console.error('Failed to load shared-with-me expenses:', error);
            section.style.display = 'none';
        }
    }

    async loadBalanceSummary() {
        try {
            const data = await apiFetch('/apps/budget/api/shared/balances');

            const owedEl = document.getElementById('split-total-owed');
            if (owedEl) {
                const totals = data.totalsByCurrency || {};
                const owedParts = Object.entries(totals)
                    .filter(([, v]) => v.owed > 0)
                    .map(([cur, v]) => this.formatCurrency(v.owed, cur));
                owedEl.textContent = owedParts.length > 0 ? owedParts.join(', ') : this.formatCurrency(0);
            }

            const owingEl = document.getElementById('split-total-owing');
            if (owingEl) {
                const totals = data.totalsByCurrency || {};
                const owingParts = Object.entries(totals)
                    .filter(([, v]) => v.owing > 0)
                    .map(([cur, v]) => this.formatCurrency(v.owing, cur));
                owingEl.textContent = owingParts.length > 0 ? owingParts.join(', ') : this.formatCurrency(0);
            }

            const netEl = document.getElementById('split-net-balance');
            if (netEl) {
                const totals = data.totalsByCurrency || {};
                const netParts = Object.entries(totals)
                    .map(([cur, v]) => ({ cur, net: v.owed - v.owing }))
                    .filter(({ cur, net }) => !this._isZero(net, cur));

                if (netParts.length === 0) {
                    netEl.textContent = this.formatCurrency(0);
                    netEl.className = 'split-balance-value';
                } else {
                    const allPositive = netParts.every(p => p.net > 0);
                    const allNegative = netParts.every(p => p.net < 0);
                    netEl.innerHTML = netParts
                        .map(p => (p.net > 0 ? '+' : '-') + this._moneyHtml(Math.abs(p.net), p.cur))
                        .join('<br>');
                    netEl.className = 'split-balance-value ' + (allPositive ? 'positive' : allNegative ? 'negative' : '');
                }
            }

            this.splitContacts = data.contacts;
            this.renderContactsList(data.contacts);
        } catch (error) {
            console.error('Failed to load balances:', error);
        }
    }

    /** Less than half of the currency's smallest unit; a fixed 0.005 hid real crypto amounts */
    _isZero(amount, currency) {
        return Math.abs(amount) < 0.5 / 10 ** this._splitDecimals(currency);
    }

    async loadContacts() {
        try {
            this.contacts = await apiFetch('/apps/budget/api/shared/contacts');
        } catch (error) {
            console.error('Failed to load contacts:', error);
            this.contacts = [];
        }
    }

    renderContactsList(contacts) {
        const container = document.getElementById('contacts-list');
        if (!container) return;

        if (!contacts || contacts.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">
                        <svg width="48" height="48" viewBox="0 0 24 24" fill="currentColor" opacity="0.3">
                            <path d="M16,13C15.71,13 15.38,13 15.03,13.05C16.19,13.89 17,15 17,16.5V19H23V16.5C23,14.17 18.33,13 16,13M8,13C5.67,13 1,14.17 1,16.5V19H15V16.5C15,14.17 10.33,13 8,13M8,11A3,3 0 0,0 11,8A3,3 0 0,0 8,5A3,3 0 0,0 5,8A3,3 0 0,0 8,11M16,11A3,3 0 0,0 19,8A3,3 0 0,0 16,5A3,3 0 0,0 13,8A3,3 0 0,0 16,11Z"/>
                        </svg>
                    </div>
                    <p>${t('budget', 'Add contacts to start splitting expenses')}</p>
                </div>
            `;
            return;
        }

        container.innerHTML = contacts.map(item => {
            const balanceLines = item.balances || [];
            const hasBalance = balanceLines.length > 0;
            const balanceClass = !hasBalance ? 'settled' : item.direction;
            const balanceText = !hasBalance ? t('budget', 'Settled') :
                this._balanceLinesHtml(balanceLines.map(b => [b.currency, b.amount]));

            return `
                <div class="contact-card" data-contact-id="${item.contact.id}" tabindex="0">
                    <div class="contact-card-main">
                        <div class="contact-avatar">
                            ${dom.escapeHtml(item.contact.name.charAt(0).toUpperCase())}
                        </div>
                        <div class="contact-info">
                            <span class="contact-name">${dom.escapeHtml(item.contact.name)}</span>
                            ${item.contact.email ? `<span class="contact-email">${dom.escapeHtml(item.contact.email)}</span>` : ''}
                        </div>
                        <div class="contact-balance ${balanceClass}">
                            ${balanceText}
                        </div>
                    </div>
                    <div class="contact-actions-hover">
                        <button class="action-btn edit-contact-btn" data-id="${item.contact.id}" title="${t('budget', 'Edit')}" aria-label="${t('budget', 'Edit')}">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M20.71,7.04C21.1,6.65 21.1,6 20.71,5.63L18.37,3.29C18,2.9 17.35,2.9 16.96,3.29L15.12,5.12L18.87,8.87M3,17.25V21H6.75L17.81,9.93L14.06,6.18L3,17.25Z"/></svg>
                        </button>
                        <button class="action-btn delete-contact-btn" data-id="${item.contact.id}" title="${t('budget', 'Delete')}" aria-label="${t('budget', 'Delete')}">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M19,4H15.5L14.5,3H9.5L8.5,4H5V6H19M6,19A2,2 0 0,0 8,21H16A2,2 0 0,0 18,19V7H6V19Z"/></svg>
                        </button>
                    </div>
                </div>
            `;
        }).join('');

        container.querySelectorAll('.edit-contact-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.editContact(parseInt(btn.dataset.id));
            });
        });

        container.querySelectorAll('.delete-contact-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.deleteContact(parseInt(btn.dataset.id));
            });
        });

        container.querySelectorAll('.contact-card').forEach(card => {
            card.addEventListener('click', () => {
                this.showContactDetails(parseInt(card.dataset.contactId));
            });
        });
    }

    setupSharedExpenseEventListeners() {
        // Add contact button
        const addContactBtn = document.getElementById('add-contact-btn');
        if (addContactBtn) {
            addContactBtn.addEventListener('click', () => this.showContactModal());
        }

        document.getElementById('add-paid-expense-btn')?.addEventListener('click', () => this.showPaidExpenseModal());

        // Contact form submission
        const contactForm = document.getElementById('contact-form');
        if (contactForm) {
            contactForm.addEventListener('submit', (e) => {
                e.preventDefault();
                this.saveContact();
            });
        }

        // Share expense form (may already be attached via showShareExpenseModal)
        this._ensureShareFormListeners();

        // Settlement form
        const settlementForm = document.getElementById('settlement-form');
        if (settlementForm) {
            settlementForm.addEventListener('submit', (e) => {
                e.preventDefault();
                this.saveSettlement();
            });
        }

        // Modal close buttons (share-expense-modal handled by _ensureShareFormListeners)
        ['contact-modal', 'settlement-modal', 'contact-details-modal'].forEach(modalId => {
            const modal = document.getElementById(modalId);
            if (modal) {
                modal.querySelectorAll('.cancel-btn, .close-btn').forEach(btn => {
                    btn.addEventListener('click', () => this.closeModal(modal));
                });
            }
        });
    }

    showContactModal(contact = null) {
        const modal = document.getElementById('contact-modal');
        const title = document.getElementById('contact-modal-title');
        const form = document.getElementById('contact-form');

        form.reset();
        document.getElementById('contact-id').value = contact ? contact.id : '';
        document.getElementById('contact-nextcloud-user-id').value = contact ? (contact.nextcloudUserId || '') : '';
        title.textContent = contact ? t('budget', 'Edit Contact') : t('budget', 'Add Contact');

        if (contact) {
            document.getElementById('contact-name').value = contact.name || '';
            document.getElementById('contact-email').value = contact.email || '';
        }

        this.setupUserPicker(contact);
        modal.style.display = 'flex';
    }

    /**
     * The contact form's "Nextcloud user" field: type a name, id or email and
     * pick from the matches. Picking fills the name; clearing the field
     * leaves a manual contact.
     */
    setupUserPicker(contact) {
        const input = document.getElementById('contact-user-search');
        if (!input) return;
        const uidField = document.getElementById('contact-nextcloud-user-id');

        if (!this._userPicker) {
            this._userPicker = attachUserPicker(input, {
                onSelect: (user) => {
                    uidField.value = user ? user.uid : '';
                    if (user?.displayName) {
                        document.getElementById('contact-name').value = user.displayName;
                    }
                },
            });
        }

        const linked = contact?.nextcloudUserId;
        this._userPicker.setSelected(linked ? { uid: linked, displayName: '' } : null);
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveContact() {
        return once('contact-save', document.querySelector('#contact-form [type="submit"]'), () => this._saveContact());
    }

    async _saveContact() {
        const id = document.getElementById('contact-id').value;
        const name = document.getElementById('contact-name').value.trim();
        const email = document.getElementById('contact-email').value.trim();
        const nextcloudUserId = document.getElementById('contact-nextcloud-user-id').value.trim() || null;

        if (!name) {
            showWarning(t('budget', 'Name is required'));
            return;
        }

        try {
            const path = id
                ? `/apps/budget/api/shared/contacts/${id}`
                : '/apps/budget/api/shared/contacts';

            await apiFetch(path, {
                method: id ? 'PUT' : 'POST',
                body: { name, email: email || null, nextcloudUserId },
            });

            this.closeModal(document.getElementById('contact-modal'));
            showSuccess(id ? t('budget', 'Contact updated') : t('budget', 'Contact added'));
            await this.loadBalanceSummary();
            await this.loadContacts();
        } catch (error) {
            console.error('Failed to save contact:', error);
            showError(t('budget', 'Failed to save contact'));
        }
    }

    async editContact(id) {
        const contact = this.contacts?.find(c => c.id === id);
        if (contact) {
            this.showContactModal(contact);
        }
    }

    async deleteContact(id) {
        if (!await confirmDialog(t('budget', 'Are you sure you want to delete this contact? This will also remove all shared expense records with them. If they paid an expense, what other people owe you for it stays.'), { destructive: true })) {
            return;
        }

        try {
            await apiFetch(`/apps/budget/api/shared/contacts/${id}`, {
                method: 'DELETE',
            });

            showSuccess(t('budget', 'Contact deleted'));
            await this.loadBalanceSummary();
            await this.loadContacts();
        } catch (error) {
            console.error('Failed to delete contact:', error);
            showError(t('budget', 'Failed to delete contact'));
        }
    }

    async showContactDetails(contactId) {
        try {
            const data = await apiFetch(`/apps/budget/api/shared/contacts/${contactId}/details`);

            this.currentContactDetails = data;

            // Populate modal
            document.getElementById('contact-details-name').textContent = data.contact.name;
            document.getElementById('contact-details-email').textContent = data.contact.email || '';

            const balanceEl = document.getElementById('contact-details-balance');
            const currencyBalances = data.balances || {};
            const balanceEntries = Object.entries(currencyBalances).filter(([cur, amt]) => !this._isZero(amt, cur));

            if (balanceEntries.length === 0) {
                balanceEl.textContent = t('budget', 'Settled');
                balanceEl.className = 'balance-value settled';
            } else {
                balanceEl.innerHTML = this._balanceLinesHtml(balanceEntries);
                const overallDirection = data.direction || 'settled';
                balanceEl.className = 'balance-value ' + overallDirection;
            }

            // Render shares
            this.renderContactShares(data.shares, data.contact);
            this.renderContactSettlements(data.settlements, data);

            // Settling only reaches your own splits; ones the contact split
            // with you are theirs to settle (#390)
            const hasOwnOpen = (data.shares || []).some(item => !item.incoming && !item.share.isSettled);

            // Setup actions
            const settleAllBtn = document.getElementById('settle-all-btn');
            if (settleAllBtn) {
                settleAllBtn.disabled = !hasOwnOpen;
                settleAllBtn.onclick = () => this.settleAllWithContact(contactId);
            }

            const recordSettlementBtn = document.getElementById('record-settlement-btn');
            if (recordSettlementBtn) {
                recordSettlementBtn.disabled = !hasOwnOpen;
                recordSettlementBtn.onclick = () => this.showSettlementModal(contactId, data.contact.name, data.balance);
            }

            // Tab switching
            const tabs = document.querySelectorAll('#contact-details-modal .tab-button');
            tabs.forEach(tab => {
                tab.addEventListener('click', () => {
                    tabs.forEach(el => el.classList.remove('active'));
                    tab.classList.add('active');

                    document.getElementById('contact-shares-tab').style.display =
                        tab.dataset.tab === 'shares' ? 'block' : 'none';
                    document.getElementById('contact-settlements-tab').style.display =
                        tab.dataset.tab === 'settlements' ? 'block' : 'none';
                });
            });

            document.getElementById('contact-details-modal').style.display = 'flex';
        } catch (error) {
            console.error('Failed to load contact details:', error);
            showError(t('budget', 'Failed to load contact details'));
        }
    }

    renderContactShares(shares, contact = {}) {
        const container = document.getElementById('contact-shares-list');
        if (!shares || shares.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No shared expenses')}</div>`;
            return;
        }

        // Passed raw: t() HTML-escapes placeholder values itself
        const name = contact.name || '';
        const hasIncomingOpen = shares.some(item => item.incoming && !item.share.isSettled);
        const note = hasIncomingOpen
            ? `<div class="shares-note">${t('budget', 'Only {name} can settle the expenses they split with you.', { name })}</div>`
            : '';

        container.innerHTML = note + shares.map(item => {
            const share = item.share;
            const txn = item.transaction;
            const statusClass = share.isSettled ? 'settled' : (share.amount > 0 ? 'owed' : 'owing');
            const origin = [
                item.incoming ? t('budget', 'split by {name}', { name }) : '',
                this._paidByText(item, contact),
                item.notes && share.expenseId ? dom.escapeHtml(item.notes) : '',
            ].filter(Boolean).map(text => ` <span class="share-origin">· ${text}</span>`).join('');
            // An expense without a transaction can only be reached from here
            const actions = share.expenseId && !item.incoming ? `
                    <div class="share-actions">
                        <button class="action-btn edit-paid-expense-btn" data-id="${share.expenseId}" title="${t('budget', 'Edit')}" aria-label="${t('budget', 'Edit')}">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M20.71,7.04C21.1,6.65 21.1,6 20.71,5.63L18.37,3.29C18,2.9 17.35,2.9 16.96,3.29L15.12,5.12L18.87,8.87M3,17.25V21H6.75L17.81,9.93L14.06,6.18L3,17.25Z"/></svg>
                        </button>
                    </div>` : '';

            return `
                <div class="share-item ${statusClass}${actions ? ' has-actions' : ''}">
                    <div class="share-date">${dom.escapeHtml(txn.date)}</div>
                    <div class="share-desc">${dom.escapeHtml(txn.description)}${origin}</div>
                    <div class="share-amount ${share.amount >= 0 ? 'positive' : 'negative'}">
                        ${share.amount >= 0 ? '+' : ''}${this._moneyHtml(share.amount, share.currency)}
                    </div>
                    <div class="share-status">${share.isSettled ? t('budget', 'Settled') : t('budget', 'Open')}</div>
                    ${actions}
                </div>
            `;
        }).join('');

        container.querySelectorAll('.edit-paid-expense-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                this.closeModal(document.getElementById('contact-details-modal'));
                this.showPaidExpenseModal(Number(btn.dataset.id), contact.id);
            });
        });
    }

    /** "paid by …" for a split someone other than you paid for, as HTML */
    _paidByText(item, contact) {
        if (item.paidByMe) {
            return t('budget', 'you paid');
        }
        if (!item.paidByContactId) {
            return '';
        }
        const name = item.paidByContactId === contact.id
            ? contact.name
            : this._contactName(item.paidByContactId);
        return t('budget', 'paid by {name}', { name });
    }

    renderContactSettlements(settlements, details = {}) {
        const container = document.getElementById('contact-settlements-list');
        if (!settlements || settlements.length === 0) {
            container.innerHTML = `<div class="empty-state-small">${t('budget', 'No settlements yet')}</div>`;
            return;
        }

        container.innerHTML = settlements.map(settlement => `
            <div class="settlement-item">
                <div class="settlement-date">${dom.escapeHtml(settlement.date)}</div>
                <div class="settlement-amount ${settlement.amount >= 0 ? 'received' : 'paid'}">
                    ${this._isZero(settlement.amount, settlement.currency)
        ? t('budget', 'Cancelled out, nothing paid')
        : `${settlement.amount >= 0 ? t('budget', 'Received') : t('budget', 'Paid')} ${this._moneyHtml(Math.abs(settlement.amount), settlement.currency)}`}
                </div>
                ${settlement.notes ? `<div class="settlement-notes">${dom.escapeHtml(settlement.notes)}</div>` : ''}
                <button type="button" class="secondary undo-settlement-btn" data-id="${settlement.id}">${t('budget', 'Undo')}</button>
            </div>
        `).join('');

        container.querySelectorAll('.undo-settlement-btn').forEach(btn => {
            btn.addEventListener('click', () => this.undoSettlement(Number(btn.dataset.id), details));
        });
    }

    /**
     * Remove a settlement and open the expenses it settled again. One made
     * before Budget kept track of them only goes itself, so it says so.
     */
    async undoSettlement(settlementId, { contact, shares = [] }) {
        const settled = shares.filter(item => !item.incoming && item.share.settlementId === settlementId).length;
        const message = settled > 0
            ? n('budget',
                'Undo this settlement? %n expense it settled will be open again.',
                'Undo this settlement? %n expenses it settled will be open again.',
                settled)
            : t('budget', 'Remove this settlement? Budget has no record of which expenses it settled, so they stay settled.');
        if (!await confirmDialog(message, {
            confirmLabel: settled > 0 ? t('budget', 'Undo settlement') : t('budget', 'Remove'),
            destructive: true,
        })) {
            return;
        }

        try {
            await apiFetch(`/apps/budget/api/shared/settlements/${settlementId}`, {
                method: 'DELETE',
                errorMessage: t('budget', 'Failed to undo the settlement'),
            });
            showSuccess(settled > 0 ? t('budget', 'Settlement undone') : t('budget', 'Settlement removed'));
            await this.loadBalanceSummary();
            await this.app.loadSharedTransactionIds();
            await this.showContactDetails(contact.id);
        } catch (error) {
            showError(error.message);
        }
    }

    async showSettlementModal(contactId, contactName, _balance) {
        this.closeModal(document.getElementById('contact-details-modal'));

        const modal = document.getElementById('settlement-modal');
        document.getElementById('settlement-contact-id').value = contactId;
        document.getElementById('settlement-contact-name').textContent = contactName;
        // Show per-currency balance in settlement modal
        const balanceData = this.currentContactDetails?.balances || {};
        const balEntries = Object.entries(balanceData).filter(([cur, amt]) => !this._isZero(amt, cur));
        const settlementBalanceEl = document.getElementById('settlement-balance');
        if (balEntries.length === 0) {
            settlementBalanceEl.textContent = t('budget', 'Settled');
        } else {
            settlementBalanceEl.innerHTML = this._balanceLinesHtml(balEntries);
        }

        setDateValue('settlement-date', formatters.getTodayDateString());
        document.getElementById('settlement-notes').value = '';

        // Fetch unsettled shares for this contact
        const sharesList = document.getElementById('settlement-shares-list');
        sharesList.innerHTML = `<div class="loading">${t('budget', 'Loading...')}</div>`;
        modal.style.display = 'flex';

        try {
            const data = await apiFetch(`/apps/budget/api/shared/contacts/${contactId}/details`);

            // Splits the contact made with you can only be settled by them (#390)
            const unsettledShares = (data.shares || []).filter(item => !item.incoming && !item.share.isSettled);

            if (unsettledShares.length === 0) {
                sharesList.innerHTML = `<div class="empty-state-small">${t('budget', 'No unsettled expenses')}</div>`;
                return;
            }

            sharesList.innerHTML = unsettledShares.map(item => {
                const share = item.share;
                const txn = item.transaction;
                const paidBy = this._paidByText(item, data.contact);
                return `
                    <label class="settlement-share-item">
                        <input type="checkbox" class="settlement-share-checkbox"
                               data-share-id="${share.id}"
                               data-amount="${share.amount}"
                               data-currency="${dom.escapeHtml(share.currency || '')}"
                               checked>
                        <span class="settlement-share-date">${dom.escapeHtml(txn.date)}</span>
                        <span class="settlement-share-desc">${dom.escapeHtml(txn.description)}${paidBy ? ` <span class="share-origin">· ${paidBy}</span>` : ''}</span>
                        <span class="settlement-share-amount ${share.amount >= 0 ? 'positive' : 'negative'}">
                            ${share.amount >= 0 ? '+' : ''}${this._moneyHtml(share.amount, share.currency)}
                        </span>
                    </label>
                `;
            }).join('');

            this._setupSettlementDirection(contactName, unsettledShares.map(item => item.share.amount));

            // Select all checkbox
            const selectAll = document.getElementById('settlement-select-all');
            selectAll.checked = true;
            selectAll.onchange = () => {
                sharesList.querySelectorAll('.settlement-share-checkbox').forEach(cb => {
                    cb.checked = selectAll.checked && !cb.closest('.settlement-share-item').hidden;
                });
                this._updateSettlementTotal();
            };

            // Individual checkbox changes
            sharesList.querySelectorAll('.settlement-share-checkbox').forEach(cb => {
                cb.addEventListener('change', () => this._updateSettlementTotal());
            });

            this._updateSettlementTotal();
        } catch (error) {
            console.error('Failed to load unsettled shares:', error);
            sharesList.innerHTML = `<div class="empty-state-small">${t('budget', 'Failed to load expenses')}</div>`;
        }
    }

    /**
     * Which way the money goes. With splits open both ways the default nets
     * them, and the other two list one side only, to record a payment that
     * covers just that side. One-sided splits need no choice.
     */
    _setupSettlementDirection(name, amounts) {
        const group = document.getElementById('settlement-direction-group');
        const select = document.getElementById('settlement-direction');
        select.innerHTML = `
            <option value="net">${t('budget', 'The difference, settling both ways')}</option>
            <option value="in">${t('budget', '{name} pays you', { name })}</option>
            <option value="out">${t('budget', 'You pay {name}', { name })}</option>`;
        select.value = 'net';
        const bothWays = amounts.some(a => a > 0) && amounts.some(a => a < 0);
        group.style.display = bothWays ? '' : 'none';
        select.onchange = () => {
            document.querySelectorAll('.settlement-share-item').forEach(item => {
                const checkbox = item.querySelector('.settlement-share-checkbox');
                const amount = parseFloat(checkbox.dataset.amount);
                const shown = select.value === 'net' || (select.value === 'in' ? amount > 0 : amount < 0);
                item.hidden = !shown;
                checkbox.checked = shown;
            });
            document.getElementById('settlement-select-all').checked = true;
            this._updateSettlementTotal();
        };
    }

    /** What the ticked splits come to, one payment per currency, and who pays it */
    _updateSettlementTotal() {
        const totals = new Map();
        document.querySelectorAll('.settlement-share-checkbox:checked').forEach(cb => {
            const currency = cb.dataset.currency || null;
            const decimals = this._splitDecimals(currency);
            totals.set(currency, (totals.get(currency) || 0) + toUnits(cb.dataset.amount, decimals));
        });
        const totalEl = document.getElementById('settlement-total-amount');
        if (!totalEl) return;

        const name = document.getElementById('settlement-contact-name').textContent;
        totalEl.replaceChildren(...[...totals].map(([currency, units]) => {
            const line = document.createElement('div');
            const amount = this.formatCurrency(Math.abs(units) / 10 ** this._splitDecimals(currency), currency);
            if (units === 0) {
                line.textContent = t('budget', 'These cancel out, so there is nothing to pay');
            } else {
                line.className = units > 0 ? 'positive' : 'negative';
                line.textContent = units > 0
                    ? t('budget', '{name} pays you {amount}', { name, amount }, undefined, AS_TEXT)
                    : t('budget', 'You pay {name} {amount}', { name, amount }, undefined, AS_TEXT);
            }
            return line;
        }));
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveSettlement() {
        return once('settlement-save', document.querySelector('#settlement-form [type="submit"]'), () => this._saveSettlement());
    }

    async _saveSettlement() {
        const contactId = parseInt(document.getElementById('settlement-contact-id').value);
        const date = document.getElementById('settlement-date').value;
        const notes = document.getElementById('settlement-notes').value.trim();

        const shareIds = [];
        document.querySelectorAll('.settlement-share-checkbox:checked').forEach(cb => {
            shareIds.push(parseInt(cb.dataset.shareId));
        });

        if (shareIds.length === 0) {
            showWarning(t('budget', 'Please select at least one expense to settle'));
            return;
        }

        if (!date) {
            showWarning(t('budget', 'Date is required'));
            return;
        }

        try {
            await apiFetch('/apps/budget/api/shared/settle-selected', {
                method: 'POST',
                body: { shareIds, date, notes: notes || null },
            });

            this.closeModal(document.getElementById('settlement-modal'));
            showSuccess(t('budget', 'Expenses settled'));
            await this.loadBalanceSummary();
            await this.app.loadSharedTransactionIds();
            await this.showContactDetails(contactId);
        } catch (error) {
            console.error('Failed to settle expenses:', error);
            showError(t('budget', 'Failed to settle expenses'));
        }
    }

    async settleAllWithContact(contactId) {
        if (!await confirmDialog(t('budget', 'This will mark all shared expenses with this contact as settled. Continue?'))) {
            return;
        }

        try {
            const date = formatters.getTodayDateString();
            await apiFetch(`/apps/budget/api/shared/contacts/${contactId}/settle`, {
                method: 'POST',
                body: { date },
            });

            this.closeModal(document.getElementById('contact-details-modal'));
            showSuccess(t('budget', 'All expenses settled'));
            await this.loadBalanceSummary();
            await this.app.loadSharedTransactionIds();
        } catch (error) {
            console.error('Failed to settle:', error);
            showError(t('budget', 'Failed to settle expenses'));
        }
    }

    /**
     * Split a transaction between any number of contacts at once (#391).
     * Opens on the transaction's current splits. Settled ones are shown but
     * locked, and what they cover is left out of what there is to split.
     */
    async showShareExpenseModal(transaction) {
        if (!await this._readyToSplit()) return;

        let shares;
        try {
            shares = await apiFetch(`/apps/budget/api/shared/transactions/${transaction.id}/shares`);
        } catch (error) {
            console.error('Failed to load transaction shares:', error);
            showError(t('budget', 'Failed to load the split'));
            return;
        }

        const account = (this.app.accounts || []).find(a => a.id === transaction.accountId);
        this._startShare({
            transactionId: transaction.id,
            currency: account?.currency || null,
            isCredit: transaction.type === 'credit',
            amount: Math.abs(transaction.amount),
            shares,
        });

        document.getElementById('share-transaction-id').value = transaction.id;
        document.getElementById('share-transaction-date').textContent = transaction.date;
        document.getElementById('share-transaction-desc').textContent = transaction.description;
        document.getElementById('share-transaction-amount').textContent = this.formatCurrency(Math.abs(transaction.amount), this._share.currency);
        document.getElementById('share-notes').value = shares.find(s => !s.isSettled && s.notes)?.notes || '';
        this._openShareModal(t('budget', 'Share Expense'));
    }

    /**
     * An expense a contact paid out of their own pocket (#477): the same
     * split, with the date, amount and so on typed in because there is no
     * transaction to take them from. Nothing but the balances here changes.
     *
     * @param {number|null} id the expense to change, or null to add one
     * @param {number|null} returnToContact reopen this contact's details afterwards
     */
    async showPaidExpenseModal(id = null, returnToContact = null) {
        if (!await this._readyToSplit()) return;

        let expense = null;
        let shares = [];
        if (id !== null) {
            try {
                ({ expense, shares } = await apiFetch(`/apps/budget/api/shared/expenses/${id}`));
            } catch (error) {
                console.error('Failed to load shared expense:', error);
                showError(t('budget', 'Failed to load the expense'));
                return;
            }
        }

        const currencySelect = document.getElementById('share-expense-currency');
        const currencies = this.app.options?.currencies || [];
        currencySelect.innerHTML = currencies.map(c =>
            `<option value="${dom.escapeHtml(c.code)}">${dom.escapeHtml(`${c.code} - ${c.name}`)}</option>`
        ).join('');
        currencySelect.value = expense?.currency || formatters.getPrimaryCurrency(this.app.accounts || [], this.settings);

        this._startShare({
            expenseId: id,
            isExpense: true,
            currency: currencySelect.value,
            amount: expense?.amount ?? null,
            shares,
            returnToContact,
        });
        const s = this._share;

        document.getElementById('share-expense-description').value = expense?.description || '';
        setDateValue('share-expense-date', expense?.date || formatters.getTodayDateString());
        const amountInput = document.getElementById('share-expense-amount');
        amountInput.value = expense ? this._unitsText(s.totalUnits) : '';
        // What was fronted is fixed once it has been paid back, and the
        // currency once any part of it has
        amountInput.disabled = !!s.settledPayer;
        currencySelect.disabled = s.settled.length > 0;
        document.getElementById('share-notes').value = expense?.notes || '';
        this._openShareModal(id === null
            ? t('budget', 'Expense paid by someone else')
            : t('budget', 'Edit expense paid by someone else'));
    }

    /** The dialog's listeners and the contacts it lists; false when there is nobody to split with */
    async _readyToSplit() {
        // Ensure form listeners are attached (may not be if user hasn't visited Shared Expenses page)
        this._ensureShareFormListeners();

        // Load contacts if not already loaded
        if (!this.contacts || this.contacts.length === 0) {
            await this.loadContacts();
        }

        // Check if there are any contacts
        if (!this.contacts || this.contacts.length === 0) {
            showWarning(t('budget', 'Please add contacts first in Shared Expenses'));
            return false;
        }
        return true;
    }

    /**
     * The dialog's state for a transaction or an expense, from the splits it
     * already has. Money is held in whole smallest units of the currency.
     *
     * A contact who paid has `payerShare`, their own part, on their split,
     * whose amount is what you owe them for the rest.
     */
    _startShare({ transactionId = null, expenseId = null, isExpense = false, currency, isCredit = false, amount, shares, returnToContact = null }) {
        const decimals = this._splitDecimals(currency);
        const partOf = (share) => Math.abs(toUnits(share.payerShare ?? share.amount, decimals));
        const settled = shares.filter(s => s.isSettled);
        const open = shares.filter(s => !s.isSettled);
        const parts = open.filter(s => partOf(s) > 0);
        const payer = shares.find(s => (s.payerShare ?? null) !== null);

        this._share = {
            transactionId,
            expenseId,
            isExpense,
            returnToContact,
            currency,
            decimals,
            isCredit,
            totalUnits: amount === null ? 0 : Math.abs(toUnits(amount, decimals)),
            settled,
            settledUnits: settled.reduce((sum, s) => sum + partOf(s), 0),
            settledPayer: settled.find(s => (s.payerShare ?? null) !== null) || null,
            payerId: payer?.contactId ?? null,
            hadOpen: open.length > 0,
            // An existing split reopens as the amounts it was saved as
            method: open.length > 0 ? 'amount' : 'equal',
            includeMe: true,
            ticked: new Set(parts.map(s => s.contactId)),
            values: {
                percent: new Map(),
                amount: new Map(),
            },
            // Until a percentage is typed, ticking someone re-spreads them evenly
            percentTyped: false,
        };
        parts.forEach(s => this._share.values.amount.set(s.contactId, this._unitsText(partOf(s))));
    }

    _openShareModal(title) {
        const s = this._share;
        const modal = document.getElementById('share-expense-modal');
        document.getElementById('share-expense-modal-title').textContent = title;
        document.getElementById('share-transaction-info').style.display = s.isExpense ? 'none' : '';
        document.getElementById('share-expense-fields').style.display = s.isExpense ? '' : 'none';
        document.getElementById('share-split-type').value = s.method;
        const remove = document.getElementById('share-remove-btn');
        remove.style.display = (s.isExpense ? s.expenseId !== null : s.hadOpen) ? '' : 'none';
        remove.textContent = s.isExpense ? t('budget', 'Delete expense') : t('budget', 'Remove split');

        this._renderSharePayer();
        this._renderSharePeople();
        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
    }

    /** Pennies, or finer for a currency that has finer: the server works to the same */
    _splitDecimals(currency) {
        return Math.max(2, formatters.currencyDecimals(currency, {}));
    }

    _unitsText(units) {
        return (units / 10 ** this._share.decimals).toFixed(this._share.decimals);
    }

    _unitsMoney(units) {
        return this.formatCurrency(units / 10 ** this._share.decimals, this._share.currency);
    }

    /** What is left to split once the settled splits have had theirs */
    _availableUnits() {
        return Math.max(0, this._share.totalUnits - this._share.settledUnits);
    }

    _contactName(id) {
        return (this.contacts || []).find(c => c.id === id)?.name || t('budget', 'Unknown');
    }

    /**
     * Who paid. You, unless the expense has no transaction of yours. Not
     * offered for money coming in, which is already yours to pass on, nor
     * anyone whose split is settled, as that can't change any more.
     */
    _renderSharePayer() {
        const s = this._share;
        const group = document.getElementById('share-paid-by-group');
        const select = document.getElementById('share-paid-by');
        group.style.display = s.isCredit ? 'none' : '';

        const locked = new Set(s.settled.map(share => share.contactId));
        const people = (this.contacts || []).filter(c => c.id === s.payerId || !locked.has(c.id));
        select.innerHTML = [
            `<option value="">${s.isExpense ? t('budget', 'Choose who paid') : t('budget', 'You')}</option>`,
            ...people.map(c => `<option value="${c.id}">${dom.escapeHtml(c.name)}</option>`),
        ].join('');
        select.value = s.payerId === null ? '' : String(s.payerId);
        select.disabled = !!s.settledPayer;
        this._updatePayerHint();
    }

    _updatePayerHint() {
        const s = this._share;
        const hint = document.getElementById('share-paid-by-hint');
        const payer = (this.contacts || []).find(c => c.id === s.payerId);
        const lines = [];
        if (payer) {
            lines.push(s.isExpense
                ? t('budget', 'This only changes what you and your contacts owe each other. No account, report or budget is touched.')
                : t('budget', 'The transaction stays in its account. This only changes what you and your contacts owe each other.'));
            if (payer.nextcloudUserId) {
                lines.push(t('budget', '{name} will see this in their own Budget as money you owe them. Record each expense once: if {name} has already split it with you, leave it out here, or it counts twice.', { name: payer.name }, undefined, AS_TEXT));
            }
        }
        hint.textContent = lines.join(' ');
        hint.style.display = lines.length > 0 ? 'block' : 'none';
    }

    _setSharePayer(id) {
        const s = this._share;
        if (!s) return;
        s.payerId = id;
        this._updatePayerHint();
        this._renderSharePeople();
    }

    /** The typed amount and currency of an expense without a transaction. The currency is fixed once anything is settled. */
    _readExpenseTotal() {
        const s = this._share;
        if (!s?.isExpense) return;
        const currency = document.getElementById('share-expense-currency').value;
        const decimals = this._splitDecimals(currency);
        s.currency = currency;
        s.decimals = decimals;
        const units = toUnits(document.getElementById('share-expense-amount').value, decimals);
        s.totalUnits = units > 0 ? units : 0;
    }

    /** Ticked contacts in the order they are listed, which is who gets a spare penny first */
    _tickedContactIds() {
        return (this.contacts || []).filter(c => this._share.ticked.has(c.id)).map(c => c.id);
    }

    _spreadPercentEvenly() {
        const s = this._share;
        const ids = [...(s.includeMe ? ['me'] : []), ...this._tickedContactIds()];
        s.values.percent = new Map();
        if (ids.length === 0) return;
        const each = Math.floor(10000 / ids.length);
        const spare = 10000 - each * ids.length;
        ids.forEach((id, i) => s.values.percent.set(id, ((each + (i === 0 ? spare : 0)) / 100).toFixed(2)));
    }

    /**
     * Who takes how much. With a contact as payer, `frontedCents` is what you
     * owe them: everything but their own part.
     */
    _computeShare() {
        const s = this._share;
        if (s.isExpense && s.totalUnits === 0) {
            return { shares: [], mineCents: 0, error: { code: 'no-amount' } };
        }
        const result = computeSplit({
            totalCents: this._availableUnits(),
            method: s.method,
            includeMe: s.includeMe,
            myValue: s.values.percent.get('me') ?? null,
            people: this._tickedContactIds().map(id => ({ id, value: s.values[s.method]?.get(id) ?? null })),
            allowOnlyMe: s.payerId !== null || s.isExpense,
            decimals: s.decimals,
        });
        if (result.error) {
            return result;
        }
        if (s.payerId === null) {
            return s.isExpense ? { ...result, error: { code: 'no-payer' } } : result;
        }
        if (s.settledPayer) {
            return result;
        }
        const own = result.shares.find(x => x.id === s.payerId)?.cents ?? 0;
        const frontedCents = s.totalUnits - own;
        return frontedCents > 0
            ? { ...result, frontedCents }
            : { shares: [], mineCents: 0, error: { code: 'payer-only' } };
    }

    /** Your row, a row per contact, then any settled splits, locked */
    _renderSharePeople() {
        const s = this._share;
        if (s.method === 'percent' && !s.percentTyped) {
            this._spreadPercentEvenly();
        }

        const values = s.values[s.method];
        // Only people in the split get a box, so a long contact list stays readable
        const valueCell = (id, name, inSplit) => {
            if (s.method === 'equal' || id === null || !inSplit) {
                return '<span class="share-person-value-wrap"></span>';
            }
            // t() escapes the name itself
            const label = s.method === 'percent'
                ? t('budget', 'Percentage for {name}', { name })
                : t('budget', 'Amount for {name}', { name });
            return `
                <span class="share-person-value-wrap">
                    <input type="text" inputmode="decimal" data-amount class="share-person-value" min="0"
                           value="${dom.escapeHtml(values?.get(id) ?? '')}" aria-label="${label}">
                    ${s.method === 'percent' ? '<span class="share-person-unit">%</span>' : ''}
                </span>`;
        };
        const row = (id, name, { checked, checkDisabled = false, value = '', amount = '', cls = '' }) => `
            <div class="share-person-row${cls}" data-person="${id}">
                <label class="share-person-name">
                    <input type="checkbox" class="share-person-check"${checked ? ' checked' : ''}${checkDisabled ? ' disabled' : ''}>
                    <span>${dom.escapeHtml(name)}${id === s.payerId ? ` <span class="share-person-paid">· ${t('budget', 'paid')}</span>` : ''}</span>
                </label>
                ${value}
                <span class="share-person-amount">${amount}</span>
            </div>`;

        const settledIds = new Set(s.settled.map(share => share.contactId));
        const me = t('budget', 'You');
        // By amount, you simply keep whatever the others do not owe
        const meIn = s.method === 'amount' || s.includeMe;

        const html = [
            row('me', me, {
                checked: meIn,
                checkDisabled: s.method === 'amount',
                value: valueCell(s.method === 'percent' ? 'me' : null, me, s.includeMe),
            }),
            ...(this.contacts || []).filter(c => !settledIds.has(c.id)).map(c => {
                const ticked = s.ticked.has(c.id);
                return row(c.id, c.name, { checked: ticked, value: valueCell(c.id, c.name, ticked) });
            }),
            ...s.settled.map(share => {
                const amount = this.formatCurrency(Math.abs(share.amount), s.currency);
                return row(share.contactId, this._contactName(share.contactId), {
                    checked: true,
                    checkDisabled: true,
                    amount: `${dom.escapeHtml(amount)} · ${t('budget', 'Settled')}`,
                    cls: ' settled',
                });
            }),
        ];

        document.getElementById('share-people').innerHTML = html.join('');
        this._updateShareSummary();
    }

    /** Each person's share beside their name, and the total or what is wrong underneath */
    _updateShareSummary() {
        const s = this._share;
        const result = this._computeShare();
        const byId = new Map(result.shares.map(x => [String(x.id), x.cents]));
        const meIn = s.method === 'amount' || s.includeMe;

        document.querySelectorAll('#share-people .share-person-row:not(.settled)').forEach(rowEl => {
            const id = rowEl.dataset.person;
            let cents = null;
            if (!result.error) {
                cents = id === 'me' ? (meIn ? result.mineCents : null) : (byId.get(id) ?? null);
            }
            rowEl.querySelector('.share-person-amount').textContent =
                cents === null ? '' : this._unitsMoney(cents);
        });

        const settledNote = document.getElementById('share-settled-note');
        settledNote.textContent = s.settledUnits > 0
            ? t('budget', '{amount} of this has already been settled, so it is left out of the split.', { amount: this._unitsMoney(s.settledUnits) })
            : '';
        settledNote.style.display = s.settledUnits > 0 ? 'block' : 'none';

        const removing = this._isRemoving(result);
        const summary = document.getElementById('share-summary');
        // An expense not filled in yet is not a mistake
        const waiting = result.error?.code === 'no-amount' || result.error?.code === 'no-payer';
        summary.classList.toggle('error', !!result.error && !removing && !waiting);
        summary.textContent = this._shareSummaryText(result, removing);
    }

    /** Saving a transaction's split with nobody in it takes the split away */
    _isRemoving(result) {
        return result.error?.code === 'nobody' && this._share.hadOpen && !this._share.isExpense;
    }

    _shareSummaryText(result, removing) {
        const s = this._share;
        const money = (cents) => this._unitsMoney(cents);

        if (removing) {
            return t('budget', 'Nobody is ticked, so saving removes this split.');
        }
        switch (result.error?.code) {
        case undefined: {
            const others = result.shares.filter(x => x.id !== s.payerId).reduce((sum, x) => sum + x.cents, 0);
            const owed = money(others);
            const mine = money(result.mineCents);
            if (result.frontedCents !== undefined) {
                const name = this._contactName(s.payerId);
                const fronted = money(result.frontedCents);
                return others > 0
                    ? t('budget', 'You owe {name} {fronted}, and the others owe you {owed}. Your share is {mine}.', { name, fronted, owed, mine }, undefined, AS_TEXT)
                    : t('budget', 'You owe {name} {fronted}. Your share is {mine}.', { name, fronted, mine }, undefined, AS_TEXT);
            }
            return s.isCredit
                ? t('budget', 'You owe the others {owed}. Your part is {mine}.', { owed, mine })
                : t('budget', 'The others owe you {owed}. Your share is {mine}.', { owed, mine });
        }
        case 'no-amount':
            return t('budget', 'Enter the amount to see who owes what.');
        case 'no-payer':
            return t('budget', 'Choose who paid');
        case 'payer-only':
            return t('budget', 'Tick someone besides {name}, or nobody owes anything.', { name: this._contactName(s.payerId) }, undefined, AS_TEXT);
        case 'nobody':
            return t('budget', 'Tick at least one person to split with.');
        case 'too-small':
            return t('budget', 'There is not enough to split between this many people.');
        case 'missing':
            return s.method === 'percent'
                ? t('budget', 'Enter a percentage for everyone ticked.')
                : t('budget', 'Enter an amount for everyone ticked.');
        case 'percent-total':
            return t('budget', 'The percentages add up to {total} and need to add up to {full}.', {
                total: `${Number(result.error.percent.toFixed(2))}%`,
                full: '100%',
            });
        case 'over-total':
            return t('budget', 'The amounts add up to {amount} more than there is to split.', { amount: money(result.error.overCents) });
        default:
            return t('budget', 'Failed to save the split');
        }
    }

    _setShareMethod(method) {
        const s = this._share;
        if (!s || s.method === method) return;

        // Carry the amounts over, so switching to By amount starts from them
        const before = this._computeShare();
        if (method === 'amount' && !before.error) {
            before.shares.forEach(x => {
                if (!s.values.amount.get(x.id)) {
                    s.values.amount.set(x.id, this._unitsText(x.cents));
                }
            });
        }
        s.method = method;
        this._renderSharePeople();
    }

    /** One at a time: a double click created two (see utils/submitGuard.js) */
    saveShareExpense() {
        return once('share-expense-save', document.querySelector('#share-expense-form [type="submit"]'), () => this._saveShareExpense());
    }

    async _saveShareExpense() {
        const s = this._share;
        if (!s) return;
        this._readExpenseTotal();

        const result = this._computeShare();
        const removing = this._isRemoving(result);
        if (removing) {
            await this._removeTransactionSplit();
            return;
        }

        const notes = document.getElementById('share-notes').value.trim() || null;
        let expense = null;
        if (s.isExpense) {
            expense = {
                description: document.getElementById('share-expense-description').value.trim(),
                date: document.getElementById('share-expense-date').value,
                amount: this._unitsText(s.totalUnits),
                currency: s.currency,
            };
            if (!expense.description) {
                showWarning(t('budget', 'Description is required'));
                return;
            }
            if (!expense.date) {
                showWarning(t('budget', 'Date is required'));
                return;
            }
        }
        if (result.error) {
            showWarning(result.error.code === 'no-amount'
                ? t('budget', 'Enter an amount above zero')
                : this._shareSummaryText(result, false));
            return;
        }

        // Money in is split the other way round: you owe them. When a contact
        // paid, these are the parts everyone took and the server works out
        // what you owe the payer.
        const sign = s.isCredit ? -1 : 1;
        const splits = result.shares.map(x => ({
            contactId: x.id,
            amount: this._unitsText(sign * x.cents),
        }));
        const body = { ...expense, splits, notes };
        if (s.payerId !== null) {
            body.payerContactId = s.payerId;
        }

        await this._sendSplit(
            s.isExpense ? `/apps/budget/api/shared/expenses${s.expenseId === null ? '' : `/${s.expenseId}`}` : `/apps/budget/api/shared/transactions/${s.transactionId}/shares`,
            { method: s.isExpense && s.expenseId === null ? 'POST' : 'PUT', body },
            s.isExpense ? t('budget', 'Expense saved') : t('budget', 'Split saved')
        );
    }

    /**
     * Send a split, asking first when the server says a linked contact seems
     * to have recorded the same expense already.
     */
    async _sendSplit(path, options, saved) {
        const errorMessage = t('budget', 'Failed to save the split');
        try {
            try {
                await apiFetch(path, { ...options, errorMessage });
            } catch (error) {
                const duplicate = error instanceof ApiError ? error.data?.duplicate : null;
                if (!duplicate) throw error;
                if (!await this._confirmDuplicate(duplicate)) return;
                await apiFetch(path, { ...options, body: { ...options.body, allowDuplicate: true }, errorMessage });
            }
        } catch (error) {
            console.error('Failed to save split:', error);
            showError(error instanceof ApiError ? error.message : errorMessage);
            return;
        }
        await this._afterSplitChange(saved);
    }

    _confirmDuplicate({ name, description, date }) {
        const expense = date ? `${description} (${formatters.formatDate(date, this.settings)})` : description;
        return confirmDialog(t('budget', '{name} has already recorded what looks like the same expense with you: {expense}. Saving it here as well would count it twice. Save it anyway?', { name, expense }, undefined, AS_TEXT));
    }

    /** Remove a transaction's open splits, after asking */
    async _removeTransactionSplit() {
        if (!await confirmDialog(t('budget', 'Remove this split? Nobody will owe anything for this transaction.'))) {
            return;
        }
        await this._sendSplit(
            `/apps/budget/api/shared/transactions/${this._share.transactionId}/shares`,
            { method: 'PUT', body: { splits: [], notes: document.getElementById('share-notes').value.trim() || null } },
            t('budget', 'Split removed')
        );
    }

    /** The dialog's remove button: the split of a transaction, or the whole expense */
    removeShareExpense() {
        return once('share-expense-remove', document.getElementById('share-remove-btn'), async () => {
            const s = this._share;
            if (!s) return;
            if (!s.isExpense) {
                await this._removeTransactionSplit();
            } else {
                await this.deletePaidExpense(s.expenseId);
            }
        });
    }

    async deletePaidExpense(id) {
        const question = t('budget', 'Delete this expense and every split of it? What people owe for it goes too. Payments already recorded stay in the history.');
        if (!await confirmDialog(question, { destructive: true })) {
            return;
        }
        try {
            await apiFetch(`/apps/budget/api/shared/expenses/${id}`, { method: 'DELETE' });
        } catch (error) {
            console.error('Failed to delete shared expense:', error);
            showError(t('budget', 'Failed to delete the expense'));
            return;
        }
        await this._afterSplitChange(t('budget', 'Expense deleted'));
    }

    async _afterSplitChange(message) {
        const { isExpense, returnToContact } = this._share;
        this.closeModal(document.getElementById('share-expense-modal'));
        showSuccess(message);
        if (isExpense) {
            await this.loadBalanceSummary();
            if (returnToContact !== null) {
                await this.showContactDetails(returnToContact);
            }
            return;
        }
        await this.app.loadSharedTransactionIds();
        // Refresh transaction table if visible to show shared badge
        const tbody = document.querySelector('#transactions-table tbody');
        if (tbody) {
            this.app.renderEnhancedTransactionsTable();
        }
    }

    _ensureShareFormListeners() {
        if (this._shareFormListenersAttached) return;

        const shareForm = document.getElementById('share-expense-form');
        if (!shareForm) return;

        shareForm.addEventListener('submit', (e) => {
            e.preventDefault();
            this.saveShareExpense();
        });

        const splitType = document.getElementById('share-split-type');
        if (splitType) {
            splitType.addEventListener('change', () => this._setShareMethod(splitType.value));
        }

        const payer = document.getElementById('share-paid-by');
        if (payer) {
            payer.addEventListener('change', () => this._setSharePayer(payer.value === '' ? null : Number(payer.value)));
        }

        const amount = document.getElementById('share-expense-amount');
        const currency = document.getElementById('share-expense-currency');
        [[amount, 'input'], [currency, 'change']].forEach(([field, event]) => {
            field?.addEventListener(event, () => {
                if (!this._share) return;
                this._readExpenseTotal();
                this._updateShareSummary();
            });
        });

        document.getElementById('share-remove-btn')?.addEventListener('click', () => this.removeShareExpense());

        const people = document.getElementById('share-people');
        if (people) {
            people.addEventListener('change', (e) => {
                const check = e.target.closest('.share-person-check');
                if (!check || !this._share) return;
                const id = check.closest('.share-person-row').dataset.person;
                if (id === 'me') {
                    this._share.includeMe = check.checked;
                } else if (check.checked) {
                    this._share.ticked.add(Number(id));
                } else {
                    this._share.ticked.delete(Number(id));
                }
                this._renderSharePeople();
            });
            people.addEventListener('input', (e) => {
                const input = e.target.closest('.share-person-value');
                if (!input || !this._share) return;
                const id = input.closest('.share-person-row').dataset.person;
                this._share.values[this._share.method].set(id === 'me' ? 'me' : Number(id), input.value);
                if (this._share.method === 'percent') {
                    this._share.percentTyped = true;
                }
                this._updateShareSummary();
            });
        }

        // Close buttons for share expense modal
        const modal = document.getElementById('share-expense-modal');
        if (modal) {
            modal.querySelectorAll('.cancel-btn, .close-btn').forEach(btn => {
                btn.addEventListener('click', () => this.closeModal(modal));
            });
        }

        this._shareFormListenersAttached = true;
    }

    /**
     * One line per currency, each coloured by its own direction: a contact can
     * owe you in one currency while you owe them in another.
     */
    _balanceLinesHtml(entries) {
        return entries.map(([currency, amount]) => {
            const money = this.formatCurrency(Math.abs(amount), currency);
            return amount > 0
                ? `<span class="owed">${t('budget', 'Owes you {amount}', { amount: money })}</span>`
                : `<span class="owing">${t('budget', 'You owe {amount}', { amount: money })}</span>`;
        }).join('<br>');
    }

    /**
     * An amount for innerHTML outside a t() placeholder (t() escapes those).
     * An unknown currency's code is shown as its symbol, and the row it is on
     * can be another user's.
     */
    _moneyHtml(amount, currency) {
        return dom.escapeHtml(this.formatCurrency(amount, currency));
    }

    // Delegate helper methods to app
    formatCurrency(amount, currency = null) {
        return formatters.formatCurrency(amount, currency, this.settings);
    }


    closeModal(modal) {
        return dom.closeModal(modal);
    }
}
