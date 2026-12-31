/**
 * What a browser test works with: its own user on the test server, a real
 * browser signed in as them, and quick API calls for setting data up and
 * checking what was saved.
 *
 * Every test fails by itself on a script error in the page, or on an app
 * request answered with 4xx/5xx that it didn't say it expected.
 */
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { BASE, CACHE, occ } from './server.mjs';

const require = createRequire(import.meta.url);
const SHOTS = join(CACHE, 'shots');
const HITS = join(CACHE, 'hits');
const PASSWORD = 'e2e-Password-1';

/** Playwright from PLAYWRIGHT_CORE, node_modules, or a copy npx fetched before. */
function playwright() {
    const npx = process.env.LOCALAPPDATA
        ? join(process.env.LOCALAPPDATA, 'npm-cache/_npx')
        : join(process.env.HOME || '', '.npm/_npx');
    const cached = existsSync(npx) ? readdirSync(npx).map((d) => join(npx, d, 'node_modules/playwright-core')) : [];
    for (const place of [process.env.PLAYWRIGHT_CORE, 'playwright-core', ...cached.filter((d) => existsSync(d))]) {
        if (!place) continue;
        try { return require(place); } catch { /* try the next place */ }
    }
    throw new Error('playwright-core was not found: run "npm i --no-save playwright-core" or set PLAYWRIGHT_CORE');
}

/** An installed Chromium, newest first; Playwright's own one if there is none. */
function browserPath() {
    if (process.env.E2E_BROWSER) return process.env.E2E_BROWSER;
    const home = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : join(process.env.HOME || '', '.cache/ms-playwright');
    if (!existsSync(home)) return undefined;
    for (const dir of readdirSync(home).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse()) {
        for (const sub of readdirSync(join(home, dir))) {
            for (const exe of ['chrome-headless-shell.exe', 'chrome-headless-shell', 'headless_shell']) {
                const path = join(home, dir, sub, exe);
                if (existsSync(path)) return path;
            }
        }
    }
    return undefined;
}

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Dates as the tests need them: they must pass on any day of any month. */
export const dates = {
    today: () => iso(new Date()),
    /** Days from today; negative is in the past */
    day: (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); },
    /** A day in the month n months from this one */
    inMonth: (n, day = 1) => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth() + n, day)); },
    /** YYYY-MM, n months from this one */
    month: (n = 0) => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth() + n, 1)).slice(0, 7); },
};

function recordHit(file, via, method, url) {
    const path = new URL(url).pathname.replace(/^\/index\.php/, '');
    const app = path.match(/^\/(?:apps|ocs\/v[12]\.php\/apps)\/budget(\/.*)?$/);
    if (app) appendFileSync(file, JSON.stringify({ via, ocs: path.startsWith('/ocs/'), method, path: app[1] || '/' }) + '\n');
}

/** Calls to the app outside the browser, as one user. */
export function apiFor(user, password = PASSWORD, hitsFile = null) {
    const send = async (method, path, body, { raw = false, form = null, headers = {} } = {}) => {
        const url = path.startsWith('/ocs/') ? BASE + path : `${BASE}/index.php/apps/budget${path}`;
        const response = await fetch(url, {
            method,
            headers: {
                Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
                'OCS-APIRequest': 'true', Accept: 'application/json',
                ...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }), ...headers,
            },
            body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
        });
        if (hitsFile) recordHit(hitsFile, 'api', method, url);
        if (raw) return response;
        const text = await response.text();
        if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 400)}`);
        try { return JSON.parse(text); } catch { return text; }
    };
    return {
        user,
        password,
        get: (p, o) => send('GET', p, undefined, o),
        post: (p, b = {}, o = {}) => send('POST', p, b, o),
        put: (p, b = {}, o = {}) => send('PUT', p, b, o),
        patch: (p, b = {}, o = {}) => send('PATCH', p, b, o),
        del: (p, b, o) => send('DELETE', p, b, o),
    };
}

/**
 * Start a test file: its user, browser and page.
 *
 * @param {string} area short name of the file; the user is named after it
 * @param {object} [options]
 * @param {(api: object, ctx: object) => Promise<object|void>} [options.seed]
 *   sets data up before the browser opens; what it returns is app.data
 * @param {string[]} [options.others] more users, reached with app.as(name)
 * @param {boolean} [options.admin] sign in as the server's administrator
 * @param {boolean} [options.fresh] leave the first-run checklist alone
 */
export function browserTests(area, options = {}) {
    const stamp = Date.now().toString(36);
    const app = { data: {}, area };
    const problems = [];
    let expected = [];
    let browser;
    let pending = 0;
    let lastRequest = 0;
    const hits = join(HITS, `${area}-${stamp}.jsonl`);

    const makeUser = async (name) => {
        const id = `${area}-${name}-${stamp}`;
        const add = () => occ('user:add', '--password-from-env', '--display-name', `${name} ${area}`, id, { env: { OC_PASS: PASSWORD } });
        // Two test files making a user at the same moment can trip Nextcloud's
        // own file cache on PostgreSQL
        await add().catch(async () => {
            await new Promise((r) => setTimeout(r, 1500));
            await occ('user:delete', id).catch(() => {});
            await add();
        });
        await occ('user:setting', id, 'settings', 'email', `${id}@example.org`);
        return account(id, PASSWORD);
    };

    // An app password for the calls: checking a full password takes most of a second
    const account = async (id, password) => {
        const token = (await occ('user:auth-tokens:add', '--password-from-env', id, { env: { NC_PASS: password } })).trim().split('\n').pop().trim();
        return Object.assign(apiFor(id, token, hits), { password });
    };

    const watch = (page) => {
        page.setDefaultTimeout(15000);
        page.on('pageerror', (e) => problems.push(`Script error: ${e.stack || e.message}`));
        page.on('request', (r) => { if (r.url().includes('/budget/')) { pending++; lastRequest = Date.now(); recordHit(hits, 'ui', r.method(), r.url()); } });
        const done = (r) => { if (r.url().includes('/budget/')) { pending = Math.max(0, pending - 1); lastRequest = Date.now(); } };
        page.on('requestfinished', done);
        page.on('requestfailed', done);
        page.on('response', (r) => {
            if (r.status() < 400 || !r.url().includes('/apps/budget/')) return;
            const same = expected.filter((e) => e.status === r.status() && r.url().includes(e.url));
            if (same.length) { (same.find((e) => !e.seen) || same[0]).seen = true; return; }
            problems.push(`${r.status()} from ${r.request().method()} ${r.url()}`);
        });
    };

    const signIn = async (api, viewport = { width: 1400, height: 950 }) => {
        const context = await browser.newContext({ viewport, acceptDownloads: true, locale: 'en-GB' });
        const page = await context.newPage();
        watch(page);
        await page.goto(`${BASE}/index.php/login`);
        await page.fill('#user', api.user);
        await page.fill('#password', api.password);
        await page.press('#password', 'Enter');
        await page.waitForURL((u) => !String(u).includes('/login'), { timeout: 60000 });
        return page;
    };

    Object.assign(app, {
        /** Wait until the app has finished talking to the server. */
        settle: async (quiet = 250) => {
            const start = Date.now();
            await app.page.waitForTimeout(60);
            while (pending > 0 || Date.now() - lastRequest < quiet) {
                if (Date.now() - start > 30000) throw new Error('The page kept loading for 30 seconds');
                await app.page.waitForTimeout(40);
            }
        },
        /** Load the app again from scratch, on a view. */
        open: async (view = 'dashboard') => {
            pending = 0;
            await app.page.goto('about:blank');
            await app.page.goto(`${BASE}/index.php/apps/budget/#${view}`);
            await app.page.waitForSelector(`#${view.split(/[?/]/)[0]}-view.active`, { state: 'attached' });
            await app.settle();
        },
        /** Go to a view by its link in the side menu. */
        view: async (view) => {
            const link = app.page.locator(`#app-navigation li[data-id="${view}"] > a`);
            if (!await link.isVisible()) await app.page.locator('#app-settings-header .settings-toggle').click();
            await link.click();
            await app.page.waitForSelector(`#${view}-view.active`, { state: 'attached' });
            await app.settle();
        },
        /** A locator; app.$('#x') */
        $: (selector, opts) => app.page.locator(selector, opts),
        click: async (selector) => { await app.page.locator(selector).first().click(); await app.settle(); },
        /** The visible text of an element, white space made single. */
        text: async (selector) => (await app.page.locator(selector).first().innerText()).replace(/\s+/g, ' ').trim(),
        /** Set a date box, with or without the date picker on it. */
        setDate: async (selector, value) => {
            await app.page.locator(selector).first().evaluate((el, v) => {
                if (el._flatpickr) { el._flatpickr.setDate(v, true); return; }
                el.value = v;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            }, value);
        },
        /** Answer the app's own "are you sure" box; returns what it said. */
        confirm: async (answer = true) => {
            const box = app.page.locator('.budget-dialog').last();
            await box.waitFor();
            const said = (await box.innerText()).replace(/\s+/g, ' ').trim();
            await box.locator(answer ? '.budget-dialog-confirm' : '.budget-dialog-cancel').click();
            await app.settle();
            return said;
        },
        /** Wait for a message in the corner that matches, and clear it. */
        toast: async (pattern) => {
            const found = app.page.locator('.budget-toast', { hasText: pattern }).last();
            await found.waitFor();
            const said = await found.innerText();
            await app.page.evaluate(() => document.querySelectorAll('.budget-toast').forEach((e) => e.remove()));
            return said;
        },
        /** Say that the next matching failed request is meant to happen. */
        expectHttp: (status, url) => { expected.push({ status, url, seen: false }); },
        /** Click something that downloads; returns { name, body: Buffer }. */
        download: async (action) => {
            const [file] = await Promise.all([app.page.waitForEvent('download'), typeof action === 'string' ? app.page.locator(action).first().click() : action()]);
            const chunks = [];
            for await (const chunk of await file.createReadStream()) chunks.push(chunk);
            return { name: file.suggestedFilename(), body: Buffer.concat(chunks) };
        },
        shot: (name) => { mkdirSync(SHOTS, { recursive: true }); return app.page.screenshot({ path: join(SHOTS, `${area}-${name}.png`) }); },
        /** The API as another of this file's users. */
        as: (name) => app.others[name],
        /** Run something in the browser as another of this file's users. */
        inBrowserAs: async (name, fn, viewport) => {
            const mine = app.page;
            app.page = await signIn(app.others[name], viewport);
            try { await fn(app); } finally { await app.page.context().close(); app.page = mine; }
        },
    });

    before(async () => {
        mkdirSync(HITS, { recursive: true });
        app.api = await (options.admin ? account('admin', 'admin-e2e') : makeUser('main'));
        app.user = app.api.user;
        app.others = {};
        for (const n of options.others || []) app.others[n] = await makeUser(n);
        if (!options.fresh) await app.api.post('/api/onboarding/dismiss').catch(() => {});
        if (options.seed) app.data = await options.seed(app.api, app) || {};
        browser = await playwright().chromium.launch({ headless: !process.env.E2E_HEADED, executablePath: browserPath() });
        app.page = await signIn(app.api);
        await app.open('dashboard');
        // The notes for a new version cover the page on an existing user's first visit
        const news = app.page.locator('.budget-dialog .budget-dialog-confirm');
        if (!options.fresh && await news.isVisible()) { await news.click(); await app.settle(); }
    }, { timeout: 180000 });

    after(async () => { await browser?.close(); });

    /**
     * One feature. `covers` are ids from features.mjs that this test proves;
     * the runner reports every feature no passing test covers.
     */
    app.feature = (name, covers, fn) => test(`${name} [${covers.join(' ')}]`, { timeout: 120000 }, async (t) => {
        problems.length = 0;
        expected = [];
        try {
            await fn(app, t);
            await app.settle();
            const unseen = expected.filter((e) => !e.seen);
            assert.deepEqual(problems, [], 'the page reported problems');
            assert.deepEqual(unseen, [], 'an expected refusal never came');
        } catch (e) {
            await app.shot(`FAILED-${name.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}`).catch(() => {});
            if (problems.length) e.message += `\nThe page also reported: ${problems.join('\n')}`;
            // Later tests must not trip over what this one left open
            await app.open('dashboard').catch(() => {});
            throw e;
        }
    });

    /** Something the app doesn't offer: listed as still to do, never run or failed. */
    app.missing = (name, covers, reason) => test(`${name} [missing: ${covers.join(' ')}]`, { todo: reason });

    return app;
}

export { assert };
