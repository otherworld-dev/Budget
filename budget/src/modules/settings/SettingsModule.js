/**
 * Settings Module - User preferences and configuration
 */
import { translate as t } from '@nextcloud/l10n';
import { showSuccess, showError, showInfo } from '../../utils/notifications.js';
import { confirmDialog } from '../../utils/dialogs.js';
import { initDatePickers } from '../../utils/datepicker.js';
import { apiFetch } from '../../utils/api.js';
import { refreshBankSyncNav } from '../bank-sync/bankSyncStatus.js';
import { helpDocUrl } from '../help/HelpModule.js';
import ImportFolders, { leftAloneNotice } from './ImportFolders.js';
import {
    applyAmountColours,
    parseCustom,
    contrastRatio,
    resolveScheme,
    isDarkTheme,
    COLORBLIND,
} from '../../utils/amountColours.js';

export default class SettingsModule {
    constructor(app) {
        this.app = app;
        this.importFolders = new ImportFolders({ getAccounts: () => this.app.accounts });
    }

    // Getters for app state
    get settings() { return this.app.settings; }
    set settings(value) { this.app.settings = value; }

    async loadSettingsView() {
        try {
            const settings = await apiFetch('/apps/budget/api/settings');
            await this.populateSettings(settings);
            this.updateNumberFormatPreview();
            this.setupReceiptFolderPicker();
            this.setupImportFolderPicker();
            this.setupAutoSave();
            this.setupJumpList();
            const importFolderHelp = document.getElementById('import-folder-help');
            if (importFolderHelp) importFolderHelp.href = helpDocUrl('import');
            await this.importFolders.load();
            await this.loadAdminSettings();
        } catch (error) {
            console.error('Error loading settings:', error);
            showError(t('budget', 'Failed to load settings'));
        }
    }

    async loadAdminSettings() {
        // Only admins may read these. Asking anyway got everyone else a 403
        // in the browser console on every visit to Settings, so skip the
        // request when Nextcloud says this user isn't one.
        if (typeof globalThis.OC?.isUserAdmin === 'function' && !globalThis.OC.isUserAdmin()) {
            return;
        }

        try {
            // Non-admin users get a 403 — hide the section
            const adminSettings = await apiFetch('/apps/budget/api/admin/settings').catch(() => null);
            if (!adminSettings) {
                return;
            }

            const section = document.getElementById('admin-settings-section');
            if (section) {
                section.style.display = 'block';
            }
            const jump = document.querySelector('.settings-jump-admin');
            if (jump) jump.hidden = false;

            const toggle = document.getElementById('setting-bank-sync-enabled');
            if (toggle) {
                toggle.checked = adminSettings.bankSyncEnabled || false;
                // This view's DOM is permanent and this loader runs on every
                // navigation to Settings — bind once or handlers stack and a
                // single toggle fires one PUT per visit.
                if (!this.bankSyncToggleBound) {
                    this.bankSyncToggleBound = true;
                    toggle.addEventListener('change', async () => {
                        try {
                            await apiFetch('/apps/budget/api/admin/settings', {
                                method: 'PUT',
                                body: { bankSyncEnabled: toggle.checked },
                            });
                            showSuccess(t('budget', 'Admin settings saved'));
                            // Update bank sync nav visibility
                            refreshBankSyncNav();
                        } catch (error) {
                            showError(t('budget', 'Failed to save admin settings'));
                            toggle.checked = !toggle.checked;
                        }
                    });
                }
            }

            this.setupSimpleFinHosts(adminSettings.simplefinHosts || []);
            this.setupOcrSettings(adminSettings.ocr || {});
        } catch (error) {
            // Silently ignore — non-admin users won't see admin settings
        }
    }

    /** The other SimpleFIN services bank sync may use (#514), saved on change. */
    setupSimpleFinHosts(hosts) {
        const input = document.getElementById('setting-simplefin-hosts');
        if (!input) {
            return;
        }
        input.value = hosts.join(', ');
        if (this.simpleFinHostsBound) {
            return;
        }
        this.simpleFinHostsBound = true;
        input.addEventListener('change', async () => {
            try {
                const saved = await apiFetch('/apps/budget/api/admin/settings', {
                    method: 'PUT',
                    body: { simplefinHosts: input.value },
                    errorMessage: t('budget', 'Failed to save admin settings'),
                });
                // As the server keeps them: a pasted URL becomes its host
                input.value = (saved.simplefinHosts || []).join(', ');
                showSuccess(t('budget', 'Admin settings saved'));
            } catch (error) {
                // Left as typed, so the wrong name can be corrected
                showError(error.message);
            }
        });
    }

    /**
     * Receipt scanning (admin, server-wide). The API key is deliberately never
     * sent to the browser — the server reports only whether one is stored, so
     * a blank field means "keep what is saved" rather than "clear it".
     */
    setupOcrSettings(ocr) {
        const provider = document.getElementById('setting-ocr-provider');
        const saveButton = document.getElementById('setting-ocr-save');
        if (!provider || !saveButton) return;

        const endpoint = document.getElementById('setting-ocr-endpoint');
        const model = document.getElementById('setting-ocr-model');
        const apiKey = document.getElementById('setting-ocr-api-key');
        const clearKey = document.getElementById('setting-ocr-clear-key');

        // Docs URLs come only from HelpModule, never the template.
        const docsLink = document.getElementById('setting-ocr-docs-link');
        if (docsLink) docsLink.href = helpDocUrl('receipt-scanning');

        provider.value = ocr.provider || 'none';
        endpoint.value = ocr.endpoint || '';
        model.value = ocr.model || '';
        apiKey.value = '';

        this.ocrState = {
            apiKeySet: !!ocr.apiKeySet,
            nextcloudAiAvailable: !!ocr.nextcloudAiAvailable,
            relayBillingBase: ocr.relayBillingBase || 'https://api.otherworld.dev/billing',
        };
        this.renderOcrFields();

        // Values repopulate on every visit to Settings; listeners must not,
        // or each visit adds another handler and one click on Save fires one
        // PUT (and one toast, and one confirm dialog on Remove key) per visit.
        if (this.ocrListenersBound) return;
        this.ocrListenersBound = true;

        provider.addEventListener('change', () => this.renderOcrFields());

        clearKey.addEventListener('click', async () => {
            if (!await confirmDialog(t('budget', 'Remove the stored key? Receipt scanning stops working until a new one is saved.'), { destructive: true })) return;
            await this.saveOcrSettings({ apiKey: '' });
        });

        saveButton.addEventListener('click', () => this.saveOcrSettings());

        // Checkout is a plain redirect on the relay, so a new tab is all a
        // subscription needs. The key comes back by success page and email.
        document.getElementById('setting-ocr-subscribe-btn')?.addEventListener('click', () => {
            const plan = document.getElementById('setting-ocr-plan').value;
            window.open(`${this.ocrState.relayBillingBase}/checkout?price=${encodeURIComponent(plan)}`, '_blank', 'noopener');
        });

        // The portal URL is minted server-side from the stored key — the key
        // itself never reaches this page.
        document.getElementById('setting-ocr-portal-btn')?.addEventListener('click', async () => {
            try {
                const failed = t('budget', 'The billing portal could not be opened. Try again shortly.');
                const data = await apiFetch('/apps/budget/api/admin/settings/ocr/portal', {
                    method: 'POST',
                    errorMessage: failed,
                });
                if (!data?.url) {
                    throw new Error(data?.error || failed);
                }
                window.open(data.url, '_blank', 'noopener');
            } catch (error) {
                showError(error.message);
            }
        });
    }

    /** Show only the fields the selected provider actually uses. */
    renderOcrFields() {
        const provider = document.getElementById('setting-ocr-provider').value;
        const show = (id, visible) => {
            const row = document.getElementById(id);
            if (row) row.style.display = visible ? '' : 'none';
        };

        show('setting-ocr-endpoint-row', provider === 'custom');
        show('setting-ocr-model-row', provider === 'custom');
        show('setting-ocr-key-row', provider === 'custom' || provider === 'relay');
        show('setting-ocr-privacy', provider !== 'none');

        // Relay billing: no key yet → the way to get one; key saved → the way
        // to manage the subscription behind it.
        show('setting-ocr-relay-billing', provider === 'relay');
        show('setting-ocr-subscribe-row', !this.ocrState?.apiKeySet);
        show('setting-ocr-portal-btn', !!this.ocrState?.apiKeySet);
        show('setting-ocr-portal-hint', !!this.ocrState?.apiKeySet);

        const keyLabel = document.getElementById('setting-ocr-key-label');
        if (keyLabel) {
            keyLabel.textContent = provider === 'relay'
                ? t('budget', 'License key')
                : t('budget', 'API key (leave blank if the endpoint needs none)');
        }

        const clearKey = document.getElementById('setting-ocr-clear-key');
        if (clearKey) {
            clearKey.style.display = this.ocrState?.apiKeySet ? '' : 'none';
        }

        const hint = document.getElementById('setting-ocr-provider-hint');
        if (hint) {
            hint.textContent = provider === 'nextcloud' && !this.ocrState?.nextcloudAiAvailable
                ? t('budget', 'No AI provider on this Nextcloud can read images yet, so this option will not work until one is set up. Install an AI app with image support and configure it in the Nextcloud admin settings.')
                : '';
        }

        const privacy = document.getElementById('setting-ocr-privacy-text');
        if (privacy) {
            privacy.textContent = this.ocrPrivacyText(provider);
        }
    }

    /** Plain-language statement of where receipt images actually go. */
    ocrPrivacyText(provider) {
        switch (provider) {
            case 'nextcloud':
                return t('budget', 'The receipt image is passed to whichever AI provider this Nextcloud is configured to use. Where it goes from there depends on that provider — if it is a local model, the image never leaves this server; if it is a cloud service, the image is sent to that company.');
            case 'custom':
                return t('budget', 'The receipt image is sent from this server to the endpoint below, along with the API key if you set one. Nothing else is sent: no account names, balances, or other transactions. If the endpoint is a machine on your own network, the image never leaves your network.');
            case 'relay':
                return t('budget', 'The receipt image is sent from this server to Otherworld\'s hosted service, which reads it and returns the figures. Images are processed and discarded, not stored or used for training. Nothing else is sent: no account names, balances, or other transactions.');
            default:
                return '';
        }
    }

    async saveOcrSettings(overrides = null) {
        const ocr = overrides || {
            provider: document.getElementById('setting-ocr-provider').value,
            endpoint: document.getElementById('setting-ocr-endpoint').value.trim(),
            model: document.getElementById('setting-ocr-model').value.trim(),
        };

        // An untouched key field means "keep the stored one", so it is only
        // sent when the admin actually typed something. Trimmed, because the
        // server trims too and a whitespace-only value would arrive there as
        // the empty string — which is the CLEAR sentinel. A stray space must
        // not delete a credential the deliberate path guards with a confirm.
        if (!overrides) {
            const typed = document.getElementById('setting-ocr-api-key').value;
            if (typed.trim() !== '') ocr.apiKey = typed;
        }

        try {
            // An error body is not always JSON (a maintenance-mode page, a
            // proxy 502); apiFetch keeps the translated message for those.
            const body = await apiFetch('/apps/budget/api/admin/settings', {
                method: 'PUT',
                body: { ocr },
                errorMessage: t('budget', 'Failed to save admin settings'),
            });

            this.ocrState = {
                apiKeySet: !!body.ocr?.apiKeySet,
                nextcloudAiAvailable: !!body.ocr?.nextcloudAiAvailable,
                relayBillingBase: body.ocr?.relayBillingBase
                    || this.ocrState?.relayBillingBase
                    || 'https://api.otherworld.dev/billing',
            };
            document.getElementById('setting-ocr-api-key').value = '';
            this.renderOcrFields();

            showSuccess(body.ocr?.configured
                ? t('budget', 'Receipt scanning is on')
                : t('budget', 'Receipt scanning settings saved'));
        } catch (error) {
            showError(error.message || t('budget', 'Failed to save admin settings'));
        }
    }

    async populateSettings(settings) {
        // Populate each setting input
        Object.keys(settings).forEach(key => {
            const element = document.getElementById(`setting-${key.replace(/_/g, '-')}`);

            if (!element) return;

            const value = settings[key];

            if (element.type === 'checkbox') {
                element.checked = value === 'true' || value === true;
            } else {
                element.value = value;
            }
        });

        this.syncAmountColourControls();
        this.syncBillsOnTopControls();
    }

    /** What bills on top (#507) puts out of use, and what it needs. */
    syncBillsOnTopControls() {
        const onTop = !!document.getElementById('setting-budget-bills-on-top')?.checked;
        const fromBills = document.getElementById('setting-budget-from-bills');
        if (fromBills) fromBills.disabled = onTop;
        const counting = document.getElementById('budget-bills-counting-item');
        if (counting) counting.style.display = onTop ? '' : 'none';
    }

    /**
     * "Browse…" next to a folder setting opens Nextcloud's own folder
     * picker, so the path never has to be typed (#352). The picker returns
     * an absolute Files path; the setting is stored relative to the root.
     * Bound once — this view's DOM is permanent.
     */
    setupFolderPicker(buttonId, inputId, title, fallback) {
        const btn = document.getElementById(buttonId);
        const input = document.getElementById(inputId);
        if (!btn || !input || btn.dataset.bound) return;
        btn.dataset.bound = '1';

        btn.addEventListener('click', () => {
            const current = input.value.trim() || fallback;
            OC.dialogs.filepicker(
                title,
                (path) => {
                    input.value = String(path || '').replace(/^\/+|\/+$/g, '');
                    // Setting the value from script fires no change event, and
                    // settings save on change.
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                },
                false,
                'httpd/unix-directory',
                true,
                OC.dialogs.FILEPICKER_TYPE_CHOOSE,
                '/' + current
            );
        });
    }

    setupReceiptFolderPicker() {
        this.setupFolderPicker('setting-receipt-folder-browse', 'setting-receipt-folder', t('budget', 'Select receipts folder'), 'Budget/Receipts');
    }

    setupImportFolderPicker() {
        this.setupFolderPicker('setting-import-folder-browse', 'setting-import-folder', t('budget', 'Select import folder'), 'Budget/Import');
    }

    /**
     * Each setting saves the moment it changes, as Nextcloud's own settings
     * do. There used to be one Save button at the top of an eleven-section
     * page, so a change made near the bottom was easy to leave unsaved.
     * Bound once: this view's DOM is permanent.
     */
    setupAutoSave() {
        const view = document.getElementById('settings-view');
        if (!view || view.dataset.autosaveBound) return;
        view.dataset.autosaveBound = '1';

        view.addEventListener('change', (e) => {
            // The colour pickers carry no setting-input class: four of them
            // make one setting, so they save through the hidden input.
            if (e.target.closest('.amount-color-picker')) {
                this.onAmountColourPickerChange();
                return;
            }
            const el = e.target.closest('.setting-input');
            if (!el) return;
            // The preview is the only feedback these controls give, so it
            // follows the change at once rather than waiting for the save.
            if (SettingsModule.PREVIEW_INPUTS.includes(el.id)) this.updateNumberFormatPreview();
            if (el.id === 'setting-amount-color-scheme') this.syncAmountColourControls();
            if (el.id === 'setting-budget-bills-on-top') this.syncBillsOnTopControls();
            this.saveSetting(el);
        });

        // A colour picker fires input all the while it is dragged and change
        // only when it closes; the preview follows the drag, the save waits.
        view.addEventListener('input', (e) => {
            if (!e.target.closest('.amount-color-picker')) return;
            this.updateAmountColourPreview();
            this.updateAmountColourWarnings();
        });
    }

    /** Controls the number format preview is drawn from. */
    static PREVIEW_INPUTS = [
        'setting-number-format-decimals',
        'setting-number-format-decimal-sep',
        'setting-number-format-thousands-sep',
        'setting-default-currency',
    ];

    /** Scroll to a section from the jump list at the top of the page. */
    setupJumpList() {
        const nav = document.querySelector('.settings-jump');
        if (!nav || nav.dataset.bound) return;
        nav.dataset.bound = '1';

        nav.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-target]');
            const section = btn && document.getElementById(btn.dataset.target);
            if (!section) return;
            section.scrollIntoView({ behavior: 'smooth', block: 'start' });
            const heading = section.querySelector('h3');
            if (heading) {
                heading.setAttribute('tabindex', '-1');
                heading.focus({ preventScroll: true });
            }
        });
    }

    /** Key and value of one setting control, as gatherSettings() reads them. */
    settingEntry(element) {
        const key = element.id.replace('setting-', '').replace(/-/g, '_');
        const value = element.type === 'checkbox'
            ? (element.checked ? 'true' : 'false')
            : element.value;
        return [key, value];
    }

    /**
     * One save in flight per setting. Arrowing through a select or toggling a
     * checkbox twice fires several changes; sent side by side, their replies
     * could land in any order and leave the stored value (and this.settings)
     * on an older choice. A change made while a save is running is sent once
     * that save finishes, and only if it differs from what was just stored.
     */
    saveSetting(element) {
        const [key] = this.settingEntry(element);
        this.savesInFlight = this.savesInFlight || {};
        const running = this.savesInFlight[key];
        if (running) {
            running.element = element;
            running.again = true;
            return running.promise;
        }

        const slot = { element, again: false };
        this.savesInFlight[key] = slot;
        slot.promise = (async () => {
            try {
                let first = true;
                while (first || slot.again) {
                    const [, value] = this.settingEntry(slot.element);
                    if (!first && value === String(this.settings?.[key])) break;
                    first = false;
                    slot.again = false;
                    await this.sendSetting(slot.element, slot);
                }
            } finally {
                delete this.savesInFlight[key];
            }
        })();
        return slot.promise;
    }

    async sendSetting(element, slot) {
        const [key, value] = this.settingEntry(element);
        const item = element.closest('.setting-item') || element.parentElement;

        try {
            const result = await apiFetch('/apps/budget/api/settings', {
                method: 'PUT',
                body: { [key]: value },
                errorMessage: t('budget', 'Failed to save settings'),
            });
            // The server may normalise a value (the receipts folder does).
            const saved = result?.settings?.[key] ?? value;
            // A newer change is queued; leave the control showing it.
            if (!slot.again && element.type !== 'checkbox' && saved !== value) element.value = saved;

            this.settings[key] = saved;
            this.applySettingSideEffects({ [key]: saved });
            this.flashSaved(item);
            // A moved import folder leaves the files already in its
            // subfolders where they are (#425)
            const notice = key === 'import_folder' ? leftAloneNotice(result?.importFolderLeftAlone) : '';
            if (notice) showInfo(notice);
        } catch (error) {
            console.error('Error saving setting:', key, error);
            showError(error.message || t('budget', 'Failed to save settings'));
            // A newer change is queued and will be sent next; don't undo it.
            if (slot.again) return;
            // Put the control back to what is actually stored.
            const stored = this.settings?.[key];
            if (stored !== undefined) {
                if (element.type === 'checkbox') {
                    element.checked = stored === 'true' || stored === true;
                } else {
                    element.value = stored;
                }
                if (key === 'amount_color_custom') this.syncAmountColourControls();
            }
        }
    }

    /** What a changed setting has to refresh elsewhere in the app. */
    applySettingSideEffects(changed) {
        this.updateAccountFormDefaults(changed);
        if ('amount_color_scheme' in changed || 'amount_color_custom' in changed) {
            applyAmountColours(this.settings.amount_color_scheme, this.settings.amount_color_custom);
        }
        if ('date_format' in changed || 'first_day_of_week' in changed) {
            initDatePickers(this.app.settings);
        }
    }

    /** A brief "Saved" beside the setting that was just stored. */
    flashSaved(item) {
        if (!item) return;
        let note = item.querySelector(':scope > .setting-saved');
        if (!note) {
            note = document.createElement('span');
            note.className = 'setting-saved';
            note.setAttribute('role', 'status');
            item.appendChild(note);
        }
        note.textContent = t('budget', 'Saved');
        note.classList.add('visible');
        clearTimeout(note._timer);
        note._timer = setTimeout(() => note.classList.remove('visible'), 2000);
    }

    async saveSettings() {
        try {
            const settings = this.gatherSettings();

            await apiFetch('/apps/budget/api/settings', { method: 'PUT', body: settings });
            showSuccess(t('budget', 'Settings saved successfully'));

            // Update stored settings to apply immediately
            Object.assign(this.settings, settings);

            // Update account form currency default if needed
            this.updateAccountFormDefaults(settings);

            // Re-initialize date pickers with updated format
            initDatePickers(this.app.settings);

            // Reload current view to apply setting changes (e.g., date format)
            if (this.app.reloadCurrentView) {
                this.app.reloadCurrentView();
            }
        } catch (error) {
            console.error('Error saving settings:', error);
            showError(t('budget', 'Failed to save settings'));
        }
    }

    gatherSettings() {
        const settingElements = document.querySelectorAll('.setting-input');
        const settings = {};

        settingElements.forEach(element => {
            const key = element.id.replace('setting-', '').replace(/-/g, '_');

            if (element.type === 'checkbox') {
                settings[key] = element.checked ? 'true' : 'false';
            } else {
                settings[key] = element.value;
            }
        });

        return settings;
    }

    async resetSettings() {
        if (!await confirmDialog(t('budget', 'Are you sure you want to reset all settings to defaults? This action cannot be undone.'), { destructive: true })) {
            return;
        }

        try {
            const result = await apiFetch('/apps/budget/api/settings/reset', { method: 'POST' });
            await this.populateSettings(result.defaults);
            // The rest of the app reads these, not the form.
            Object.assign(this.settings, result.defaults);
            this.applySettingSideEffects(result.defaults);
            this.updateNumberFormatPreview();
            showSuccess(t('budget', 'Settings reset to defaults'));
        } catch (error) {
            console.error('Error resetting settings:', error);
            showError(t('budget', 'Failed to reset settings'));
        }
    }

    updateNumberFormatPreview() {
        const decimals = parseInt(document.getElementById('setting-number-format-decimals')?.value || '2');
        const decimalSep = document.getElementById('setting-number-format-decimal-sep')?.value || '.';
        const thousandsSep = document.getElementById('setting-number-format-thousands-sep')?.value ?? ',';
        const defaultCurrency = document.getElementById('setting-default-currency')?.value || 'USD';

        // Get currency symbol
        const currencySymbols = {
            'USD': '$', 'CAD': 'C$', 'MXN': 'MX$', 'BRL': 'R$',
            'ARS': 'AR$', 'CLP': 'CL$', 'COP': 'CO$', 'PEN': 'S/',
            'EUR': '€', 'GBP': '£', 'CHF': 'CHF', 'SEK': 'kr',
            'NOK': 'kr', 'DKK': 'kr', 'PLN': 'zł', 'CZK': 'Kč',
            'HUF': 'Ft', 'RON': 'lei', 'MKD': 'ден', 'UAH': '₴', 'ISK': 'kr',
            'RUB': '₽', 'BYN': 'Br', 'TRY': '₺', 'JPY': '¥', 'CNY': '¥',
            'KRW': '₩', 'INR': '₹', 'IDR': 'Rp', 'THB': '฿',
            'PHP': '₱', 'MYR': 'RM', 'VND': '₫', 'TWD': 'NT$',
            'SGD': 'S$', 'HKD': 'HK$', 'PKR': 'Rs', 'BDT': '৳',
            'AUD': 'A$', 'NZD': 'NZ$', 'AED': 'AED', 'SAR': 'SAR',
            'QAR': 'QAR', 'JOD': 'JOD',
            'ILS': '₪', 'EGP': 'E£', 'NGN': '₦', 'KES': 'KSh',
            'ZAR': 'R',
        };
        const symbol = currencySymbols[defaultCurrency] || '$';

        // Format number 1234.56
        const testNumber = 1234.56;
        const parts = testNumber.toFixed(decimals).split('.');
        const integerPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSep);
        const decimalPart = decimals > 0 ? decimalSep + parts[1] : '';

        const formatted = symbol + integerPart + decimalPart;

        const previewElement = document.getElementById('number-format-preview');
        if (previewElement) {
            previewElement.textContent = formatted;
        }
    }

    /** The four custom-colour pickers, keyed as the stored JSON is. */
    static AMOUNT_COLOUR_PICKERS = {
        lightPositive: 'amount-color-light-positive',
        lightNegative: 'amount-color-light-negative',
        darkPositive: 'amount-color-dark-positive',
        darkNegative: 'amount-color-dark-negative',
    };

    /** Smallest contrast ratio a text colour should have on its background (WCAG AA). */
    static AMOUNT_COLOUR_MIN_CONTRAST = 4.5;

    /**
     * What each picker's colour is read against: the light theme's white, and
     * both dark-theme surfaces (the page and the raised cards on it).
     */
    static AMOUNT_COLOUR_BACKGROUNDS = {
        lightPositive: ['#ffffff'],
        lightNegative: ['#ffffff'],
        darkPositive: ['#171717', '#292929'],
        darkNegative: ['#171717', '#292929'],
    };

    /** The pickers' current colours, lowercase, keyed as the stored JSON is. */
    readAmountColourPickers() {
        const colours = {};
        for (const [key, id] of Object.entries(SettingsModule.AMOUNT_COLOUR_PICKERS)) {
            colours[key] = (document.getElementById(id)?.value || '').toLowerCase();
        }
        return colours;
    }

    /**
     * Bring the colour controls in line with the stored setting: pickers from
     * the hidden JSON (the preset's colours when it is missing or unusable),
     * the custom rows only for Custom, then the warnings and the preview.
     */
    syncAmountColourControls() {
        const scheme = document.getElementById('setting-amount-color-scheme')?.value;
        const stored = parseCustom(document.getElementById('setting-amount-color-custom')?.value);
        const preset = {
            lightPositive: COLORBLIND.light.positive,
            lightNegative: COLORBLIND.light.negative,
            darkPositive: COLORBLIND.dark.positive,
            darkNegative: COLORBLIND.dark.negative,
        };
        const colours = stored ?? preset;
        for (const [key, id] of Object.entries(SettingsModule.AMOUNT_COLOUR_PICKERS)) {
            const picker = document.getElementById(id);
            if (picker) picker.value = colours[key];
        }

        const rows = document.getElementById('amount-color-custom-rows');
        if (rows) rows.hidden = scheme !== 'custom';

        this.updateAmountColourWarnings();
        this.updateAmountColourPreview();
    }

    /** A picker closed on a colour: store it, show how it reads, save it. */
    onAmountColourPickerChange() {
        const hidden = document.getElementById('setting-amount-color-custom');
        if (!hidden) return;
        hidden.value = JSON.stringify(this.readAmountColourPickers());
        this.updateAmountColourWarnings();
        this.updateAmountColourPreview();
        this.saveSetting(hidden);
    }

    /**
     * Flag a picker whose colour is hard to read. Only a warning: the choice
     * stays the user's and is saved either way.
     */
    updateAmountColourWarnings() {
        const colours = this.readAmountColourPickers();
        for (const [key, id] of Object.entries(SettingsModule.AMOUNT_COLOUR_PICKERS)) {
            const warning = document.getElementById(id)?.parentElement
                ?.querySelector('.amount-color-contrast-warning');
            if (!warning) continue;
            const hard = SettingsModule.AMOUNT_COLOUR_BACKGROUNDS[key].some(
                (background) => contrastRatio(colours[key], background) < SettingsModule.AMOUNT_COLOUR_MIN_CONTRAST,
            );
            warning.hidden = !hard;
        }
    }

    /**
     * Draw the preview from the controls as they are now, without saving. The
     * preview's own variables stand in for the scheme (the page's stylesheet
     * only follows what is saved), in the colours of the theme being viewed.
     * Under Default nothing is set, so it shows the app's own colours.
     */
    updateAmountColourPreview() {
        const preview = document.getElementById('amount-color-preview');
        if (!preview) return;

        const scheme = document.getElementById('setting-amount-color-scheme')?.value;
        const resolved = resolveScheme(scheme, JSON.stringify(this.readAmountColourPickers()));
        const colours = resolved ? resolved[isDarkTheme() ? 'dark' : 'light'] : null;

        for (const [property, kind] of [['--budget-color-positive', 'positive'], ['--budget-color-negative', 'negative']]) {
            if (colours) {
                preview.style.setProperty(property, colours[kind]);
            } else {
                preview.style.removeProperty(property);
            }
        }
    }

    updateAccountFormDefaults(settings) {
        // Update default currency in account form when it opens
        if (settings.default_currency) {
            const accountCurrencySelect = document.getElementById('account-currency');
            if (accountCurrencySelect && !accountCurrencySelect.value) {
                accountCurrencySelect.value = settings.default_currency;
            }
        }
    }


    // Factory Reset methods
    setupFactoryResetEventListeners() {
        const factoryResetBtn = document.getElementById('factory-reset-btn');
        const factoryResetModal = document.getElementById('factory-reset-modal');
        const factoryResetInput = document.getElementById('factory-reset-confirm-input');
        const factoryResetConfirmBtn = document.getElementById('factory-reset-confirm-btn');
        const modalCloseButtons = factoryResetModal ? factoryResetModal.querySelectorAll('.close-btn') : [];

        // Open modal
        if (factoryResetBtn) {
            factoryResetBtn.addEventListener('click', () => {
                this.openFactoryResetModal();
            });
        }

        // Enable/disable confirm button based on input value
        if (factoryResetInput && factoryResetConfirmBtn) {
            factoryResetInput.addEventListener('input', (e) => {
                // User must type exactly "DELETE" (case-sensitive)
                factoryResetConfirmBtn.disabled = e.target.value !== 'DELETE';
            });
        }

        // Confirm button
        if (factoryResetConfirmBtn) {
            factoryResetConfirmBtn.addEventListener('click', () => {
                this.executeFactoryReset();
            });
        }

        // Close modal buttons
        modalCloseButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                this.closeFactoryResetModal();
            });
        });

        // Close modal on background click
        if (factoryResetModal) {
            factoryResetModal.addEventListener('click', (e) => {
                if (e.target === factoryResetModal) {
                    this.closeFactoryResetModal();
                }
            });
        }
    }

    openFactoryResetModal() {
        const modal = document.getElementById('factory-reset-modal');
        const input = document.getElementById('factory-reset-confirm-input');
        const confirmBtn = document.getElementById('factory-reset-confirm-btn');

        if (modal) {
            // Reset input and button state
            if (input) {
                input.value = '';
                input.focus(); // Auto-focus the input field
            }
            if (confirmBtn) confirmBtn.disabled = true;

            modal.style.display = 'flex';
            modal.setAttribute('aria-hidden', 'false');
        }
    }

    closeFactoryResetModal() {
        const modal = document.getElementById('factory-reset-modal');
        if (modal) {
            modal.style.display = 'none';
            modal.setAttribute('aria-hidden', 'true');
        }
    }

    async executeFactoryReset() {
        try {
            // Show loading state
            const confirmBtn = document.getElementById('factory-reset-confirm-btn');
            if (confirmBtn) {
                confirmBtn.disabled = true;
                confirmBtn.innerHTML = '<span class="icon-loading-small" aria-hidden="true"></span> ' + t('budget', 'Deleting...');
            }

            await apiFetch('/apps/budget/api/setup/factory-reset', {
                method: 'POST',
                body: { confirmed: true },
                errorMessage: t('budget', 'Factory reset failed'),
            });

            // Close modal
            this.closeFactoryResetModal();

            // Show success message
            showSuccess(t('budget', 'Factory reset completed successfully. All data has been deleted.'));

            // Reload the page to show empty state
            setTimeout(() => {
                window.location.reload();
            }, 1500);

        } catch (error) {
            console.error('Factory reset error:', error);

            // Reset button state
            const confirmBtn = document.getElementById('factory-reset-confirm-btn');
            if (confirmBtn) {
                confirmBtn.disabled = false;
                confirmBtn.innerHTML = '<span class="icon-delete" aria-hidden="true"></span> ' + t('budget', 'Delete Everything');
            }

            showError(error.message || t('budget', 'Failed to perform factory reset'));
        }
    }
}
