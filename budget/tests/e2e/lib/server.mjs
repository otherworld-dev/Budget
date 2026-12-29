/**
 * The throwaway Nextcloud the browser tests run against: the server, its
 * database and a mail catcher, in three containers of our own.
 *
 * By default it runs the app as it stands in this working folder. Set
 * E2E_TARBALL to a built budget.tar.gz to test the release package instead,
 * and E2E_IMAGE to test another Nextcloud version.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const E2E_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const APP_DIR = resolve(E2E_DIR, '../..');
export const CACHE = join(E2E_DIR, '.cache');
/** The secret for control.php on the server that is running */
const TOKEN = join(CACHE, 'token');

const NAME = process.env.E2E_NAME || 'budget-e2e';
const PORT = Number(process.env.E2E_PORT || 8090);
const IMAGE = process.env.E2E_IMAGE || 'nextcloud:34.0.5-apache';
const TOOLS_IMAGE = process.env.E2E_TOOLS_IMAGE || 'ghcr.io/juliusknorr/nextcloud-dev-php83:latest';
const REMOTE = '/var/www/html/custom_apps/budget';

export const BASE = process.env.E2E_BASE || `http://127.0.0.1:${PORT}`;
export const MAIL = `http://127.0.0.1:${PORT + 1}`;

const FAKE_HOSTS = [
    'beta-bridge.simplefin.org', 'bridge.simplefin.org', 'bankaccountdata.gocardless.com',
    'api.enablebanking.com', 'www.floatrates.com', 'www.ecb.europa.eu', 'api.coingecko.com',
    'api.otherworld.dev', 'ocr.test',
];

export function docker(args, options = {}) {
    return execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], ...options });
}

/** Run a command in the server by docker exec; for setting it up. */
function dockerExec(args, { input, user = 'root' } = {}) {
    return docker(['exec', '-i', '-u', user, `${NAME}-nc`, ...args], { input: input ?? '' });
}

/** Run a command in the server, as the web server's user. Throws on failure. */
export async function inServer(args, { input = '', env = {} } = {}) {
    const response = await fetch(`http://127.0.0.1:${PORT + 2}/index.php`, {
        method: 'POST', headers: { 'X-E2E-Token': readFileSync(TOKEN, 'utf8') }, body: JSON.stringify({ args, env, input: Buffer.from(input).toString('base64') }),
    });
    if (!response.ok) throw new Error(`The test server refused a command (${response.status})`);
    const { code, out, err } = await response.json();
    const text = (b) => Buffer.from(b, 'base64').toString('utf8');
    if (code !== 0) throw new Error(`${args.join(' ')} ended with ${code}: ${text(err)} ${text(out)}`.slice(0, 3000));
    return text(out);
}

/** occ('app:list', '--output=json'), or with { env, input } as the last one */
export function occ(...args) {
    const options = typeof args.at(-1) === 'object' ? args.pop() : {};
    return inServer(['php', '/var/www/html/occ', ...args], options);
}

/** Run PHP with Nextcloud and the app loaded; returns what it prints. */
export async function php(code) {
    return inServer(['php', '-d', 'memory_limit=1G'], {
        input: `<?php require '/var/www/html/lib/base.php'; \\OC_App::loadApp('budget');\n${code}`,
    });
}

/** Run one of the app's background jobs now, by its class name. */
export async function runJob(className) {
    const rows = JSON.parse(await occ('background-job:list', '--output=json', '--limit=1000', '--class', `OCA\\Budget\\BackgroundJob\\${className}`));
    if (!rows.length) throw new Error(`Job ${className} is not registered`);
    return occ('background-job:execute', '--force-execute', String(rows[0].id));
}

/** Run the waiting jobs of a class that another job queues, one user's or everybody's. */
export async function runQueued(className, user = null) {
    const rows = JSON.parse(await occ('background-job:list', '--output=json', '--limit=1000', '--class', `OCA\\Budget\\BackgroundJob\\Queued\\${className}`));
    const wanted = rows.filter((row) => !user || row.argument.includes(`"${user}"`));
    for (const row of wanted) await occ('background-job:execute', '--force-execute', String(row.id));
    return wanted.length;
}

/** What the app sent to the outside services since the given time (seconds). */
export async function fakeRequests(since = 0) {
    return (await inServer(['cat', '/tmp/fakes.log'])).split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.time >= since);
}

/** The app without its development packages, built once per composer.lock. */
function vendorTar() {
    const lock = readFileSync(join(APP_DIR, 'composer.lock'));
    const file = join(CACHE, `vendor-${createHash('sha1').update(lock).digest('hex').slice(0, 12)}.tar`);
    if (!existsSync(file)) {
        console.log('Installing the PHP packages…');
        const src = execFileSync('tar', ['-cf', '-', 'composer.json', 'composer.lock', 'lib'], { cwd: APP_DIR, maxBuffer: 1 << 30 });
        const out = execFileSync('docker', ['run', '--rm', '-i', '--entrypoint', 'bash', TOOLS_IMAGE, '-c',
            'mkdir /w && cd /w && tar -xf - && COMPOSER_ALLOW_SUPERUSER=1 composer install --no-dev -o -q 1>&2 && tar -cf - vendor'],
        { input: src, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'inherit'] });
        writeFileSync(file, out);
    }
    return file;
}

/** Copy the app to the server. */
export function deploy() {
    mkdirSync(CACHE, { recursive: true });
    const fresh = `rm -rf ${REMOTE} && mkdir -p ${REMOTE}`;
    if (process.env.E2E_TARBALL) {
        dockerExec(['bash', '-c', `${fresh} && tar -xzf - --strip-components=1 -C ${REMOTE}`],
            { input: readFileSync(process.env.E2E_TARBALL) });
    } else {
        dockerExec(['bash', '-c', `${fresh} && tar -xf - -C ${REMOTE}`], { input: readFileSync(vendorTar()) });
        const app = execFileSync('tar', ['-cf', '-', 'appinfo', 'css', 'img', 'js', 'l10n', 'lib', 'templates', 'openapi.json', 'CHANGELOG.md'],
            { cwd: APP_DIR, maxBuffer: 1 << 30 });
        dockerExec(['bash', '-c', `tar -xf - -C ${REMOTE}`], { input: app });
    }
    const token = randomBytes(24).toString('hex');
    dockerExec(['bash', '-c', `chown -R www-data: ${REMOTE}; mkdir -p /srv/fakes /srv/control; tar -xf - -C /srv
        cp /srv/fakes.php.txt /srv/fakes/index.php && cp /srv/control.php.txt /srv/control/index.php && echo ${token} > /srv/control-token`],
    { input: execFileSync('tar', ['-cf', '-', 'fakes.php.txt', 'control.php.txt'], { cwd: join(E2E_DIR, 'server') }) });
    writeFileSync(TOKEN, token);
    dockerExec(['apachectl', 'graceful']);
}

export function isUp() {
    return spawnSync('docker', ['inspect', `${NAME}-nc`]).status === 0;
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

export async function up() {
    if (isUp()) {
        deploy();
        await occ('upgrade');
        return;
    }
    console.log(`Starting a test server (${IMAGE}) on ${BASE}…`);
    docker(['network', 'create', NAME]);
    docker(['run', '-d', '--name', `${NAME}-db`, '--network', NAME, '--network-alias', 'db', '--tmpfs', '/var/lib/postgresql/data',
        '-e', 'POSTGRES_DB=nextcloud', '-e', 'POSTGRES_USER=nextcloud', '-e', 'POSTGRES_PASSWORD=nextcloud',
        'postgres:16-alpine', '-c', 'fsync=off', '-c', 'max_connections=300']);
    docker(['run', '-d', '--name', `${NAME}-mail`, '--network', NAME, '--network-alias', 'mail',
        '-p', `127.0.0.1:${PORT + 1}:8025`, 'axllent/mailpit:v1.34.0']);
    docker(['run', '-d', '--name', `${NAME}-nc`, '--network', NAME, '-p', `127.0.0.1:${PORT}:80`, '-p', `127.0.0.1:${PORT + 2}:81`,
        ...FAKE_HOSTS.flatMap((h) => ['--add-host', `${h}:127.0.0.1`]),
        '-e', `FAKE_HOSTS=${FAKE_HOSTS.join(' ')}`, '-e', `PUBLIC_HOST=127.0.0.1:${PORT}`, IMAGE]);
    for (let i = 0; ; i++) {
        const ready = spawnSync('docker', ['exec', `${NAME}-nc`, 'sh', '-c', 'test -f /var/www/html/version.php && curl -s -o /dev/null http://localhost/'], {});
        if (ready.status === 0) break;
        if (i > 120) throw new Error('The test server did not start');
        await sleep(1000);
    }
    const setup = readFileSync(join(E2E_DIR, 'server/setup.sh'), 'utf8').replace(/\r/g, '');
    dockerExec(['bash'], { input: setup });
    deploy();
    await occ('app:enable', 'budget');
}

export function down() {
    for (const part of ['nc', 'db', 'mail']) spawnSync('docker', ['rm', '-f', '-v', `${NAME}-${part}`]);
    spawnSync('docker', ['network', 'rm', NAME]);
}
