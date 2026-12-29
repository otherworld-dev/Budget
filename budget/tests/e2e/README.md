# Browser tests

These drive the whole app the way a person does, in a real browser, on a throwaway Nextcloud with its own database and mail catcher. Banks, rate feeds and the receipt reader are stand-ins (`server/fakes.php.txt`), so nothing here reaches a real service.

```
node tests/e2e/run.mjs            # everything, then remove the server
node tests/e2e/run.mjs --keep     # leave the server up for the next run
node tests/e2e/run.mjs bills      # only the files with "bills" in their name
node tests/e2e/run.mjs --down     # remove the server
```

You need Docker, Node 22 and `playwright-core` with a Chromium (`npm i --no-save playwright-core && npx playwright-core install chromium-headless-shell`). An existing copy is found by itself.

The run ends with every feature in `features.mjs` that no passing test proves, and every route in `appinfo/routes.php` that no test called. A new feature gets a line in `features.mjs` and a test naming it.

| Setting | What it does |
| --- | --- |
| `E2E_TARBALL` | Test a built `budget.tar.gz` rather than this folder |
| `E2E_IMAGE` | Another Nextcloud, e.g. `nextcloud:33-apache` |
| `E2E_WORKERS` | How many files run at once (6) |
| `E2E_PORT` | First of the three ports used (8090) |
| `E2E_HEADED` | Show the browser |

Pictures of failed tests are in `.cache/shots`.
