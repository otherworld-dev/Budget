/** What the import and rule tests have in common. */

/** One account's rows as "date amount description", oldest first, signs as money moves. `show` gets the row and its tags. */
export const ledger = async (api, account, show = (t) => t.description) => {
    const { transactions, tags } = await api.get(`/api/transactions?accountId=${account.id}&limit=500`);
    return transactions
        .map((t) => `${t.date} ${t.type === 'debit' ? '-' : ''}${Number(t.amount).toFixed(2)} ${show(t, tags[t.id] || []) ?? ''}`.trim())
        .sort();
};

export const balance = async (api, account) => Number((await api.get('/api/accounts')).find((a) => a.id === account.id).balance);

/** YYYY-MM-DD written another way: as('DD.MM.YYYY', date) */
export const as = (pattern, date) => {
    const [y, m, d] = date.split('-');
    return pattern.replace('YYYY', y).replace('YY', y.slice(2)).replace('MM', m).replace('DD', d);
};

/** The import wizard, driven as a user does. */
export const wizard = (app) => {
    const visible = (rows) => rows.filter((tr) => tr.checkVisibility())
        .map((tr) => [...tr.cells].filter((c) => c.checkVisibility()).map((c) => c.innerText.replace(/\s+/g, ' ').trim()));
    const it = {
        /** Pick a file; ends on the mapping step */
        choose: async (name, content) => {
            await app.view('import');
            await app.$('#import-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });
            await app.$('#import-step-2.active').waitFor();
            await app.settle();
        },
        next: async () => { await app.click('#next-step-btn'); await app.$('#import-step-3.active').waitFor(); },
        /** Choose the account by its name, which runs the preview */
        into: async (name) => {
            const value = await app.$('#import-account option', { hasText: name }).first().getAttribute('value');
            await app.$('#import-account').selectOption(value);
            await app.settle();
        },
        /** Tick just these columns for Description, Notes, Vendor or Reference */
        tick: async (field, columns) => {
            const box = app.$(`#map-${field}`);
            await box.locator('.custom-multiselect-toggle').click();
            for (const option of await box.locator('.custom-multiselect-option').all()) {
                await option.locator('input').setChecked(columns.includes((await option.innerText()).trim()));
            }
            await app.page.keyboard.press('Escape');
        },
        /** What the mapping boxes are set to, by their labels */
        mapped: (field) => app.$(`#map-${field}`).evaluate((el) => (el.tagName === 'SELECT'
            ? el.selectedOptions[0]?.value && el.selectedOptions[0].text
            : el.querySelector('.custom-multiselect-summary').innerText)),
        /** The preview's visible rows as cells */
        preview: () => app.$('#preview-table tbody tr').evaluateAll(visible),
        /** [total, new, duplicates, categorized] */
        counts: async () => Promise.all(['#import-total-transactions', '#new-transactions', '#duplicate-transactions', '#categorized-transactions'].map(app.text)).then((n) => n.map(Number)),
        /** Press Import; returns the message */
        run: async () => {
            await app.$('#import-btn').click();
            const said = await app.toast(/Successfully imported/);
            await app.settle();
            return said;
        },
        /** The whole way for a file whose columns need no help */
        import: async (name, content, account) => { await it.choose(name, content); await it.next(); if (account) await it.into(account); return it.run(); },
    };
    return it;
};
