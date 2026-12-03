// Lobby races in real browsers on the local Supabase stack (npm run backend:test sets the environment): a host and two
// guests in separate Chrome contexts, everything through real key events. The host starts a race with Enter, every
// page counts down and shows its own gates and HUD, each car is driven to the finish by the test driver (run here on
// what the page shows: its own car and race, the route generated from the same seed), every page shows the same
// board, everyone drives freely after; a second race is ended by the host through the question; the host changes the
// settings mid-race and everyone races again in the new city; a guest's Enter starts nothing. Confirmed hashes are
// compared throughout and no guest asks for a resync. Waits on conditions, never on fixed sleeps.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { Car } from '../src/game/car.ts';
import { createDriver, driverInput, type DriverState } from '../src/game/driver.ts';
import type { LobbySettings } from '../src/game/lobbySettings.ts';
import { createLobbyWorld, lobbyRoute } from '../src/game/lobbyWorld.ts';
import { COUNTDOWN_TICKS, type RacePhase } from '../src/game/race.ts';
import type { Route } from '../src/game/route.ts';

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; run npm run backend:test`);
  return value;
}
const URL = env('SUPABASE_URL');
const KEY = env('SUPABASE_PUBLISHABLE_KEY');
const WAIT_MS = 30_000; // any one condition
const RACE_MS = 240_000; // driving a short route to the finish
const DRIVE_POLL_MS = 15;
const FREE_FORWARD_MS = 5_000; // throttle reaches 3 m/s in well under a second when nothing is in the way
const KEY_STEER_THRESHOLD = 0.5; // as the driver's keyboard mode
// Cheap to draw, as nothing here reads pixels: a third of the device pixels for about the same text grid (136 x 42
// cells at 800 x 500, 133 x 45 at full pixels; the race HUD, board, question and panel all fit) and no city meshes
// (nocity=1; cars, gates and the text layer still drawn). Three pages on 1.5 CPUs under software WebGL, as slow as CI:
// about 3 frames a second each without these, 30 with them.
const PIXEL_RATIO = 0.34;

const site = mkdtempSync(join(tmpdir(), 'lobby-race-browsers-'));
let server: Server | undefined;
let browser: Browser | undefined;
let origin = '';
interface Player {
  nickname: string;
  page: Page;
  errors: string[];
}
const players: Player[] = [];

before(async () => {
  const build = spawnSync('npx', ['--no', 'vite', 'build', '--outDir', site, '--emptyOutDir', '--logLevel', 'warn'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_SUPABASE_URL: URL, VITE_SUPABASE_KEY: KEY },
  });
  assert.equal(build.status, 0, 'the site builds');
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  server = createServer((request, response) => {
    const path = join(site, decodeURIComponent(new globalThis.URL(request.url ?? '/', 'http://x').pathname));
    const file = existsSync(path) && !path.endsWith('/') ? path : join(site, 'index.html');
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  const args = ['--disable-features=WebRtcHideLocalIpsWithMdns'];
  try {
    browser = await chromium.launch({ channel: 'chrome', args });
  } catch {
    browser = await chromium.launch({ args });
  }
});

after(async () => {
  await browser?.close();
  server?.close();
  rmSync(site, { recursive: true, force: true });
});

// What the pages report (lobby=debug) and the page's window: untyped, as they come from the page.
type Debug = any;
const debug = (page: Page): Promise<Debug> => page.evaluate(() => (window as any).lobbyDebug());

// What every page's lobby, simulation and race looked like, and the page errors so far.
async function pageStates(): Promise<string> {
  const states = await Promise.all(
    players.map(async ({ nickname, page, errors }) => {
      const state = await page
        .evaluate(() => {
          const d = (window as any).lobbyDebug?.();
          const net = d?.net;
          return d && {
            state: d.state.kind,
            asking: d.state.asking,
            status: d.view?.status,
            members: d.view?.members?.length,
            net: net && { role: net.role, tick: net.tick, shownTick: net.shownTick, status: net.status, slot: net.ownSlot, slots: net.slots, hostLink: net.hostLink, race: net.race, ownCar: net.ownCar, pumps: net.pumps, stats: net.stats },
            drawn: d.drawn && { race: d.drawn.race, board: d.drawn.board, question: d.drawn.question },
          };
        })
        .catch((reason: unknown) => String(reason));
      return `${nickname}: ${JSON.stringify(state)}\n${nickname} page errors: ${JSON.stringify(errors)}`;
    }),
  );
  return states.join('\n');
}

// Any failure says what every page looked like at that moment.
async function explained(body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${await pageStates()}`, { cause: error });
  }
}

async function until(page: Page, what: string, condition: (arg: any) => unknown, arg?: unknown, timeout = WAIT_MS): Promise<void> {
  try {
    await page.waitForFunction(condition, arg, { timeout, polling: 50 });
  } catch (error) {
    throw new Error(`waiting for ${what}: ${(error as Error).message}`);
  }
}
// Frames drawn over a second and the round trip of every link, as the page measures them.
function pace(): Promise<{ fps: number; rtt: number[] }> {
  return new Promise((resolve) => {
    let frames = 0;
    const start = performance.now();
    const frame = () => {
      frames++;
      if (performance.now() - start < 1000) requestAnimationFrame(frame);
      else resolve({ fps: (frames * 1000) / (performance.now() - start), rtt: Object.values((window as any).lobbyDebug().mesh.peers ?? {}).map((link: any) => Math.round(link.rtt ?? -1)) });
    };
    requestAnimationFrame(frame);
  });
}
// Enter acts only on a screen a frame has drawn, so it waits for one.
const press = async (page: Page, ...keys: string[]) => {
  for (const key of keys) {
    if (key === 'Enter') await until(page, 'the screen drawn', () => (window as any).lobbyDebug().screenDrawn);
    await page.keyboard.press(key);
  }
};
const everyone = (what: string, condition: (arg: any) => unknown, arg?: unknown, timeout = WAIT_MS) =>
  Promise.all(players.map(({ nickname, page }) => until(page, `${what} (${nickname})`, condition, arg, timeout)));

async function player(nickname: string): Promise<Player> {
  const context = await browser!.newContext({ viewport: { width: 800, height: 500 }, deviceScaleFactor: PIXEL_RATIO });
  await context.addInitScript((name) => localStorage.setItem('ascii-racer-settings', JSON.stringify({ version: 1, nickname: name })), nickname);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/?lobby=debug&audio=debug&nocity=1`);
  // lobbyDebug can be there before the world it reads on a slow page.
  await until(page, `${nickname} on the menu`, () => {
    try {
      return (window as any).lobbyDebug?.().state.kind === 'menu';
    } catch {
      return false;
    }
  });
  const joined = { nickname, page, errors };
  players.push(joined);
  return joined;
}

// The confirmed state's hash at a tick every page has passed, equal everywhere; no guest asked for a resync.
async function sameStates(what: string): Promise<void> {
  const ticks = await Promise.all(players.map(({ page }) => page.evaluate(() => (window as any).lobbyDebug().net.tick)));
  const at = Math.min(...ticks) - 1;
  const hashes = await Promise.all(players.map(({ page }) => page.evaluate((tick) => (window as any).lobbyNetDebug.hashAt(tick), at)));
  assert.ok(hashes[0] !== null && hashes.every((hash) => hash === hashes[0]), `${what}: states at tick ${at}: ${hashes.join(' ')}`);
  for (const { nickname, page } of players.slice(1)) {
    const { stats } = (await debug(page)).net;
    assert.equal(stats.resyncRequests, 0, `${what}: ${nickname} asked for no resync (${JSON.stringify(stats.resyncReasons)})`);
  }
}

// Each page's car driven by the test driver on what that page shows, through real keys, until every page's own race
// is finished. Returns each page's finish in race ticks as its own HUD had it.
async function driveToFinish(settings: LobbySettings, seed: number): Promise<number[]> {
  const world = createLobbyWorld(settings, false);
  const route = lobbyRoute(world, seed);
  assert.ok(route, `the route of seed ${seed}`);
  const started = Date.now();
  return Promise.all(players.map(({ page }) => drive(page, route!, started)));
}

const KEYS = { throttle: 'KeyW', brake: 'KeyS', left: 'KeyA', right: 'KeyD' } as const;

async function drive(page: Page, route: Route, started: number): Promise<number> {
  const driver: DriverState = createDriver();
  const held = new Set<string>();
  let steerLeft = 0;
  let lastTick = -1;
  let raced = false;
  let nextGate = 0;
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
  for (;;) {
    assert.ok(Date.now() - started < RACE_MS, 'every car reaches the finish in time');
    const shown = await page.evaluate(() => {
      const d = (window as any).lobbyDebug();
      return { car: d.net.ownCar, tick: d.net.shownTick, race: d.drawn.race };
    });
    if (shown.race?.phase === 'finished') {
      for (const key of [...held]) await set(key, false);
      return shown.race.finishTick - shown.race.startTick - COUNTDOWN_TICKS;
    }
    // The own race is gone from the screen only after the end: the grace after the first finish ran out first.
    assert.ok(!raced || shown.race, `the race ended before this car finished (next gate ${nextGate} of ${route.gates.length})`);
    if (shown.race) {
      raced = true;
      nextGate = shown.race.nextGate;
    }
    if (!shown.car || !shown.race || shown.tick === lastTick) {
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
}

const countdownOnEveryPage = (startedAfter: number) =>
  everyone(
    'the countdown on the grid, its own gates and HUD',
    (after: number) => {
      const d = (window as any).lobbyDebug();
      const race = d.drawn.race;
      const text = (window as any).lobbyHudText().join('\n');
      return race && race.phase === 'countdown' && race.startTick > after && race.nextGate === 0 && race.gates === d.net.gates && new RegExp(`GATE +0/${race.gates} `).test(text);
    },
    startedAfter,
  );

const confirmedTick = async (page: Page) => (await debug(page)).net.tick as number;

test('a host and two guests race through real keys: start, gates, finish, board, end by the question, settings mid-race', { timeout: 15 * 60_000 }, () => explained(async () => {
  const host = (await player('Hosty')).page;
  // Create lobby: a small city with short routes, so a race is a minute.
  await press(host, 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter');
  await until(host, 'the create screen', () => (window as any).lobbyDebug().state.kind === 'createLobby');
  await press(host, 'ArrowDown', 'ArrowLeft', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowDown', 'Enter');
  await until(host, 'the host open', () => (window as any).lobbyDebug().view?.status === 'open');
  let settings: LobbySettings = (await debug(host)).state.settings;
  assert.equal(settings.size, 'small');
  assert.equal(settings.routeLength, 'short');
  const code = (await debug(host)).view.code;
  for (const nickname of ['Guesta', 'Guestb']) {
    const guest = (await player(nickname)).page;
    await press(guest, 'ArrowDown', 'ArrowDown', 'Enter');
    await guest.keyboard.type(code);
    await press(guest, 'Enter');
    await until(guest, `${nickname} in the lobby`, () => (window as any).lobbyDebug().state.kind === 'lobby');
  }
  const driving = () => {
    const net = (window as any).lobbyDebug().net;
    return net && (net.role === 'host' || (net.status === 'running' && net.ownSlot >= 0));
  };
  await everyone('driving its car', driving);
  const guests = players.slice(1).map(({ page }) => page);

  // A guest's Enter starts nothing.
  await press(guests[0], 'Enter');
  const after = (await confirmedTick(host)) + 60;
  await until(host, 'a second gone', (tick: number) => (window as any).lobbyDebug().net.tick > tick, after);
  for (const { page } of players) assert.equal((await debug(page)).net.race, null, "a guest's Enter started no race");

  // The host's Enter starts a race: the countdown on every page, then everyone driven to the finish.
  for (const { page } of players) await page.evaluate(() => (window as any).audioDebug.raceSounds());
  let pressed = Date.now();
  await press(host, 'Enter');
  await countdownOnEveryPage(-1);
  console.log(`start: the countdown on every page ${Date.now() - pressed} ms after the host's Enter`);
  await sameStates('in the countdown');
  const first = (await debug(host)).net.race;
  assert.deepEqual(first.racers.map((racer: unknown) => racer !== null).slice(0, 3), [true, true, true], 'three racers');
  const times = await driveToFinish(settings, first.seed);
  await everyone('the confirmed race ended', () => (window as any).lobbyDebug().net.race?.phase === 'ended');
  const boards = await Promise.all(players.map(async ({ nickname, page }) => {
    await until(page, `the board on ${nickname}'s page`, () => {
      const board = (window as any).lobbyDebug().drawn.board;
      return board && (window as any).lobbyHudText().join('\n').includes('RESULTS');
    }, undefined, WAIT_MS);
    return (await debug(page)).drawn.board as { place: number | null; nickname: string; ticks: number | null; own: boolean }[];
  }));
  const plain = (board: typeof boards[number]) => board.map(({ place, nickname, ticks }) => ({ place, nickname, ticks }));
  for (const board of boards) assert.deepEqual(plain(board), plain(boards[0]), 'the same placings, names and times on every page');
  assert.deepEqual(boards[0].map(({ ticks }) => ticks).sort(), [...times].sort(), 'the board has the times each page showed');
  boards.forEach((board, i) => assert.equal(board.find(({ own }) => own)?.nickname, players[i].nickname, 'the own row marked'));
  await sameStates('after the first race');
  // Each page heard its own countdown, go, every checkpoint and its finish, each once.
  for (const { nickname, page } of players) {
    const { log } = await page.evaluate(() => (window as any).audioDebug.raceSounds());
    const kinds = log.map(({ kind }: { kind: string }) => kind).join(' ');
    const gates = (await debug(page)).net.gates as number;
    assert.equal(kinds, ['beep', 'beep', 'beep', 'go', ...Array(gates - 1).fill('checkpoint'), 'finish'].join(' '), `${nickname}'s race sounds`);
  }
  console.log(`first race: ${boards[0].map(({ place, nickname, ticks }) => `${place}. ${nickname} ${ticks}`).join(', ')}`);
  for (const { nickname, page } of players.slice(1)) {
    const { stats } = (await debug(page)).net;
    console.log(`${nickname} through the first race: own inputs substituted ${stats.ownSubstituted} of ${stats.ownInputs}`);
  }

  // Free driving after: a guest's car answers its keys, nobody is held.
  // Forwards, or backwards when it stopped after its finish against something ahead (the city is random).
  const freeDriving = async (key: string, timeout: number) => {
    await guests[1].keyboard.down(key);
    try {
      await until(guests[1], `free driving after the race (${key})`, () => {
        const net = (window as any).lobbyDebug().net;
        return net.shownCars[net.ownSlot]?.speed > 3;
      }, undefined, timeout);
    } finally {
      await guests[1].keyboard.up(key);
    }
  };
  await freeDriving('KeyW', FREE_FORWARD_MS).catch(() => freeDriving('KeyS', WAIT_MS));

  // A second race, ended by the host through the question: Enter asks, Enter ends.
  await press(host, 'Enter');
  await countdownOnEveryPage(first.startTick);
  await until(host, 'the second race running', () => (window as any).lobbyDebug().net.race?.phase === 'running');
  await press(host, 'Enter');
  await until(host, 'the question on screen', () => {
    const d = (window as any).lobbyDebug();
    return d.state.asking && d.drawn.question && (window as any).lobbyHudText().join('\n').includes('end race?');
  });
  await press(host, 'Escape');
  await until(host, 'the question gone, the lobby kept', () => {
    const d = (window as any).lobbyDebug();
    return d.state.kind === 'lobby' && !d.state.asking && d.net.race?.phase === 'running';
  });
  await press(host, 'Enter');
  await until(host, 'the question again', () => (window as any).lobbyDebug().drawn.question);
  await press(host, 'Enter');
  await everyone('the second race ended by the host', () => {
    const d = (window as any).lobbyDebug();
    return d.net.race?.phase === 'ended' && d.drawn.board?.length === 3 && d.drawn.board.every((row: any) => row.ticks === null);
  });
  await sameStates('after the end by the question');

  // A third race, and the host changes the settings while it runs: everyone goes to the new city, the lobby stays.
  const second = (await debug(host)).net.race;
  await until(host, 'three seconds since the last start', (start: number) => (window as any).lobbyDebug().net.tick >= start + 180, second.startTick);
  await press(host, 'Enter');
  await countdownOnEveryPage(second.startTick);
  await press(host, 'KeyL');
  await until(host, 'the settings screen with apply', () => (window as any).lobbyDebug().state.settingsScreen?.apply === true);
  pressed = Date.now();
  await press(host, 'ArrowDown', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter');
  await everyone('the new city', () => {
    const d = (window as any).lobbyDebug();
    return d.state.kind === 'lobby' && d.blocks === 8 && d.state.settings.size === 'medium';
  });
  await everyone('driving again', driving);
  console.log(`settings: everyone driving in the new city ${Date.now() - pressed} ms after the host's apply`);
  const changed = await Promise.all(players.map((p) => debug(p.page)));
  for (const d of changed) {
    assert.equal(d.view.code, code, 'the same lobby code');
    assert.equal(d.view.members.length, 3, 'everyone still in');
    assert.equal(d.net.race, null, 'the old race ended with the old world');
  }
  settings = changed[0].state.settings;
  assert.equal(settings.size, 'medium');
  await sameStates('in the new city');
  await press(host, 'Enter');
  await countdownOnEveryPage(-1);
  await sameStates('racing in the new city');

  for (const { nickname, page } of players) {
    const { fps, rtt } = await page.evaluate(pace);
    console.log(`${nickname}: ${fps.toFixed(1)} frames a second, round trips ${rtt.join(', ')} ms`);
  }
  for (const { nickname, page } of players.slice(1)) {
    const { stats } = (await debug(page)).net;
    console.log(`${nickname} since the new city: rewinds ${stats.rewinds} (race ${stats.rewindReasons.race}), most steps a call ${stats.maxStepsPerPump}, horizon max ${stats.maxHorizon}, own inputs substituted ${stats.ownSubstituted} of ${stats.ownInputs}`);
  }
  for (const { nickname, errors } of players) assert.deepEqual(errors, [], `${nickname}: no page error`);
}));
