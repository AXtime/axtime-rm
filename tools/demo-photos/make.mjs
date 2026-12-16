// SPDX-License-Identifier: AGPL-3.0-only

// Makes the demo club's sample photos again: every car photo (4 body styles × 9 colours) and every
// event photo the demo uses (domain/demoPhotos.js), as `<name>-d.jpg` (display copy) and
// `<name>-t.jpg` (480 px thumbnail) in server/src/assets/demo-photos. See README.md.
//
//   npm install --prefix tools/demo-photos   (once, for three.js)
//   node tools/demo-photos/make.mjs [--out <folder>] [--only <name>]
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const here = import.meta.dirname;
const { values } = parseArgs({
  options: {
    out: { type: 'string', default: path.join(here, '../../server/src/assets/demo-photos') },
    only: { type: 'string' },
  },
});

const STYLES = ['roadster', 'coupe', 'hatch', 'sedan'];
const COLORS = ['Red', 'Blue', 'White', 'Black', 'Silver', 'Gray', 'Yellow', 'Green', 'Orange'];
/** The cars in the slalom photos, in order (the same as DEMO_EVENT_PHOTOS). */
const ACTION = [
  ['coupe', 'Red'],
  ['roadster', 'Blue'],
  ['hatch', 'White'],
  ['sedan', 'Black'],
  ['roadster', 'Yellow'],
  ['hatch', 'Green'],
  ['coupe', 'Silver'],
  ['sedan', 'Orange'],
  ['hatch', 'Red'],
  ['coupe', 'Gray'],
  ['roadster', 'White'],
  ['sedan', 'Blue'],
];
/** The grid's parked cars. */
const GRID = [
  ['coupe', 'Red'],
  ['hatch', 'Silver'],
  ['roadster', 'Blue'],
  ['sedan', 'Black'],
  ['coupe', 'Yellow'],
  ['hatch', 'Green'],
  ['sedan', 'White'],
  ['roadster', 'Orange'],
  ['coupe', 'Gray'],
  ['hatch', 'Blue'],
];
/** Scenes and the car in each (as in DEMO_EVENT_PHOTOS for the ones that are tagged). */
const SCENES = [
  ['grid', GRID],
  ['timing', [['sedan', 'Silver']]],
  ['start', [['roadster', 'Red']]],
  ['course', [['coupe', 'Blue']]],
  ['cones', [['hatch', 'Gray']]],
  ['finish', [['sedan', 'Green']]],
];

/** @type {{ name: string, fn: string, args: object }[]} */
const jobs = [];
let seed = 100;
for (const style of STYLES) {
  for (const color of COLORS) {
    jobs.push({
      name: `car-${style}-${color.toLowerCase()}`,
      fn: 'renderCar',
      args: { style, color, seed: seed++, w: 960, h: 640 },
    });
  }
}
ACTION.forEach(([style, color], i) => {
  jobs.push({
    name: `event-action-${String(i + 1).padStart(2, '0')}`,
    fn: 'renderAction',
    args: { style, color, seed: 300 + i, w: 1280, h: 853 },
  });
});
SCENES.forEach(([kind, cars], i) => {
  jobs.push({
    name: `event-${kind}`,
    fn: 'renderScene',
    args: { kind, cars, seed: 400 + i, w: 1280, h: 853 },
  });
});

if (!existsSync(path.join(here, 'node_modules/three'))) {
  console.error('Install three.js first: npm install --prefix tools/demo-photos');
  process.exit(2);
}

// The page loads three.js as ES modules, which a file:// page can't, so it is served here.
const TYPES = { '.html': 'text/html', '.js': 'text/javascript' };
const server = createServer((req, res) => {
  const file = path.join(here, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
  if (!file.startsWith(here + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
const address = server.address();
const port = typeof address === 'object' && address ? address.port : 0;

// Software WebGL, so every computer draws the same pictures. PLAYWRIGHT_CHROMIUM_EXECUTABLE picks
// an installed Chromium, as for the e2e tests.
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage();
  page.on('pageerror', (err) => console.error(err.message));
  await page.goto(`http://127.0.0.1:${port}/page/index.html`);
  await page.waitForFunction('window.ready === true');
  mkdirSync(/** @type {string} */ (values.out), { recursive: true });
  for (const job of jobs) {
    if (values.only && job.name !== values.only) continue;
    const shot = await page.evaluate(({ fn, args }) => window[fn](args), job);
    for (const [copy, url] of [
      ['d', shot.display],
      ['t', shot.thumb],
    ]) {
      const bytes = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
      writeFileSync(
        path.join(/** @type {string} */ (values.out), `${job.name}-${copy}.jpg`),
        bytes,
      );
    }
    console.log(job.name);
  }
} finally {
  await browser.close();
  server.close();
}
