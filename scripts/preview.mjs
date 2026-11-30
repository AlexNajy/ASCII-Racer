// Remakes the social preview image (public/preview.png, 1200 x 630) from the menu's flight in glyph mode with headless Chrome.
// Usage: npm run preview-image [-- --out FILE --tick N --cell N --seed N]
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WIDTH = 1200;
const HEIGHT = 630;
const READY_TIMEOUT_MS = 120000;
const settings = { tick: 5400, cell: 10, seed: 1, out: join(root, 'public', 'preview.png') };

function usage() {
  console.error('Usage: npm run preview-image [-- --out FILE --tick N --cell N --seed N] (N a whole number, cell at least 1)');
  process.exit(1);
}

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
  const key = args[i].replace(/^--/, '');
  const value = args[i + 1];
  if (!(key in settings) || value === undefined) {
    usage();
  }
  settings[key] = key === 'out' ? resolve(value) : Number(value);
}
if (!Number.isInteger(settings.tick) || settings.tick < 0) usage();
if (!Number.isInteger(settings.seed) || settings.seed < 0) usage();
if (!Number.isInteger(settings.cell) || settings.cell < 1) usage();

async function launchChrome() {
  try {
    return await chromium.launch({ channel: 'chrome' });
  } catch {
    return await chromium.launch();
  }
}

let server;
let browser;
let failed = false;
try {
  await build({ root, logLevel: 'warn', build: { outDir: join(root, 'node_modules', '.preview-dist'), emptyOutDir: true } });
  server = await preview({
    root,
    logLevel: 'silent',
    build: { outDir: join(root, 'node_modules', '.preview-dist') },
    preview: { port: 0, host: '127.0.0.1' },
  });
  browser = await launchChrome();
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  const query = new URLSearchParams({
    mode: 'glyphs',
    state: 'menu',
    tick: String(settings.tick),
    seed: String(settings.seed),
    cell: String(settings.cell),
  });
  await page.goto(`${server.resolvedUrls.local[0]}?${query}`);
  await page.waitForSelector('canvas[data-ready="true"]', { timeout: READY_TIMEOUT_MS });
  mkdirSync(dirname(settings.out), { recursive: true });
  await page.screenshot({ path: settings.out });
  console.log(settings.out);
} catch (error) {
  failed = true;
  console.error(error.message);
} finally {
  await browser?.close();
  await server?.close();
}
process.exit(failed ? 1 : 0);
