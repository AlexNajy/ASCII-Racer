import type { Timer } from './dailyBackend.ts';
import { lobbyOrder, MAX_JOINED, validPeerId, type LobbyPresence } from './lobbyMember.ts';

// Direct links between the members of a lobby, WebRTC connections with two data channels each, signalled over the
// lobby's broadcast: a star (the host and each guest; the lobby's game runs through the host) or a full mesh (every
// pair). Pure: the connections, the signalling, the timers, the clock and the random
// source are given (peerMeshBrowser.ts makes real RTCPeerConnections), so it runs in tests. App flow, not
// simulation.
//
// Of each pair the member earlier in lobby order offers, the other answers. No trickle ICE: candidates are gathered
// for at most ICE_GATHER_MS and go inside the one offer and the one answer, so a pair costs two broadcasts. Offers
// carry the offerer's mesh epoch and an attempt number; an answerer takes only offers newer than the last it took,
// an offerer only the answer to its current attempt. Everything from the channel or a peer is untrusted and bounded:
// anyone with the lobby code can send an offer under another member's id, so an offer never tears down an open link
// (it waits until that link is lost) and an answerer forgets the offer it took once that attempt fails or its link
// is lost, so a forged offer's epoch can't shut out the real offerer's.

export type LinkState = 'connecting' | 'open' | 'failed';

export interface PeerLink {
  state: LinkState;
  rtt: number | null; // ms, smoothed, while open
  jitter: number | null; // ms, the smoothed deviation of the round-trip time
}

export interface ChannelEvents {
  open(): void;
  close(): void;
  message(data: unknown): void; // untrusted
}

export interface MeshChannel {
  readonly label: string;
  readonly isOpen: boolean;
  readonly bufferedAmount: number;
  listen(events: ChannelEvents): void;
  send(bytes: Uint8Array): void; // may throw
  close(): void; // no event is called after it
}

export interface ConnectionEvents {
  state(state: string): void; // RTCPeerConnection.connectionState
  gathered(): void; // ICE gathering complete
  channel(channel: MeshChannel): void; // a channel the other side created
}

export interface MeshConnection {
  readonly connectionState: string;
  readonly gatheringComplete: boolean;
  channel(label: string, reliable: boolean): MeshChannel;
  offer(): Promise<void>; // create an offer and set it as the local description
  answer(offer: string): Promise<void>; // take the offer, create an answer, set it
  accept(answer: string): Promise<void>;
  localSdp(): string | null; // with the candidates gathered so far
  close(): void; // no event is called after it
}

export type Topology = 'star' | 'full';

export interface PeerMeshDeps {
  self: string; // own peer id
  topology: Topology;
  epoch: number; // grows with every mesh of this page (main.ts: the clock, kept increasing), so a new mesh's offers win
  connect(peer: string, events: ConnectionEvents): MeshConnection;
  send(event: string, payload: Record<string, unknown>): Promise<boolean>; // a lobby broadcast; whether it got through
  timer: Timer;
  now(): number; // ms, monotonic
  random(): number; // 0 to 1, retry jitter
}

export type MeshMember = Pick<LobbyPresence, 'peer' | 'role' | 'joined'>;

export const OFFER_EVENT = 'rtc-offer';
export const ANSWER_EVENT = 'rtc-answer';
export const INPUTS_LABEL = 'inputs';
export const CONTROL_LABEL = 'control';
export const ALL_PEERS = 'all';

export const ICE_GATHER_MS = 2_000; // an offer or answer waits this long for candidates at most
export const ATTEMPT_MS = 15_000; // from starting an offer (or taking one) to both channels open
export const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];
export const RETRY_JITTER = 0.5; // each delay times 0.75 to 1.25
export const MAX_TRIES = 5; // failed attempts in a row before a link is marked failed
export const FAILED_RETRY_MS = 60_000; // a failed link is offered again after this (or when the members change)
export const MAX_FAILED_RETRY_MS = 600_000; // the pause doubles with every failed round up to this
export const HEALTHY_MS = 30_000; // a link open this long starts its tries and rounds afresh
// An open link to a member missing from presence (a partial sync after a Realtime restart) stays: a member that
// leaves closes its own connections, one that vanishes goes silent. Only one absent this long and not delivering goes.
export const ABSENT_GRACE_MS = 30_000;
export const PENDING_OFFER_MS = 5_000; // an offer from a peer not (yet) a member is kept this long for when it is
const MAX_PENDING_OFFERS = 8;
export const OFFER_WAIT_MS = 30_000; // an answerer with no new offer this long while not open marks the link failed
export const MIN_OFFER_GAP_MS = 500; // an answerer takes at most one offer per peer this often
// An offer for a link that is open is kept this long and taken if the link is lost meanwhile (an offerer that tore its
// side down: the answerer notices within SILENT_MS + PING_MS), still inside the offerer's ATTEMPT_MS.
export const HELD_OFFER_MS = 10_000;
// The server takes a broadcast for a member whose own connection is away without it ever arriving there, so an offer
// still unanswered is sent again this often within its attempt; longer than an answer's ICE_GATHER_MS.
export const OFFER_RESEND_MS = 3_000;
export const DISCONNECT_GRACE_MS = 5_000; // a connection `disconnected` this long is torn down
export const PING_MS = 1_000;
export const SILENT_MS = 5_000; // nothing heard from an open link this long tears it down
export const MAX_SDP_LENGTH = 32_000;
export const MAX_ATTEMPT = 1_000_000;
export const MAX_INPUTS_BYTES = 1_200;
export const MAX_CONTROL_BYTES = 16_384;
export const INPUTS_BUFFER_LIMIT = 64 * 1_024; // queued bytes past which input packets are dropped
export const CONTROL_BUFFER_LIMIT = 256 * 1_024; // and control messages refused
const RTT_GAIN = 1 / 8;
const JITTER_GAIN = 1 / 4;
const MAX_PENDING_PINGS = 16;

// Control channel frames: a type byte, then the game's bytes or a ping's sequence number.
const DATA_FRAME = 0;
const PING_FRAME = 1;
const PONG_FRAME = 2;
const PING_LENGTH = 5;

export interface Signal {
  from: string;
  to: string;
  epoch: number; // the offerer's
  attempt: number;
  sdp: string;
}

// A signalling payload, or null unless every field is right. Lengths are checked before any string work.
export function parseSignal(payload: unknown): Signal | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  const { from, to, epoch, attempt, sdp } = payload as Record<string, unknown>;
  if (typeof sdp !== 'string' || sdp.length === 0 || sdp.length > MAX_SDP_LENGTH) return null;
  if (!validPeerId(from) || !validPeerId(to) || from === to) return null;
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0 || epoch > MAX_JOINED) return null;
  if (typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > MAX_ATTEMPT) return null;
  return { from, to, epoch, attempt, sdp };
}

interface Link {
  peer: string;
  offerer: boolean;
  state: LinkState;
  conn: MeshConnection | null;
  inputs: MeshChannel | null;
  control: MeshChannel | null;
  epoch: number; // offerer: its own; answerer: the offer last taken (-1 none)
  attempt: number;
  answered: boolean; // offerer: the current attempt's answer was taken
  gathering: (() => void) | null; // sends the description once candidates are in
  tries: number;
  rounds: number; // offerer: failed rounds of MAX_TRIES since the link was last healthy
  absent: boolean; // open, its member missing from the list
  lastOffer: number; // answerer: when it took the last offer
  held: { signal: Signal; at: number } | null; // answerer: a newer offer that came while the link was open
  heard: number;
  pings: Map<number, number>; // sequence number to send time
  pingSeq: number;
  rtt: number | null;
  jitter: number | null;
  timers: Map<string, () => void>;
}

type Listener = (peer: string, bytes: Uint8Array) => void;

export class PeerMesh {
  private readonly deps: PeerMeshDeps;
  private links = new Map<string, Link>();
  private inputListeners = new Set<Listener>();
  private controlListeners = new Set<Listener>();
  private closed = false;
  private pending = new Map<string, { signal: Signal; at: number }>(); // the latest offer per peer not a member
  // Offers counted across every link of this mesh, so a link made again for a member that came back still offers newer
  // than what the other side took from the link before (same epoch).
  private attempts = 0;
  signalsSent = 0; // broadcasts this mesh made, for the measurements

  constructor(deps: PeerMeshDeps) {
    this.deps = deps;
  }

  // The lobby's members in any order, the player among them: links to new members start, links to members gone
  // close at once, and a change gives failed links a new try.
  members(list: readonly MeshMember[]): void {
    if (this.closed) return;
    const self = list.find((member) => member.peer === this.deps.self);
    const others = new Map<string, MeshMember>();
    const linked = (member: MeshMember) => this.deps.topology === 'full' || self?.role === 'host' || member.role === 'host';
    if (self) for (const member of list) if (member.peer !== this.deps.self && validPeerId(member.peer) && linked(member)) others.set(member.peer, member);
    let changed = false;
    for (const link of [...this.links.values()]) {
      if (others.has(link.peer)) {
        if (link.absent) {
          link.absent = false;
          this.cancel(link, 'absent');
          this.pendingOffer(link);
        }
        continue;
      }
      if (self && link.state === 'open') {
        if (!link.absent) {
          link.absent = true;
          this.later(link, 'absent', ABSENT_GRACE_MS, () => this.stillAbsent(link));
        }
        continue;
      }
      this.remove(link);
      changed = true;
    }
    for (const member of others.values()) {
      if (this.links.has(member.peer)) continue;
      const link = this.newLink(member.peer, lobbyOrder(self!, member) < 0);
      this.links.set(link.peer, link);
      changed = true;
      if (link.offerer) this.offer(link);
      else {
        this.waitForOffer(link);
        this.pendingOffer(link);
      }
    }
    if (!changed) return;
    for (const link of this.links.values()) {
      if (link.offerer && link.state === 'failed') {
        link.tries = 0;
        this.offer(link);
      }
    }
  }

  // A lobby broadcast that isn't the session's own.
  signal(event: string, payload: unknown): void {
    if (this.closed || (event !== OFFER_EVENT && event !== ANSWER_EVENT)) return;
    const signal = parseSignal(payload);
    if (!signal || signal.to !== this.deps.self) return;
    const link = this.links.get(signal.from);
    if (!link || link.absent) {
      // A guest gets offers as soon as it has tracked, before its own list has everyone.
      if (event !== OFFER_EVENT) return;
      this.pending.delete(signal.from);
      this.pending.set(signal.from, { signal, at: this.deps.now() });
      if (this.pending.size > MAX_PENDING_OFFERS) this.pending.delete(this.pending.keys().next().value!);
      return;
    }
    if (event === OFFER_EVENT) this.takeOffer(link, signal);
    else this.takeAnswer(link, signal);
  }

  peers(): Map<string, PeerLink> {
    const peers = new Map<string, PeerLink>();
    for (const link of this.links.values()) {
      const open = link.state === 'open';
      peers.set(link.peer, { state: link.state, rtt: open ? link.rtt : null, jitter: open ? link.jitter : null });
    }
    return peers;
  }

  // Unordered, no retransmits: dropped for a peer that isn't open or whose queue is full. Gives the peers sent to.
  sendInputs(to: string, bytes: Uint8Array): number {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_INPUTS_BYTES) return 0;
    let sent = 0;
    for (const link of this.targets(to)) if (this.sendOn(link, link.inputs, bytes, INPUTS_BUFFER_LIMIT)) sent++;
    return sent;
  }

  // Ordered and reliable: false unless every peer addressed is open and took it.
  sendControl(to: string, bytes: Uint8Array): boolean {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CONTROL_BYTES) return false;
    const targets = this.targets(to);
    if (targets.length === 0) return false;
    const frame = new Uint8Array(bytes.byteLength + 1);
    frame[0] = DATA_FRAME;
    frame.set(bytes, 1);
    let all = true;
    for (const link of targets) all = this.sendOn(link, link.control, frame, CONTROL_BUFFER_LIMIT) && all;
    return all;
  }

  onInputs(listener: Listener): () => void {
    this.inputListeners.add(listener);
    return () => this.inputListeners.delete(listener);
  }

  onControl(listener: Listener): () => void {
    this.controlListeners.add(listener);
    return () => this.controlListeners.delete(listener);
  }

  // Every connection, channel and timer gone; nothing is called back after.
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const link of [...this.links.values()]) this.remove(link);
    this.inputListeners.clear();
    this.controlListeners.clear();
    this.pending.clear();
  }

  private pendingOffer(link: Link): void {
    const pending = this.pending.get(link.peer);
    this.pending.delete(link.peer);
    if (pending && this.deps.now() - pending.at <= PENDING_OFFER_MS) this.takeOffer(link, pending.signal);
  }

  private stillAbsent(link: Link): void {
    if (link.state !== 'open' || this.deps.now() - link.heard > SILENT_MS) return this.remove(link);
    this.later(link, 'absent', ABSENT_GRACE_MS, () => this.stillAbsent(link));
  }

  private newLink(peer: string, offerer: boolean): Link {
    return {
      peer,
      offerer,
      state: 'connecting',
      conn: null,
      inputs: null,
      control: null,
      epoch: offerer ? this.deps.epoch : -1,
      attempt: 0,
      answered: false,
      gathering: null,
      tries: 0,
      rounds: 0,
      absent: false,
      lastOffer: -Infinity,
      held: null,
      heard: 0,
      pings: new Map(),
      pingSeq: 0,
      rtt: null,
      jitter: null,
      timers: new Map(),
    };
  }

  private targets(to: string): Link[] {
    if (to === ALL_PEERS) return [...this.links.values()];
    const link = this.links.get(to);
    return link ? [link] : [];
  }

  private sendOn(link: Link, channel: MeshChannel | null, bytes: Uint8Array, limit: number): boolean {
    if (link.state !== 'open' || !channel || !channel.isOpen || channel.bufferedAmount > limit) return false;
    try {
      channel.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  private later(link: Link, name: string, ms: number, callback: () => void): void {
    link.timers.get(name)?.();
    link.timers.set(
      name,
      this.deps.timer.set(() => {
        link.timers.delete(name);
        if (!this.closed && this.links.get(link.peer) === link) callback();
      }, ms),
    );
  }

  private cancel(link: Link, name: string): void {
    link.timers.get(name)?.();
    link.timers.delete(name);
  }

  private setState(link: Link, state: LinkState): void {
    link.state = state;
  }

  // The connection and its channels closed; the link itself and its retry and wait timers stay.
  private teardown(link: Link): void {
    for (const name of ['attempt', 'gather', 'resend', 'ping', 'disconnected', 'healthy']) this.cancel(link, name);
    const { conn, inputs, control } = link;
    link.conn = link.inputs = link.control = null;
    link.gathering = null;
    link.answered = false;
    link.pings.clear();
    link.rtt = link.jitter = null;
    for (const close of [() => inputs?.close(), () => control?.close(), () => conn?.close()]) {
      try {
        close();
      } catch {
        // a closing channel or connection that throws changes nothing
      }
    }
  }

  private remove(link: Link): void {
    this.teardown(link);
    for (const cancel of link.timers.values()) cancel();
    link.timers.clear();
    this.links.delete(link.peer);
  }

  private connection(link: Link): MeshConnection {
    let conn: MeshConnection | null = null;
    const mine = (act: () => void) => {
      if (this.closed || conn === null || link.conn !== conn || this.links.get(link.peer) !== link) return;
      try {
        act();
      } catch {
        // dropped: nothing from a connection may throw out of the mesh
      }
    };
    conn = this.deps.connect(link.peer, {
      state: (state) => mine(() => this.connectionState(link, conn!, state)),
      gathered: () => mine(() => link.gathering?.()),
      channel: (channel) => mine(() => this.incomingChannel(link, conn!, channel)),
    });
    link.conn = conn;
    return conn;
  }

  private offer(link: Link): void {
    this.teardown(link);
    this.cancel(link, 'retry');
    this.setState(link, 'connecting');
    if (this.attempts >= MAX_ATTEMPT) return this.setState(link, 'failed');
    const attempt = (link.attempt = ++this.attempts);
    let conn: MeshConnection;
    try {
      conn = this.connection(link);
      link.inputs = this.listened(link, conn, conn.channel(INPUTS_LABEL, false));
      link.control = this.listened(link, conn, conn.channel(CONTROL_LABEL, true));
    } catch {
      return this.failed(link, null);
    }
    this.later(link, 'attempt', ATTEMPT_MS, () => this.failed(link, conn));
    conn.offer().then(
      () => this.whenGathered(link, conn, () => this.sendDescription(link, conn, OFFER_EVENT, link.epoch, attempt)),
      () => this.failed(link, conn),
    );
  }

  private waitForOffer(link: Link): void {
    this.later(link, 'wait', OFFER_WAIT_MS, () => {
      if (link.state !== 'open') this.setState(link, 'failed');
    });
  }

  private takeOffer(link: Link, signal: Signal): void {
    if (link.offerer) return;
    const { epoch, attempt, sdp } = signal;
    const newer = epoch > link.epoch || (epoch === link.epoch && attempt > link.attempt);
    const now = this.deps.now();
    if (!newer) return;
    if (link.state === 'open') {
      link.held = { signal, at: now };
      return;
    }
    if (now - link.lastOffer < MIN_OFFER_GAP_MS) return;
    link.held = null;
    link.epoch = epoch;
    link.attempt = attempt;
    link.lastOffer = now;
    if (link.state === 'failed') link.tries = 0;
    this.teardown(link);
    this.setState(link, 'connecting');
    this.waitForOffer(link);
    let conn: MeshConnection;
    try {
      conn = this.connection(link);
    } catch {
      return this.failed(link, null);
    }
    this.later(link, 'attempt', ATTEMPT_MS, () => this.failed(link, conn));
    conn.answer(sdp).then(
      () => this.whenGathered(link, conn, () => this.sendDescription(link, conn, ANSWER_EVENT, epoch, attempt)),
      () => this.failed(link, conn),
    );
  }

  private heldOffer(link: Link): void {
    const held = link.held;
    link.held = null;
    if (held && this.deps.now() - held.at <= HELD_OFFER_MS) this.takeOffer(link, held.signal);
  }

  private takeAnswer(link: Link, { epoch, attempt, sdp }: Signal): void {
    const conn = link.conn;
    if (!link.offerer || !conn || link.answered || link.gathering || epoch !== link.epoch || attempt !== link.attempt) return;
    link.answered = true;
    conn.accept(sdp).catch(() => {
      if (link.conn === conn) this.failed(link, conn);
    });
  }

  private whenGathered(link: Link, conn: MeshConnection, send: () => void): void {
    if (link.conn !== conn) return;
    let done = false;
    const once = () => {
      if (done || link.conn !== conn) return;
      done = true;
      link.gathering = null;
      this.cancel(link, 'gather');
      send();
    };
    if (conn.gatheringComplete) return once();
    link.gathering = once;
    this.later(link, 'gather', ICE_GATHER_MS, once);
  }

  private sendDescription(link: Link, conn: MeshConnection, event: string, epoch: number, attempt: number): void {
    const sdp = conn.localSdp();
    if (!sdp || sdp.length > MAX_SDP_LENGTH) return this.failed(link, conn);
    this.broadcast(link, conn, event, { from: this.deps.self, to: link.peer, epoch, attempt, sdp });
  }

  private broadcast(link: Link, conn: MeshConnection, event: string, payload: Record<string, unknown>): void {
    this.signalsSent++;
    this.deps.send(event, payload).then(
      (through) => {
        if (this.closed || link.conn !== conn) return;
        if (!through) return this.failed(link, conn);
        if (event === OFFER_EVENT)
          this.later(link, 'resend', OFFER_RESEND_MS, () => {
            if (link.conn === conn && !link.answered && link.state === 'connecting') this.broadcast(link, conn, event, payload);
          });
      },
      () => {
        if (!this.closed && link.conn === conn) this.failed(link, conn);
      },
    );
  }

  private listened(link: Link, conn: MeshConnection, channel: MeshChannel): MeshChannel {
    const mine = (act: () => void) => {
      if (this.closed || link.conn !== conn || (link.inputs !== channel && link.control !== channel)) return;
      try {
        act();
      } catch {
        // dropped
      }
    };
    channel.listen({
      open: () => mine(() => this.channelOpened(link)),
      close: () => mine(() => this.lost(link, conn)),
      message: (data) => mine(() => this.message(link, channel, data)),
    });
    return channel;
  }

  // The answerer's side: only the two channels it expects, once each.
  private incomingChannel(link: Link, conn: MeshConnection, channel: MeshChannel): void {
    const slot = link.offerer ? null : channel.label === INPUTS_LABEL ? 'inputs' : channel.label === CONTROL_LABEL ? 'control' : null;
    if (!slot || link[slot]) {
      channel.close();
      return;
    }
    link[slot] = channel;
    this.listened(link, conn, channel);
    if (channel.isOpen) this.channelOpened(link);
  }

  private channelOpened(link: Link): void {
    if (link.state === 'open' || !link.inputs?.isOpen || !link.control?.isOpen) return;
    this.setState(link, 'open');
    link.heard = this.deps.now();
    for (const name of ['attempt', 'wait', 'retry']) this.cancel(link, name);
    // Only a link that stays up starts afresh: one that opens and goes silent again keeps counting its tries.
    this.later(link, 'healthy', HEALTHY_MS, () => {
      link.tries = 0;
      link.rounds = 0;
    });
    this.ping(link);
  }

  private connectionState(link: Link, conn: MeshConnection, state: string): void {
    if (state === 'failed' || state === 'closed') return this.lost(link, conn);
    if (state === 'disconnected') {
      if (!link.timers.has('disconnected')) this.later(link, 'disconnected', DISCONNECT_GRACE_MS, () => this.lost(link, conn));
    } else this.cancel(link, 'disconnected');
  }

  private lost(link: Link, conn: MeshConnection): void {
    if (link.conn !== conn) return;
    this.failed(link, conn);
  }

  // An attempt failed or an open link was lost: the offerer tries again after a growing delay, the answerer waits.
  private failed(link: Link, conn: MeshConnection | null): void {
    if (conn !== null && link.conn !== conn) return;
    if (link.absent) return this.remove(link); // its member is gone from the lobby: nothing to repair
    const wasOpen = link.state === 'open';
    this.teardown(link);
    link.tries++;
    if (!link.offerer) {
      // Whatever offer comes next is taken, so one that was forged can't outrank the real offerer's.
      link.epoch = -1;
      link.attempt = 0;
    }
    if (link.tries >= MAX_TRIES) {
      this.setState(link, 'failed');
      for (const name of ['wait', 'retry']) this.cancel(link, name);
      if (link.offerer)
        this.later(link, 'retry', Math.min(MAX_FAILED_RETRY_MS, FAILED_RETRY_MS * 2 ** link.rounds++), () => {
          link.tries = 0;
          this.offer(link);
        });
      else this.heldOffer(link);
      return;
    }
    this.setState(link, 'connecting');
    if (!link.offerer) {
      if (wasOpen || !link.timers.has('wait')) this.waitForOffer(link);
      this.heldOffer(link);
      return;
    }
    const base = RETRY_DELAYS_MS[Math.min(link.tries - 1, RETRY_DELAYS_MS.length - 1)];
    const random = Math.min(1, Math.max(0, this.deps.random()));
    this.later(link, 'retry', Math.round(base * (1 + RETRY_JITTER * (random - 0.5))), () => this.offer(link));
  }

  private ping(link: Link): void {
    if (link.state !== 'open') return;
    const now = this.deps.now();
    if (now - link.heard > SILENT_MS) return this.failed(link, link.conn);
    const seq = (link.pingSeq = (link.pingSeq + 1) >>> 0);
    link.pings.set(seq, now);
    if (link.pings.size > MAX_PENDING_PINGS) link.pings.delete(link.pings.keys().next().value!);
    this.sendOn(link, link.control, pingFrame(PING_FRAME, seq), CONTROL_BUFFER_LIMIT);
    this.later(link, 'ping', PING_MS, () => this.ping(link));
  }

  private message(link: Link, channel: MeshChannel, data: unknown): void {
    if (!(data instanceof ArrayBuffer)) return;
    const now = this.deps.now();
    link.heard = now;
    if (channel === link.inputs) {
      if (data.byteLength === 0 || data.byteLength > MAX_INPUTS_BYTES) return;
      return this.tell(this.inputListeners, link.peer, new Uint8Array(data));
    }
    if (data.byteLength === 0 || data.byteLength > MAX_CONTROL_BYTES + 1) return;
    const bytes = new Uint8Array(data);
    if (bytes[0] === DATA_FRAME && bytes.length > 1) return this.tell(this.controlListeners, link.peer, bytes.subarray(1));
    if (bytes.length !== PING_LENGTH) return;
    const seq = new DataView(data).getUint32(1);
    if (bytes[0] === PING_FRAME) this.sendOn(link, link.control, pingFrame(PONG_FRAME, seq), CONTROL_BUFFER_LIMIT);
    else if (bytes[0] === PONG_FRAME) {
      const sent = link.pings.get(seq);
      if (sent === undefined) return;
      for (const key of [...link.pings.keys()]) {
        link.pings.delete(key);
        if (key === seq) break;
      }
      const sample = Math.max(0, now - sent);
      if (link.rtt === null || link.jitter === null) {
        link.rtt = sample;
        link.jitter = sample / 2;
      } else {
        link.jitter += (Math.abs(sample - link.rtt) - link.jitter) * JITTER_GAIN;
        link.rtt += (sample - link.rtt) * RTT_GAIN;
      }
    }
  }

  private tell(listeners: Set<Listener>, peer: string, bytes: Uint8Array): void {
    for (const listener of listeners) {
      try {
        listener(peer, bytes);
      } catch {
        // a listener's throw stays with it
      }
    }
  }
}

function pingFrame(type: number, seq: number): Uint8Array {
  const frame = new Uint8Array(PING_LENGTH);
  frame[0] = type;
  new DataView(frame.buffer).setUint32(1, seq);
  return frame;
}
