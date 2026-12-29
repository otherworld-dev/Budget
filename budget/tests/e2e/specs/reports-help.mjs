/** What the report, forecast, dashboard and sharing tests have in common. */

/** Every row of a table as its cells' text: [['Food', '£12.00'], ...] */
export const rows = async (page, table) => page.locator(`${table} tr`).evaluateAll((trs) => trs
    .filter((tr) => tr.checkVisibility())
    .map((tr) => [...tr.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim())));

export const body = (page, table) => rows(page, `${table} tbody`);

/** A CSV file as rows of cells. */
export const csv = (file) => file.body.toString('utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/)
    .map((line) => [...`${line},`.matchAll(/("(?:[^"]|"")*"|[^,]*),/g)].map((m) => m[1].replace(/^"|"$/g, '').replace(/""/g, '"')));

/** How a report names a YYYY-MM month, "Dec 2026" */
export const monthName = (ym, options = { month: 'short', year: 'numeric' }) => {
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-GB', options);
};

/** Ways to make data quickly. Amounts are always positive; type says which way. */
export const maker = (api) => ({
    account: (name, more = {}) => api.post('/api/accounts', { name, type: 'checking', currency: 'GBP', openingBalance: 0, ...more, balance: more.openingBalance ?? 0 }),
    category: (name, type = 'expense', more = {}) => api.post('/api/categories', { name, type, ...more }),
    tx: (account, date, amount, description, more = {}) => api.post('/api/transactions', {
        accountId: account.id, date, amount: Math.abs(amount), type: amount < 0 ? 'debit' : 'credit', description, ...more,
    }),
    split: (tx, parts) => api.post(`/api/transactions/${tx.id}/splits`, { splits: parts.map(([category, amount]) => ({ categoryId: category?.id ?? null, amount })) }),
    link: (a, b) => api.post(`/api/transactions/${a.id}/link/${b.id}`),
    tag: (name, color = '#336699') => api.post('/api/tags/global', { name, color }),
    setTags: (tx, tags) => api.put(`/api/transactions/${tx.id}/tags`, { tagIds: tags.map((t) => t.id) }),
});

/**
 * Collect the text the next charts draw: a chart is a picture, and this is
 * the only way to read what the user reads on it. Returns a reader.
 */
export const chartText = async (page) => {
    await page.evaluate(() => {
        if (!window.__drawn) {
            const real = CanvasRenderingContext2D.prototype.fillText;
            CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
                (window.__drawn[this.canvas.id] ??= new Set()).add(String(text));
                return real.call(this, text, ...rest);
            };
        }
        window.__drawn = {};
    });
    return (id) => page.evaluate((i) => [...(window.__drawn[i] || [])], id);
};
