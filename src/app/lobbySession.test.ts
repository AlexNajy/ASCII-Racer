import { describe, expect, it } from 'vitest';
import { defaultLobbySettings, MAX_PLAYERS, serialiseLobbySettings } from '../game/lobbySettings.ts';
import { lobbyVersionKey } from '../game/lobbyVersion.ts';
import { createRandom } from '../math/random.ts';
import { CAR_COLORS } from '../render/models/palettes.ts';
import type { Timer } from './dailyBackend.ts';
import { MAX_JOINED, type LobbyPresence } from './lobbyMember.ts';
import {
  BEAT_EVENT,
  CLOSE_EVENT,
  CLOSE_HEARD_MS,
  CONNECT_TIMEOUT_MS,
  MAX_CONNECT_TRIES,
  MAX_NEW_METAS,
  MORE_METAS_MS,
  PROBE_ANSWER_GAP_MS,
  PROBE_EVENT,
  PROBE_REPLY_MS,
  RETRY_JITTER,
  GUEST_LOST_MS,
  HOST_BEAT_MS,
  HOST_GRACE_MS,
  HOST_SILENT_MS,
  JOIN_TIMEOUT_MS,
  LobbySession,
  lobbyNetHost,
  MAX_CODE_TRIES,
  RETRY_DELAYS_MS,
  SEATS_BURST,
  SEATS_REFILL_MS,
  SETTINGS_MIN_GAP_MS,
  SETTINGS_TRACK_GAP_MS,
  type LobbyChannel,
  type LobbyChannelHandlers,
  type LobbySelf,
} from './lobbySession.ts';

class Clock implements Timer {
  time = 0;
  private timers: { at: number; callback: () => void; id: number }[] = [];
  private next = 0;
  set(callback: () => void, ms: number) {
    const id = this.next++;
    this.timers.push({ at: this.time + ms, callback, id });
    return () => {
      this.timers = this.timers.filter((timer) => timer.id !== id);
    };
  }
  async advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      await flush();
      const due = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((timer) => timer !== due);
      this.time = due.at;
      due.callback();
    }
    this.time = end;
    await flush();
  }
  get size() {
    return this.timers.length;
  }
}

const TRACK_TIMEOUT_MS = 10_000; // the library's push timeout

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

// One realtime server: channels by code, every presence change sent to every channel of the code, metas in the
// order they arrived (a track moves its meta to the end), any number under one peer id. As on the real server, a
// socket that is gone without a word (dropped, stalled) keeps its meta until the server times it out (expire).
// `late`: presence and broadcasts reach each channel only when the test delivers them (each channel's in order, as
// over one socket, but the channels in any order), as a slow network does.
class Server {
  channels = new Map<string, Set<FakeChannel>>();
  order: FakeChannel[] = [];
  down = false; // new channels fail to subscribe
  late = false;
  opened: string[] = [];
  refs = 0;
  // The Realtime server's rate limit, as measured locally: past `tracks` tracks of one peer within `windowMs`, its
  // tracks go unanswered (time out after TRACK_TIMEOUT_MS) for `blockMs`.
  limit: { clock: Clock; tracks: number; windowMs: number; blockMs: number } | null = null;
  tracksOf = new Map<string, number[]>();
  blockedUntil = new Map<string, number>();
  refused = 0;
  tracks: { peer: string; settings: unknown; at: number }[] = []; // every track asked for while `limit` is set
  open(code: string, handlers: LobbyChannelHandlers): FakeChannel {
    this.opened.push(code);
    const channel = new FakeChannel(this, code, handlers);
    queueMicrotask(() => {
      if (channel.closed) return;
      if (this.down) return handlers.status('error');
      this.join(channel);
    });
    return channel;
  }
  join(channel: FakeChannel) {
    const set = this.channels.get(channel.code) ?? new Set();
    set.add(channel);
    this.channels.set(channel.code, set);
    channel.handlers.status('subscribed');
    this.tell(channel);
  }
  tell(channel: FakeChannel) {
    const metas = this.metas(channel.code);
    if (this.late) channel.inbox.push(() => channel.handlers.presence(metas));
    else channel.handlers.presence(metas);
  }
  metas(code: string): unknown[] {
    const set = this.channels.get(code);
    return this.order.filter((c) => set?.has(c) && c.payload).map((c) => ({ ...c.payload, presence_ref: c.ref }));
  }
  changed(code: string) {
    for (const channel of this.channels.get(code) ?? []) if (!channel.stalled) this.tell(channel);
  }
  // The client's socket is gone (its side notices); the server keeps its meta until expire.
  drop(channel: FakeChannel) {
    channel.stalled = true;
    channel.handlers.status('error');
  }
  // The server's timeout: the meta leaves.
  expire(channel: FakeChannel) {
    this.channels.get(channel.code)?.delete(channel);
    this.order = this.order.filter((c) => c !== channel);
    this.changed(channel.code);
  }
  live(code: string): FakeChannel[] {
    return [...(this.channels.get(code) ?? [])];
  }
  // A raw client with the code: tracks and sends whatever it likes.
  async raw(code = 'ABCDEF'): Promise<FakeChannel> {
    const channel = this.open(code, { status() {}, presence() {}, broadcast() {} });
    await flush();
    return channel;
  }
}

class FakeChannel implements LobbyChannel {
  payload: Record<string, unknown> | null = null;
  ref = '';
  closed = false;
  stalled = false; // the network is gone but the server hasn't noticed: presence stays, nothing goes through
  inbox: (() => void)[] = []; // presence and broadcasts not delivered yet (Server.late)
  sent: { event: string; payload: unknown }[] = [];
  readonly server: Server;
  readonly code: string;
  readonly handlers: LobbyChannelHandlers;
  constructor(server: Server, code: string, handlers: LobbyChannelHandlers) {
    this.server = server;
    this.code = code;
    this.handlers = handlers;
  }
  // The meta set without telling anyone yet.
  place(payload: LobbyPresence | Record<string, unknown>) {
    this.payload = { ...payload };
    this.ref = `ref${this.server.refs++}`;
    this.server.order = [...this.server.order.filter((c) => c !== this), this];
  }
  async track(presence: LobbyPresence | Record<string, unknown>) {
    if (this.closed || this.stalled || !this.server.channels.get(this.code)?.has(this)) return false;
    const limit = this.server.limit;
    if (limit) {
      const peer = String(presence.peer);
      const now = limit.clock.time;
      const times = (this.server.tracksOf.get(peer) ?? []).filter((at) => at > now - limit.windowMs);
      times.push(now);
      this.server.tracks.push({ peer, settings: presence.settings, at: now });
      this.server.tracksOf.set(peer, times);
      if (times.length > limit.tracks) this.server.blockedUntil.set(peer, now + limit.blockMs);
      if ((this.server.blockedUntil.get(peer) ?? -Infinity) > now) {
        this.server.refused++;
        return new Promise<boolean>((resolve) => limit.clock.set(() => resolve(false), TRACK_TIMEOUT_MS));
      }
    }
    this.place(presence);
    this.server.changed(this.code);
    return true;
  }
  async send(event: string, payload: Record<string, unknown>) {
    if (this.stalled) return false;
    this.sent.push({ event, payload });
    for (const other of this.server.live(this.code)) {
      if (other === this || other.stalled) continue;
      if (this.server.late) other.inbox.push(() => other.handlers.broadcast(event, payload));
      else other.handlers.broadcast(event, payload);
    }
    return true;
  }
  deliver() {
    const next = this.inbox.shift();
    if (next && !this.closed) next();
  }
  close() {
    this.closed = true;
    if (this.stalled) return; // the server never hears of it
    if (this.server.channels.get(this.code)?.has(this)) this.server.expire(this);
  }
}

function hostMeta(host: LobbySession): Record<string, unknown> {
  const view = host.view();
  const me = view.members.find((m) => m.peer === view.self)!;
  return { peer: me.peer, role: 'host', nickname: me.nickname, shape: me.shape, color: me.color, version: me.version, joined: me.joined, settings: view.settingsText };
}

function guestMeta(guest: LobbySession): Record<string, unknown> {
  const view = guest.view();
  const me = view.members.find((m) => m.peer === view.self)!;
  return { peer: me.peer, role: 'guest', nickname: me.nickname, shape: me.shape, color: me.color, version: me.version, joined: me.joined };
}

let peers = 0;
function self(more: Partial<LobbySelf> = {}): LobbySelf {
  peers++;
  return { peer: peers.toString(16).padStart(16, '0'), nickname: `player${peers}`, shape: 'coupe', color: 'ember', version: lobbyVersionKey(), ...more };
}

const SETTINGS = defaultLobbySettings(42);

function deps(server: Server, clock: Clock, me = self(), codes: string[] = []) {
  const changes = { count: 0 };
  const received: unknown[] = [];
  return {
    changes,
    received,
    deps: {
      transport: { open: (code: string, handlers: LobbyChannelHandlers) => server.open(code, handlers) },
      timer: clock,
      now: () => clock.time + 1_000_000,
      random: () => 0.5,
      randomCode: () => codes.shift() ?? 'ZZZZZZ',
      self: me,
      changed: () => changes.count++,
      broadcast: (_event: string, payload: unknown) => received.push(payload),
    },
  };
}

async function hostOn(server: Server, clock: Clock, code = 'ABCDEF', codes: string[] = []) {
  const session = LobbySession.host(deps(server, clock, self(), codes).deps, code, SETTINGS);
  await clock.advance(0);
  return session;
}

async function guestOn(server: Server, clock: Clock, code = 'ABCDEF', me = self()) {
  const made = deps(server, clock, me);
  const session = LobbySession.guest(made.deps, code);
  await clock.advance(0);
  return Object.assign(session, { received: made.received });
}

describe('lobby session', () => {
  it('a host opens alone and guests join, counted the same on every side', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    expect(host.view().status).toBe('open');
    expect(host.view().members.map((m) => m.role)).toEqual(['host']);
    const a = await guestOn(server, clock);
    const b = await guestOn(server, clock);
    for (const session of [host, a, b]) expect(session.view().members.map((m) => m.peer)).toEqual(host.view().members.map((m) => m.peer));
    expect(host.view().members).toHaveLength(3);
    expect(a.view().status).toBe('joined');
    expect(a.view().settingsText).toBe(serialiseLobbySettings(SETTINGS));
    expect(a.view().settings).toEqual(SETTINGS);
  });

  it('the ninth is refused, and the eight stay', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guests: LobbySession[] = [];
    for (let i = 0; i < MAX_PLAYERS - 1; i++) guests.push(await guestOn(server, clock));
    expect(host.view().members).toHaveLength(MAX_PLAYERS);
    const ninth = await guestOn(server, clock);
    expect(ninth.view().status).toBe('full');
    expect(server.live('ABCDEF')).toHaveLength(MAX_PLAYERS);
    expect(guests.every((guest) => guest.view().status === 'joined')).toBe(true);
  });

  it('two joiners for the last place: the same one is refused everywhere', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    for (let i = 0; i < MAX_PLAYERS - 2; i++) await guestOn(server, clock);
    const made = [deps(server, clock), deps(server, clock)];
    const sessions = made.map((m) => LobbySession.guest(m.deps, 'ABCDEF'));
    await clock.advance(0);
    const statuses = sessions.map((s) => s.view().status).sort();
    expect(statuses).toEqual(['full', 'joined']);
    expect(host.view().members).toHaveLength(MAX_PLAYERS);
  });

  it('no host: not found after the join timeout; nothing tracked', async () => {
    const server = new Server();
    const clock = new Clock();
    const guest = await guestOn(server, clock, 'QQQQQQ');
    expect(guest.view().status).toBe('joining');
    await clock.advance(JOIN_TIMEOUT_MS);
    expect(guest.view().status).toBe('notFound');
    expect(server.live('QQQQQQ')).toHaveLength(0);
  });

  it('a server that never lets the channel in: unavailable', async () => {
    const server = new Server();
    server.down = true;
    const clock = new Clock();
    const guest = await guestOn(server, clock);
    await clock.advance(JOIN_TIMEOUT_MS);
    expect(guest.view().status).toBe('unavailable');
  });

  it('a host of another simulation version: version mismatch', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock, 'ABCDEF', self({ version: lobbyVersionKey() + 1 }));
    expect(guest.view().status).toBe('versionMismatch');
    expect(host.view().members).toHaveLength(1);
  });

  it('a guest leaving drops the count; the host leaving closes the lobby at once', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const a = await guestOn(server, clock);
    const b = await guestOn(server, clock);
    b.leave();
    await clock.advance(0);
    expect(host.view().members).toHaveLength(2);
    expect(a.view().members).toHaveLength(2);
    host.leave();
    await clock.advance(0);
    expect(a.view().status).toBe('closed'); // told at once
  });

  it('a host that vanishes without a word closes the lobby after the grace', async () => {
    const server = new Server();
    const clock = new Clock();
    await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    server.down = true;
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.role === 'host')!;
    server.drop(hostChannel);
    server.expire(hostChannel);
    await clock.advance(HOST_GRACE_MS - 1);
    expect(guest.view().status).toBe('joined');
    await clock.advance(1);
    expect(guest.view().status).toBe('closed');
  });

  it("a host's quick reconnect keeps the lobby; its own retry grows", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    const [hostChannel] = server.live('ABCDEF').filter((c) => c.payload?.role === 'host');
    server.down = true;
    server.drop(hostChannel);
    expect(host.view().status).toBe('reconnecting');
    await clock.advance(RETRY_DELAYS_MS[0] + RETRY_DELAYS_MS[1]); // two failed tries
    expect(host.view().status).toBe('reconnecting');
    server.down = false;
    await clock.advance(RETRY_DELAYS_MS[2]);
    expect(host.view().status).toBe('open');
    expect(guest.view().status).toBe('joined');
    expect(host.view().members).toHaveLength(2);
  });

  it("a guest's lost connection: reconnecting, back with its place, lost if it stays away", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const a = await guestOn(server, clock);
    const b = await guestOn(server, clock);
    const order = host.view().members.map((m) => m.peer);
    const aChannel = server.live('ABCDEF').find((c) => c.payload?.peer === a.view().self)!;
    server.drop(aChannel);
    expect(a.view().status).toBe('reconnecting');
    await clock.advance(RETRY_DELAYS_MS[0]);
    expect(a.view().status).toBe('joined');
    expect(host.view().members.map((m) => m.peer)).toEqual(order);
    server.down = true;
    server.drop(server.live('ABCDEF').find((c) => c.payload?.peer === b.view().self)!);
    await clock.advance(GUEST_LOST_MS - 1);
    expect(b.view().status).toBe('reconnecting');
    await clock.advance(1);
    expect(b.view().status).toBe('lost'); // its own connection, not the lobby
    expect(host.view().status).toBe('open');
  });

  it('a changed settings text reaches the guests', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    const next = { ...SETTINGS, seed: 7, size: 'large' as const };
    host.setSettings(next);
    await clock.advance(SETTINGS_MIN_GAP_MS);
    expect(guest.view().settings).toEqual(next);
    expect(guest.view().settingsText).toBe(serialiseLobbySettings(next));
  });

  it('a code already hosted: the new host picks another; two at once resolve to one', async () => {
    const server = new Server();
    const clock = new Clock();
    const first = await hostOn(server, clock);
    const second = await hostOn(server, clock, 'ABCDEF', ['BBBBBB']);
    expect(first.view().code).toBe('ABCDEF');
    expect(second.view().code).toBe('BBBBBB');
    expect(second.view().status).toBe('open');
    const guest = await guestOn(server, clock);
    expect(guest.view().members[0].peer).toBe(first.view().self);
  });

  it('gives up after so many taken codes', async () => {
    const server = new Server();
    const clock = new Clock();
    await hostOn(server, clock, 'ZZZZZZ');
    const host = await hostOn(server, clock, 'ZZZZZZ', []);
    expect(host.view().status).toBe('unavailable');
    expect(server.opened.filter((code) => code === 'ZZZZZZ')).toHaveLength(MAX_CODE_TRIES + 2);
  });

  it('a channel never tracked is tried again', async () => {
    const server = new Server();
    const clock = new Clock();
    const silent = { open: (code: string) => (server.opened.push(code), { track: async () => true, send: async () => true, close() {} }) };
    const made = deps(server, clock);
    LobbySession.host({ ...made.deps, transport: silent }, 'ABCDEF', SETTINGS);
    await clock.advance(CONNECT_TIMEOUT_MS + RETRY_DELAYS_MS[0]);
    expect(server.opened).toHaveLength(2);
  });

  it('invalid members are not shown or counted', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const junk = server.open('ABCDEF', { status() {}, presence() {}, broadcast() {} });
    await clock.advance(0);
    junk.payload = { peer: "nothex", role: "guest" };
    server.changed('ABCDEF');
    expect(host.view().members).toHaveLength(1);
  });

  it('broadcasts reach the others while connected, and leaving tells nothing more', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    expect(await host.send('signal', { to: guest.view().self })).toBe(true);
    expect(guest.received).toEqual([{ to: guest.view().self }]);
    guest.leave();
    expect(await guest.send('signal', {})).toBe(false);
  });

  it('a host whose network stalls: guests hear no beat, probe, and close; the host notices too', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    await clock.advance(3 * HOST_BEAT_MS);
    expect(guest.view().status).toBe('joined');
    expect(guest.received).toEqual([]); // beats are the session's own
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.role === 'host')!;
    hostChannel.stalled = true;
    server.down = true; // its reconnects fail too
    await clock.advance(HOST_BEAT_MS);
    expect(host.view().status).toBe('reconnecting');
    expect(server.live('ABCDEF').some((c) => c.payload?.role === 'host')).toBe(true); // its presence lingers
    await clock.advance(HOST_SILENT_MS - 2 * HOST_BEAT_MS);
    expect(guest.view().status).toBe('joined');
    await clock.advance(2 * HOST_BEAT_MS);
    expect(guest.view().status).toBe('closed');
  });

  it("a guest whose own network stalls reconnects instead of closing the lobby", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    const guestChannel = server.live('ABCDEF').find((c) => c.payload?.peer === guest.view().self)!;
    guestChannel.stalled = true;
    await clock.advance(HOST_SILENT_MS);
    expect(guest.view().status).toBe('reconnecting');
    await clock.advance(RETRY_DELAYS_MS[0]);
    expect(guest.view().status).toBe('joined');
    expect(host.view().members).toHaveLength(2);
  });

  it('a close or beats carrying the host\'s peer id from another connection change nothing', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const a = await guestOn(server, clock);
    const forger = await server.raw();
    await forger.send(CLOSE_EVENT, { peer: host.view().self });
    await forger.send(CLOSE_EVENT, {});
    await clock.advance(0);
    expect(a.view().status).toBe('joined');
    await clock.advance(CLOSE_HEARD_MS * 4);
    expect(a.view().status).toBe('joined');
    expect(host.view().members).toHaveLength(2);
  });

  it('forged beats keep no guest in a lobby whose host has left presence', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    const peer = host.view().self;
    const forger = await server.raw();
    server.down = true;
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.peer === peer)!;
    server.drop(hostChannel);
    server.expire(hostChannel);
    for (let t = 0; t < HOST_GRACE_MS; t += 1_000) {
      await forger.send(BEAT_EVENT, { peer });
      await clock.advance(1_000);
    }
    expect(guest.view().status).toBe('closed');
  });

  it('a second host after the lobby is open takes nothing over', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    const forger = await server.raw();
    await forger.track({ ...hostMeta(host), peer: 'aaaaaaaaaaaaaaaa', nickname: 'evil', joined: 0, settings: JSON.stringify({ ...SETTINGS, seed: 666 }) });
    await clock.advance(HOST_GRACE_MS * 2);
    expect(host.view().code).toBe('ABCDEF');
    expect(host.view().status).toBe('open');
    expect(server.opened.filter((code) => code !== 'ABCDEF')).toEqual([]);
    expect(guest.view().status).toBe('joined');
    expect(guest.view().members[0].peer).toBe(host.view().self);
    expect(guest.view().settings).toEqual(SETTINGS);
  });

  it('fake guests with earlier join keys never push seated guests out', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guests: LobbySession[] = [];
    for (let i = 0; i < 3; i++) guests.push(await guestOn(server, clock));
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const fake = await server.raw();
      await fake.track({ ...guestMeta(guests[0]), peer: i.toString(16).padStart(16, 'c'), nickname: `fake${i}`, joined: 1 });
    }
    await clock.advance(HOST_GRACE_MS);
    for (const guest of guests) {
      expect(guest.view().status).toBe('joined');
      const shown = guest.view().members.map((m) => m.peer);
      expect(shown).toHaveLength(MAX_PLAYERS);
      expect(shown).toContain(guest.view().self);
      expect(shown).toContain(host.view().self);
      for (const other of guests) expect(shown).toContain(other.view().self); // seen before the newcomers
    }
    expect(host.view().members.map((m) => m.peer)).toEqual(expect.arrayContaining(guests.map((g) => g.view().self)));
    const late = await guestOn(server, clock);
    expect(late.view().status).toBe('full'); // filling a lobby is possible with the code
  });

  it('join keys at the bounds: an impossible one is ignored, the largest is no crash', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const first = await guestOn(server, clock);
    for (const [i, joined] of [Number.MAX_SAFE_INTEGER, MAX_JOINED + 1, MAX_JOINED, -1, 1e300].entries()) {
      const fake = await server.raw();
      await fake.track({ ...guestMeta(first), peer: i.toString(16).padStart(16, 'd'), nickname: `big${i}`, joined });
    }
    const next = await guestOn(server, clock);
    expect(next.view().status).toBe('joined');
    const own = next.view().members.find((m) => m.peer === next.view().self)!;
    expect(own.joined).toBeLessThanOrEqual(MAX_JOINED);
    expect(own.joined).toBeLessThan(1_000_000 + 2 * 60 * 60 * 1_000); // not pushed after a join key far ahead of its clock
    expect(host.view().members.map((m) => m.nickname)).toContain('big2');
    expect(host.view().members.map((m) => m.nickname)).not.toContain('big0');
  });

  it('the view never assumes the player is in presence', async () => {
    const server = new Server();
    const clock = new Clock();
    const guest = await guestOn(server, clock);
    expect(guest.view().members.map((m) => m.peer)).toEqual([guest.view().self]);
    expect(guest.view()).toBe(guest.view()); // kept between changes
  });

  it('an oversized payload and fifty members: bounded work, the lobby goes on', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    const huge = await server.raw();
    await huge.track({ ...guestMeta(guest), peer: 'eeeeeeeeeeeeeeee', nickname: 'x'.repeat(1_000_000) });
    const many = await Promise.all(Array.from({ length: 50 }, () => server.raw()));
    for (const [i, fake] of many.entries()) await fake.track({ ...guestMeta(guest), peer: i.toString(16).padStart(16, 'b'), nickname: `many${i}`, joined: 5_000_000 + i });
    await clock.advance(10 * MORE_METAS_MS);
    const late = await guestOn(server, clock);
    await clock.advance(10 * MORE_METAS_MS);
    for (const session of [host, guest]) {
      expect(session.view().members).toHaveLength(MAX_PLAYERS);
      expect(session.view().members.some((m) => m.nickname.length > 12)).toBe(false);
    }
    expect(guest.view().status).toBe('joined');
    expect(late.view().status).toBe('full');
    let best = Infinity; // the best of three: a view that read the roster's strings again would cost far more
    for (let sample = 0; sample < 3; sample++) {
      const started = performance.now();
      for (let i = 0; i < 1_000; i++) guest.view();
      best = Math.min(best, performance.now() - started);
    }
    expect(best).toBeLessThan(50);
  });

  it('at most MAX_NEW_METAS are parsed per sync, the rest shortly after', async () => {
    const server = new Server();
    const clock = new Clock();
    const fakes = await Promise.all(Array.from({ length: MAX_NEW_METAS + 10 }, () => server.raw()));
    // Every fake at once, ahead of the host, in one sync, as a joiner's first presence would bring them.
    for (const [i, fake] of fakes.entries()) {
      fake.place({ peer: i.toString(16).padStart(16, 'a'), role: 'guest', nickname: `n${i}`, shape: 'coupe', color: 'ember', version: lobbyVersionKey(), joined: 5 });
    }
    await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    expect(guest.view().status).toBe('joining'); // the host is past the first MAX_NEW_METAS
    await clock.advance(MORE_METAS_MS * 3);
    expect(guest.view().status).toBe('full'); // all were read in the end
  });

  it("a host's settings text: canonical, unknown fields and key order no change, at most once per gap", async () => {
    const server = new Server();
    const clock = new Clock();
    const fakeHost = await server.raw();
    const peer = 'abababababababab';
    const meta = { peer, role: 'host', nickname: 'hosty', shape: 'van', color: 'ember', version: lobbyVersionKey(), joined: 10 };
    const reordered = (seed: number, extra = {}) => JSON.stringify({ routeLength: 'medium', ...extra, avenues: 'some', downtown: 'medium', size: 'medium', seed });
    await fakeHost.track({ ...meta, settings: reordered(42, { junk: 1 }) });
    const guest = await guestOn(server, clock);
    expect(guest.view().status).toBe('joined');
    expect(guest.view().settingsText).toBe(serialiseLobbySettings(SETTINGS));
    const text = guest.view().settingsText;
    await fakeHost.track({ ...meta, settings: reordered(42, { other: 'x' }) });
    await clock.advance(SETTINGS_MIN_GAP_MS);
    expect(guest.view().settingsText).toBe(text);
    for (const seed of [1, 2, 3]) {
      await fakeHost.track({ ...meta, settings: reordered(seed) });
      await clock.advance(100);
    }
    expect(guest.view().settings?.seed).toBe(1); // the gap was over: the first change at once
    await clock.advance(SETTINGS_MIN_GAP_MS);
    expect(guest.view().settings?.seed).toBe(3); // then the latest
  });

  it("a throttled host whose timers stall still answers a probe from its message handler", async () => {
    const server = new Server();
    const clock = new Clock();
    const frozen = new Clock(); // the host's timers never fire
    const host = LobbySession.host({ ...deps(server, frozen).deps, now: () => clock.time + 1_000_000 }, 'ABCDEF', SETTINGS);
    await frozen.advance(0);
    expect(host.view().status).toBe('open');
    const guest = await guestOn(server, clock);
    await clock.advance(HOST_SILENT_MS * 6);
    expect(guest.view().status).toBe('joined');
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.role === 'host')!;
    expect(hostChannel.sent.filter((s) => s.event === BEAT_EVENT).length).toBeGreaterThanOrEqual(5);
  });

  it('a probe delivered and not answered closes the lobby after PROBE_REPLY_MS', async () => {
    const server = new Server();
    const clock = new Clock();
    const frozen = new Clock();
    LobbySession.host(deps(server, frozen).deps, 'ABCDEF', SETTINGS);
    await frozen.advance(0);
    const guest = await guestOn(server, clock);
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.role === 'host')!;
    hostChannel.handlers.broadcast = () => undefined; // hears nothing, presence lingers
    await clock.advance(HOST_SILENT_MS + PROBE_REPLY_MS - 1);
    expect(guest.view().status).toBe('joined');
    await clock.advance(1);
    expect(guest.view().status).toBe('closed');
  });

  it('a project that refuses the channel: the host goes offline after so many tries and stops', async () => {
    const server = new Server();
    server.down = true;
    const clock = new Clock();
    const host = await hostOn(server, clock);
    await clock.advance(10 * 60_000);
    expect(host.view().status).toBe('unavailable');
    expect(server.opened).toHaveLength(MAX_CONNECT_TRIES);
  });

  it('retry delays carry jitter from the given random source', async () => {
    for (const [random, delay] of [
      [0, RETRY_DELAYS_MS[0] * (1 - RETRY_JITTER / 2)],
      [1, RETRY_DELAYS_MS[0] * (1 + RETRY_JITTER / 2)],
    ]) {
      const server = new Server();
      server.down = true;
      const clock = new Clock();
      LobbySession.host({ ...deps(server, clock).deps, random: () => random }, 'ABCDEF', SETTINGS);
      await clock.advance(delay - 1);
      expect(server.opened).toHaveLength(1);
      await clock.advance(1);
      expect(server.opened).toHaveLength(2);
    }
  });

  describe("a host's settings changes against the server's track limit (5 within 10 s, then none answered for 70 s)", () => {
    const limited = async () => {
      const server = new Server();
      const clock = new Clock();
      server.limit = { clock, tracks: 5, windowMs: 10_000, blockMs: 70_000 };
      const host = await hostOn(server, clock);
      const guest = await guestOn(server, clock);
      await clock.advance(20_000); // the join's tracks are out of the window
      const hostTracks = () => server.tracks.filter((track) => track.peer === host.view().self);
      const statuses = new Set<string>();
      const watch = async (ms: number) => {
        for (let t = 0; t < ms; t += 250) {
          await clock.advance(250);
          statuses.add(`${host.view().status}/${guest.view().status}`);
        }
      };
      return { server, clock, host, guest, hostTracks, statuses, watch };
    };
    const seeded = (seed: number) => ({ ...SETTINGS, seed });

    it('six changes in three seconds: the host stays open, guests stay and end with the latest settings', async () => {
      const { server, host, guest, statuses, watch } = await limited();
      for (let seed = 1; seed <= 6; seed++) {
        host.setSettings(seeded(seed));
        await watch(500);
      }
      await watch(90_000);
      expect([...statuses]).toEqual(['open/joined']);
      expect(server.refused).toBe(0);
      expect(guest.view().settings).toEqual(seeded(6));
    });

    it('the first change after a quiet time is tracked at once, later ones within the gap become one track with the newest', async () => {
      const { host, hostTracks, watch, clock } = await limited();
      const before = hostTracks().length;
      host.setSettings(seeded(1));
      await clock.advance(0);
      expect(hostTracks().slice(before).map((t) => t.settings)).toEqual([serialiseLobbySettings(seeded(1))]);
      host.setSettings(seeded(2));
      host.setSettings(seeded(3));
      await clock.advance(SETTINGS_TRACK_GAP_MS - 1);
      expect(hostTracks().length - before).toBe(1);
      await watch(3 * SETTINGS_TRACK_GAP_MS);
      const sent = hostTracks().slice(before);
      expect(sent.map((t) => t.settings)).toEqual([serialiseLobbySettings(seeded(1)), serialiseLobbySettings(seeded(3))]);
      expect(sent[1].at - sent[0].at).toBe(SETTINGS_TRACK_GAP_MS);
    });

    it('a held track and a reconnect: the reconnect carries the newest settings, the held one never fires after it', async () => {
      const { server, host, guest, hostTracks, watch, clock } = await limited();
      host.setSettings(seeded(1));
      host.setSettings(seeded(2)); // held
      await clock.advance(0);
      const before = hostTracks().length;
      server.drop(server.live('ABCDEF').find((c) => c.payload?.peer === host.view().self)!);
      await watch(RETRY_DELAYS_MS[0] * 2);
      expect(host.view().status).toBe('open');
      await watch(3 * SETTINGS_TRACK_GAP_MS);
      expect(hostTracks().slice(before).map((t) => t.settings)).toEqual([serialiseLobbySettings(seeded(2))]);
      expect(guest.view().settings).toEqual(seeded(2));
    });

    it('leaving with a track held: nothing is tracked after', async () => {
      const { host, hostTracks, clock } = await limited();
      host.setSettings(seeded(1));
      host.setSettings(seeded(2));
      await clock.advance(0);
      const before = hostTracks().length;
      host.leave();
      await clock.advance(3 * SETTINGS_TRACK_GAP_MS);
      expect(hostTracks().length).toBe(before);
    });
  });

  it("a change while the connect's or a reconnect's track is on its way is tracked after it, with the newest", async () => {
    const server = new Server();
    const clock = new Clock();
    const tracked: unknown[] = [];
    const open = server.open.bind(server);
    server.open = (code, handlers) => {
      const channel = open(code, handlers);
      const track = channel.track.bind(channel);
      channel.track = (presence) => {
        tracked.push(presence.settings);
        return new Promise((resolve) => clock.set(() => resolve(track(presence)), 500));
      };
      return channel;
    };
    const text = (seed: number) => serialiseLobbySettings({ ...SETTINGS, seed });
    const host = await hostOn(server, clock);
    expect(host.view().status).toBe('connecting');
    host.setSettings({ ...SETTINGS, seed: 1 });
    host.setSettings({ ...SETTINGS, seed: 2 });
    await clock.advance(3 * SETTINGS_TRACK_GAP_MS);
    expect(tracked).toEqual([serialiseLobbySettings(SETTINGS), text(2)]);
    const live = () => server.live('ABCDEF').filter((c) => c.payload?.peer === host.view().self && !c.stalled).at(-1)!;
    expect(live().payload?.settings).toBe(text(2));
    server.drop(live());
    await clock.advance(RETRY_DELAYS_MS[0] + 100);
    expect(tracked).toHaveLength(3);
    host.setSettings({ ...SETTINGS, seed: 3 });
    await clock.advance(3 * SETTINGS_TRACK_GAP_MS);
    expect(host.view().status).toBe('open');
    expect(tracked).toEqual([serialiseLobbySettings(SETTINGS), text(2), text(2), text(3)]);
    expect(live().payload?.settings).toBe(text(3));
    const guest = await guestOn(server, clock);
    await clock.advance(1_000);
    expect(guest.view().settingsText).toBe(text(3));
  });

  it("a host reconnects, then changes the settings: seated guests take them, once", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    await clock.advance(SETTINGS_MIN_GAP_MS);
    server.drop(server.live('ABCDEF').find((c) => c.payload?.peer === host.view().self)!);
    expect(host.view().status).toBe('reconnecting');
    await clock.advance(RETRY_DELAYS_MS[0] * 2);
    expect(host.view().status).toBe('open');
    expect(guest.view().status).toBe('joined');
    const texts: (string | null)[] = [];
    const next = { ...SETTINGS, seed: 7, size: 'large' as const };
    host.setSettings(next);
    for (let t = 0; t < 3 * SETTINGS_MIN_GAP_MS; t += 250) {
      await clock.advance(250);
      const text = guest.view().settingsText;
      if (texts.at(-1) !== text) texts.push(text);
    }
    expect(texts).toEqual([serialiseLobbySettings(next)]);
    expect(guest.view().settings).toEqual(next);
  });

  it('a guest that leaves and joins again with the same peer id shows up for everyone, a changed name too', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const other = await guestOn(server, clock);
    const me = self();
    const first = await guestOn(server, clock, 'ABCDEF', me);
    expect(host.view().members).toHaveLength(3);
    first.leave();
    await clock.advance(0);
    expect(host.view().members).toHaveLength(2);
    const again = await guestOn(server, clock, 'ABCDEF', me);
    expect(again.view().status).toBe('joined');
    for (const session of [host, other]) expect(session.view().members.map((m) => m.peer)).toContain(me.peer);
    again.leave();
    await clock.advance(0);
    const renamed = await guestOn(server, clock, 'ABCDEF', { ...me, nickname: 'renamed', color: CAR_COLORS[1].id });
    expect(renamed.view().status).toBe('joined');
    for (const session of [host, other]) {
      const shown = session.view().members.find((m) => m.peer === me.peer);
      expect(shown?.nickname).toBe('renamed');
      expect(session.view().members).toHaveLength(3);
    }
  });

  it("a guest's replaced socket: its old meta lingers next to the new one, nobody is lost or closed", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    const old = server.live('ABCDEF').find((c) => c.payload?.peer === guest.view().self)!;
    server.drop(old);
    await clock.advance(RETRY_DELAYS_MS[0] * 2);
    expect(guest.view().status).toBe('joined');
    expect(server.metas('ABCDEF').filter((m) => (m as { peer: string }).peer === guest.view().self)).toHaveLength(2);
    expect(host.view().members).toHaveLength(2);
    server.expire(old);
    await clock.advance(HOST_GRACE_MS * 2);
    expect(guest.view().status).toBe('joined');
    expect(host.view().members).toHaveLength(2);
  });

  it("a host's replaced socket: its new meta counts while the old lingers and after it leaves; guests stay", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    await clock.advance(SETTINGS_MIN_GAP_MS);
    const old = server.live('ABCDEF').find((c) => c.payload?.peer === host.view().self)!;
    server.drop(old);
    await clock.advance(RETRY_DELAYS_MS[0] * 2);
    expect(host.view().status).toBe('open');
    const next = { ...SETTINGS, seed: 9 };
    host.setSettings(next); // the new meta changes while the old one, with the old settings, lingers
    await clock.advance(SETTINGS_MIN_GAP_MS);
    expect(guest.view().settings).toEqual(next);
    server.expire(old);
    await clock.advance(HOST_GRACE_MS * 2);
    expect(guest.view().status).toBe('joined');
    expect(guest.view().settings).toEqual(next);
  });

  it('a host answers at most one probe per PROBE_ANSWER_GAP_MS', async () => {
    const server = new Server();
    const clock = new Clock();
    await hostOn(server, clock);
    await guestOn(server, clock);
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.role === 'host')!;
    const forger = await server.raw();
    const before = hostChannel.sent.length;
    for (let i = 0; i < 300; i++) await forger.send(PROBE_EVENT, {});
    await clock.advance(PROBE_ANSWER_GAP_MS);
    await forger.send(PROBE_EVENT, {});
    expect(hostChannel.sent.length - before).toBeLessThanOrEqual(3);
  });

  it('accepted: anyone with the code can post a meta under the host\'s peer id, and the newest counts', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    await clock.advance(SETTINGS_MIN_GAP_MS);
    const forger = await server.raw();
    await forger.track({ ...hostMeta(host), settings: JSON.stringify({ ...SETTINGS, seed: 666 }) });
    await clock.advance(SETTINGS_MIN_GAP_MS);
    expect(guest.view().settings?.seed).toBe(666);
    expect(guest.view().status).toBe('joined'); // nothing crashes or loops
    forger.close();
    await clock.advance(SETTINGS_MIN_GAP_MS);
    expect(guest.view().settings).toEqual(SETTINGS); // back to the host's own meta
  });

  it('a malformed presence or broadcast never throws out of the session', async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    const guestChannel = server.live('ABCDEF').find((c) => c.payload?.peer === guest.view().self)!;
    const poisoned = new Proxy({}, { get: () => { throw new Error('boom'); } });
    expect(() => guestChannel.handlers.presence([poisoned, null, 3, 'x', [1]])).not.toThrow();
    expect(() => guestChannel.handlers.presence(poisoned as unknown as unknown[])).not.toThrow();
    expect(() => guestChannel.handlers.broadcast(BEAT_EVENT, poisoned)).not.toThrow();
    server.changed('ABCDEF');
    await clock.advance(0);
    expect(guest.view().status).toBe('joined');
    expect(host.view().members).toHaveLength(2);
  });

  describe('two joiners for the last place, their presence arriving late and in any order', () => {
    type Pick = (ready: FakeChannel[], roles: { a: FakeChannel; b: FakeChannel; host: FakeChannel }) => FakeChannel;
    const first =
      (...names: ('a' | 'b' | 'host')[]): Pick =>
      (ready, roles) =>
        names.map((name) => roles[name]).find((channel) => ready.includes(channel)) ?? ready[0];
    const schedules: [string, Pick][] = [
      ['a first', first('a', 'b')],
      ['b first', first('b', 'a')],
      ['host first', first('host', 'a', 'b')],
      ['host last', (ready, roles) => ready.find((channel) => channel !== roles.host) ?? ready[0]],
      ...Array.from({ length: 24 }, (_, seed): [string, Pick] => {
        const random = createRandom(seed + 1);
        return [`random ${seed + 1}`, (ready) => ready[Math.floor(random() * ready.length)]];
      }),
    ];

    async function lastPlace(smaller: 'a' | 'b', ahead: 'a' | 'b' | null, pick: Pick) {
      const server = new Server();
      const clock = new Clock();
      const host = await hostOn(server, clock);
      const seated: LobbySession[] = [];
      for (let i = 0; i < MAX_PLAYERS - 2; i++) seated.push(await guestOn(server, clock));
      const before = new Set(server.live('ABCDEF'));
      server.late = true;
      const [low, high] = [self(), self()];
      const selves = smaller === 'a' ? { a: low, b: high } : { a: high, b: low };
      const join = (name: 'a' | 'b') =>
        LobbySession.guest({ ...deps(server, clock, selves[name]).deps, now: () => clock.time + 1_000_000 + (ahead === name ? 3_600_000 : 0) }, 'ABCDEF');
      const a = join('a');
      const b = join('b');
      await flush();
      const [aChannel, bChannel] = server.live('ABCDEF').filter((channel) => !before.has(channel));
      const roles = { a: aChannel, b: bChannel, host: server.live('ABCDEF').find((c) => c.payload?.role === 'host')! };
      for (let idle = 0; idle < 3; ) {
        const ready = [...server.live('ABCDEF'), aChannel, bChannel].filter((channel, i, all) => channel.inbox.length > 0 && all.indexOf(channel) === i);
        if (ready.length === 0) {
          idle++;
          await clock.advance(SEATS_REFILL_MS);
          continue;
        }
        idle = 0;
        pick(ready, roles).deliver();
        await flush();
      }
      return { host, seated, a, b, server };
    }

    for (const smaller of ['a', 'b'] as const) {
      for (const ahead of [null, 'a', 'b'] as const) {
        it(`${smaller} has the smaller peer id, ${ahead ? `${ahead}'s clock is an hour ahead` : 'the same clock'}: exactly one is refused, the same one everywhere`, async () => {
          for (const [name, pick] of schedules) {
            const { host, seated, a, b, server } = await lastPlace(smaller, ahead, pick);
            const statuses = [a, b].map((session) => session.view().status);
            expect([...statuses].sort(), name).toEqual(['full', 'joined']);
            const [inside, outside] = statuses[0] === 'joined' ? [a, b] : [b, a];
            for (const session of [host, ...seated, inside]) {
              const shown = session.view().members.map((m) => m.peer);
              expect(shown, name).toHaveLength(MAX_PLAYERS);
              expect(shown, name).toContain(inside.view().self);
              expect(shown, name).not.toContain(outside.view().self);
            }
            expect(seated.every((session) => session.view().status === 'joined'), name).toBe(true);
            expect(server.live('ABCDEF'), name).toHaveLength(MAX_PLAYERS);
          }
        });
      }
    }
  });

  it("a full lobby: a seated guest's reconnect keeps its place; one that leaves and comes back takes the free place", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guests: LobbySession[] = [];
    for (let i = 0; i < MAX_PLAYERS - 1; i++) guests.push(await guestOn(server, clock));
    const [first] = guests;
    const old = server.live('ABCDEF').find((c) => c.payload?.peer === first.view().self)!;
    server.drop(old);
    server.expire(old);
    await clock.advance(RETRY_DELAYS_MS[0] * 2);
    expect(first.view().status).toBe('joined');
    expect(host.view().members).toHaveLength(MAX_PLAYERS);
    expect(host.view().members.map((m) => m.peer)).toContain(first.view().self);
    const me = self();
    const last = guests.at(-1)!;
    last.leave();
    await clock.advance(0);
    const again = await guestOn(server, clock, 'ABCDEF', me);
    expect(again.view().status).toBe('joined');
    expect(host.view().members.map((m) => m.peer)).toContain(me.peer);
  });

  it("a host tracks once; the guests it shows go in its beats, at once on a change, SEATS_BURST at once, then one per SEATS_REFILL_MS", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.role === 'host')!;
    let tracks = 0;
    const track = hostChannel.track.bind(hostChannel);
    hostChannel.track = (presence) => (tracks++, track(presence));
    const guest = await guestOn(server, clock);
    const beats = () => hostChannel.sent.filter((s) => s.event === BEAT_EVENT).map((s) => (s.payload as { seats: string }).seats);
    expect(beats()).toEqual([guest.view().self]);
    expect(hostChannel.payload?.seating).toBe(true);
    for (let i = 0; i < 20; i++) {
      const churn = await server.raw();
      await churn.track({ ...guestMeta(guest), peer: i.toString(16).padStart(16, 'c'), nickname: `churn${i}` });
      churn.close();
    }
    expect(beats().length).toBeLessThanOrEqual(SEATS_BURST);
    await clock.advance(HOST_BEAT_MS);
    expect(beats().length).toBeLessThanOrEqual(SEATS_BURST + HOST_BEAT_MS / SEATS_REFILL_MS + 1);
    expect(beats().at(-1)).toBe(guest.view().self);
    expect(tracks).toBe(0);
    expect(host.view().status).toBe('open');
  });

  it("a host out of seat tokens beats the list once the next token is back, and leaves no timer", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.role === 'host')!;
    const guest = await guestOn(server, clock);
    const beats = () => hostChannel.sent.filter((s) => s.event === BEAT_EVENT).map((s) => (s.payload as { seats: string }).seats);
    for (let i = 0; i < SEATS_BURST; i++) {
      const churn = await server.raw();
      await churn.track({ ...guestMeta(guest), peer: i.toString(16).padStart(16, 'c'), nickname: `churn${i}` });
      churn.close();
    }
    expect(beats().length).toBe(SEATS_BURST);
    expect(beats().at(-1)).not.toBe(guest.view().self);
    const them = self();
    const joiner = await guestOn(server, clock, 'ABCDEF', them);
    expect(joiner.view().status).toBe('joining');
    await clock.advance(SEATS_REFILL_MS);
    expect(beats().length).toBe(SEATS_BURST + 1);
    expect(beats().at(-1)).toBe(guest.view().self + joiner.view().self);
    expect(joiner.view().status).toBe('joined');
    // Out of tokens again, the same guest leaves and comes back: the list is as last beaten, but it has to hear it.
    joiner.leave();
    const back = await guestOn(server, clock, 'ABCDEF', them);
    expect(back.view().status).toBe('joining');
    await clock.advance(SEATS_REFILL_MS);
    expect(beats().length).toBe(SEATS_BURST + 2);
    expect(back.view().status).toBe('joined');
    const late = await server.raw();
    await late.track({ ...guestMeta(back), peer: 'd'.repeat(16), nickname: 'late' });
    expect(clock.size).toBeGreaterThan(0);
    host.leave();
    guest.leave();
    back.leave();
    late.close();
    expect(clock.size).toBe(0);
    await clock.advance(HOST_BEAT_MS);
    expect(beats().length).toBe(SEATS_BURST + 2);
  });

  it("a host whose presence is there but whose beats never arrive: a joiner ends not found, not full", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.role === 'host')!;
    hostChannel.send = async () => true;
    const guest = await guestOn(server, clock);
    expect(guest.view().status).toBe('joining');
    expect(server.live('ABCDEF').some((c) => c.payload?.peer === guest.view().self)).toBe(true);
    await clock.advance(JOIN_TIMEOUT_MS);
    expect(guest.view().status).toBe('notFound');
    expect(host.view().status).toBe('open');
  });

  it("a host whose beats stop: a joiner its last beat left out with seven guests present ends full", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const seated: LobbySession[] = [];
    for (let i = 0; i < MAX_PLAYERS - 2; i++) seated.push(await guestOn(server, clock));
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.role === 'host')!;
    hostChannel.send = async () => true;
    const joiner = await guestOn(server, clock);
    const seventh = await server.raw(); // the host saw it first
    await seventh.track({ ...guestMeta(seated[0]), peer: 'dddddddddddddddd', nickname: 'seventh' });
    await clock.advance(0);
    expect(joiner.view().status).toBe('joining');
    const joinerChannel = server.live('ABCDEF').find((c) => c.payload?.peer === joiner.view().self)!;
    const seats = [...seated.map((session) => session.view().self), 'dddddddddddddddd'].join('');
    joinerChannel.handlers.broadcast(BEAT_EVENT, { peer: host.view().self, seats });
    await clock.advance(JOIN_TIMEOUT_MS);
    expect(joiner.view().status).toBe('full');
  });

  it("a host without the seating marker whose echo of the joiner never arrives: not found, not full", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const oldHost = await server.raw('GHJKLM');
    await oldHost.track({ ...hostMeta(host), peer: 'bbbbbbbbbbbbbbbb' });
    host.leave();
    server.late = true;
    const guest = LobbySession.guest(deps(server, clock).deps, 'GHJKLM');
    await clock.advance(0);
    const guestChannel = server.live('GHJKLM').find((c) => c !== oldHost)!;
    guestChannel.deliver(); // the first presence, with the host; the echo of its own track stays in the inbox
    await flush();
    expect(server.live('GHJKLM').some((c) => c.payload?.peer === guest.view().self)).toBe(true);
    await clock.advance(JOIN_TIMEOUT_MS);
    expect(guest.view().status).toBe('notFound');
  });

  it("a guest's view keeps its host while the host's presence is away, so its lobby simulation can start then", async () => {
    const server = new Server();
    const clock = new Clock();
    const host = await hostOn(server, clock);
    const guest = await guestOn(server, clock);
    const hostPeer = host.view().self;
    expect(lobbyNetHost('guest', guest.view().self, guest.view())).toBe(hostPeer);
    server.down = true;
    const hostChannel = server.live('ABCDEF').find((c) => c.payload?.peer === hostPeer)!;
    server.drop(hostChannel);
    server.expire(hostChannel);
    await clock.advance(RETRY_DELAYS_MS[0]);
    expect(guest.view().status).toBe('joined'); // within the grace
    expect(guest.view().members.map((m) => m.peer)).not.toContain(hostPeer);
    expect(lobbyNetHost('guest', guest.view().self, guest.view())).toBe(hostPeer); // loading ending now still starts it
    server.down = false;
    await clock.advance(RETRY_DELAYS_MS[1] * 2);
    expect(guest.view().members.map((m) => m.peer)).toContain(hostPeer);
    expect(lobbyNetHost('guest', guest.view().self, guest.view())).toBe(hostPeer);
    expect(lobbyNetHost('host', hostPeer, null)).toBe(hostPeer);
    expect(lobbyNetHost('guest', guest.view().self, null)).toBe(null);
  });
});
