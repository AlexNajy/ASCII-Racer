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
  const context = await browser.newContext({ viewport: { width: 480, height: 300 } });
  await context.addInitScript((name) => localStorage.setItem('ascii-racer-settings', JSON.stringify({ version: 1, nickname: name })), nickname);
  await context.addInitScript(countConnections);
  const page = await context.newPage();
  pages.push({ nickname, page });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/?lobby=debug`);
  await until(page, `${nickname} on the menu`, () => window.lobbyDebug?.().state.kind === 'menu');
  return { page, errors };
}

// A timeout says what was awaited and what every page's lobby and mesh looked like.
async function until(page, what, condition, arg) {
  try {
    await page.waitForFunction(condition, arg, { timeout: WAIT_MS, polling: 50 });
  } catch (error) {
    const states = await Promise.all(
      pages.map(async ({ nickname, page }) => {
        const state = await page.evaluate(() => {
          const debug = window.lobbyDebug?.();
          return debug && { state: debug.state.kind, status: debug.view?.status, mesh: debug.mesh, net: debug.net && { tick: debug.net.tick, status: debug.net.status, slot: debug.net.ownSlot, hostLink: debug.net.hostLink }, connections: window.connectionCount?.() };
        }).catch((reason) => String(reason));
        return `${nickname}: ${JSON.stringify(state)}`;
      }),
    );
    throw new Error(`waiting for ${what}: ${error.message}\n${states.join('\n')}`);
  }
}
const press = async (page, ...keys) => {
  for (const key of keys) await page.keyboard.press(key);
};
const debug = (page) => page.evaluate(() => window.lobbyDebug());

test('a host and two guests get a link each way to the host that carries bytes, drive the same simulation, and the host leaving closes them all', async () => {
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
  for (const [i, { page }] of players.entries()) {
    const moved = await page.evaluate(() => {
      const net = window.lobbyDebug().net;
      return net.cars[net.ownSlot].speed;
    });
    assert.ok(moved > 1, `player ${i}'s own car follows its keys: ${moved} m/s`);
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
});
