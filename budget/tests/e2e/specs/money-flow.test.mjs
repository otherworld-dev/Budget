/** The Money Flow chart with a year of categories in it (#519). */
import { assert, browserTests, dates } from '../lib/app.mjs';
import { maker } from './reports-help.mjs';

const SPENDING = {
    Home: [['Rent', 9600], ['Electricity', 840], ['Water', 410], ['Internet', 360], ['Repairs', 275]],
    Food: [['Groceries', 4200], ['Eating out', 1150], ['Work lunches', 620], ['Coffee', 240]],
    Transport: [['Fuel', 1300], ['Train', 480], ['Parking', 95], ['Car insurance', 520], ['Servicing', 310]],
    Health: [['Dentist', 180], ['Pharmacy', 130], ['Gym', 420]],
    Fun: [['Cinema', 140], ['Games', 260], ['Books', 115], ['Concerts', 330], ['Streaming', 190]],
    Children: [['School trips', 220], ['Clothes', 540], ['Toys', 160]],
    Gifts: [['Birthdays', 210], ['Christmas', 480]],
};
const ALONE = [['Holiday', 2400], ['Haircuts', 190], ['Donations', 150], ['Bank fees', 24], ['Stationery', 12], ['Postage', 9]];

const app = browserTests('moneyflow', {
    seed: async (api) => {
        const make = maker(api);
        await api.put('/api/settings', { default_currency: 'GBP' });
        const current = await make.account('Current', { openingBalance: 1000 });
        const day = `${dates.month(-1)}-10`;
        for (const [name, amount] of [['Salary', 27000], ['Interest', 85], ['Side job', 2400]]) {
            await make.tx(current, day, amount, name, { categoryId: (await make.category(name, 'income')).id });
        }
        for (const [name, below] of Object.entries(SPENDING)) {
            const parent = await make.category(name);
            for (const [child, amount] of below) {
                await make.tx(current, day, -amount, child, { categoryId: (await make.category(child, 'expense', { parentId: parent.id })).id });
            }
        }
        for (const [name, amount] of ALONE) await make.tx(current, day, -amount, name, { categoryId: (await make.category(name)).id });
    },
});

/** Every name on the chart with where it was last drawn, and how big the chart is */
const chart = async () => {
    await app.settle();
    await app.page.waitForTimeout(3500); // the bands are drawn in one after the other
    return app.page.evaluate(() => {
        const canvas = document.getElementById('report-moneyflow-chart');
        const box = canvas.getBoundingClientRect();
        const names = {};
        for (const { text, x, y, align, width, size } of Object.values(window.drawnNames || {})) {
            names[text.split(' — ')[0]] = { y, size, left: align === 'right' ? x - width : x, right: align === 'right' ? x : x + width };
        }
        return { names, width: box.width, height: box.height, dpr: canvas.width / box.width };
    });
};

const open = async (page) => {
    await page.evaluate(() => {
        window.drawnNames = {};
        const fillText = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
            if (this.canvas.id === 'report-moneyflow-chart') {
                window.drawnNames[text] = { text, x, y, align: this.textAlign, width: this.measureText(text).width, size: parseFloat(this.font) };
            }
            return fillText.call(this, text, x, y, ...rest);
        };
    });
    await app.view('reports');
    await page.selectOption('#report-type', 'moneyflow');
    await page.selectOption('#report-period-preset', 'last-3-months');
    await app.click('#generate-report-btn');
};

/** No two names on top of each other, and all of them on the chart */
const readable = ({ names, width, height }) => {
    const list = Object.entries(names);
    assert.ok(list.length >= 40, `${list.length} names drawn`);
    for (const [name, a] of list) {
        assert.ok(a.left >= 0 && a.right <= width + 1 && a.y > 0 && a.y < height, `${name} is on the chart`);
        for (const [other, b] of list) {
            if (name >= other || a.left >= b.right || b.left >= a.right) continue;
            assert.ok(Math.abs(a.y - b.y) >= a.size, `${name} and ${other} run into each other`);
        }
    }
};
const order = ({ names }, ...wanted) => wanted.sort((a, b) => names[a].y - names[b].y);

app.feature('money flow keeps every name apart with a lot of categories', ['reports.moneyflow'], async ({ page, shot }) => {
    await open(page);
    const drawn = await chart();
    readable(drawn);
    const ys = Object.values(drawn.names).map((n) => n.y);
    assert.ok(Math.max(...ys) > drawn.height * 0.85, 'the chart uses its whole height');
    assert.deepEqual(order(drawn, 'Coffee', 'Rent', 'Surplus', 'Groceries', 'Postage'), ['Rent', 'Groceries', 'Coffee', 'Postage', 'Surplus']);
    await page.setViewportSize({ width: 1400, height: 1700 });
    await chart();
    await page.locator('#report-moneyflow').scrollIntoViewIfNeeded();
    await shot('normal');
    await page.setViewportSize({ width: 1400, height: 950 });
});

app.feature('money flow can be sorted, spaced and zoomed, and remembers it', ['reports.moneyflow'], async ({ page, shot }) => {
    const before = await chart();
    await page.selectOption('#moneyflow-order', 'alpha');
    const sorted = await chart();
    readable(sorted);
    assert.deepEqual(order(sorted, 'Rent', 'Electricity', 'Books', 'Surplus'), ['Books', 'Electricity', 'Rent', 'Surplus']);

    await page.selectOption('#moneyflow-spacing', 'wide');
    const wide = await chart();
    readable(wide);
    assert.ok(wide.height > before.height * 1.3, 'wide spacing makes it taller');

    await app.click('#moneyflow-zoom-in');
    await app.click('#moneyflow-zoom-in');
    assert.equal((await app.text('#moneyflow-zoom-reset')).trim(), '150%');
    const zoomed = await chart();
    readable(zoomed);
    assert.equal(zoomed.names.Rent.size, 18, 'the names grow too');
    assert.ok(zoomed.width > before.width * 1.4, 'and it scrolls sideways');
    await shot('zoomed');

    await page.reload();
    await open(page);
    assert.equal(await page.inputValue('#moneyflow-order'), 'alpha');
    assert.equal(await page.inputValue('#moneyflow-spacing'), 'wide');
    await app.click('#moneyflow-zoom-reset');
    await page.selectOption('#moneyflow-spacing', 'compact');
    readable(await chart());
});

app.feature('money flow on a phone scrolls sideways', ['reports.moneyflow'], async ({ page, shot }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const drawn = await chart();
    readable(drawn);
    assert.ok(drawn.width > 500, 'wide enough to read');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the page itself does not');
    await page.locator('#moneyflow-controls').evaluate((el) => el.scrollIntoView());
    await shot('phone');
});
