import { MAX_PLAYERS, serialiseLobbySettings, type LobbySettings } from '../game/lobbySettings.ts';
import type { CarShape } from '../render/models/car.ts';
import type { Timer } from './dailyBackend.ts';
import {
  JOINED_AHEAD_MS,
  lobbyOrder,
  MAX_JOINED,
  parseLobbyMember,
  sameMember,
  seatList,
  shownMembers,
  type LobbyMember,
  type LobbyPresence,
  type LobbyRole,
} from './lobbyMember.ts';

// A lobby's presence over one realtime channel per code: who is in, the host's settings, the host leaving. Pure: the
// channel, the clock, the timers and the random source are given (lobbyChannelBrowser.ts is the browser's channel),
// so it runs in tests. App flow, not simulation: it never touches the world.
//
// A lobby's code is its key: the channel is public and unauthenticated, and anyone with the code is trusted like a
// friend in the room. What is guaranteed is robustness: nothing from the channel throws, freezes or eats frame time,
// and honest reconnects and rejoins always work. A member is its peer id: of several metas under one peer id (a
// replaced socket's meta lingers on the server until it times out) the one that arrived last counts, and a peer
// whose metas have all left is forgotten at once.

export type ChannelStatus = 'subscribed' | 'error' | 'closed' | 'timeout';

export interface LobbyChannelHandlers {
  status(status: ChannelStatus): void;
  presence(metas: unknown[]): void; // every tracked payload on the channel, oldest arrival first, untrusted
  broadcast(event: string, payload: unknown): void; // untrusted
}

export interface LobbyChannel {
  track(presence: LobbyPresence): Promise<boolean>; // whether the server took it
  send(event: string, payload: Record<string, unknown>): Promise<boolean>; // whether the server acknowledged it in time
  close(): void; // untrack and leave; no handler is called after it
}

export interface LobbyTransport {
  open(code: string, handlers: LobbyChannelHandlers): LobbyChannel;
}

export interface LobbySelf {
  peer: string;
  nickname: string; // runNickname's
  shape: CarShape;
  color: string;
  version: number; // lobbyVersionKey()
}

export interface LobbySessionDeps {
  transport: LobbyTransport;
  timer: Timer;
  now(): number; // ms, the browser clock: the join order key and the probe answer gap
  random(): number; // 0 to 1, for retry jitter
  randomCode(): string; // a new code when a host's is taken
  self: LobbySelf;
  changed(): void; // the view changed
  broadcast?(event: string, payload: unknown): void; // signalling for the next sub-step
}

export type HostStatus = 'connecting' | 'open' | 'reconnecting' | 'unavailable';
export type GuestStatus = 'joining' | 'joined' | 'reconnecting' | 'notFound' | 'full' | 'versionMismatch' | 'closed' | 'lost' | 'unavailable';
export type LobbyStatus = HostStatus | GuestStatus;

// Where a guest's session ends; the session does nothing more after one.
export const GUEST_ENDS: readonly GuestStatus[] = ['notFound', 'full', 'versionMismatch', 'closed', 'lost', 'unavailable'];

export interface LobbyView {
  role: LobbyRole;
  code: string;
  status: LobbyStatus;
  members: LobbyMember[]; // in order, at most MAX_PLAYERS; always holds the player (and a guest's host once seen)
  self: string; // the player's peer id
  host: string | null; // the host's peer id: the player's own as host, a guest's from its first sight, kept while its presence is away
  settings: LobbySettings | null; // the host's; for a guest null until joined
  settingsText: string | null;
}

export const JOIN_TIMEOUT_MS = 10_000; // a guest with no host by then: no lobby with that code
export const HOST_GRACE_MS = 8_000; // the host gone this long closes the lobby (a quick reconnect doesn't)
export const GUEST_LOST_MS = 30_000; // a guest's own connection gone this long ends the lobby for them (`lost`)
export const CONNECT_TIMEOUT_MS = 15_000; // a channel not tracked by then is tried again
export const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];
export const RETRY_JITTER = 0.5; // each delay times 0.75 to 1.25, so clients don't retry in lockstep
export const MAX_CONNECT_TRIES = 5; // a host that never got in by then is offline
export const MAX_CODE_TRIES = 5; // a host whose code is taken tries this many new ones
// A lost network stalls a connection instead of closing it, and the server drops its presence only after its own
// timeout (about 50 s locally). So the host beats: a broadcast every HOST_BEAT_MS, acknowledged by the server (no
// acknowledgement: its own connection is gone). A guest that hears no beat for HOST_SILENT_MS asks with a probe,
// which the host answers at once from its message handler (its timers may be throttled in a hidden tab): not
// delivered, the guest's own connection is gone; delivered and no beat within PROBE_REPLY_MS, the host is.
export const HOST_BEAT_MS = 5_000;
export const HOST_SILENT_MS = 15_000;
export const PROBE_REPLY_MS = 4_000;
export const CLOSE_HEARD_MS = 3_000; // a host's close counts if its presence leaves within this
export const SETTINGS_MIN_GAP_MS = 4_000; // a guest takes the host's settings at most this often, the latest winning
// The server takes only about 5 tracks from one client in a short window (the next go unanswered for over a minute;
// one every 4 s is fine), so a host's settings are tracked at most this often: the first change at once, later ones
// held, the newest winning.
export const SETTINGS_TRACK_GAP_MS = 4_000;
export const MAX_SCANNED_METAS = 256; // read per presence sync, the newest
export const MAX_NEW_METAS = 32; // parsed per presence sync; the rest shortly after
export const MORE_METAS_MS = 50;
export const PROBE_ANSWER_GAP_MS = 1_000; // a host answers at most one probe this often, by deps.now()
// A guest takes its seat only once its host lists it among the guests it shows, so two joiners for the last place end
// alike on every page. The list goes in the host's beats (`seats`), not its presence: the server takes only a few
// tracks from one client (5 at once locally) and then stops answering it. A change of the list is beaten at once,
// SEATS_BURST at once, then one per SEATS_REFILL_MS by the clock; the regular beats carry it anyway.
export const SEATS_BURST = MAX_PLAYERS;
export const SEATS_REFILL_MS = 250;
export const BEAT_EVENT = 'beat';
export const CLOSE_EVENT = 'close'; // the host leaving on purpose: closes at once when its presence goes too
export const PROBE_EVENT = 'probe';
const SESSION_EVENTS = [BEAT_EVENT, CLOSE_EVENT, PROBE_EVENT];

// The host a lobby simulation links to as the game enters the lobby: the player as host, else the session's host,
// whose presence may be away for a moment (its reconnect, the grace) while the session stays joined.
export function lobbyNetHost(role: LobbyRole, self: string, view: LobbyView | null): string | null {
  return role === 'host' ? self : (view?.host ?? null);
}

export class LobbySession {
  private readonly deps: LobbySessionDeps;
  readonly role: LobbyRole;
  private code: string;
  private status: LobbyStatus;
  private settingsText: string | null;
  private settings: LobbySettings | null;
  private pendingSettings: LobbySettings | null = null;
  private settingsHeld = false; // a host's settings changed within SETTINGS_TRACK_GAP_MS of its last settings track
  private joined: number | null = null; // the join order key, kept across reconnects
  private channel: LobbyChannel | null = null;
  private synced = false; // the channel's first presence arrived
  private tracked = false;
  private tracking = false; // a track on the current channel is on its way
  private opened = false; // a host that was open once keeps its code
  private seated = false; // a guest that was joined once is never refused as full
  private metas: unknown[] = [];
  private members = new Map<string, LobbyMember>(); // by peer id, the player's own left out
  private sightOf = new Map<string, number>(); // when this client first saw each present peer
  private parsed = new WeakMap<object, LobbyMember | null>(); // a meta object never changes, so each is parsed once
  private sights = 0;
  private answered = -Infinity; // when the host last answered a probe
  private ownSeen = false; // the player's own presence is back from the server
  private hostPeer: string | null = null; // a guest's host, from its first sight
  private tries = 0; // reconnects since the last good track
  private codeTries = 0;
  private ended = false;
  private cancels = new Map<string, () => void>();
  private cached: LobbyView | null = null;
  private seatsBeaten: string | null = null; // the host's seats in its last beat
  private seatsOwed = false; // a change of them found no token: beaten when one is back, even if it was undone since
  private seatTokens = SEATS_BURST;
  private seatsAt = -Infinity;
  private hostSeats: string[] | null = null; // a guest's: the seats in its host's latest beat

  private constructor(deps: LobbySessionDeps, role: LobbyRole, code: string, settings: LobbySettings | null) {
    this.deps = deps;
    this.role = role;
    this.code = code;
    this.settings = settings;
    this.settingsText = settings && serialiseLobbySettings(settings);
    this.status = role === 'host' ? 'connecting' : 'joining';
  }

  static host(deps: LobbySessionDeps, code: string, settings: LobbySettings): LobbySession {
    const session = new LobbySession(deps, 'host', code, settings);
    session.connect();
    return session;
  }

  static guest(deps: LobbySessionDeps, code: string): LobbySession {
    const session = new LobbySession(deps, 'guest', code, null);
    session.later('join', JOIN_TIMEOUT_MS, () => {
      if (session.status === 'joining') session.end(session.knownFull() ? 'full' : session.synced ? 'notFound' : 'unavailable');
    });
    session.connect();
    return session;
  }

  // Computed once per change and kept, so reading it every frame costs nothing.
  view(): LobbyView {
    this.cached ??= this.makeView();
    return this.cached;
  }

  private makeView(): LobbyView {
    const self: LobbyMember = { ...this.presence(), parsedSettings: this.role === 'host' ? this.settings : null };
    const host = this.role === 'host' ? self : this.hostMember();
    const others = this.bySight(host ? this.guests(host.version) : [...this.members.values()].filter((member) => member.role === 'guest'));
    const members = shownMembers(self, host, others);
    const hostPeer = this.role === 'host' ? self.peer : this.hostPeer;
    return { role: this.role, code: this.code, status: this.status, members, self: self.peer, host: hostPeer, settings: this.settings, settingsText: this.settingsText };
  }

  private bySight(members: LobbyMember[]): LobbyMember[] {
    return members.sort((a, b) => (this.sightOf.get(a.peer) ?? 0) - (this.sightOf.get(b.peer) ?? 0));
  }

  // The guests a host shows (shownMembers: the first seen), as its beats list them.
  private seats(): string {
    return this.bySight(this.guests(this.deps.self.version))
      .slice(0, MAX_PLAYERS - 1)
      .map((member) => member.peer)
      .join('');
  }

  // The host changed the settings: guests rebuild the city when they see the new text.
  setSettings(settings: LobbySettings): void {
    if (this.role !== 'host' || this.ended) return;
    this.settings = settings;
    this.settingsText = serialiseLobbySettings(settings);
    if (this.tracked) this.trackSettings();
    else if (this.tracking) this.settingsHeld = true; // tracked after the one on its way
    this.changed();
  }

  private trackSettings(): void {
    if (this.pending('settingsTrack')) {
      this.settingsHeld = true;
      return;
    }
    this.settingsHeld = false;
    void this.track();
    this.later('settingsTrack', SETTINGS_TRACK_GAP_MS, () => {
      if (this.settingsHeld && this.tracked) this.trackSettings();
    });
  }

  // A broadcast to everyone else on the channel; false when not connected.
  send(event: string, payload: Record<string, unknown>): Promise<boolean> {
    return this.channel && this.tracked ? this.channel.send(event, payload).catch(() => false) : Promise.resolve(false);
  }

  // Leaving (Esc, a regenerate, the page going): untracked at once, nothing called back after.
  leave(): void {
    if (this.role === 'host' && this.tracked && this.channel) void this.channel.send(CLOSE_EVENT, { peer: this.deps.self.peer }).catch(() => false);
    this.ended = true;
    this.drop();
    for (const cancel of this.cancels.values()) cancel();
    this.cancels.clear();
  }

  private changed(): void {
    this.cached = null;
    this.deps.changed();
  }

  private presence(): LobbyPresence {
    const { peer, nickname, shape, color, version } = this.deps.self;
    const joined = this.joined ?? Math.min(MAX_JOINED, Math.max(0, this.deps.now()));
    const base = { peer, role: this.role, nickname, shape, color, version, joined };
    return this.role === 'host' ? { ...base, settings: this.settingsText!, seating: true } : base;
  }

  private hostMember(): LobbyMember | null {
    const host = this.hostPeer === null ? undefined : this.members.get(this.hostPeer);
    return host?.role === 'host' ? host : null;
  }

  private guests(version: number): LobbyMember[] {
    return [...this.members.values()].filter((member) => member.role === 'guest' && member.version === version);
  }

  private later(name: string, ms: number, callback: () => void): void {
    this.cancels.get(name)?.();
    this.cancels.set(
      name,
      this.deps.timer.set(() => {
        this.cancels.delete(name);
        if (!this.ended) callback();
      }, ms),
    );
  }

  private cancel(name: string): void {
    this.cancels.get(name)?.();
    this.cancels.delete(name);
  }

  private pending(name: string): boolean {
    return this.cancels.has(name);
  }

  private set(status: LobbyStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.changed();
  }

  private end(status: GuestStatus | 'unavailable'): void {
    this.set(status);
    this.leave();
  }

  private drop(): void {
    const channel = this.channel;
    this.channel = null;
    this.synced = false;
    this.tracked = false;
    this.tracking = false;
    this.ownSeen = false;
    channel?.close();
  }

  private connect(): void {
    this.drop();
    let channel: LobbyChannel | null = null;
    const mine = () => !this.ended && channel !== null && this.channel === channel;
    // Nothing from the channel may throw out of the session.
    const guarded = (act: () => void) => {
      try {
        if (mine()) act();
      } catch {
        // ignored: untrusted input that got past the parsers is dropped, never fatal
      }
    };
    channel = this.deps.transport.open(this.code, {
      status: (status) => guarded(() => status !== 'subscribed' && this.lost()),
      presence: (metas) => guarded(() => this.onPresence(Array.isArray(metas) ? metas : [])),
      broadcast: (event, payload) =>
        guarded(() => {
          if (SESSION_EVENTS.includes(event)) this.sessionEvent(event, payload);
          else this.deps.broadcast?.(event, payload);
        }),
    });
    this.channel = channel;
    this.later('connect', CONNECT_TIMEOUT_MS, () => {
      if (!this.tracked) this.lost();
    });
  }

  // The channel failed or dropped: keep going and try again after a growing delay, with jitter.
  private lost(): void {
    this.drop();
    for (const name of ['connect', 'beat', 'seats', 'silent', 'probeReply', 'hostGone', 'more', 'settingsTrack']) this.cancel(name);
    this.settingsHeld = false; // the reconnect's track carries the newest settings
    if (this.role === 'host' && !this.opened && this.tries + 1 >= MAX_CONNECT_TRIES) return this.end('unavailable');
    if (this.status === 'open' || this.status === 'joined') this.set('reconnecting');
    if (this.role === 'guest' && this.status === 'reconnecting' && !this.pending('guestLost')) {
      this.later('guestLost', GUEST_LOST_MS, () => this.end('lost'));
    }
    const base = RETRY_DELAYS_MS[Math.min(this.tries, RETRY_DELAYS_MS.length - 1)];
    const random = Math.min(1, Math.max(0, this.deps.random()));
    this.tries++;
    this.later('retry', Math.round(base * (1 + RETRY_JITTER * (random - 0.5))), () => this.connect());
  }

  private async track(): Promise<void> {
    const channel = this.channel;
    if (!channel) return;
    this.joined ??= Math.min(MAX_JOINED, Math.max(0, this.deps.now()));
    this.tracking = true;
    const text = this.settingsText;
    const ok = await channel.track(this.presence()).catch(() => false);
    if (this.ended || this.channel !== channel) return;
    this.tracking = false;
    if (!ok) return this.lost();
    this.tracked = true;
    this.tries = 0;
    this.cancel('connect');
    if (this.role === 'host') {
      this.opened = true;
      this.set('open');
      if (!this.pending('beat')) this.later('beat', HOST_BEAT_MS, () => void this.beat());
      if (this.settingsHeld && text !== this.settingsText) this.trackSettings();
    } else this.guestPresence(); // its own presence may have come before the server's answer
    this.changed();
  }

  private onPresence(metas: unknown[]): void {
    this.metas = metas;
    const first = !this.synced;
    this.synced = true;
    this.readMetas();
    if (this.role === 'host') this.hostPresence(first);
    else this.guestPresence();
    this.changed();
  }

  // Members from the latest metas: one per peer id, its last arrived valid meta; at most MAX_NEW_METAS parsed.
  private readMetas(): void {
    const self = this.deps.self.peer;
    const members = new Map<string, LobbyMember>();
    let budget = MAX_NEW_METAS;
    let more = false;
    this.ownSeen = false;
    for (const json of this.metas.slice(-MAX_SCANNED_METAS)) {
      if (typeof json !== 'object' || json === null) continue;
      let member = this.parsed.get(json);
      if (member === undefined) {
        if (budget-- <= 0) {
          more = true;
          continue;
        }
        member = parseLobbyMember(json);
        this.parsed.set(json, member);
      }
      if (!member) continue;
      if (member.peer === self) this.ownSeen ||= sameMember(member, this.presence());
      else members.set(member.peer, member);
    }
    for (const peer of this.sightOf.keys()) if (!members.has(peer)) this.sightOf.delete(peer);
    for (const peer of members.keys()) if (!this.sightOf.has(peer)) this.sightOf.set(peer, this.sights++);
    this.members = members;
    if (more) this.later('more', MORE_METAS_MS, () => this.onPresence(this.metas));
  }

  private hostPresence(first: boolean): void {
    // Before it was ever open, another host already on the code (two drew the same code) sends it to a new one. Once
    // open it never gives its code up.
    const taken = first && !this.opened && [...this.members.values()].some((member) => member.role === 'host');
    if (taken) {
      this.metas = [];
      this.members.clear();
      this.sightOf.clear();
      if (++this.codeTries > MAX_CODE_TRIES) return this.end('unavailable');
      this.code = this.deps.randomCode();
      this.joined = null;
      this.connect();
      return;
    }
    if (first) void this.track();
    else this.beatSeats();
  }

  // A changed list at once, from the presence handler (a hidden tab's timers run late); out of tokens, once the next
  // token is back, with the list as it is then (a guest that left and came back meanwhile must hear it). Its delivery
  // is not the host's connection check, the regular beat is.
  private beatSeats(): void {
    if (!this.tracked || !this.channel || (!this.seatsOwed && this.seats() === this.seatsBeaten)) return;
    const now = this.deps.now();
    this.seatTokens = Math.min(SEATS_BURST, this.seatTokens + Math.max(0, now - this.seatsAt) / SEATS_REFILL_MS);
    this.seatsAt = now;
    if (this.seatTokens < 1) {
      this.seatsOwed = true;
      if (!this.pending('seats')) this.later('seats', Math.ceil((1 - this.seatTokens) * SEATS_REFILL_MS), () => this.beatSeats());
      return;
    }
    this.seatTokens--;
    void this.channel.send(BEAT_EVENT, this.beatPayload()).catch(() => false);
  }

  private beatPayload(): Record<string, unknown> {
    this.seatsOwed = false;
    this.seatsBeaten = this.seats();
    return { peer: this.deps.self.peer, seats: this.seatsBeaten };
  }

  private guestPresence(): void {
    if (this.hostPeer === null && !this.seated) {
      const hosts = [...this.members.values()].filter((member) => member.role === 'host');
      this.hostPeer = hosts.sort(lobbyOrder)[0]?.peer ?? null;
    }
    const host = this.hostMember();
    if (!host) {
      if (this.seated && this.pending('closeHeard')) return this.end('closed');
      if (this.seated && !this.pending('hostGone')) this.later('hostGone', HOST_GRACE_MS, () => this.end('closed'));
      return;
    }
    this.cancel('hostGone');
    if (!this.seated && host.version !== this.deps.self.version) return this.end('versionMismatch');
    const guests = this.guests(host.version);
    const seats = host.seating ? this.hostSeats : null;
    if (!this.tracked) {
      if (this.tracking) return;
      const taken = seats ? seats.filter((peer) => this.members.has(peer)).length : guests.length;
      if (!this.seated && taken >= MAX_PLAYERS - 1) return this.end('full');
      // After everyone already here, so a joiner never takes the place of a member.
      const limit = this.deps.now() + JOINED_AHEAD_MS;
      const others = [host, ...guests].map((member) => member.joined).filter((joined) => joined <= limit);
      this.joined ??= Math.min(MAX_JOINED, Math.max(0, this.deps.now(), 1 + Math.max(0, ...others)));
      void this.track();
      return;
    }
    if (!this.seated) {
      const seat = this.seat(host.seating === true, seats, host, guests);
      if (seat === 'full') return this.end('full');
      if (seat === 'wait') return;
      this.seated = true;
    } else if (!this.ownSeen) return;
    this.takeSettings(host.parsedSettings);
    this.cancel('guestLost');
    if (this.status !== 'joined') this.listen();
    this.set('joined');
  }

  // Listed by the host: seated; the host's list full of members still here without the player: full. A host that
  // doesn't beat its seats (an older page) is followed by lobby order once the player's own presence is back.
  private seat(seating: boolean, seats: string[] | null, host: LobbyMember, guests: LobbyMember[]): 'seat' | 'full' | 'wait' {
    const self = this.deps.self.peer;
    if (seating) {
      if (!seats) return 'wait';
      if (seats.includes(self)) return 'seat';
      return seats.length >= MAX_PLAYERS - 1 && seats.every((peer) => this.members.has(peer)) ? 'full' : 'wait';
    }
    if (!this.ownSeen) return 'wait';
    const order = [host, ...guests, this.presence()].sort(lobbyOrder);
    return order.findIndex((member) => member.peer === self) >= MAX_PLAYERS ? 'full' : 'seat';
  }

  // At the join timeout: full only by the host's last list, or for a host without one by lobby order without waiting
  // for the player's own presence; a host that is there but silent is no lobby (its network may be gone).
  private knownFull(): boolean {
    const host = this.hostMember();
    if (!host) return false;
    const guests = this.guests(host.version);
    if (host.seating) return this.seat(true, this.hostSeats, host, guests) === 'full';
    const order = [host, ...guests, this.presence()].sort(lobbyOrder);
    return order.findIndex((member) => member.peer === this.deps.self.peer) >= MAX_PLAYERS;
  }

  // The host's settings, canonical, at most once per SETTINGS_MIN_GAP_MS; a change in between waits, the latest wins.
  private takeSettings(settings: LobbySettings | null): void {
    if (!settings) return;
    const text = serialiseLobbySettings(settings);
    if (text === this.settingsText) {
      this.pendingSettings = null;
      return;
    }
    if (this.pending('settingsGap')) {
      this.pendingSettings = settings;
      return;
    }
    this.settings = settings;
    this.settingsText = text;
    this.pendingSettings = null;
    this.changed();
    this.later('settingsGap', SETTINGS_MIN_GAP_MS, () => {
      const next = this.pendingSettings;
      this.pendingSettings = null;
      this.takeSettings(next);
    });
  }

  private async beat(): Promise<void> {
    const channel = this.channel;
    if (!channel) return;
    const ok = await channel.send(BEAT_EVENT, this.beatPayload()).catch(() => false);
    if (this.ended || this.channel !== channel) return;
    if (!ok) return this.lost();
    this.later('beat', HOST_BEAT_MS, () => void this.beat());
  }

  // A guest waits for its host's next beat.
  private listen(): void {
    this.cancel('probeReply');
    this.later('silent', HOST_SILENT_MS, () => void this.probe());
  }

  private sessionEvent(event: string, payload: unknown): void {
    if (this.role === 'host') {
      // By the clock, not a timer: a hidden tab's timers may run a minute late.
      const now = this.deps.now();
      if (event !== PROBE_EVENT || !this.tracked || !this.channel || Math.abs(now - this.answered) < PROBE_ANSWER_GAP_MS) return;
      this.answered = now;
      void this.channel.send(BEAT_EVENT, this.beatPayload()).catch(() => false);
      return;
    }
    const fields = typeof payload === 'object' && payload !== null ? (payload as { peer?: unknown; seats?: unknown }) : {};
    if (this.hostPeer === null || fields.peer !== this.hostPeer) return;
    if (!this.seated) {
      const seats = event === BEAT_EVENT ? seatList(fields.seats) : null;
      if (seats) {
        this.hostSeats = seats;
        this.guestPresence();
      }
      return;
    }
    if (event === CLOSE_EVENT) {
      // Anyone can send this: it only shortens the grace once the host's presence has really gone.
      if (!this.hostMember()) return this.end('closed');
      this.later('closeHeard', CLOSE_HEARD_MS, () => undefined);
    } else if (event === BEAT_EVENT && this.status === 'joined') this.listen();
  }

  private async probe(): Promise<void> {
    const channel = this.channel;
    if (!channel) return;
    const through = await channel.send(PROBE_EVENT, {}).catch(() => false);
    if (this.ended || this.channel !== channel) return;
    if (!through) return this.lost();
    if (this.status === 'joined' && !this.pending('silent')) this.later('probeReply', PROBE_REPLY_MS, () => this.end('closed'));
  }
}
