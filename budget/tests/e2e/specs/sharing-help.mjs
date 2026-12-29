import { dates } from '../lib/app.mjs';
import { maker } from './reports-help.mjs';

/** One of everything that can be shared, owned by the file's own user. */
export const seedShared = async (api) => {
    const make = maker(api);
    await api.put('/api/settings', { default_currency: 'GBP' });
    const joint = await make.account('Joint', { openingBalance: 1000 });
    const pot = await make.account('Pot', { type: 'savings', openingBalance: 500 });
    const secret = await make.account('Secret', { openingBalance: 77 });
    const food = await make.category('Food');
    const hidden = await make.category('Hidden');
    const pay = await make.category('Pay', 'income');
    const shop = await make.tx(joint, dates.today(), -40, 'Shop', { categoryId: food.id });
    const gift = await make.tx(secret, dates.today(), -7, 'Gift', { categoryId: hidden.id });
    const bill = await api.post('/api/bills', { name: 'Rent', amount: 300, accountId: joint.id, frequency: 'monthly', dueDay: Number(dates.day(3).slice(8)), startDate: dates.day(3), createTransaction: false });
    const income = await api.post('/api/recurring-income', { name: 'Wage', amount: 900, accountId: joint.id, categoryId: pay.id, frequency: 'monthly', expectedDay: Number(dates.day(4).slice(8)), startDate: dates.day(4) });
    const goal = await api.post('/api/savings-goals', { name: 'Trip', targetAmount: 1000, currentAmount: 250 });
    const project = await api.post('/api/projects', { name: 'Feast', categoryId: food.id, totalAmount: 200, startDate: dates.day(-5) });
    const rule = await api.post('/api/import-rules', { name: 'Shops', pattern: 'shop', field: 'description', matchType: 'contains', priority: 1 });
    return { joint, pot, secret, food, hidden, pay, shop, gift, bill, income, goal, project, rule };
};

/** What each kind of item is called in a share, and which one the seed made */
export const SHARED = { account: 'joint', category: 'food', bill: 'bill', recurring_income: 'income', savings_goal: 'goal', project: 'project', import_rule: 'rule' };

/** Share one of each kind with somebody, who accepts; returns the share's id. */
export const shareAll = async (owner, partner, data, permission) => {
    let [share] = (await owner.get('/api/shares/outgoing')).filter((s) => s.sharedWithUserId === partner.user);
    if (share && share.status !== 'accepted') {
        await owner.del(`/api/shares/${share.id}`);
        share = null;
    }
    if (!share) {
        share = await owner.post('/api/shares', { sharedWithUserId: partner.user });
        await partner.post(`/api/shares/${share.id}/accept`);
    }
    for (const [type, name] of Object.entries(SHARED)) {
        const level = permission === 'full' && ['account', 'import_rule'].includes(type) ? 'write' : permission;
        await owner.put(`/api/shares/${share.id}/items/${type}`, { entityIds: [data[name].id], permission: level });
    }
    return share.id;
};

/** Everything the owner has that a partner could spoil, to compare before and after */
export const everything = async (api) => {
    const all = {};
    for (const path of ['accounts', 'categories', 'bills', 'recurring-income', 'savings-goals', 'projects', 'import-rules', 'transactions?limit=200']) all[path] = await api.get(`/api/${path}`);
    // Times of the last look or change are not what this is about
    return JSON.parse(JSON.stringify(all, (key, value) => (/updated|lastRun/i.test(key) ? undefined : value)));
};

/** Open a view in a partner's browser, and close the notes for a new version that cover it */
export const arrive = async (their, view) => {
    await their.open(view);
    const news = their.$('.budget-dialog .budget-dialog-confirm');
    if (await news.isVisible()) { await news.click(); await their.settle(); }
};
