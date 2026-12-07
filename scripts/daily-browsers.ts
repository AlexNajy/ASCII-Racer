// The daily in a real browser on the local Supabase stack (npm run backend:test sets the environment), as a player
// plays it: the site built against the stack, the menu, Enter to the pre-race screen, Enter to the countdown, today's
// route driven to the finish through real key events (the test driver run on what the page shows), the results with
// the server's time and the board, share copying the text, and a reload finding the try used; then a page whose
// localStorage is full sending a finished run with one sign-up, and a try given up after its countdown's start-attempt
// was lost, started on the results once the network is back. Waits on conditions, never on fixed sleeps.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { Car } from '../src/game/car.ts';
import { DAILY_EPOCH, dailyRace, dayNumber, MS_PER_DAY } from '../src/game/daily.ts';
import { createDriver, driverInput, type DriverState } from '../src/game/driver.ts';
import { COUNTDOWN_TICKS, type RacePhase } from '../src/game/race.ts';
import type { Route } from '../src/game/route.ts';
import { DAILY_KEY, finishedRecord, serialiseDailyRecord } from '../src/app/dailyRecord.ts';
import { SETTINGS_KEY } from '../src/app/settings.ts';
import { drivenDailyLog } from '../supabase/functions/tests/dailyLog.ts';

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; run npm run backend:test`);
  return value;
}
const URL = env('SUPABASE_URL');
const KEY = env('SUPABASE_PUBLISHABLE_KEY');
const SERVICE_KEY = env('SUPABASE_SERVICE_KEY');
const TICKS_PER_SECOND = 60;
// Left free of a full localStorage: more than a small write, less than a session.
const STORAGE_LEFT = 300;
const WAIT_MS = 30_000; // any one condition
const RACE_MS = 600_000; // driving the medium route to the finish (about 75 s of race) on a slow CI machine
const DRIVE_POLL_MS = 15;
const KEY_STEER_THRESHOLD = 0.5; // as the driver's keyboard mode
const NICKNAME = 'Dailytester';
// Cheap to draw, as nothing here reads pixels (see lobby-race-browsers.ts): a third of the device pixels and no city
// meshes; the results board still has room for the histogram and the top times.
const PIXEL_RATIO = 0.34;
// The page's day must not change while the test runs (the reload expects the try used); a run starting closer than
// this to 00:00 UTC is skipped. The test's own timeout, so no run can cross midnight.
const TEST_MS = 15 * 60_000;

const site = mkdtempSync(join(tmpdir(), 'daily-browsers-'));
let server: Server | undefined;
let browser: Browser | undefined;
let origin = '';
const errors: string[] = [];

before(async () => {
  const build = spawnSync('npx', ['--no', 'vite', 'build', '--outDir', site, '--emptyOutDir', '--logLevel', 'warn'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_SUPABASE_URL: URL, VITE_SUPABASE_KEY: KEY },
  });
  assert.equal(build.status, 0, 'the site builds');
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  server = createServer((request, response) => {
    const path = join(site, decodeURIComponent(new globalThis.URL(request.url ?? '/', 'http://x').pathname));
    const file = existsSync(path) && !path.endsWith('/') ? path : join(site, 'index.html');
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  try {
    browser = await chromium.launch({ channel: 'chrome' });
  } catch {
    browser = await chromium.launch();
  }
});

after(async () => {
  await browser?.close();
  server?.close();
  rmSync(site, { recursive: true, force: true });
});

// What the page reports (lobby=debug): untyped, as it comes from the page.
type Debug = any;
const debug = (page: Page): Promise<Debug> => page.evaluate(() => (window as any).lobbyDebug());
const hudText = (page: Page): Promise<string> => page.evaluate(() => (window as any).lobbyHudText().join('\n'));

// Rows of the local database, read with the service key.
async function serviceRows(path: string): Promise<Record<string, unknown>[]> {
  const response = await fetch(`${URL}/rest/v1/${path}`, { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } });
  assert.equal(response.status, 200, path);
  return (await response.json()) as Record<string, unknown>[];
}

const dailyUser = (page: Page): Promise<string | null> => page.evaluate(() => (window as any).lobbyDailyUser());

// A day that ends before a test of TEST_MS could: the test is skipped, so the day never changes during it.
function minutesLeftIfTooFew(): number | null {
  const toMidnight = DAILY_EPOCH + (dayNumber(Date.now()) + 1) * MS_PER_DAY - Date.now();
  return toMidnight < TEST_MS ? Math.ceil(toMidnight / 60_000) : null;
}

async function until(page: Page, what: string, condition: (arg: any) => unknown, arg?: unknown, timeout = WAIT_MS): Promise<void> {
  try {
    await page.waitForFunction(condition, arg, { timeout, polling: 50 });
  } catch (error) {
    const state = await debug(page).then((d) => JSON.stringify({ state: d.state, race: d.race, daily: d.daily && { ...d.daily, log: undefined } })).catch(String);
    throw new Error(`waiting for ${what}: ${(error as Error).message}\npage: ${state}\npage errors: ${JSON.stringify(errors)}`);
  }
}

// The same for a condition on the test's side (what the routes saw), polled here.
async function untilHere(page: Page, what: string, condition: () => boolean, timeout = WAIT_MS): Promise<void> {
  const end = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > end) {
      const state = await debug(page).then((d) => JSON.stringify({ state: d.state, daily: d.daily && { ...d.daily, log: undefined } })).catch(String);
      throw new Error(`waiting for ${what}: timed out after ${timeout} ms\npage: ${state}\npage errors: ${JSON.stringify(errors)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// Enter acts only on a screen a frame has drawn, so it waits for one.
async function pressEnter(page: Page): Promise<void> {
  await until(page, 'the screen drawn', () => (window as any).lobbyDebug().screenDrawn);
  await page.keyboard.press('Enter');
}

async function ready(page: Page): Promise<void> {
  // lobbyDebug can be there before the world it reads on a slow page.
  await until(page, 'the menu', () => {
    try {
      return (window as any).lobbyDebug?.().state.kind === 'menu';
    } catch {
      return false;
    }
  });
}

const KEYS = { throttle: 'KeyW', brake: 'KeyS', left: 'KeyA', right: 'KeyD' } as const;

// The page's car driven by the test driver on what the page shows, through real keys; returns the race ticks of the
// finish as the page had it.
async function drive(page: Page, route: Route): Promise<number> {
  const driver: DriverState = createDriver();
  const held = new Set<string>();
  let steerLeft = 0;
  let lastTick = -1;
  const started = Date.now();
  const set = async (key: string, down: boolean) => {
    if (down === held.has(key)) return;
    if (down) {
      held.add(key);
      await page.keyboard.down(key);
    } else {
      held.delete(key);
      await page.keyboard.up(key);
    }
  };
  try {
    for (;;) {
      assert.ok(Date.now() - started < RACE_MS, 'the car reaches the finish in time');
      const shown = await page.evaluate(() => {
        const d = (window as any).lobbyDebug();
        return { car: d.car, race: d.race, tick: d.tick };
      });
      assert.ok(shown.race, 'the race is on');
      if (shown.race.phase === 'finished') return shown.race.finishTick - shown.race.startTick - COUNTDOWN_TICKS;
      if (shown.tick === lastTick) {
        await page.waitForTimeout(DRIVE_POLL_MS);
        continue;
      }
      const ticks = lastTick < 0 ? 1 : Math.max(1, shown.tick - lastTick);
      lastTick = shown.tick;
      const race = { route, phase: shown.race.phase as RacePhase, startTick: shown.race.startTick, nextGate: shown.race.nextGate, finishTick: shown.race.finishTick };
      const input = driverInput({ car: shown.car as Car, race }, driver);
      steerLeft += input.steer * ticks;
      const steer = steerLeft >= KEY_STEER_THRESHOLD ? 1 : steerLeft <= -KEY_STEER_THRESHOLD ? -1 : 0;
      steerLeft = Math.max(-1, Math.min(1, steerLeft - steer * ticks));
      await set(KEYS.throttle, input.throttle > 0);
      await set(KEYS.brake, input.brake > 0);
      await set(KEYS.left, steer > 0);
      await set(KEYS.right, steer < 0);
      await page.waitForTimeout(DRIVE_POLL_MS);
    }
  } finally {
    for (const key of [...held]) await set(key, false);
  }
}

test("today's daily from the menu to the board through real keys, shared, and used after a reload", { timeout: TEST_MS }, async (t) => {
  const left = minutesLeftIfTooFew();
  if (left !== null) {
    t.skip(`${left} min to 00:00 UTC, less than the test may take: the day would change during it`);
    return;
  }
  const context = await browser!.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: PIXEL_RATIO });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // Only before the first load, so the reload keeps what the page stored.
  await context.addInitScript((name) => {
    if (!localStorage.getItem('ascii-racer-settings')) localStorage.setItem('ascii-racer-settings', JSON.stringify({ version: 1, nickname: name }));
  }, NICKNAME);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/?lobby=debug&nocity=1`);
  await ready(page);
  assert.equal((await debug(page)).state.selected, 0, 'the menu opens on the daily while the try is open');

  await pressEnter(page);
  await until(page, 'the pre-race screen', () => (window as any).lobbyDebug().state.kind === 'preRace');
  // The day as the page has it.
  const day: number = (await debug(page)).state.day;
  const { route } = dailyRace(day);
  const preRace = await hudText(page);
  assert.ok(preRace.includes(`${Math.round(route.length)} m`) && preRace.includes(`${route.gates.length} gates`), 'the pre-race screen gives the length and gates');
  await pressEnter(page);
  await until(page, 'the countdown', () => (window as any).lobbyDebug().race?.phase === 'countdown');
  const started = (await debug(page)).daily;
  assert.deepEqual([started.day, started.status], [day, 'started'], 'the try is used when the countdown starts');

  const ticks = await drive(page, route);
  await until(page, 'the daily results', () => (window as any).lobbyDebug().state.kind === 'dailyResults');
  await until(page, 'the run stored by the server', () => (window as any).lobbyDebug().daily?.sent?.status === 'stored');
  const stored = (await debug(page)).daily;
  assert.equal(stored.status, 'finished');
  assert.equal(stored.ticks, ticks, 'the stored try has the time the HUD showed');
  assert.equal(stored.sent.ticks, ticks, "the server's replay gives the same time");
  // The countdown's start-attempt reached the server for this player: its attempt is older than its run by at least the
  // race, where one made with the run (start-attempt lost) would be as old as the run.
  const user = await dailyUser(page);
  assert.ok(user, 'the page is signed in');
  const attempts = await serviceRows(`attempts?user_id=eq.${user}&select=day,started_at`);
  const runs = await serviceRows(`runs?user_id=eq.${user}&select=day,ticks,created_at`);
  assert.deepEqual([attempts.map((row) => row.day), runs.map((row) => [row.day, row.ticks])], [[day], [[day, ticks]]]);
  const ahead = Date.parse(runs[0].created_at as string) - Date.parse(attempts[0].started_at as string);
  assert.ok(ahead >= (ticks * 1000) / TICKS_PER_SECOND, `the attempt was made at the countdown, ${ahead} ms before the run (race ${ticks} ticks)`);
  await until(page, 'the board with the own row', (name: string) => {
    const text = (window as any).lobbyHudText().join('\n');
    return /#\d+ of \d+/.test(text) && text.includes(name);
  }, NICKNAME);
  console.log(`daily ${day}: finished in ${ticks} ticks; ${(await hudText(page)).match(/#\d+ of \d+/)![0]}`);

  // Share is selected first and copies the text.
  await pressEnter(page);
  await until(page, 'the entry saying copied', () => (window as any).lobbyHudText().join('\n').includes('copied'));
  const shared = await page.evaluate(() => navigator.clipboard.readText());
  const lines = shared.split('\n');
  assert.equal(lines[0], `driftle #${day}`);
  assert.match(lines[1], /^\d:\d\d\.\d\d\d$/);
  assert.ok(lines.at(-2)!.startsWith('https://'), 'the link last');
  assert.equal(shared.endsWith('\n'), true);

  // A reload: the try is used, the menu opens on unlimited and the daily shows the result again.
  await page.reload();
  await ready(page);
  assert.equal((await debug(page)).state.selected, 1, 'the menu opens on unlimited once the try is used');
  await page.keyboard.press('ArrowUp');
  await pressEnter(page);
  await until(page, 'the results again', (expected: number) => {
    const d = (window as any).lobbyDebug();
    return d.state.kind === 'dailyResults' && d.state.ticks === expected;
  }, ticks);
  assert.deepEqual(errors, [], 'no page error');
  await context.close();
});

test('a full localStorage: one sign-up for the page, the finished run sent and on the board', { timeout: TEST_MS }, async (t) => {
  const left = minutesLeftIfTooFew();
  if (left !== null) {
    t.skip(`${left} min to 00:00 UTC, less than the test may take: the day would change during it`);
    return;
  }
  const day = dayNumber(Date.now());
  const driven = drivenDailyLog(day);
  const context = await browser!.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: PIXEL_RATIO });
  let signUps = 0;
  context.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/auth/v1/signup')) signUps++;
  });
  // The try finished but not sent, as a page closed before its answer leaves it, then the storage filled to all but
  // STORAGE_LEFT characters.
  await context.addInitScript(
    ({ keys, record, settings, left }) => {
      if (localStorage.getItem(keys.daily)) return;
      localStorage.setItem(keys.daily, record);
      localStorage.setItem(keys.settings, settings);
      localStorage.setItem('reserve', 'r'.repeat(left));
      for (let size = 1 << 20, i = 0; size >= 1; ) {
        try {
          localStorage.setItem(`fill-${i}`, 'f'.repeat(size));
          i++;
        } catch {
          size >>= 1;
        }
      }
      localStorage.removeItem('reserve');
    },
    {
      keys: { daily: DAILY_KEY, settings: SETTINGS_KEY },
      record: serialiseDailyRecord(finishedRecord(day, driven.ticks, driven.text)),
      settings: JSON.stringify({ version: 1, nickname: 'Fulldisk' }),
      left: STORAGE_LEFT,
    },
  );
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/?lobby=debug&nocity=1`);
  await ready(page);
  assert.equal(await page.evaluate(() => {
    try {
      localStorage.setItem('probe', 'p'.repeat(1000));
      return 'written';
    } catch (error) {
      return (error as DOMException).name;
    }
  }), 'QuotaExceededError', 'the storage takes no session');
  assert.equal((await debug(page)).state.selected, 1, 'the try is used');
  await page.keyboard.press('ArrowUp');
  await pressEnter(page);
  await until(page, 'the daily results', () => (window as any).lobbyDebug().state.kind === 'dailyResults');
  try {
    await until(page, 'the run stored by the server', () => (window as any).lobbyDebug().daily?.sent?.status === 'stored');
    await until(page, 'the board with the own row', () => /#\d+ of \d+/.test((window as any).lobbyHudText().join('\n')));
  } finally {
    console.log(`full localStorage: ${signUps} sign-up(s)`);
  }
  assert.equal((await debug(page)).daily.sent.ticks, driven.ticks);
  const user = await dailyUser(page);
  assert.ok(user, 'the page is signed in');
  const runs = await serviceRows(`runs?user_id=eq.${user}&select=day,ticks,nickname`);
  assert.deepEqual(runs, [{ day, ticks: driven.ticks, nickname: 'Fulldisk' }]);
  assert.equal(signUps, 1, 'one anonymous sign-up for the page');
  const session = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('sb-')));
  assert.deepEqual(session, [], 'the session was kept in memory');
  assert.deepEqual(errors, [], 'no page error');
  await context.close();
});

test("a try given up after the countdown's start-attempt was lost: started again once online, and the board shown", { timeout: TEST_MS }, async (t) => {
  const left = minutesLeftIfTooFew();
  if (left !== null) {
    t.skip(`${left} min to 00:00 UTC, less than the test may take: the day would change during it`);
    return;
  }
  const context = await browser!.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: PIXEL_RATIO });
  let offline = true;
  const starts: string[] = [];
  await context.route('**/functions/v1/start-attempt', (route) => {
    starts.push(offline ? 'lost' : 'sent');
    return offline ? route.abort('internetdisconnected') : route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/?lobby=debug&nocity=1`);
  await ready(page);
  await pressEnter(page);
  await until(page, 'the pre-race screen', () => (window as any).lobbyDebug().state.kind === 'preRace');
  await pressEnter(page);
  await until(page, 'the countdown', () => (window as any).lobbyDebug().race?.phase === 'countdown');
  const day: number = (await debug(page)).daily.day;
  await page.keyboard.press('Escape');
  await until(page, 'the give-up question', () => (window as any).lobbyHudText().join('\n').includes('give up'));
  await pressEnter(page);
  await until(page, 'the daily results', () => (window as any).lobbyDebug().state.kind === 'dailyResults');
  await untilHere(page, "the countdown's start-attempt lost", () => starts.length > 0);
  assert.deepEqual(starts.filter((start) => start === 'sent'), [], 'nothing got through while offline');
  assert.equal((await debug(page)).daily.status, 'didNotFinish');
  offline = false;
  await until(page, 'the board without a rank', () => {
    const text = (window as any).lobbyHudText().join('\n');
    return !text.includes('leaderboard unavailable') && (/\d+ players?/.test(text) || text.includes('no finished runs yet')) && !/#\d+ of \d+/.test(text);
  });
  const user = await dailyUser(page);
  assert.ok(user, 'the page is signed in');
  assert.deepEqual((await serviceRows(`attempts?user_id=eq.${user}&select=day`)).map((row) => row.day), [day]);
  assert.deepEqual(await serviceRows(`runs?user_id=eq.${user}&select=day`), []);
  console.log(`did not finish: start-attempt ${starts.join(', ')}`);
  assert.deepEqual(errors, [], 'no page error');
  await context.close();
});
