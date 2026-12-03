// The peer mesh and the lobby simulation in real browsers on the local Supabase stack (npm run backend:test sets the
// environment): the site is built against the stack into a temporary folder and served; a host and two guests in
// separate Chrome contexts get a direct link from the host to each guest (a star: none between the guests), drive with
// real key events and simulate the same states, carry test bytes both ways on both channels, and the host's Esc
// closes every RTCPeerConnection (counted through a wrapped constructor). Waits on conditions, never on fixed sleeps.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

const URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
if (!URL || !KEY) throw new Error('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are not set; run npm run backend:test');
const WAIT_MS = 30_000; // any one condition
const PLAYERS = 3;
const PACKETS = 20;
// Cheap to draw, as nothing here reads pixels: half the device pixels and no city meshes (nocity=1). Three pages on 1.5
// CPUs under software WebGL, as slow as CI: about 3 frames a second each without these, 30 with them.
const PIXEL_RATIO = 0.5;
const MOVED_M = 5; // 2.8 s of throttle from standing drives about 40 m; with no input a car stays where it stood

const site = mkdtempSync(join(tmpdir(), 'lobby-browsers-'));
let server;
let browser;
let origin;
const pages = []; // every player's, for what a timeout prints

before(async () => {
  const build = spawnSync('npx', ['--no', 'vite', 'build', '--outDir', site, '--emptyOutDir', '--logLevel', 'warn'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_SUPABASE_URL: URL, VITE_SUPABASE_KEY: KEY },
  });
  assert.equal(build.status, 0, 'the site builds');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  server = createServer((request, response) => {
    const path = join(site, decodeURIComponent(new globalThis.URL(request.url, 'http://x').pathname));
    const file = existsSync(path) && !path.endsWith('/') ? path : join(site, 'index.html');
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    response.end(readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  // Plain host candidates instead of mDNS names, which need multicast that a CI runner may not have.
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

function countConnections() {
  const Original = window.RTCPeerConnection;
  const all = [];
  window.connectionCount = () => ({ created: all.length, live: all.filter((pc) => !pc.closedByPage && pc.connectionState !== 'closed').length });
  window.RTCPeerConnection = class extends Original {
    constructor(...args) {
      super(...args);
      all.push(this);
    }
    close() {
      this.closedByPage = true;
      return super.close();
    }
  };
}

async function player(nickname) {
  const context = await browser.newContext({ viewport: { width: 480, height: 300 }, deviceScaleFactor: PIXEL_RATIO });
  await context.addInitScript((name) => localStorage.setItem('ascii-racer-settings', JSON.stringify({ version: 1, nickname: name })), nickname);
  await context.addInitScript(countConnections);
  const page = await context.newPage();
  const errors = [];
  pages.push({ nickname, page, errors });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/?lobby=debug&nocity=1`);
  // lobbyDebug can be there before the world it reads on a slow page.
  await until(page, `${nickname} on the menu`, () => {
    try {
      return window.lobbyDebug?.().state.kind === 'menu';
    } catch {
      return false;
    }
  });
  return { page, errors };
}

// What every page's lobby, mesh and simulation looked like, and the page errors so far.
async function pageStates() {
  const states = await Promise.all(
    pages.map(async ({ nickname, page, errors }) => {
      const state = await page.evaluate(() => {
        const debug = window.lobbyDebug?.();
        const net = debug?.net;
        return debug && {
          state: debug.state.kind,
          status: debug.view?.status,
          mesh: debug.mesh,
          net: net && { role: net.role, tick: net.tick, shownTick: net.shownTick, status: net.status, slot: net.ownSlot, slots: net.slots, hostLink: net.hostLink, race: net.race?.phase ?? null, cars: net.cars, pumps: net.pumps, stats: net.stats },
          connections: window.connectionCount?.(),
        };
      }).catch((reason) => String(reason));
      return `${nickname}: ${JSON.stringify(state)}\n${nickname} page errors: ${JSON.stringify(errors)}`;
    }),
  );
  return states.join('\n');
}

// Any failure says what every page looked like at that moment.
async function explained(body) {
  try {
    await body();
  } catch (error) {
    throw new Error(`${error.message}\n${await pageStates()}`, { cause: error });
  }
}

async function until(page, what, condition, arg) {
  try {
    await page.waitForFunction(condition, arg, { timeout: WAIT_MS, polling: 50 });
  } catch (error) {
    throw new Error(`waiting for ${what}: ${error.message}`);
  }
}
// Frames drawn over a second and the round trip of every link, as the page measures them.
function pace() {
  return new Promise((resolve) => {
    let frames = 0;
    const start = performance.now();
    const frame = () => {
      frames++;
      if (performance.now() - start < 1000) requestAnimationFrame(frame);
      else resolve({ fps: (frames * 1000) / (performance.now() - start), rtt: Object.values(window.lobbyDebug().mesh.peers ?? {}).map((link) => Math.round(link.rtt ?? -1)) });
    };
    requestAnimationFrame(frame);
  });
}
// Enter acts only on a screen a frame has drawn, so it waits for one.
const press = async (page, ...keys) => {
  for (const key of keys) {
    if (key === 'Enter') await until(page, 'the screen drawn', () => window.lobbyDebug().screenDrawn);
    await page.keyboard.press(key);
  }
};
const debug = (page) => page.evaluate(() => window.lobbyDebug());

test('a host and two guests get a link each way to the host that carries bytes, drive the same simulation, and the host leaving closes them all', () => explained(async () => {
  const players = [await player('Hosty')];
  const host = players[0].page;
  await press(host, 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowUp', 'Enter');
  await until(host, 'the host open', () => window.lobbyDebug().view?.status === 'open');
  const code = (await debug(host)).view.code;
  for (let i = 1; i < PLAYERS; i++) {
    const guest = await player(`Guest${i}`);
    await press(guest.page, 'ArrowDown', 'ArrowDown', 'Enter');
    await guest.page.keyboard.type(code);
    await press(guest.page, 'Enter');
    await until(guest.page, `guest ${i} in the lobby`, () => window.lobbyDebug().state.kind === 'lobby');
    players.push(guest);
  }
  const allOpen = (count) => {
    const peers = Object.values(window.lobbyDebug().mesh.peers ?? {});
    return peers.length === count && peers.every((link) => link.state === 'open' && link.rtt !== null);
  };
  for (const [i, { page }] of players.entries()) await until(page, `every link of player ${i} open`, allOpen, i === 0 ? PLAYERS - 1 : 1);
  const states = await Promise.all(players.map(({ page }) => debug(page)));
  // One offer and one answer per guest; an honest retry on a slow machine may cost one more round.
  const signals = states.reduce((sum, state) => sum + state.mesh.signals, 0);
  assert.ok(signals >= 2 * (PLAYERS - 1) && signals <= 4 * (PLAYERS - 1), `signalling broadcasts: ${signals}`);

  // Everyone drives the same simulation: each guest has its car, holds keys, and every page has the same state at
  // the same ticks, without a resync.
  const driving = () => {
    const net = window.lobbyDebug().net;
    return net && (net.role === 'host' || (net.status === 'running' && net.ownSlot >= 0));
  };
  for (const [i, { page }] of players.entries()) await until(page, `player ${i} driving its car`, driving);
  const ownCar = (page) => page.evaluate(() => {
    const net = window.lobbyDebug().net;
    return net.cars[net.ownSlot];
  });
  const standing = await Promise.all(players.map(({ page }) => ownCar(page)));
  const combos = [['KeyW'], ['KeyW', 'KeyA'], ['KeyW', 'KeyD'], ['KeyW', 'Space', 'KeyA']];
  for (let round = 0; round < combos.length; round++) {
    await Promise.all(players.map(async ({ page }, i) => {
      for (const key of combos[(round + i) % combos.length]) await page.keyboard.down(key);
    }));
    await host.waitForTimeout(700);
    await Promise.all(players.map(async ({ page }, i) => {
      for (const key of combos[(round + i) % combos.length]) await page.keyboard.up(key);
    }));
  }
  // Distance from where it stood, not the speed at the end: the city is random and a car steered blind can end
  // pressed against a building, standing, after driving tens of metres.
  for (const [i, { page }] of players.entries()) {
    const car = await ownCar(page);
    const moved = Math.hypot(car.x - standing[i].x, car.z - standing[i].z);
    assert.ok(moved > MOVED_M, `player ${i}'s own car follows its keys: ${moved.toFixed(2)} m from where it stood, ${car.speed.toFixed(2)} m/s now`);
  }
  for (const { nickname, page } of pages) {
    const { fps, rtt } = await page.evaluate(pace);
    console.log(`${nickname}: ${fps.toFixed(1)} frames a second, round trips ${rtt.join(', ')} ms`);
  }
  const ticks = await Promise.all(players.map(({ page }) => page.evaluate(() => window.lobbyDebug().net.tick)));
  const at = Math.min(...ticks) - 1;
  // Every page passes that tick's hash, recorded as it was reached.
  const hashes = await Promise.all(players.map(({ page }) => page.evaluate((tick) => window.lobbyNetDebug.hashAt(tick), at)));
  assert.ok(hashes[0] !== null && hashes.every((hash) => hash === hashes[0]), `states at tick ${at}: ${hashes.join(' ')}`);
  for (const { page } of players.slice(1)) {
    const { stats } = (await debug(page)).net;
    assert.equal(stats.resyncRequests, 0, 'no resync');
    assert.equal(stats.snapshotsApplied, 1, 'one snapshot, at the join');
  }
  assert.equal((await debug(host)).net.stats.resyncsServed, 0);

  for (const { page } of players) {
    await page.evaluate((count) => {
      for (let i = 0; i < count; i++) window.lobbyMeshDebug.send('inputs', 'all', 100);
      for (let i = 0; i < count; i++) window.lobbyMeshDebug.send('control', 'all', 1_000);
    }, PACKETS);
  }
  const ids = states.map((state) => state.view.self);
  for (const [i, { page }] of players.entries()) {
    const from = i === 0 ? ids.slice(1) : [ids[0]];
    // Unordered inputs without retransmits may lose a packet even on one machine; control is reliable.
    await until(page, `every control packet at player ${i}`, ({ from, packets }) => from.every((peer) => window.lobbyDebug().mesh.received[peer]?.control === packets), { from, packets: PACKETS });
    const received = (await debug(page)).mesh.received;
    for (const peer of from) {
      assert.equal(received[peer].bad, 0, 'every packet intact');
      assert.ok(received[peer].inputs >= PACKETS - 1, `inputs arrived: ${received[peer].inputs} of ${PACKETS}`);
    }
  }

  await press(host, 'Escape');
  for (const [i, { page }] of players.slice(1).entries()) await until(page, `guest ${i + 1} told the lobby closed`, () => window.lobbyDebug().state.kind === 'joinLobby');
  for (const [i, { page }] of players.entries()) {
    await until(page, `no live connection at player ${i}`, () => window.connectionCount().live === 0);
    const { created } = await page.evaluate(() => window.connectionCount());
    const links = i === 0 ? PLAYERS - 1 : 1;
    assert.ok(created >= links && created <= 2 * links, `connections created: ${created}`);
  }
  for (const { errors } of players) assert.deepEqual(errors, []);
}));
