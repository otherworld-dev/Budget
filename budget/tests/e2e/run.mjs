/**
 * Runs the browser tests: node tests/e2e/run.mjs [words in the file names]
 *
 *   --down      remove the test server and stop
 *   --keep      leave the server running afterwards (the next run is quicker)
 *   --no-deploy use the running server exactly as it is
 *
 * Ends with the features and server routes that no passing test reached.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEATURES } from './features.mjs';
import { APP_DIR, BASE, CACHE, E2E_DIR, down, occ, up } from './lib/server.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const only = args.filter((a) => !a.startsWith('--'));
if (flag('down')) { down(); process.exit(0); }

if (!flag('no-deploy')) await up();
console.log(`Server ready: ${BASE}, Budget ${JSON.parse(await occ('app:list', '--output=json')).enabled.budget}`);

const files = readdirSync(join(E2E_DIR, 'specs')).filter((f) => f.endsWith('.test.mjs') && (!only.length || only.some((w) => f.includes(w))));
rmSync(join(CACHE, 'hits'), { recursive: true, force: true });
rmSync(join(CACHE, 'shots'), { recursive: true, force: true });
mkdirSync(CACHE, { recursive: true });

const report = join(CACHE, 'results.tap');
// Files marked "alone" change settings for the whole server, so they run last
const alone = files.filter((f) => readFileSync(join(E2E_DIR, 'specs', f), 'utf8').includes('admin: true'));
const together = files.filter((f) => !alone.includes(f));
let tap = '';
let failed = false;
for (const [group, at] of [[together, Number(process.env.E2E_WORKERS || 6)], [alone, 1]]) {
    if (!group.length) continue;
    const code = await new Promise((done) => {
        const child = spawn(process.execPath, ['--test', `--test-concurrency=${at}`, '--test-reporter=spec', '--test-reporter-destination=stdout',
            '--test-reporter=tap', `--test-reporter-destination=${report}`, ...group.map((f) => join(E2E_DIR, 'specs', f))], { stdio: 'inherit' });
        child.on('exit', done);
    });
    failed ||= code !== 0;
    tap += readFileSync(report, 'utf8');
}
writeFileSync(report, tap);

// What passed, by feature id. Each result line ends with the ids in brackets.
const passed = new Set();
const broken = new Set();
for (const [, bad, ids, rest] of tap.matchAll(/^\s*(not )?ok \d+ - .*\[([a-z0-9. -]+)\](.*)$/gm)) {
    for (const id of ids.split(' ')) (bad || /# (SKIP|TODO)/.test(rest) ? broken : passed).add(id);
}
const unknown = [...passed, ...broken].filter((id) => !(id in FEATURES));

// The routes the tests really called, matched against appinfo/routes.php
const source = readFileSync(join(APP_DIR, 'appinfo/routes.php'), 'utf8');
const [, ocs] = source.split("'ocs' =>");
const routes = [...source.matchAll(/'name' => '([^']+)', 'url' => '([^']+)', 'verb' => '([A-Z]+)'/g)].map(([all, name, url, verb]) => ({
    name, verb, url, ocs: !!ocs?.includes(all), test: new RegExp(`^${url.replace(/\{[^}]+\}/g, '[^/]+')}$`), literal: (url.match(/\{/g) || []).length,
})).sort((a, b) => a.literal - b.literal);
const called = new Map();
for (const f of readdirSync(join(CACHE, 'hits'))) {
    for (const line of readFileSync(join(CACHE, 'hits', f), 'utf8').split('\n').filter(Boolean)) {
        const hit = JSON.parse(line);
        const route = routes.find((r) => r.ocs === hit.ocs && r.verb === hit.method && r.test.test(hit.path));
        if (route) called.set(route, (called.get(route) || new Set()).add(hit.via));
    }
}
const line = (label, list) => console.log(`\n${label} (${list.length})${list.length ? `:\n  ${list.join('\n  ')}` : ''}`);
console.log(`\nFeatures proven: ${Object.keys(FEATURES).filter((id) => passed.has(id) && !broken.has(id)).length} of ${Object.keys(FEATURES).length}`);
console.log(`Server routes called: ${called.size} of ${routes.length}, ${[...called.values()].filter((v) => v.has('ui')).length} of them from the browser`);
if (!only.length) {
    line('Features not proven', Object.keys(FEATURES).filter((id) => !passed.has(id) || broken.has(id)).map((id) => `${id}: ${FEATURES[id]}`));
    line('Routes never called', routes.filter((r) => !called.has(r)).map((r) => `${r.verb} ${r.url} (${r.name})`));
}
if (unknown.length) line('Ids that are not in features.mjs', unknown);
if (!flag('keep') && !flag('no-deploy')) down();
process.exit(failed || unknown.length ? 1 : 0);
