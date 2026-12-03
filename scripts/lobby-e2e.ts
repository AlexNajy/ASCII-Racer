// Lobby presence end to end on the local Supabase stack (npm run backend:test sets the environment): real supabase-js
// clients, each with its own connection, through the browser's channel wrapper and the lobby session, no sign-in.
// Waits on conditions, never on fixed sleeps. The fakes are raw supabase-js clients with the publishable key and the
// code: anyone with the code is trusted, so only robustness is checked against them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { lobbyRealtimeOptions, lobbyTransport } from '../src/app/lobbyChannelBrowser.ts';
import { peerIdFrom } from '../src/app/lobbyMember.ts';
import { HOST_GRACE_MS, JOIN_TIMEOUT_MS, LobbySession, SETTINGS_MIN_GAP_MS, SETTINGS_TRACK_GAP_MS, type LobbyStatus, type LobbyView } from '../src/app/lobbySession.ts';
import { defaultLobbySettings, MAX_PLAYERS, serialiseLobbySettings } from '../src/game/lobbySettings.ts';
import { randomLobbyCode } from '../src/game/lobbyCode.ts';
import { lobbyVersionKey } from '../src/game/lobbyVersion.ts';

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; run npm run backend:test`);
  return value;
}
const URL = env('SUPABASE_URL');
const KEY = env('SUPABASE_PUBLISHABLE_KEY');
const WAIT_MS = 15_000; // any one condition

const timer = {
  set(callback: () => void, ms: number) {
    const id = setTimeout(callback, ms);
    return () => clearTimeout(id);
  },
};
const random32 = () => Math.floor(Math.random() * 2 ** 32);
const clients: SupabaseClient[] = [];

interface Player {
  session: LobbySession;
  view(): LobbyView;
  client: SupabaseClient;
}

function player(role: 'host' | 'guest', code: string, version = lobbyVersionKey(), codes: string[] = [], peer = peerIdFrom(random32), nickname = `p${peer.slice(0, 6)}`): Player {
  // The app's client options: oversized presence metas are dropped before the library's presence code.
  const client: SupabaseClient = createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false }, realtime: lobbyRealtimeOptions(() => client) });
  clients.push(client);
  const deps = {
    transport: lobbyTransport(async () => client, peer),
    timer,
    now: () => Date.now(),
    random: Math.random,
    randomCode: () => codes.shift() ?? randomLobbyCode(Math.random),
    self: { peer, nickname, shape: 'coupe' as const, color: 'ember', version },
    changed: () => undefined,
  };
  const session = role === 'host' ? LobbySession.host(deps, code, defaultLobbySettings(1234)) : LobbySession.guest(deps, code);
  return { session, client, view: () => session.view() };
}

// A raw client on the lobby's channel, its presence under any key.
async function raw(code: string, key: string) {
  const client = createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  clients.push(client);
  const channel = client.channel(`lobby:${code}`, { config: { presence: { key }, broadcast: { self: false, ack: true } } });
  channel.on('presence', { event: 'sync' }, () => undefined);
  await new Promise<void>((resolve, reject) =>
    channel.subscribe((s) => (s === 'SUBSCRIBED' ? resolve() : s !== 'CLOSED' && reject(new Error(s)))),
  );
  return channel;
}

async function until(what: string, condition: () => boolean, ms = WAIT_MS): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const status = (p: Player, s: LobbyStatus) => () => p.view().status === s;
const count = (p: Player, n: number) => () => p.view().members.length === n;

// Closing the sockets at once; the library's own pending pushes would keep the process up for their 10 s timeouts,
// so it exits shortly after (with the runner's exit code).
test.after(() => {
  for (const client of clients) void client.realtime.disconnect();
  setTimeout(() => process.exit(), 500).unref();
});

test('create, join, counts on both sides, the ninth refused, a guest leaving', async () => {
  const code = randomLobbyCode(Math.random);
  const host = player('host', code);
  await until('the host open', status(host, 'open'));
  const guests: Player[] = [];
  for (let i = 0; i < MAX_PLAYERS - 1; i++) {
    const guest = player('guest', code);
    await until(`guest ${i + 1} joined`, status(guest, 'joined'));
    guests.push(guest);
  }
  await until('8 on the host', count(host, MAX_PLAYERS));
  for (const guest of guests) await until('8 on every guest', count(guest, MAX_PLAYERS));
  assert.deepEqual(guests[0].view().settingsText, serialiseLobbySettings(defaultLobbySettings(1234)));
  assert.deepEqual(guests[3].view().members.map((m) => m.peer), host.view().members.map((m) => m.peer));
  const ninth = player('guest', code);
  await until('the ninth refused', status(ninth, 'full'));
  await until('still 8 on the host', count(host, MAX_PLAYERS));
  guests[2].session.leave();
  await until('7 on the host', count(host, MAX_PLAYERS - 1));
  await until('7 on a guest', count(guests[0], MAX_PLAYERS - 1));
  for (const p of [host, ...guests]) p.session.leave();
});

test('another simulation version is refused; a wrong code is not found', async () => {
  const code = randomLobbyCode(Math.random);
  const host = player('host', code);
  await until('the host open', status(host, 'open'));
  const stale = player('guest', code, lobbyVersionKey() + 1);
  await until('version mismatch', status(stale, 'versionMismatch'));
  assert.equal(host.view().members.length, 1);
  const lost = player('guest', randomLobbyCode(Math.random));
  await until('not found', status(lost, 'notFound'), JOIN_TIMEOUT_MS + WAIT_MS);
  host.session.leave();
});

test('changed settings reach the guests; the host leaving closes the lobby', async () => {
  const code = randomLobbyCode(Math.random);
  const host = player('host', code);
  await until('the host open', status(host, 'open'));
  const a = player('guest', code);
  const b = player('guest', code);
  await until('a joined', status(a, 'joined'));
  await until('b joined', status(b, 'joined'));
  const next = { ...defaultLobbySettings(99), size: 'large' as const };
  host.session.setSettings(next);
  await until('a sees the new settings', () => a.view().settingsText === serialiseLobbySettings(next));
  await until('b sees the new settings', () => b.view().settingsText === serialiseLobbySettings(next));
  host.session.leave();
  await until('a closed', status(a, 'closed'), HOST_GRACE_MS + WAIT_MS);
  await until('b closed', status(b, 'closed'), HOST_GRACE_MS + WAIT_MS);
});

test("a host's reconnect keeps the lobby, and its settings changes after it still reach the guests", async () => {
  const code = randomLobbyCode(Math.random);
  const host = player('host', code);
  await until('the host open', status(host, 'open'));
  const guest = player('guest', code);
  await until('the guest joined', status(guest, 'joined'));
  await host.client.removeAllChannels(); // the channel closes under the session: it reconnects with a new meta
  await until('the host reconnecting', () => host.view().status !== 'open');
  await until('the host open again', status(host, 'open'));
  const next = { ...defaultLobbySettings(77), size: 'small' as const };
  host.session.setSettings(next);
  await until('the guest sees the new settings', () => guest.view().settingsText === serialiseLobbySettings(next), SETTINGS_MIN_GAP_MS + WAIT_MS);
  assert.equal(guest.view().status, 'joined');
  for (const p of [host, guest]) p.session.leave();
});

test('a code collision between two hosts is resolved', async () => {
  const code = randomLobbyCode(Math.random);
  const first = player('host', code);
  await until('the first host open', status(first, 'open'));
  const other = randomLobbyCode(Math.random);
  const second = player('host', code, lobbyVersionKey(), [other]);
  await until('the second host open', status(second, 'open'));
  assert.equal(first.view().code, code);
  assert.equal(second.view().code, other);
  const guest = player('guest', code);
  await until('the guest joined', status(guest, 'joined'));
  assert.equal(guest.view().members[0].peer, first.view().self);
  for (const p of [first, second, guest]) p.session.leave();
});

test('a guest leaving and joining again with the same peer id is seen by everyone, renamed too', async () => {
  const code = randomLobbyCode(Math.random);
  const host = player('host', code);
  await until('the host open', status(host, 'open'));
  const other = player('guest', code);
  await until('other joined', status(other, 'joined'));
  const peer = peerIdFrom(random32);
  for (const nickname of ['first', 'second']) {
    const guest = player('guest', code, lobbyVersionKey(), [], peer, nickname);
    await until(`${nickname} joined`, status(guest, 'joined'));
    for (const p of [host, other]) await until(`${nickname} shown`, () => p.view().members.some((m) => m.peer === peer && m.nickname === nickname));
    guest.session.leave();
    await until(`${nickname} gone`, () => !host.view().members.some((m) => m.peer === peer));
  }
  for (const p of [host, other]) p.session.leave();
});

test("a replaced socket: the new meta under the same peer id counts while the old one lingers, for a guest and for the host", async () => {
  const code = randomLobbyCode(Math.random);
  const host = player('host', code);
  await until('the host open', status(host, 'open'));
  const guest = player('guest', code);
  await until('the guest joined', status(guest, 'joined'));
  const meta = (view: LobbyView) => {
    const me = view.members.find((m) => m.peer === view.self)!;
    return { peer: me.peer, role: me.role, nickname: me.nickname, shape: me.shape, color: me.color, version: me.version, joined: me.joined, ...(me.settings ? { settings: me.settings } : {}) };
  };
  // A guest's new connection under its peer id, tracked before the old one goes.
  const guestCopy = await raw(code, guest.view().self);
  assert.equal(await guestCopy.track(meta(guest.view())), 'ok');
  const watcherPeer = guest.view().self;
  guest.session.leave();
  await until('the old meta gone', () => (guestCopy.presenceState()[watcherPeer] ?? []).length === 1);
  await until('the host has synced past it', () => host.view().members.length === 2);
  assert.ok(host.view().members.some((m) => m.peer === watcherPeer), 'the guest stays shown on its new meta');
  // A host's new connection, with changed settings, while its old one is still there.
  const changed = { ...defaultLobbySettings(55), size: 'small' as const };
  const reader = player('guest', code);
  await until('a reader joined', status(reader, 'joined'));
  const hostCopy = await raw(code, host.view().self);
  assert.equal(await hostCopy.track({ ...meta(host.view()), settings: serialiseLobbySettings(changed) }), 'ok');
  await until('the reader takes the newest host meta', () => reader.view().settingsText === serialiseLobbySettings(changed), SETTINGS_MIN_GAP_MS + WAIT_MS);
  host.session.leave(); // the old one goes; the new one is still the host
  await until('the host copy is the host alone', () => reader.view().members.filter((m) => m.role === 'host').length === 1);
  assert.equal(reader.view().status, 'joined');
  reader.session.leave();
  await guestCopy.untrack();
  await hostCopy.untrack();
});

test('oversized payloads, fifty fake members, join keys at the bounds and a settings thrash: nothing breaks, honest players come and go', async () => {
  const code = randomLobbyCode(Math.random);
  const host = player('host', code);
  await until('the host open', status(host, 'open'));
  const guest = player('guest', code);
  await until('the guest joined', status(guest, 'joined'));
  const fake = (i: number, extra = {}) => ({ peer: i.toString(16).padStart(16, 'c'), role: 'guest', nickname: `fake${i}`, shape: 'coupe', color: 'ember', version: lobbyVersionKey(), joined: Date.now() + i, ...extra });
  const big = await raw(code, 'big');
  assert.equal(await big.track({ ...fake(900), nickname: 'x'.repeat(500_000) }), 'ok');
  const wide = await raw(code, 'wide');
  assert.equal(await wide.track(Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`f${i}`, 'xxxxxxxxxx']))), 'ok');
  const bounds = await raw(code, 'bounds');
  assert.equal(await bounds.track(fake(901, { joined: Number.MAX_SAFE_INTEGER })), 'ok');
  await Promise.all(Array.from({ length: 50 }, async (_, i) => assert.equal(await (await raw(code, `f${i}`)).track(fake(i)), 'ok')));
  // Settings thrash: twenty connections under the host's peer id, each with other settings (one client's own tracks are
  // rate limited by the server, so a single client can't thrash).
  const thrash = await Promise.all(Array.from({ length: 20 }, () => raw(code, host.view().self)));
  await Promise.all(thrash.map(async (channel, seed) => assert.equal(await channel.track({ ...fake(0), peer: host.view().self, role: 'host', settings: serialiseLobbySettings(defaultLobbySettings(seed + 1)) }), 'ok')));
  await until('every fake seen', () => guest.view().members.length === MAX_PLAYERS);
  const started = performance.now();
  for (let i = 0; i < 1_000; i++) guest.view();
  assert.ok(performance.now() - started < 50, 'the view is a read');
  assert.equal(guest.view().status, 'joined');
  assert.equal(host.view().status, 'open');
  assert.ok(guest.view().members.some((m) => m.peer === host.view().self) && host.view().members.some((m) => m.peer === guest.view().self));
  await Promise.all(thrash.map((channel) => channel.unsubscribe()));
  await until('the host its own meta again', () => guest.view().settingsText === host.view().settingsText, SETTINGS_MIN_GAP_MS + WAIT_MS);
  guest.session.leave();
  await until('the guest gone from the host', () => !host.view().members.some((m) => m.peer === guest.view().self));
  const late = player('guest', code);
  await until('a late joiner refused: the fakes fill the lobby', status(late, 'full'));
  host.session.leave();
});

test("a host changing its settings six times in three seconds stays open; the guest ends with the latest", async () => {
  const code = randomLobbyCode(Math.random);
  const host = player('host', code);
  await until('the host open', status(host, 'open'));
  const guest = player('guest', code);
  await until('the guest joined', status(guest, 'joined'));
  const statuses = new Set<string>();
  const watching = setInterval(() => statuses.add(`${host.view().status}/${guest.view().status}`), 20);
  let last = defaultLobbySettings(1);
  for (let seed = 1; seed <= 6; seed++) {
    last = defaultLobbySettings(5000 + seed);
    host.session.setSettings(last);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await until('the guest sees the latest settings', () => guest.view().settingsText === serialiseLobbySettings(last), SETTINGS_TRACK_GAP_MS + SETTINGS_MIN_GAP_MS + WAIT_MS);
  // The server's refusal would show only as a track timing out (10 s) and the guest closing after its grace.
  await new Promise((resolve) => setTimeout(resolve, 12_000));
  clearInterval(watching);
  assert.deepEqual([...statuses], ['open/joined']);
  for (const p of [host, guest]) p.session.leave();
});

test("a member's 50 000-key meta never reaches the library's presence state of a player; honest members come and go", async () => {
  const code = randomLobbyCode(Math.random);
  const host = player('host', code);
  await until('the host open', status(host, 'open'));
  const guest = player('guest', code);
  await until('the guest joined', status(guest, 'joined'));
  // Raw clients without a presence listener get no presence: only the players' libraries see the meta.
  const quiet = async (key: string) => {
    const client = createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    clients.push(client);
    const channel = client.channel(`lobby:${code}`, { config: { presence: { key } } });
    await new Promise<void>((resolve, reject) => channel.subscribe((s) => (s === 'SUBSCRIBED' ? resolve() : s !== 'CLOSED' && reject(new Error(s)))));
    return channel;
  };
  const hostile = await quiet('hostile');
  const meta = Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`k${i}`, i]));
  assert.equal(await hostile.track(meta), 'ok');
  // Presence reaches every player in the server's order: once this honest fake is seen, the hostile meta was handled.
  const fakePeer = 'cccccccccccc5000';
  const marker = await quiet(fakePeer);
  assert.equal(await marker.track({ peer: fakePeer, role: 'guest', nickname: 'marker', shape: 'coupe', color: 'ember', version: lobbyVersionKey(), joined: Date.now() }), 'ok');
  for (const p of [host, guest]) await until('the marker seen', () => p.view().members.some((m) => m.peer === fakePeer));
  for (const p of [host, guest]) {
    const state = p.client.getChannels()[0].presenceState();
    assert.ok(!('hostile' in state), 'the library never held the hostile meta');
    assert.ok(fakePeer in state);
  }
  await hostile.untrack();
  await marker.untrack();
  for (const p of [host, guest]) await until('the marker gone', () => !p.view().members.some((m) => m.peer === fakePeer));
  assert.equal(host.view().status, 'open');
  assert.equal(guest.view().status, 'joined');
  assert.equal(host.view().members.length, 2);
  for (const p of [host, guest]) p.session.leave();
});
