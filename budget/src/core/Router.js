/**
 * Router - Client-side navigation and view management
 */
import { closeAllModals } from '../utils/modals.js';
import { hideNavToggleOnScroll } from '../utils/navToggleOnScroll.js';

export default class Router {
    constructor(app) {
        this.app = app;
    }

    setupNavigation() {
        document.querySelectorAll('.app-navigation-entry a').forEach(link => {
            link.addEventListener('click', (e) => {
                const href = link.getAttribute('href');
                // Let external links open naturally (e.g., Help & Docs)
                if (!href || !href.startsWith('#')) return;

                e.preventDefault();
                closeAllModals();
                this.showView(href.substring(1));

                // Close mobile navigation after selecting a view
                this.closeMobileNavigation();
            });
        });

        // Dashboard card links (View All, Manage, Details, etc.)
        document.addEventListener('click', (e) => {
            const cardLink = e.target.closest('.card-link');
            if (!cardLink) return;
            const href = cardLink.getAttribute('href');
            if (href && href.startsWith('#')) {
                e.preventDefault();
                this.showView(href.substring(1));
            }
        });

        // Browser back / forward: re-render the view encoded in the URL without
        // recording another history entry (that would fight the user). A modal
        // left open would otherwise sit on top of the new view.
        window.addEventListener('popstate', (e) => {
            closeAllModals();
            const view = (e.state && e.state.view) || this.viewFromHash() || 'dashboard';
            this.showView(view, { history: false });
        });

        this.setupMobileNavigationToggle();
    }

    setupMobileNavigationToggle() {
        const toggle = document.getElementById('budget-nav-toggle');
        const nav = document.getElementById('app-navigation');
        const backdrop = document.getElementById('nav-backdrop');

        if (!toggle || !nav) {
            return;
        }

        toggle.addEventListener('click', () => {
            const isOpen = nav.classList.contains('nav-open');
            if (isOpen) {
                this.closeMobileNavigation();
            } else {
                this.openMobileNavigation();
            }
        });

        if (backdrop) {
            backdrop.addEventListener('click', () => {
                this.closeMobileNavigation();
            });
        }

        const wrapper = document.getElementById('budget-nav-toggle-wrapper');
        if (wrapper) {
            hideNavToggleOnScroll(wrapper);
        }
    }

    openMobileNavigation() {
        const nav = document.getElementById('app-navigation');
        const wrapper = document.getElementById('budget-nav-toggle-wrapper');
        const backdrop = document.getElementById('nav-backdrop');
        const iconOpen = document.getElementById('nav-toggle-icon-open');
        const iconClose = document.getElementById('nav-toggle-icon-close');

        if (nav) nav.classList.add('nav-open');
        if (wrapper) wrapper.classList.add('nav-open');
        if (backdrop) backdrop.classList.add('active');
        if (iconOpen) iconOpen.style.display = 'none';
        if (iconClose) iconClose.style.display = '';
    }

    closeMobileNavigation() {
        const nav = document.getElementById('app-navigation');
        const wrapper = document.getElementById('budget-nav-toggle-wrapper');
        const backdrop = document.getElementById('nav-backdrop');
        const iconOpen = document.getElementById('nav-toggle-icon-open');
        const iconClose = document.getElementById('nav-toggle-icon-close');

        if (nav) nav.classList.remove('nav-open');
        if (wrapper) wrapper.classList.remove('nav-open');
        if (backdrop) backdrop.classList.remove('active');
        if (iconOpen) iconOpen.style.display = '';
        if (iconClose) iconClose.style.display = 'none';
    }

    /**
     * Map of view names to their load methods on the app.
     * Used by both showView() and reloadCurrentView() to avoid duplication.
     */
    static VIEW_LOADERS = {
        'dashboard': 'loadDashboard',
        'accounts': 'loadAccounts',
        'transactions': 'loadTransactions',
        'categories': 'loadCategories',
        'tags': 'loadTagsView',
        'budget': 'loadBudgetView',
        'import': 'loadImportView',
        'forecast': 'loadForecastView',
        'reports': 'loadReportsView',
        'bills': 'loadBillsView',
        'transfers': 'loadTransfersView',
        'rules': 'loadRulesView',
        'income': 'loadIncomeView',
        'savings-goals': 'loadSavingsGoalsView',
        'projects': 'loadProjectsView',
        'debt-payoff': 'loadDebtPayoffView',
        'shared-expenses': 'loadSharedExpensesView',
        'pensions': 'loadPensionsView',
        'assets': 'loadAssetsView',
        'investments': 'loadInvestmentsView',
        'exchange-rates': 'loadExchangeRatesView',
        'sharing': 'loadSharingView',
        'bank-sync': 'loadBankSyncView',
        'settings': 'loadSettingsView',
        'help': 'loadHelpView',
    };

    /**
     * Show a view and (by default) record it in browser history so the back /
     * forward buttons move between in-app views instead of leaving the app.
     *
     * @param {string} viewName
     * @param {object} [opts]
     * @param {boolean} [opts.history=true] Update browser history for this
     *   navigation. Pass false when the call is itself a response to a history
     *   event (popstate) or the initial page load, so we don't double-record it.
     */
    showView(viewName, { history = true } = {}) {
        // Hide all views
        document.querySelectorAll('.view').forEach(view => {
            view.classList.remove('active');
            view.style.display = ''; // Clear any inline display styles
        });

        // Show selected view
        const view = document.getElementById(`${viewName}-view`);
        if (!view) return;

        view.classList.add('active');
        this.app.currentView = viewName;
        this.setActiveNav(viewName);

        // Update help panel if open
        if (typeof this.app._updateHelpContent === 'function') {
            this.app._updateHelpContent();
        }

        // Load view-specific data
        const loader = Router.VIEW_LOADERS[viewName];
        if (loader) {
            this.runLoader(loader);
        }

        if (history) {
            this.syncHistory(viewName);
        }
    }

    /**
     * Highlight the matching left-nav entry (matched by its data-id) and clear
     * the rest. Views without a nav entry simply clear all highlights.
     */
    setActiveNav(viewName) {
        document.querySelectorAll('.app-navigation-entry').forEach(entry => {
            entry.classList.toggle('active', entry.dataset.id === viewName);
        });
    }

    /**
     * What a deep link in the URL hash asks for: #/transactions?search=rent
     * from unified search, or #transactions?id=42 from the Android app's
     * Activity rows. null when the hash names no view.
     *
     * @param {string} hash
     * @returns {{view: string, search: string|null, transactionId: number|null}|null}
     */
    static deepLink(hash) {
        const m = (hash || '').match(/^#\/?([a-z-]+)(?:\?(.*))?$/);
        if (!m || !Router.VIEW_LOADERS[m[1]]) return null;
        const params = new URLSearchParams(m[2] || '');
        const id = params.get('id');
        return {
            view: m[1],
            search: params.get('search'),
            transactionId: id && /^[1-9]\d*$/.test(id) ? parseInt(id, 10) : null,
        };
    }

    /**
     * Read the view name from the URL hash (supports both #view and the
     * #/view?params deep-link form).
     */
    viewFromHash() {
        const m = window.location.hash.match(/^#\/?([a-z-]+)/);
        return m ? m[1] : null;
    }

    /**
     * Push (or replace) a history entry so back/forward navigate between views.
     * Re-selecting the current view replaces rather than pushes, keeping the
     * history stack free of duplicate adjacent entries.
     */
    syncHistory(viewName) {
        const currentView = (window.history.state && window.history.state.view) || this.viewFromHash();
        const state = { view: viewName };
        if (currentView === viewName) {
            window.history.replaceState(state, '', `#${viewName}`);
        } else {
            window.history.pushState(state, '', `#${viewName}`);
        }
    }

    reloadCurrentView() {
        const viewName = this.app.currentView;
        // Don't reload settings view (we're already in it)
        if (viewName === 'settings') return;

        const loader = Router.VIEW_LOADERS[viewName];
        if (loader) {
            this.runLoader(loader);
        }
    }

    /**
     * Call a view's loader. Some load their module on first use, and a
     * failure there has already been reported to the user, so it must not
     * surface again as an unhandled rejection.
     */
    runLoader(loader) {
        const result = this.app[loader]();
        if (result && typeof result.catch === 'function') {
            result.catch((error) => console.error(`${loader} failed:`, error));
        }
    }
}
