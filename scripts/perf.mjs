// Measures frame times, JavaScript and GPU time per frame, draw calls, uploads, garbage and first load in Chrome on
// this machine's GPU, against the budgets in docs/performance.md.
// Usage: npm run perf [-- situation ...] [--seconds N] [--throttle N,...] [--sizes WxH@R,...] [--headed] [--no-load]
//        [--load-only] [--lobby] [--profile] [--query PARAMS] [--json FILE] [--trace-dir DIR]
// --query 'a=1&b=2' adds URL parameters to every situation (nocity=1 to see the city's share, for example).
// --profile builds without minifying and prints where the JavaScript time and the allocations go, by function.
// --lobby also measures a real lobby of 8 (host and guest) on the local Supabase stack (npm run backend:start).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'node_modules', '.perf-dist');
const FRAME_BUDGET_MS = 1000 / 60;
// A frame interval counts as over a budget once it is this much longer, so vsync jitter is not a missed frame.
const INTERVAL_TOLERANCE = 1.2;
const JS_BUDGET_MS = 4; // p95 of a frame's JavaScript, so a 4× slower CPU still fits a frame
const MISSED_SHARE_BUDGET = 0.01;
const MENU_BUDGET_MS = 3000;
const LOADING_LINE_BUDGET_MS = 1000;
// The main thread's top-level tasks in a trace.
const TASK_NAMES = ['ThreadControllerImpl::RunTask', 'RunTask'];
const LOAD_REPEATS = 3; // each first load is measured this often, the median shown
const WARMUP_MS = 2000;
const DEFAULT_SECONDS = 20;
const DEFAULT_SIZES = '1440x900@2,1920x1080@1';
const SEED = 1;
const READY_TIMEOUT_MS = 60000;
// The production build talks to a backend; this address is never reached (nothing on the menu calls it), so the
// bundle and its startup are the deployed ones.
const PLACEHOLDER_BACKEND = { VITE_SUPABASE_URL: 'https://backend.invalid', VITE_SUPABASE_KEY: 'placeholder' };
// Network conditions for first load (download bits per second, round trip ms).
const NETWORKS = {
  none: null,
  '4g': { download: 9e6, upload: 1.5e6, latency: 170 },
  'fast-3g': { download: 1.44e6, upload: 0.675e6, latency: 562.5 },
};

// Free driving: down the road north of the middle junction into the outer wall, back off, then drift in circles.
const FREE_DRIVE = [
  { ms: 9000, keys: ['KeyW'] },
  { ms: 1500, keys: ['KeyS'] },
  { ms: 30000, keys: ['KeyW', 'KeyA', 'Space'] },
];

const SITUATIONS = {
  menu: { query: { perf: '1', seed: SEED }, until: 'menu' },
  drive: { query: { perf: '1', seed: SEED, state: 'race', race: '0' }, until: 'race', keys: FREE_DRIVE },
  race: { query: { perf: '1', autodrive: '1', seed: SEED, state: 'race' }, until: 'running' },
  daily: { query: { perf: '1', autodrive: '1' }, until: 'running', enter: ['Enter', 'preRace', 'Enter'] },
  'lobby-8': { query: { perf: '1', seed: SEED, state: 'lobby', members: 8, tick: 1500, lobbyrace: 'racing' }, until: 'lobby', held: true },
  settings: { query: { perf: '1', seed: SEED, state: 'settings' }, until: 'settings', short: true },
  garage: { query: { perf: '1', seed: SEED, state: 'garage' }, until: 'garage', short: true },
};

function usage(message) {
  if (message) console.error(message);
  console.error(`Usage: npm run perf [-- situation ...] [--seconds N] [--throttle N] [--sizes WxH@R,...] [--headed] [--no-load] [--load-only] [--json FILE] [--trace-dir DIR]\nSituations: ${Object.keys(SITUATIONS).join(', ')}`);
  process.exit(1);
}

const options = { lobby: false, seconds: DEFAULT_SECONDS, throttles: [1, 4], sizes: DEFAULT_SIZES, headed: false, load: true, frames: true, json: null, traceDir: null, names: [] };
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--seconds') options.seconds = Number(args[++i]);
  else if (arg === '--throttle') options.throttles = args[++i].split(',').map(Number);
  else if (arg === '--sizes') options.sizes = args[++i];
  else if (arg === '--headed') options.headed = true;
  else if (arg === '--no-load') options.load = false;
  else if (arg === '--load-only') options.frames = false;
  else if (arg === '--json') options.json = args[++i];
  else if (arg === '--lobby') options.lobby = true;
  else if (arg === '--profile') options.profile = true;
  else if (arg === '--query') options.query = args[++i];
  else if (arg === '--trace-dir') options.traceDir = args[++i];
  else if (arg in SITUATIONS) options.names.push(arg);
  else usage(`Unknown argument ${arg}`);
}
if (!(options.seconds > 0) || options.throttles.some((rate) => !(rate >= 1))) usage('seconds and throttle rates must be positive');
const sizes = options.sizes.split(',').map((text) => {
  const match = /^(\d+)x(\d+)@(\d+(?:\.\d+)?)$/.exec(text);
  if (!match) usage(`Bad size ${text}`);
  return { width: Number(match[1]), height: Number(match[2]), ratio: Number(match[3]) };
});
const names = options.names.length > 0 ? options.names : Object.keys(SITUATIONS);

// --- the site, served gzipped as GitHub Pages does ---

function buildSite(dir = outDir, backend = PLACEHOLDER_BACKEND) {
  const minify = options.profile ? ['--minify', 'false'] : [];
  const result = spawnSync('npx', ['--no', 'vite', 'build', '--outDir', dir, '--emptyOutDir', '--logLevel', 'warn', ...minify], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...backend },
  });
  if (result.status !== 0) throw new Error('the build failed');
}

function siteFiles() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else {
        const raw = readFileSync(path);
        const compressible = /\.(js|css|html|svg|json)$/.test(name);
        files.push({
          path: relative(outDir, path),
          raw: raw.length,
          gzip: compressible ? gzipSync(raw, { level: 6 }).length : raw.length,
          brotli: compressible ? brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length : raw.length,
        });
      }
    }
  };
  walk(outDir);
  return files;
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
function serve(dir = outDir) {
  const gzipped = new Map();
  const server = createServer((request, response) => {
    let path = decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = join(dir, path);
    let body;
    try {
      body = readFileSync(file);
    } catch {
      response.writeHead(404).end();
      return;
    }
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    // Cross-origin isolated, so performance.now() is precise to microseconds instead of 0.1 ms.
    const headers = { 'Content-Type': type, 'Cache-Control': 'max-age=600', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (/gzip/.test(request.headers['accept-encoding'] ?? '') && !type.startsWith('image/png')) {
      if (!gzipped.has(file)) gzipped.set(file, gzipSync(body, { level: 6 }));
      body = gzipped.get(file);
      headers['Content-Encoding'] = 'gzip';
    }
    response.writeHead(200, { ...headers, 'Content-Length': body.length }).end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// --- in the page, before the game: frame intervals, GL calls per frame, heap, long tasks and first-load marks ---

function pageProbe() {
  const P = {
    intervals: [],
    draws: [],
    vertices: [],
    bufferBytes: [],
    textureBytes: [],
    uploads: [],
    heap: [],
    longTasks: [],
    paints: [],
    firstDraw: null, // ms after navigation of the first draw call (the loading line's frame)
    frames: [], // during load: [time, draws] per frame
    recording: true,
    last: null,
  };
  let draws = 0;
  let vertices = 0;
  let bufferBytes = 0;
  let textureBytes = 0;
  let uploads = 0;
  const proto = WebGL2RenderingContext.prototype;
  const wrap = (name, count) => {
    const original = proto[name];
    proto[name] = function (...args) {
      count(args);
      return original.apply(this, args);
    };
  };
  wrap('drawArrays', (args) => {
    draws++;
    vertices += args[2];
    if (P.firstDraw === null) P.firstDraw = performance.now();
  });
  wrap('drawElements', (args) => {
    draws++;
    vertices += args[1];
  });
  const bytesOf = (data, elements) => {
    if (typeof data === 'number') return data;
    if (data && data.BYTES_PER_ELEMENT && elements) return elements * data.BYTES_PER_ELEMENT;
    return data?.byteLength ?? 0;
  };
  wrap('bufferData', (args) => {
    uploads++;
    bufferBytes += bytesOf(args[1], args[4]);
  });
  wrap('bufferSubData', (args) => {
    uploads++;
    bufferBytes += bytesOf(args[2], args[4]);
  });
  for (const name of ['texImage2D', 'texSubImage2D']) {
    wrap(name, (args) => {
      uploads++;
      const view = args.find((arg) => ArrayBuffer.isView(arg));
      if (view) textureBytes += view.byteLength;
      else {
        const source = args.find((arg) => arg && typeof arg === 'object' && 'width' in arg);
        if (source) textureBytes += source.width * source.height * 4;
      }
    });
  }
  const loop = (time) => {
    if (P.last !== null && P.recording) {
      P.intervals.push(time - P.last);
      P.draws.push(draws);
      P.vertices.push(vertices);
      P.bufferBytes.push(bufferBytes);
      P.textureBytes.push(textureBytes);
      P.uploads.push(uploads);
      if (performance.memory) P.heap.push(performance.memory.usedJSHeapSize);
    }
    if (P.frames.length < 2000) P.frames.push([time, draws]);
    draws = vertices = bufferBytes = textureBytes = uploads = 0;
    P.last = time;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) P.longTasks.push([entry.startTime, entry.duration]);
    }).observe({ type: 'longtask', buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) P.paints.push([entry.name, entry.startTime]);
    }).observe({ type: 'paint', buffered: true });
  } catch {
    // older Chrome: no marks
  }
  P.reset = () => {
    for (const key of ['intervals', 'draws', 'vertices', 'bufferBytes', 'textureBytes', 'uploads', 'heap', 'longTasks']) P[key] = [];
    P.last = null;
  };
  window.__perf = P;
}

// --- statistics ---

const sorted = (values) => [...values].sort((a, b) => a - b);
function quantile(values, q) {
  if (values.length === 0) return NaN;
  const s = sorted(values);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}
const mean = (values) => (values.length === 0 ? NaN : values.reduce((sum, v) => sum + v, 0) / values.length);
const max = (values) => (values.length === 0 ? NaN : Math.max(...values));
const fixed = (value, digits = 2) => (Number.isFinite(value) ? value.toFixed(digits) : '-');
const percent = (value) => (Number.isFinite(value) ? `${(100 * value).toFixed(1)}%` : '-');
const kb = (bytes) => (Number.isFinite(bytes) ? `${(bytes / 1024).toFixed(1)}` : '-');

function summarise(page, probe, gc) {
  const { intervals } = page;
  const heapRises = [];
  let gcDrops = 0;
  for (let i = 1; i < page.heap.length; i++) {
    const change = page.heap[i] - page.heap[i - 1];
    if (change >= 0) heapRises.push(change);
    else gcDrops++;
  }
  const sections = {};
  for (const [name, values] of Object.entries(probe.sections)) sections[name] = { mean: mean(values), p95: quantile(values, 0.95) };
  const gpu = probe.gpu && Object.fromEntries(Object.entries(probe.gpu).map(([name, values]) => [name, { mean: mean(values), p95: quantile(values, 0.95), max: max(values) }]));
  const gpuTotal = probe.gpu ? probe.gpu.scene.map((_, i) => Object.values(probe.gpu).reduce((sum, pass) => sum + (pass[i] ?? 0), 0)) : [];
  return {
    frames: intervals.length,
    interval: { mean: mean(intervals), p50: quantile(intervals, 0.5), p95: quantile(intervals, 0.95), p99: quantile(intervals, 0.99), max: max(intervals) },
    over16: intervals.filter((ms) => ms > FRAME_BUDGET_MS * INTERVAL_TOLERANCE).length / intervals.length,
    over33: intervals.filter((ms) => ms > 2 * FRAME_BUDGET_MS * INTERVAL_TOLERANCE).length / intervals.length,
    js: { mean: mean(probe.total), p50: quantile(probe.total, 0.5), p95: quantile(probe.total, 0.95), p99: quantile(probe.total, 0.99), max: max(probe.total) },
    sections,
    ticksPerFrame: mean(probe.ticks),
    gpu,
    gpuTotal: { mean: mean(gpuTotal), p95: quantile(gpuTotal, 0.95), max: max(gpuTotal) },
    gpuDisjoint: probe.gpuDisjoint,
    draws: { mean: mean(page.draws), max: max(page.draws) },
    vertices: { mean: mean(page.vertices), max: max(page.vertices) },
    uploads: { mean: mean(page.uploads), max: max(page.uploads) },
    bufferBytes: { mean: mean(page.bufferBytes), max: max(page.bufferBytes) },
    textureBytes: { mean: mean(page.textureBytes), max: max(page.textureBytes) },
    allocPerFrame: page.heap.length > 1 ? mean(heapRises) * (heapRises.length / (page.heap.length - 1)) : NaN,
    heapDrops: gcDrops,
    gc,
    longTasks: page.longTasks,
  };
}

// GC pauses on the page's main thread from a trace.
function gcFromTrace(buffer) {
  const { traceEvents } = JSON.parse(buffer.toString());
  const main = traceEvents.find((event) => event.name === 'thread_name' && event.args?.name === 'CrRendererMain');
  const onMain = (event) => !main || (event.pid === main.pid && event.tid === main.tid);
  const tasks = traceEvents.filter((event) => event.ph === 'X' && TASK_NAMES.includes(event.name) && onMain(event));
  const first = Math.min(...tasks.map((event) => event.ts));
  const last = Math.max(...tasks.map((event) => event.ts + event.dur));
  const busy = tasks.reduce((sum, event) => sum + event.dur, 0) / Math.max(1, last - first);
  const pauses = traceEvents
    .filter((event) => event.ph === 'X' && (event.name === 'MinorGC' || event.name === 'MajorGC') && (!main || (event.pid === main.pid && event.tid === main.tid)))
    .map((event) => ({ kind: event.name, ms: event.dur / 1000 }));
  return {
    minor: pauses.filter((p) => p.kind === 'MinorGC').length,
    major: pauses.filter((p) => p.kind === 'MajorGC').length,
    totalMs: pauses.reduce((sum, p) => sum + p.ms, 0),
    maxMs: pauses.reduce((m, p) => Math.max(m, p.ms), 0),
    busy, // share of wall time the page's main thread ran tasks
  };
}

// --- running a situation ---

let base = '';

async function launch(extraArgs = []) {
  return chromium.launch({
    channel: 'chrome',
    headless: !options.headed,
    args: ['--enable-precise-memory-info', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...extraArgs],
  });
}

async function rendererFacts(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('game');
    const gl = document.createElement('canvas').getContext('webgl2');
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: gl.getParameter(debug.UNMASKED_RENDERER_WEBGL),
      timerQuery: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'),
      canvas: [canvas.width, canvas.height],
      userAgent: navigator.userAgent,
    };
  });
}

// Enter acts only on a screen a frame has drawn, so it waits for one.
async function pressKey(page, key) {
  if (key === 'Enter') await page.waitForFunction(() => window.perfProbe?.state().screenDrawn, null, { timeout: READY_TIMEOUT_MS, polling: 50 });
  await page.keyboard.press(key);
}

async function waitFor(page, until) {
  await page.waitForFunction(
    (until) => {
      const state = window.perfProbe?.state();
      if (!state) return false;
      if (until === 'running') return state.kind === 'race' && state.phase === 'running';
      return state.kind === until;
    },
    until,
    { timeout: READY_TIMEOUT_MS, polling: 100 },
  );
}

async function runSituation(browser, name, size, throttle) {
  const situation = SITUATIONS[name];
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.ratio });
  await context.addInitScript(pageProbe);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const query = new URLSearchParams(Object.entries(situation.query).map(([k, v]) => [k, String(v)]));
  for (const [k, v] of new URLSearchParams(options.query ?? '')) query.set(k, v);
  await page.goto(`${base}?${query}`);
  await page.waitForFunction(() => !!window.perfProbe, null, { timeout: READY_TIMEOUT_MS });
  await page.keyboard.press('Shift'); // a gesture, so the sound runs as it does for a player
  if (situation.enter) {
    const [first, between, second] = situation.enter;
    await pressKey(page, first);
    await waitFor(page, between);
    await page.evaluate(() => window.__perf.reset());
    await pressKey(page, second);
  }
  await waitFor(page, situation.until);
  // From the second key (the race's start) to the car running: the countdown, its first frames and first use of
  // anything not drawn before.
  const start = situation.enter
    ? await page.evaluate(() => ({ worst: Math.max(...window.__perf.intervals), frames: window.__perf.intervals.length, longTasks: window.__perf.longTasks }))
    : null;
  const seconds = situation.short ? Math.min(options.seconds, 5) : options.seconds;
  const result = await measure(browser, page, name, size, throttle, seconds, situation.keys ?? []);
  await context.close();
  return { ...result, start, errors };
}

// Holds each phase's keys for its time (the first from the warm-up on) and measures `seconds` after the warm-up.
async function measure(browser, page, name, size, throttle, seconds, phases, during = async () => {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  const held = [];
  const press = async (keys) => {
    for (const key of held.splice(0)) await page.keyboard.up(key);
    for (const key of keys) {
      await page.keyboard.down(key);
      held.push(key);
    }
  };
  if (phases.length > 0) await press(phases[0].keys);
  await page.waitForTimeout(WARMUP_MS);
  const before = await page.evaluate(() => {
    window.__perf.reset();
    window.perfProbe.take();
    return window.perfProbe.state();
  });
  if (options.profile) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.start');
    await cdp.send('HeapProfiler.enable');
    await cdp.send('HeapProfiler.startSampling', { samplingInterval: 1024, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  }
  const tracing = await browser.startTracing(page, { categories: ['devtools.timeline', 'v8', 'toplevel'] }).then(
    () => true,
    () => false,
  );
  const started = Date.now();
  let phaseEnd = started - WARMUP_MS + (phases[0]?.ms ?? Infinity);
  let phase = 0;
  while (Date.now() - started < seconds * 1000) {
    if (phases.length > 0 && Date.now() >= phaseEnd && phase + 1 < phases.length) {
      phase++;
      await press(phases[phase].keys);
      phaseEnd += phases[phase].ms;
    }
    await during();
    await page.waitForTimeout(100);
  }
  const [pageData, probeData, state] = await page.evaluate(() => [
    (({ intervals, draws, vertices, bufferBytes, textureBytes, uploads, heap, longTasks }) => ({ intervals, draws, vertices, bufferBytes, textureBytes, uploads, heap, longTasks }))(window.__perf),
    window.perfProbe.take(),
    window.perfProbe.state(),
  ]);
  const elapsed = (Date.now() - started) / 1000;
  const profile = options.profile ? await profileOf(cdp, pageData.intervals.length) : null;
  const trace = tracing ? await browser.stopTracing() : null;
  if (trace && options.traceDir) {
    mkdirSync(options.traceDir, { recursive: true });
    writeFileSync(join(options.traceDir, `${name}-${size.width}x${size.height}@${size.ratio}-cpu${throttle}.json`), trace);
  }
  await press([]);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const facts = await rendererFacts(page);
  const lobby = state.lobby && before.lobby && lobbyRates(before.lobby, state.lobby, elapsed);
  return { name, size, throttle, facts, state, lobby, profile, ...summarise(pageData, probeData, trace ? gcFromTrace(trace) : null) };
}

// The functions with the most self time and the most bytes allocated, per frame.
async function profileOf(cdp, frames) {
  const { profile } = await cdp.send('Profiler.stop');
  const { profile: heap } = await cdp.send('HeapProfiler.stopSampling');
  const where = ({ functionName, url, lineNumber }) => `${functionName || '(anonymous)'} ${url.split('/').pop()}:${lineNumber + 1}`;
  const self = new Map();
  const counts = new Map();
  for (const sample of profile.samples) counts.set(sample, (counts.get(sample) ?? 0) + 1);
  const total = profile.endTime - profile.startTime; // µs
  const perSample = total / profile.samples.length;
  for (const node of profile.nodes) {
    const key = where(node.callFrame);
    self.set(key, (self.get(key) ?? 0) + (counts.get(node.id) ?? 0) * perSample);
  }
  const bytes = new Map();
  const walk = (node) => {
    const key = where(node.callFrame);
    bytes.set(key, (bytes.get(key) ?? 0) + node.selfSize);
    node.children.forEach(walk);
  };
  walk(heap.head);
  const top = (map, scale) => [...map].filter(([key]) => !key.startsWith('(idle)') && !key.startsWith('(program)')).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([key, value]) => [key, value * scale]);
  return { cpu: top(self, 1 / 1000 / frames), alloc: top(bytes, 1 / 1024 / frames) }; // ms and KB per frame
}

// A guest's prediction work over the measurement, per second.
function lobbyRates(before, after, seconds) {
  const rate = (key) => (after.stats[key] !== undefined ? (after.stats[key] - (before.stats[key] ?? 0)) / seconds : undefined);
  return { guest: after.guest, slot: after.slot, rewinds: rate('rewinds'), replayedTicks: rate('replayedTicks'), predictedSteps: rate('predictedSteps'), maxStepsPerPump: after.stats.maxStepsPerPump, maxHorizon: after.stats.maxHorizon };
}

// --- a real lobby on the local Supabase stack: a host and seven guests, only the measured page drawn at full size ---

const LOBBY_PLAYERS = 8;
const CHEAP = { viewport: { width: 480, height: 300 }, deviceScaleFactor: 0.5 };
// Every car drives round and round near the others, each changing keys every so often, so a guest's prediction is
// rewound and replayed as in a real race.
const LOBBY_KEYS = [['KeyW', 'KeyA'], ['KeyW', 'KeyD'], ['KeyW', 'KeyA', 'Space'], ['KeyW']];
const LOBBY_KEY_CHANGE_MS = 400;

function stack() {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY) return { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_PUBLISHABLE_KEY };
  const result = spawnSync('npx', ['--no', 'supabase', 'status', '-o', 'json'], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) throw new Error('the local stack is not running: npm run backend:start');
  const status = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')));
  return { url: status.API_URL, key: status.PUBLISHABLE_KEY };
}

async function lobbyRun(measured, size, throttle, lobbyBase) {
  const browser = await launch(['--disable-features=WebRtcHideLocalIpsWithMdns']);
  const players = [];
  const errors = [];
  try {
    for (let i = 0; i < LOBBY_PLAYERS; i++) {
      const full = i === (measured === 'host' ? 0 : 1);
      const context = await browser.newContext(full ? { viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.ratio } : CHEAP);
      await context.addInitScript((name) => localStorage.setItem('ascii-racer-settings', JSON.stringify({ version: 1, nickname: name })), `Player${i}`);
      await context.addInitScript(pageProbe);
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(`player ${i}: ${error.message}`));
      await page.goto(`${lobbyBase}?lobby=debug&perf=1${full ? '' : '&nocity=1'}`);
      await page.waitForFunction(() => window.perfProbe?.state().kind === 'menu', null, { timeout: READY_TIMEOUT_MS });
      if (i === 0) {
        for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowUp', 'Enter']) await pressKey(page, key);
        await page.waitForFunction(() => window.lobbyDebug().view?.status === 'open', null, { timeout: READY_TIMEOUT_MS });
      } else {
        const code = await players[0].evaluate(() => window.lobbyDebug().view.code);
        for (const key of ['ArrowDown', 'ArrowDown', 'Enter']) await pressKey(page, key);
        await page.keyboard.type(code);
        await pressKey(page, 'Enter');
      }
      players.push(page);
    }
    for (const page of players) {
      await page.waitForFunction(() => {
        const net = window.lobbyDebug().net;
        return net && (net.role === 'host' || (net.status === 'running' && net.ownSlot >= 0));
      }, null, { timeout: READY_TIMEOUT_MS });
    }
    const page = players[measured === 'host' ? 0 : 1];
    await page.waitForFunction((count) => window.lobbyDebug().net.cars.filter(Boolean).length === count, LOBBY_PLAYERS, { timeout: READY_TIMEOUT_MS });
    const others = players.filter((other) => other !== page);
    const held = new Map();
    let changed = 0;
    // The other pages change keys in turn; the measured page drives round on the first combination.
    const changeKeys = async () => {
      if (Date.now() - changed < LOBBY_KEY_CHANGE_MS) return;
      changed = Date.now();
      const other = others[Math.floor(Math.random() * others.length)];
      for (const key of held.get(other) ?? []) await other.keyboard.up(key);
      const keys = LOBBY_KEYS[Math.floor(Math.random() * LOBBY_KEYS.length)];
      for (const key of keys) await other.keyboard.down(key);
      held.set(other, keys);
    };
    for (const [i, other] of others.entries()) {
      const keys = LOBBY_KEYS[i % LOBBY_KEYS.length];
      for (const key of keys) await other.keyboard.down(key);
      held.set(other, keys);
    }
    const result = await measure(browser, page, `lobby-${measured}`, size, throttle, options.seconds, [{ ms: Infinity, keys: ['KeyW', 'KeyA'] }], changeKeys);
    const cars = await page.evaluate(() => window.lobbyDebug().net.cars.filter(Boolean).length);
    if (cars !== LOBBY_PLAYERS) throw new Error(`only ${cars} cars at the end of the measurement`);
    return { ...result, cars, errors };
  } finally {
    await browser.close();
  }
}

// --- first load ---

async function firstLoad(network, throttle) {
  const browser = await launch(); // a new browser: nothing cached, shaders included
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await context.addInitScript(pageProbe);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (NETWORKS[network]) {
    const { download, upload, latency } = NETWORKS[network];
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput: download / 8, uploadThroughput: upload / 8 });
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  const transferred = [];
  cdp.on('Network.loadingFinished', (event) => transferred.push(event));
  const urls = new Map();
  cdp.on('Network.responseReceived', (event) => urls.set(event.requestId, event.response.url));
  await browser.startTracing(page, { categories: ['devtools.timeline', 'toplevel', 'disabled-by-default-devtools.screenshot'], screenshots: true });
  const navigated = Date.now();
  await page.goto(base, { waitUntil: 'commit' });
  // Usable: a frame drew more than the loading line's two passes (the city), and the menu takes keys from then on.
  await page.waitForFunction(() => window.__perf.frames.some(([, draws]) => draws > 2), null, { timeout: READY_TIMEOUT_MS, polling: 50 });
  await page.waitForTimeout(500);
  const trace = await browser.stopTracing();
  const data = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const P = window.__perf;
    const city = P.frames.find(([, draws]) => draws > 2);
    const after = city && P.frames.find(([time]) => time > city[0]);
    return {
      responseEnd: nav.responseEnd,
      domContentLoaded: nav.domContentLoadedEventEnd,
      firstDraw: P.firstDraw,
      paints: P.paints,
      menu: after ? after[0] : city?.[0],
      longTasks: P.longTasks,
    };
  });
  const files = transferred.map((event) => ({ url: urls.get(event.requestId) ?? event.requestId, bytes: event.encodedDataLength }));
  const filmstrip = screenshotsDuring(trace, `${network}-cpu${throttle}`);
  await browser.close();
  return { network, throttle, wallMs: Date.now() - navigated, files, ...data, filmstrip };
}

// The frames the browser presented during the longest main thread task of the load (the city being built), from the
// trace's screenshots; with --trace-dir the first of them is written there.
function screenshotsDuring(buffer, label) {
  const { traceEvents } = JSON.parse(buffer.toString());
  const mains = new Set(traceEvents.filter((event) => event.name === 'thread_name' && event.args?.name === 'CrRendererMain').map((event) => `${event.pid}:${event.tid}`));
  const tasks = traceEvents.filter((event) => event.ph === 'X' && TASK_NAMES.includes(event.name) && mains.has(`${event.pid}:${event.tid}`));
  const longest = tasks.reduce((a, b) => (b.dur > (a?.dur ?? 0) ? b : a), null);
  const shots = traceEvents.filter((event) => event.name === 'Screenshot' && event.args?.snapshot);
  const during = longest ? shots.filter((shot) => shot.ts >= longest.ts && shot.ts <= longest.ts + longest.dur) : [];
  if (options.traceDir && during.length > 0) {
    mkdirSync(options.traceDir, { recursive: true });
    writeFileSync(join(options.traceDir, `load-${label}-during-build.jpg`), Buffer.from(during[0].args.snapshot, 'base64'));
  }
  // The compositor presents the frame drawn just before the build while the main thread is blocked: the first
  // screenshot inside the task is what stays on screen through it.
  return { longestMs: longest ? longest.dur / 1000 : 0, framesDuring: during.length, firstDuring: during.length > 0 ? Math.round((during[0].ts - longest.ts) / 1000) : null };
}

// --- report ---

function verdict(result) {
  const failures = [];
  const singlePlayer = !result.name.startsWith('lobby');
  if (result.throttle === 1) {
    if (result.over16 > MISSED_SHARE_BUDGET) failures.push(`${percent(result.over16)} frames over 16.7 ms`);
    if (result.js.p95 > JS_BUDGET_MS) failures.push(`JS p95 ${fixed(result.js.p95)} ms`);
  } else if (singlePlayer && result.over16 > MISSED_SHARE_BUDGET) failures.push(`${percent(result.over16)} frames over 16.7 ms`);
  else if (!singlePlayer && result.over33 > MISSED_SHARE_BUDGET) failures.push(`${percent(result.over33)} frames over 33 ms`);
  return failures.length === 0 ? 'ok' : failures.join(', ');
}

function printFrames(results) {
  console.log('\nFrames (interval ms: mean p50 p95 p99 max; share over 16.7 / 33 ms; JS ms per frame: mean p95 p99 max; GPU ms: mean of each pass (scene resolve ascii), total p95)');
  for (const r of results) {
    const gpu = r.gpu ? `${Object.values(r.gpu).map((pass) => fixed(pass.mean)).join(' ')} | ${fixed(r.gpuTotal.p95)}` : 'no timer query';
    console.log(
      `${r.name.padEnd(9)} ${`${r.size.width}x${r.size.height}@${r.size.ratio}`.padEnd(13)} cpu×${r.throttle}  ` +
        `int ${fixed(r.interval.mean)} ${fixed(r.interval.p50)} ${fixed(r.interval.p95)} ${fixed(r.interval.p99)} ${fixed(r.interval.max)}  ` +
        `over ${percent(r.over16)} / ${percent(r.over33)}  js ${fixed(r.js.mean)} ${fixed(r.js.p95)} ${fixed(r.js.p99)} ${fixed(r.js.max)}  gpu ${gpu}  ${verdict(r)}`,
    );
  }
  console.log('\nJavaScript per frame by part (mean / p95 ms), ticks per frame');
  for (const r of results) {
    const parts = Object.entries(r.sections)
      .map(([name, s]) => `${name} ${fixed(s.mean)}/${fixed(s.p95)}`)
      .join('  ');
    console.log(`${r.name.padEnd(9)} ${`${r.size.width}x${r.size.height}@${r.size.ratio}`.padEnd(13)} cpu×${r.throttle}  ${parts}  ticks ${fixed(r.ticksPerFrame)}`);
  }
  console.log('\nPer frame: draw calls, vertices, uploads (calls, buffer KB, texture KB; mean / max); garbage (KB allocated per frame, GC pauses); long tasks');
  for (const r of results) {
    const gc = r.gc ? `${r.gc.minor} minor ${r.gc.major} major, ${fixed(r.gc.totalMs, 1)} ms total, max ${fixed(r.gc.maxMs, 1)}  main thread busy ${percent(r.gc.busy)}` : `${r.heapDrops} heap drops`;
    console.log(
      `${r.name.padEnd(9)} ${`${r.size.width}x${r.size.height}@${r.size.ratio}`.padEnd(13)} cpu×${r.throttle}  draws ${fixed(r.draws.mean, 0)}/${r.draws.max}  verts ${fixed(r.vertices.mean / 1000, 0)}k/${fixed(r.vertices.max / 1000, 0)}k  ` +
        `uploads ${fixed(r.uploads.mean, 1)}/${r.uploads.max} buf ${kb(r.bufferBytes.mean)}/${kb(r.bufferBytes.max)} tex ${kb(r.textureBytes.mean)}/${kb(r.textureBytes.max)}  ` +
        `alloc ${kb(r.allocPerFrame)} KB  gc ${gc}  long tasks ${r.longTasks.length}${r.longTasks.length ? ` (max ${fixed(max(r.longTasks.map(([, d]) => d)), 0)} ms)` : ''}${r.errors.length ? `  ERRORS ${r.errors.join('; ')}` : ''}`,
    );
  }
  for (const r of results.filter((r) => r.start)) {
    console.log(`${r.name} ${r.size.width}x${r.size.height}@${r.size.ratio} cpu×${r.throttle}: from Enter on the pre-race screen to running, ${r.start.frames} frames, worst interval ${fixed(r.start.worst, 1)} ms, long tasks ${r.start.longTasks.map(([, d]) => Math.round(d)).join(' ') || 'none'}`);
  }
  console.log('\nCanvas px, text grid cells, scene target px; a lobby guest\'s work (rewinds, replayed ticks, predicted steps per second; most steps a call)');
  for (const r of results) {
    const lobby = r.lobby ? `  ${r.cars ?? '?'} cars, ${r.lobby.guest ? 'guest' : 'host'}${r.lobby.guest ? ` rewinds ${fixed(r.lobby.rewinds, 1)}/s replayed ${fixed(r.lobby.replayedTicks, 0)}/s predicted ${fixed(r.lobby.predictedSteps, 0)}/s most ${r.lobby.maxStepsPerPump}` : ''}` : '';
    console.log(`${r.name.padEnd(9)} ${`${r.size.width}x${r.size.height}@${r.size.ratio}`.padEnd(13)} cpu×${r.throttle}  canvas ${r.facts.canvas.join('x')}  grid ${r.state.grid.join('x')}  scene ${r.state.scene.join('x')}${lobby}`);
  }
}

function printLoad(files, loads) {
  console.log('\nThe built site (bytes: raw, gzip, brotli)');
  for (const file of files) console.log(`  ${file.path.padEnd(32)} ${String(file.raw).padStart(8)} ${String(file.gzip).padStart(8)} ${String(file.brotli).padStart(8)}`);
  console.log('\nFirst load, cold cache, 1440x900@2 (ms after navigation: first draw = the loading line drawn, FCP, usable menu; long tasks)');
  for (const l of loads) {
    const fcp = l.paints.find(([name]) => name === 'first-contentful-paint')?.[1];
    const verdicts = [];
    if (l.throttle === 1 && l.network === 'none') {
      if (!(l.menu <= MENU_BUDGET_MS)) verdicts.push('menu late');
      if (!(fcp <= LOADING_LINE_BUDGET_MS)) verdicts.push('loading line late');
    }
    const bytes = l.files.reduce((sum, f) => sum + f.bytes, 0);
    console.log(
      `  network ${l.network.padEnd(8)} cpu×${l.throttle}  transferred ${kb(bytes)} KB in ${l.files.length} files  ` +
        `first draw ${fixed(l.firstDraw, 0)}  FCP ${fixed(fcp, 0)}  menu ${fixed(l.menu, 0)}  ` +
        `long tasks ${l.longTasks.map(([s, d]) => `${Math.round(s)}+${Math.round(d)}`).join(' ') || 'none'}  ` +
        `(menu in ${l.menus.join(', ')})  city build ${fixed(l.filmstrip.longestMs, 0)} ms, ${l.filmstrip.framesDuring} frame(s) presented during it, the first ${l.filmstrip.firstDuring} ms in (with --trace-dir: load-*-during-build.jpg)  ${verdicts.length ? verdicts.join(', ') : 'ok'}`,
    );
    if (l === loads[0]) for (const f of l.files) console.log(`      ${String(f.bytes).padStart(8)}  ${f.url.replace(base, '/')}`);
  }
}

let server;
let lobbyServer;
let browser;
let failed = false;
const report = { started: new Date().toISOString(), frames: [], loads: [], files: [] };
try {
  buildSite();
  server = await serve();
  base = `http://127.0.0.1:${server.address().port}/`;
  report.files = siteFiles();
  if (options.frames) {
    browser = await launch();
    for (const size of sizes) {
      for (const throttle of options.throttles) {
        for (const name of names) {
          const result = await runSituation(browser, name, size, throttle);
          report.frames.push(result);
          if (report.frames.length === 1) console.log(`Renderer: ${result.facts.renderer}, timer query ${result.facts.timerQuery ? 'yes' : 'no'}, ${result.facts.userAgent}`);
          console.log(`  ${name} ${size.width}x${size.height}@${size.ratio} cpu×${throttle}: canvas ${result.facts.canvas.join(' x ')}, ${result.frames} frames, ${verdict(result)}`);
        }
      }
    }
    await browser.close();
    browser = null;
  }
  if (options.lobby) {
    const lobbyDir = join(root, 'node_modules', '.perf-lobby-dist');
    const { url, key } = stack();
    buildSite(lobbyDir, { VITE_SUPABASE_URL: url, VITE_SUPABASE_KEY: key });
    lobbyServer = await serve(lobbyDir);
    const lobbyBase = `http://127.0.0.1:${lobbyServer.address().port}/`;
    for (const size of sizes) {
      for (const throttle of options.throttles) {
        for (const measured of ['host', 'guest']) {
          // A lobby of 8 on one machine now and then loses a member; such a run is measured again once.
          const result = await lobbyRun(measured, size, throttle, lobbyBase).catch((error) => {
            console.log(`  lobby-${measured}: ${error.message.split('\n')[0]}, measuring again`);
            return lobbyRun(measured, size, throttle, lobbyBase);
          });
          report.frames.push(result);
          console.log(`  lobby-${measured} ${size.width}x${size.height}@${size.ratio} cpu×${throttle}: ${result.cars} cars, ${result.frames} frames, ${verdict(result)}`);
        }
      }
    }
  }
  if (report.frames.length > 0) printFrames(report.frames);
  for (const r of report.frames.filter((r) => r.profile)) {
    console.log(`\nProfile ${r.name} ${r.size.width}x${r.size.height}@${r.size.ratio} cpu×${r.throttle}: self time ms per frame (sampled)`);
    for (const [key, ms] of r.profile.cpu) console.log(`  ${fixed(ms, 3).padStart(7)}  ${key}`);
    console.log('  KB allocated per frame (sampled, collected objects included)');
    for (const [key, k] of r.profile.alloc.slice(0, 15)) console.log(`  ${fixed(k, 2).padStart(7)}  ${key}`);
  }
  if (options.load && !options.profile) {
    for (const [network, throttle] of [['none', 1], ['none', 4], ['4g', 1], ['fast-3g', 1], ['fast-3g', 4]]) {
      const runs = [];
      for (let i = 0; i < LOAD_REPEATS; i++) runs.push(await firstLoad(network, throttle));
      runs.sort((a, b) => a.menu - b.menu);
      report.loads.push({ ...runs[Math.floor(runs.length / 2)], menus: runs.map((run) => Math.round(run.menu)) });
    }
    printLoad(report.files, report.loads);
  }
  if (options.json) writeFileSync(options.json, JSON.stringify(report, null, 1));
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser?.close();
  server?.close();
  lobbyServer?.close();
}
process.exit(failed ? 1 : 0);
