import { describe, expect, it } from 'vitest';
import { createRandom } from '../math/random.ts';
import { MAX_CONTROL_BYTES, MAX_INPUTS_BYTES } from '../app/peerMesh.ts';
import { NO_INPUT } from './carInput.ts';
import { inputCode, isInputCode } from './inputLog.ts';
import {
  decodeFramesPacket,
  decodeHello,
  decodeInputPacket,
  decodeResyncRequest,
  decodeSnapshot,
  encodeFrame,
  encodeFramesPacket,
  encodeHello,
  encodeInputPacket,
  encodeResyncRequest,
  encodeSnapshot,
  FRAME_REDUNDANCY,
  frameBytes,
  frameFits,
  HASH_EVERY,
  LINK_GRACE_TICKS,
  LOBBY_NET_VERSION,
  LobbyGuest,
  LobbyHost,
  MAX_CONTROL_MESSAGE_BYTES,
  MAX_PACKET_BYTES,
  MAX_SNAPSHOT_BYTES,
  RESYNC_LIMIT,
  settingsDigest,
  TICK_MS,
  type Frame,
  type NetMember,
} from './lobbyNet.ts';
import { defaultLobbySettings, MAX_PLAYERS, type LobbySettings } from './lobbySettings.ts';
import { addCar, createLobbyWorld, emptyLobbyState, hashLobbyState, lobbyInputs, type LobbyWorld } from './lobbyWorld.ts';
import type { CityData } from './world.ts';

const NO_INPUT_CODE = inputCode(NO_INPUT);
const SETTINGS = defaultLobbySettings(1);
const cities = new Map<string, CityData>();
function lobbyWorld(settings: LobbySettings = SETTINGS): LobbyWorld {
  const key = JSON.stringify(settings);
  let city = cities.get(key);
  if (!city) cities.set(key, (city = createLobbyWorld(settings, false).city));
  return createLobbyWorld(settings, false, city);
}
const peer = (i: number) => (0xa0 + i).toString(16).padStart(16, '0');
const VALID_CODES = Array.from({ length: 32 }, (_, code) => code).filter(isInputCode);

// A simulated network: one queue of timed events in true milliseconds, links with delay, jitter, loss, reordering and
// duplication per direction, machines whose clocks run at their own rate, frame loops with jitter and stalls.
export interface LinkConfig {
  delay: number; // ms one way
  jitter: number; // ms, uniform 0 to this on top
  loss: number; // share of inputs packets lost; control messages are retransmitted after RTO_MS instead
  reorder: number; // share of inputs packets held up to REORDER_MS more
  duplicate: number; // share of inputs packets delivered twice
}
const PERFECT: LinkConfig = { delay: 0, jitter: 0, loss: 0, reorder: 0, duplicate: 0 };
const RTO_MS = 200;
const HIDDEN_TIMER_MS = 1000;
const REORDER_MS = 40;

interface Event {
  at: number;
  seq: number;
  run: () => void;
}

class Queue {
  private heap: Event[] = [];
  push(event: Event) {
    const heap = this.heap;
    heap.push(event);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (before(heap[parent]!, heap[i]!)) break;
      [heap[parent], heap[i]] = [heap[i]!, heap[parent]!];
      i = parent;
    }
  }
  peek(): Event | undefined {
    return this.heap[0];
  }
  pop(): Event {
    const heap = this.heap;
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        const right = left + 1;
        let smallest = i;
        if (left < heap.length && before(heap[left]!, heap[smallest]!)) smallest = left;
        if (right < heap.length && before(heap[right]!, heap[smallest]!)) smallest = right;
        if (smallest === i) break;
        [heap[smallest], heap[i]] = [heap[i]!, heap[smallest]!];
        i = smallest;
      }
    }
    return top;
  }
}
const before = (a: Event, b: Event) => a.at < b.at || (a.at === b.at && a.seq < b.seq);

interface Client {
  peer: string;
  net: LobbyHost | LobbyGuest;
  world: LobbyWorld;
  rate: number;
  offset: number;
  frameMs: number;
  frameJitter: number;
  stalledUntil: number;
  hidden: boolean; // no frame loop; its timer once every hiddenMs, as in a hidden tab
  hiddenMs: number;
  alive: boolean;
  member: boolean; // in the lobby's member list (the host's view)
  hashes: Map<number, number>;
  last: number;
  resyncs: number; // snapshots applied after the first
  errors: string[];
  linkedAt: number | null; // true ms its link to the host opened
  carAt: number | null; // true ms it first had its car
  code: number;
  nextChange: number;
  random: () => number;
}

class Sim {
  time = 0;
  private seq = 0;
  private queue = new Queue();
  readonly random: () => number;
  readonly clients = new Map<string, Client>();
  readonly links = new Map<string, { config: LinkConfig; up: boolean; lastControl: number }>();
  readonly traffic = { frames: { packets: 0, bytes: 0, largest: 0 }, inputs: { packets: 0, bytes: 0, largest: 0 }, control: { packets: 0, bytes: 0, largest: 0 } };
  host!: Client;
  inputChange = { min: 100, max: 1000 }; // ms a random key combination is held

  constructor(seed: number) {
    this.random = createRandom(seed);
  }

  at(time: number, run: () => void) {
    this.queue.push({ at: Math.max(time, this.time), seq: this.seq++, run });
  }

  runUntil(until: number) {
    while (this.queue.peek() && this.queue.peek()!.at <= until) {
      const event = this.queue.pop();
      this.time = event.at;
      event.run();
    }
    this.time = until;
  }

  run(ms: number) {
    this.runUntil(this.time + ms);
  }

  private client(index: number, rate: number): Client {
    const random = createRandom(1000 + index * 7919);
    return {
      peer: peer(index),
      net: null as unknown as LobbyHost,
      world: lobbyWorld(),
      rate,
      offset: 1_000_000 * random(),
      frameMs: TICK_MS * (0.98 + 0.04 * random()),
      frameJitter: 2,
      stalledUntil: 0,
      hidden: false,
      hiddenMs: HIDDEN_TIMER_MS,
      alive: true,
      member: true,
      hashes: new Map(),
      last: -1,
      resyncs: 0,
      errors: [],
      linkedAt: null,
      carAt: null,
      code: NO_INPUT_CODE,
      nextChange: 0,
      random,
    };
  }

  now(client: Client) {
    return client.offset + this.time * client.rate;
  }

  private input(client: Client) {
    if (this.time >= client.nextChange) {
      client.code = VALID_CODES[Math.floor(client.random() * VALID_CODES.length)]!;
      client.nextChange = this.time + this.inputChange.min + client.random() * (this.inputChange.max - this.inputChange.min);
    }
    return client.code;
  }

  private record(client: Client, restored: boolean) {
    const { tick } = client.world.state;
    if (restored) {
      if (client.last >= 0 && tick < client.last) client.errors.push(`restored back to ${tick} from ${client.last}`);
      if (client.last >= 0) client.resyncs++;
    } else if (client.last >= 0 && tick !== client.last + 1) client.errors.push(`stepped to ${tick} after ${client.last}`);
    else if (client.last < 0 && client !== this.host) client.errors.push(`stepped before a snapshot`);
    client.last = tick;
    client.hashes.set(tick, hashLobbyState(client.world.state));
  }

  addHost(rate = 1) {
    const client = this.client(0, rate);
    this.host = client;
    this.clients.set(client.peer, client);
    client.net = new LobbyHost({
      world: client.world,
      self: client.peer,
      transport: this.transport(client),
      now: () => this.now(client),
      input: () => this.input(client),
      stepped: () => this.record(client, false),
      members: () => this.members(),
    });
    client.last = client.world.state.tick;
    client.hashes.set(client.last, hashLobbyState(client.world.state));
    this.loop(client);
    return client;
  }

  addGuest(index: number, link: LinkConfig = PERFECT, rate = 1, back: LinkConfig = link) {
    const client = this.client(index, rate);
    this.clients.set(client.peer, client);
    this.links.set(`${this.host.peer}>${client.peer}`, { config: link, up: true, lastControl: 0 });
    this.links.set(`${client.peer}>${this.host.peer}`, { config: back, up: true, lastControl: 0 });
    client.linkedAt = this.time;
    client.net = new LobbyGuest({
      world: client.world,
      self: client.peer,
      host: this.host.peer,
      transport: this.transport(client),
      now: () => this.now(client),
      input: () => this.input(client),
      stepped: () => this.record(client, false),
      restored: () => this.record(client, true),
    });
    this.loop(client);
    return client;
  }

  leave(client: Client) {
    client.alive = false;
    client.member = false;
    client.net.close();
  }

  linkDown(client: Client, ms: number) {
    for (const key of [`${this.host.peer}>${client.peer}`, `${client.peer}>${this.host.peer}`]) this.links.get(key)!.up = false;
    this.at(this.time + ms, () => {
      for (const key of [`${this.host.peer}>${client.peer}`, `${client.peer}>${this.host.peer}`]) this.links.get(key)!.up = true;
    });
  }

  stall(client: Client, ms: number) {
    client.stalledUntil = Math.max(client.stalledUntil, this.time + ms);
  }

  members(): NetMember[] {
    const list: NetMember[] = [];
    for (const client of this.clients.values()) {
      if (client === this.host || !client.member) continue;
      const up = this.links.get(`${this.host.peer}>${client.peer}`)!.up && this.links.get(`${client.peer}>${this.host.peer}`)!.up;
      list.push({ peer: client.peer, open: up });
    }
    return list;
  }

  private transport(from: Client) {
    return {
      sendInputs: (to: string, bytes: Uint8Array) => this.send(from, to, 'inputs', bytes),
      sendControl: (to: string, bytes: Uint8Array) => {
        if (bytes.length > MAX_CONTROL_BYTES) throw new Error('control message too big');
        return this.send(from, to, 'control', bytes);
      },
    };
  }

  private send(from: Client, to: string, channel: 'inputs' | 'control', bytes: Uint8Array): boolean {
    const link = this.links.get(`${from.peer}>${to}`);
    if (!link || !link.up || !from.alive) return false;
    if (channel === 'inputs' && bytes.length > MAX_INPUTS_BYTES) throw new Error(`inputs packet of ${bytes.length} bytes`);
    const traffic = channel === 'control' ? this.traffic.control : from === this.host ? this.traffic.frames : this.traffic.inputs;
    traffic.packets++;
    traffic.bytes += bytes.length;
    traffic.largest = Math.max(traffic.largest, bytes.length);
    const copy = bytes.slice();
    const { config } = link;
    if (channel === 'control') {
      let delay = config.delay + this.random() * config.jitter;
      while (this.random() < config.loss) delay += RTO_MS;
      const at = Math.max(this.time + delay, link.lastControl);
      link.lastControl = at;
      this.at(at, () => this.deliver(from.peer, to, channel, copy));
      return true;
    }
    if (this.random() < config.loss) return true;
    const copies = this.random() < config.duplicate ? 2 : 1;
    for (let i = 0; i < copies; i++) {
      const delay = config.delay + this.random() * config.jitter + (this.random() < config.reorder ? this.random() * REORDER_MS : 0);
      this.at(this.time + delay, () => this.deliver(from.peer, to, channel, copy));
    }
    return true;
  }

  private deliver(from: string, to: string, channel: 'inputs' | 'control', bytes: Uint8Array) {
    const client = this.clients.get(to);
    const link = this.links.get(`${from}>${to}`);
    if (!client || !client.alive || !link?.up) return;
    if (this.time < client.stalledUntil) return this.at(client.stalledUntil, () => this.deliver(from, to, channel, bytes));
    client.net.receive(from, channel, bytes);
    this.pump(client);
  }

  private pump(client: Client) {
    client.net.advance();
    if (client.carAt === null && client.net instanceof LobbyGuest && client.net.ownSlot() >= 0) client.carAt = this.time;
  }

  private loop(client: Client) {
    const next = () => {
      if (!client.alive) return;
      if (this.time < client.stalledUntil) return this.at(client.stalledUntil, next);
      this.pump(client);
      const period = client.hidden ? client.hiddenMs : client.frameMs + (this.random() - 0.5) * client.frameJitter;
      this.at(this.time + period / client.rate, next);
    };
    this.at(this.time, next);
  }

  guests(): Client[] {
    return [...this.clients.values()].filter((client) => client !== this.host);
  }

  // Every state a guest reached is the host's at that tick, bit for bit.
  mismatches(): string[] {
    const out: string[] = [];
    for (const guest of this.guests()) {
      out.push(...guest.errors.map((error) => `${guest.peer}: ${error}`));
      for (const [tick, hash] of guest.hashes) {
        const host = this.host.hashes.get(tick);
        if (host !== hash) out.push(`${guest.peer} at ${tick}: ${hash} vs ${host}`);
        if (out.length > 10) return out;
      }
    }
    return out;
  }
}

const hostStats = (sim: Sim) => (sim.host.net as LobbyHost).stats;
const guestNet = (client: Client) => client.net as LobbyGuest;

describe('lobby net: messages', () => {
  const frame = (tick: number, events: Frame['events'] = [], hash: number | null = null): Frame => {
    const codes = lobbyInputs();
    let mask = 0;
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      mask |= 1 << slot;
      codes[slot] = VALID_CODES[(slot * 5 + tick) % VALID_CODES.length]!;
    }
    return { tick, events, mask, codes, hash };
  };

  it('stay inside the mesh limits', () => {
    expect(MAX_PACKET_BYTES).toBe(MAX_INPUTS_BYTES);
    expect(MAX_CONTROL_MESSAGE_BYTES).toBe(MAX_CONTROL_BYTES);
    expect(MAX_SNAPSHOT_BYTES).toBeLessThan(MAX_CONTROL_BYTES);
  });

  it('round-trip: frames, inputs, resync requests and snapshots', () => {
    const frames = [frame(100), frame(101, [{ slot: 3, peer: null }, { slot: 3, peer: peer(9) }]), frame(102, [], 0xdeadbeef)];
    const bytes = encodeFramesPacket(100, frames.map(encodeFrame), -3);
    const decoded = decodeFramesPacket(bytes);
    expect(decoded.ok && decoded.value).toEqual({ margin: -3, frames });
    const none = decodeFramesPacket(encodeFramesPacket(100, frames.map(encodeFrame), null));
    expect(none.ok && none.value.margin).toBe(null);
    const inputs = decodeInputPacket(encodeInputPacket(500, Uint8Array.of(1, 2, 4, 5)));
    expect(inputs.ok && { first: inputs.value.first, codes: [...inputs.value.codes] }).toEqual({ first: 497, codes: [1, 2, 4, 5] });
    const resync = decodeResyncRequest(encodeResyncRequest('hash'));
    expect(resync.ok && resync.value).toBe('hash');
    expect(encodeHello().length).toBe(2);
    expect(decodeHello(encodeHello()).ok).toBe(true);
    const world = lobbyWorld();
    addCar(world, 0);
    addCar(world, 5);
    world.state.tick = 777;
    const slots = [peer(0), null, null, null, null, peer(5), null, null];
    const snapshot = decodeSnapshot(encodeSnapshot({ digest: 42, slots, state: world.state }));
    expect(snapshot.ok && snapshot.value).toEqual({ digest: 42, slots, state: world.state });
  });

  it('report their sizes at eight players', () => {
    const steady = frame(30);
    const hashed = frame(30, [], 1);
    expect(frameBytes(steady)).toBe(10);
    expect(frameBytes(hashed)).toBe(14);
    const packet = encodeFramesPacket(23, Array.from({ length: FRAME_REDUNDANCY }, (_, i) => encodeFrame(i === 7 ? hashed : steady)), 2);
    expect(packet.length).toBe(8 + 8 * 10 + 4);
    expect(encodeInputPacket(10, new Uint8Array(8)).length).toBe(15);
    const full = lobbyWorld();
    for (let slot = 0; slot < MAX_PLAYERS; slot++) addCar(full, slot);
    expect(encodeSnapshot({ digest: 0, slots: Array.from({ length: MAX_PLAYERS }, (_, i) => peer(i)), state: full.state }).length).toBe(MAX_SNAPSHOT_BYTES);
    expect(MAX_SNAPSHOT_BYTES).toBe(470);
  });

  it('refuse another protocol version, by name', () => {
    const world = lobbyWorld();
    const messages = [
      [encodeFramesPacket(1, [encodeFrame(frame(1))], 0), decodeFramesPacket],
      [encodeInputPacket(5, Uint8Array.of(0)), decodeInputPacket],
      [encodeResyncRequest('gap'), decodeResyncRequest],
      [encodeSnapshot({ digest: 0, slots: Array.from({ length: MAX_PLAYERS }, () => null), state: world.state }), decodeSnapshot],
      [encodeHello(), decodeHello],
    ] as const;
    for (const [bytes, decode] of messages) {
      expect(decode(bytes).ok).toBe(true);
      bytes[1] = LOBBY_NET_VERSION + 1;
      expect(decode(bytes)).toEqual({ ok: false, fault: 'version' });
      for (const [, other] of messages) if (other !== decode) expect(other(bytes)).toEqual({ ok: false, fault: 'type' });
    }
  });

  it('never throw on any bytes, and refuse every malformed form', () => {
    const random = createRandom(77);
    const valid = [
      encodeFramesPacket(1000, [frame(1000), frame(1001, [{ slot: 2, peer: null }, { slot: 2, peer: peer(3) }], 99)].map(encodeFrame), 5),
      encodeInputPacket(70, Uint8Array.of(0, 1, 4, 5, 8, 9, 16, 17)),
      encodeResyncRequest('frame'),
      (() => {
        const world = lobbyWorld();
        addCar(world, 1);
        return encodeSnapshot({ digest: 7, slots: [null, peer(1), null, null, null, null, null, null], state: world.state });
      })(),
      encodeHello(),
    ];
    const decoders = [decodeFramesPacket, decodeInputPacket, decodeResyncRequest, decodeSnapshot, decodeHello];
    let accepted = 0;
    for (let i = 0; i < 40_000; i++) {
      let bytes: Uint8Array;
      if (i % 4 === 0) bytes = Uint8Array.from({ length: Math.floor(random() * 64) }, () => Math.floor(random() * 256));
      else {
        bytes = valid[i % valid.length]!.slice();
        if (i % 3 === 0) bytes = bytes.slice(0, Math.floor(random() * bytes.length));
        const flips = 1 + Math.floor(random() * 3);
        for (let f = 0; f < flips && bytes.length > 0; f++) bytes[Math.floor(random() * bytes.length)] = Math.floor(random() * 256);
      }
      for (const decode of decoders) {
        const decoded = decode(bytes);
        if (!decoded.ok) continue;
        accepted++;
        if (decode === decodeFramesPacket) {
          const packet = decodeFramesPacket(bytes);
          if (packet.ok) for (const f of packet.value.frames) for (const code of f.codes) expect(isInputCode(code)).toBe(true);
        }
      }
    }
    expect(accepted).toBeGreaterThan(0);
    // Truncations and trailing bytes of a valid message are refused.
    for (const bytes of valid) {
      const decode = decoders[bytes[0]! - 1]!;
      expect(decode(bytes).ok).toBe(true);
      for (let length = 0; length < bytes.length; length++) expect(decode(bytes.slice(0, length)).ok).toBe(false);
      expect(decode(Uint8Array.of(...bytes, 0)).ok).toBe(false);
    }
  });

  it('frameFits takes only roster changes that fit the state', () => {
    const world = lobbyWorld();
    addCar(world, 0);
    const slots: (string | null)[] = [peer(0), null, null, null, null, null, null, null];
    const at = (events: Frame['events'], mask: number): Frame => ({ tick: 0, events, mask, codes: lobbyInputs(), hash: null });
    expect(frameFits(world, slots, at([], 1))).toBe(true);
    expect(frameFits(world, slots, at([], 3))).toBe(false);
    expect(frameFits(world, slots, at([{ slot: 1, peer: peer(1) }], 3))).toBe(true);
    expect(frameFits(world, slots, at([{ slot: 1, peer: peer(0) }], 3))).toBe(false); // already in
    expect(frameFits(world, slots, at([{ slot: 0, peer: peer(1) }], 1))).toBe(false); // occupied
    expect(frameFits(world, slots, at([{ slot: 2, peer: null }], 1))).toBe(false); // empty
    expect(frameFits(world, slots, at([{ slot: 0, peer: null }, { slot: 0, peer: peer(1) }], 1))).toBe(true);
    expect(frameFits(world, slots, { ...at([], 1), tick: 1 })).toBe(false);
  });
});

function perfectLobby(guests: number, link: LinkConfig, seconds: number, seed = 1) {
  const sim = new Sim(seed);
  sim.addHost();
  const clients = Array.from({ length: guests }, (_, i) => sim.addGuest(i + 1, link, 1 + ((i % 3) - 1) * 0.001));
  sim.run(seconds * 1000);
  return { sim, clients };
}

describe('lobby net: a host and its guests', { timeout: 120_000 }, () => {
  it('on a clean network: every state equal, no resync, every input in its frame', () => {
    const sim = new Sim(1);
    sim.addHost();
    const clients = Array.from({ length: 7 }, (_, i) => sim.addGuest(i + 1, { ...PERFECT, delay: 20 }, 1 + ((i % 3) - 1) * 0.001));
    sim.run(2_000);
    const before = { substituted: hostStats(sim).substituted, own: clients.map((c) => guestNet(c).stats.ownSubstituted) };
    sim.run(28_000);
    expect(sim.mismatches()).toEqual([]);
    expect(hostStats(sim).resyncsServed).toBe(0);
    expect(hostStats(sim).substituted - before.substituted).toBe(0);
    for (const [i, client] of clients.entries()) {
      const net = guestNet(client);
      expect(net.stats.resyncRequests).toBe(0);
      expect(net.stats.snapshotsApplied).toBe(1);
      expect(net.stats.ownSubstituted - before.own[i]!).toBe(0);
      expect(net.ownSlot()).toBe(i + 1);
      expect(client.carAt! - client.linkedAt!).toBeLessThan(300);
      expect(net.stats.stalls).toBeLessThan(30);
      // Every guest reached within a few frames of the host.
      expect(sim.host.last - client.last).toBeLessThan(10);
      expect(net.slots).toEqual((sim.host.net as LobbyHost).slots);
    }
    expect(hostStats(sim).inputsUsed).toBeGreaterThan(7 * 27 * 60);
    // Seven joins in one frame at most.
    expect(sim.traffic.frames.largest).toBeLessThanOrEqual(8 + FRAME_REDUNDANCY * 14 + 7 * 9 + 1);
  });

  it('host alone runs the same path with no guests', () => {
    const sim = new Sim(2);
    sim.addHost();
    sim.run(5_000);
    expect(sim.host.world.state.tick).toBeGreaterThan(295);
    expect(sim.host.world.state.cars[0]).not.toBeNull();
    expect(hostStats(sim).packetsSent).toBe(0);
  });

  it('ticks at exactly 60 Hz by its own clock, and catches up a 300 ms stall at once', () => {
    const sim = new Sim(3);
    const host = sim.addHost(1.001);
    sim.addGuest(1, { ...PERFECT, delay: 30, jitter: 5 });
    sim.run(10_000);
    const expected = (time: number) => Math.floor((time * 1.001) / TICK_MS) + 1;
    expect(Math.abs(host.world.state.tick - expected(sim.time))).toBeLessThanOrEqual(1);
    sim.stall(host, 300);
    sim.run(320);
    expect(Math.abs(host.world.state.tick - expected(sim.time))).toBeLessThanOrEqual(1);
    sim.run(5_000);
    expect(sim.mismatches()).toEqual([]);
    expect(hostStats(sim).resyncsServed).toBe(0);
  });

  it('a hidden host (no frame loop, a timer once a second) keeps every frame on time through its guests\' packets', () => {
    const sim = new Sim(8);
    const host = sim.addHost();
    const guests = [1, 2, 3].map((i) => sim.addGuest(i, { delay: 20, jitter: 4, loss: 0.02, reorder: 0.01, duplicate: 0 }));
    sim.run(3_000);
    host.hidden = true;
    const stalls = guests.map((g) => guestNet(g).stats.stalls);
    const before = hostStats(sim).substituted;
    let late = 0;
    for (let i = 0; i < 100; i++) {
      sim.run(100);
      late = Math.max(late, Math.floor((sim.time * host.rate) / TICK_MS) + 1 - host.world.state.tick);
    }
    expect(late).toBeLessThanOrEqual(2);
    expect(hostStats(sim).substituted - before).toBe(0);
    for (const [i, g] of guests.entries()) expect(guestNet(g).stats.stalls - stalls[i]!).toBeLessThan(20);
    expect(sim.mismatches()).toEqual([]);
    // Alone, it catches up once a second.
    const alone = new Sim(9);
    const lone = alone.addHost();
    lone.hidden = true;
    alone.run(10_500);
    expect(lone.world.state.tick).toBeGreaterThanOrEqual(600);
  });

  it('a guest joining a hidden host that is alone (timers once a minute) says hello and has its car at once', () => {
    const sim = new Sim(10);
    const host = sim.addHost();
    host.hidden = true;
    host.hiddenMs = 60_000;
    sim.run(130_000);
    const guest = sim.addGuest(1, { ...PERFECT, delay: 30, jitter: 4 });
    sim.run(3_000);
    expect(guest.carAt! - guest.linkedAt!).toBeLessThan(1_500);
    // A link that opens later: the hello goes out as soon as it is open.
    const late = sim.addGuest(2, { ...PERFECT, delay: 30, jitter: 4 });
    sim.linkDown(late, 2_000);
    late.linkedAt = sim.time + 2_000;
    sim.run(5_000);
    expect(late.carAt! - late.linkedAt).toBeLessThan(1_500);
    for (const client of [guest, late]) {
      const net = guestNet(client);
      expect(net.status()).toBe('running');
      expect(net.stats.resyncRequests).toBe(0);
      expect(net.stats.hellosSent).toBeLessThanOrEqual(2);
      expect(sim.host.last - client.last).toBeLessThan(10);
    }
    expect(hostStats(sim).hellosServed).toBeGreaterThanOrEqual(1);
    expect(sim.mismatches()).toEqual([]);
  });

  it('after a blackout longer than the frames repeat, a guest is running again well before 2 s', () => {
    const sim = new Sim(11);
    sim.addHost();
    const guest = sim.addGuest(1, { ...PERFECT, delay: 20, jitter: 3 });
    sim.run(3_000);
    sim.linkDown(guest, 500); // 30 frames, far more than FRAME_REDUNDANCY
    sim.run(500);
    let back = -1;
    for (let ms = 0; ms < 3_000 && back < 0; ms += 10) {
      sim.run(10);
      if (sim.host.last - guest.last < 10) back = ms;
    }
    expect(back).toBeGreaterThanOrEqual(0);
    expect(back).toBeLessThan(800);
    expect(guestNet(guest).stats.resyncReasons.gap).toBe(1);
    sim.run(2_000);
    expect(sim.mismatches()).toEqual([]);
  });

  it('a delayed snapshot older than the state is ignored: the guest never goes backwards', () => {
    const { sim, clients } = perfectLobby(1, { ...PERFECT, delay: 50 }, 3);
    const client = clients[0]!;
    const guest = guestNet(client);
    const host = sim.host.net as LobbyHost;
    const old = encodeSnapshot({ digest: settingsDigest(host.world), slots: host.slots, state: host.world.state });
    const oldTick = host.world.state.tick;
    sim.run(1_000);
    expect(guest.tick()!).toBeGreaterThan(oldTick);
    // Running and not wanting one: ignored.
    guest.receive(sim.host.peer, 'control', old);
    expect(guest.stats.snapshotsApplied).toBe(1);
    // Waiting for one (its state lost to a hash that differs): still ignored.
    client.world.state.cars[0]!.x += 1e-9;
    for (let i = 0; i < 400 && guest.tick() !== null; i++) sim.run(5);
    expect(guest.tick()).toBe(null);
    guest.receive(sim.host.peer, 'control', old);
    expect(guest.tick()).toBe(null);
    expect(guest.stats.snapshotsApplied).toBe(1);
    sim.run(2_000);
    expect(guest.status()).toBe('running');
    expect(guest.stats.snapshotsApplied).toBe(2);
    expect(client.errors).toEqual([]);
    expect(sim.host.last - client.last).toBeLessThan(10);
  });

  it('keeps every state equal on a rough network, with joins, leaves, stalls and a link that drops', () => {
    const sim = new Sim(4);
    sim.addHost(0.999);
    const rough: LinkConfig = { delay: 40, jitter: 15, loss: 0.1, reorder: 0.05, duplicate: 0.02 };
    const guests: Client[] = [];
    for (let i = 1; i <= 5; i++) guests.push(sim.addGuest(i, { ...rough, delay: 10 + i * 15 }, 1 + ((i % 3) - 1) * 0.001));
    sim.run(5_000);
    sim.stall(sim.host, 300);
    sim.run(3_000);
    sim.stall(guests[1]!, 500);
    sim.run(2_000);
    const late = sim.addGuest(6, rough, 1.001);
    sim.run(1_000);
    sim.leave(guests[2]!);
    sim.run(2_000);
    sim.linkDown(guests[3]!, 2_000); // shorter than the grace: keeps its car, resyncs
    sim.run(6_000);
    sim.linkDown(guests[4]!, (LINK_GRACE_TICKS / 60) * 1000 + 3_000); // longer: loses its car, joins again
    sim.run(6_000);
    const removed = (sim.host.net as LobbyHost).slotOf(guests[4]!.peer);
    sim.run(9_000);
    expect(removed).toBe(-1);
    const host = sim.host.net as LobbyHost;
    expect(sim.mismatches()).toEqual([]);
    expect(host.slotOf(guests[2]!.peer)).toBe(-1);
    expect(host.slotOf(late.peer)).toBe(6); // the lowest free slot when it joined
    expect(host.slotOf(guests[4]!.peer)).toBe(3); // joined again into the slot the leaver freed
    for (const guest of [guests[0]!, guests[1]!, guests[3]!, guests[4]!, late]) {
      const net = guestNet(guest);
      expect(net.status()).toBe('running');
      expect(net.ownSlot()).toBeGreaterThan(0);
      expect(sim.host.last - guest.last).toBeLessThan(30);
      expect(net.slots).toEqual(host.slots);
    }
    expect(late.carAt! - late.linkedAt!).toBeLessThan(1_000);
    // The link that dropped had to resync; the stalled guest caught up without one.
    expect(guestNet(guests[3]!).stats.snapshotsApplied).toBeGreaterThanOrEqual(2);
    expect(guestNet(guests[1]!).stats.snapshotsApplied).toBe(1);
    const resyncs = sim.guests().reduce((sum, guest) => sum + guestNet(guest).stats.resyncRequests, 0);
    expect(resyncs).toBeLessThanOrEqual(8);
  });

  it('catches a desync by the hash and recovers from a snapshot', () => {
    const { sim, clients } = perfectLobby(2, { ...PERFECT, delay: 25, jitter: 3 }, 3);
    const car = clients[0]!.world.state.cars[0]!;
    car.x += 1e-9;
    sim.run(HASH_EVERY * TICK_MS * 2 + 500);
    const net = guestNet(clients[0]!);
    expect(net.stats.resyncReasons.hash).toBe(1);
    expect(net.stats.snapshotsApplied).toBe(2);
    expect(net.status()).toBe('running');
    // Only the corrupted ticks differ: after the snapshot every state is the host's again.
    const host = sim.host.hashes;
    const after = [...clients[0]!.hashes].filter(([tick]) => tick > clients[0]!.last - 60);
    expect(after.every(([tick, hash]) => host.get(tick) === hash)).toBe(true);
    expect(guestNet(clients[1]!).stats.resyncRequests).toBe(0);
  });

  it('a guest on another city refuses the snapshot instead of desyncing', () => {
    const sim = new Sim(6);
    sim.addHost();
    const guest = sim.addGuest(1, { ...PERFECT, delay: 10 });
    // Its world was built from other settings.
    const other = lobbyWorld({ ...SETTINGS, seed: 2 });
    sim.clients.delete(guest.peer);
    sim.leave(guest);
    const wrong = { ...guest, world: other, alive: true, member: true };
    sim.clients.set(wrong.peer, wrong);
    wrong.net = new LobbyGuest({ world: other, self: wrong.peer, host: sim.host.peer, transport: { sendInputs: () => {}, sendControl: () => true }, now: () => sim.now(wrong), input: () => 0 });
    sim.run(2_000);
    expect(guestNet(wrong).status()).toBe('otherCity');
    expect(guestNet(wrong).stats.framesApplied).toBe(0);
  });

  it('a guest that keeps asking gets at most RESYNC_LIMIT snapshots a minute', () => {
    const { sim, clients } = perfectLobby(1, PERFECT, 1);
    const host = sim.host.net as LobbyHost;
    for (let i = 0; i < 400; i++) {
      host.receive(clients[0]!.peer, 'control', encodeResyncRequest('gap'));
      sim.run(20);
    }
    expect(host.stats.resyncsServed).toBeLessThanOrEqual(RESYNC_LIMIT);
    expect(host.stats.resyncsRefused).toBeGreaterThan(380);
  });
});

describe('lobby net: untrusted input', { timeout: 60_000 }, () => {
  it("a guest's packets only set its own slot, never past ticks or far ahead, and garbage costs nothing", () => {
    const { sim, clients } = perfectLobby(2, PERFECT, 2);
    const host = sim.host.net as LobbyHost;
    const [a, b] = clients as [Client, Client];
    const tick = host.world.state.tick;
    const random = createRandom(5);
    for (let i = 0; i < 5_000; i++) {
      const length = Math.floor(random() * 80);
      host.receive(a.peer, i % 2 ? 'inputs' : 'control', Uint8Array.from({ length }, () => Math.floor(random() * 256)));
    }
    // A forged peer can't send at all; frames from a guest are refused.
    host.receive(peer(42), 'inputs', encodeInputPacket(tick + 3, Uint8Array.of(1, 1, 1)));
    host.receive(a.peer, 'inputs', encodeFramesPacket(tick, [encodeFrame({ tick, events: [], mask: 1, codes: lobbyInputs(), hash: null })], 0));
    host.receive(a.peer, 'inputs', encodeInputPacket(tick + 100_000, Uint8Array.of(1)));
    expect(host.world.state.tick).toBe(tick);
    sim.run(5_000);
    expect(sim.mismatches()).toEqual([]);
    expect(guestNet(b).status()).toBe('running');
    expect(host.stats.badPackets).toBeGreaterThan(4_000);
  });

  it('a guest survives a hostile host: garbage, frames that do not fit, huge ticks, other versions', () => {
    const { sim, clients } = perfectLobby(1, PERFECT, 2);
    const guest = guestNet(clients[0]!);
    const hostPeer = sim.host.peer;
    const random = createRandom(9);
    for (let i = 0; i < 5_000; i++) {
      const length = Math.floor(random() * 120);
      guest.receive(hostPeer, i % 2 ? 'inputs' : 'control', Uint8Array.from({ length }, () => Math.floor(random() * 256)));
    }
    const next = guest.tick()!;
    // A frame that removes an empty slot, at the very next tick.
    guest.receive(hostPeer, 'inputs', encodeFramesPacket(next, [encodeFrame({ tick: next, events: [{ slot: 6, peer: null }], mask: 0, codes: lobbyInputs(), hash: null })], 0));
    guest.receive(hostPeer, 'inputs', encodeFramesPacket(0x7ffffff0, [encodeFrame({ tick: 0, events: [], mask: 3, codes: lobbyInputs(), hash: null })], 0));
    const started = performance.now();
    sim.run(3_000);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(guest.stats.badPackets).toBeGreaterThan(4_000);
    expect(guest.stats.resyncRequests).toBeGreaterThan(0);
    expect(sim.mismatches()).toEqual([]);
    expect(guest.status()).toBe('running');
    const bad = encodeInputPacket(1, Uint8Array.of(0));
    bad[0] = 1;
    bad[1] = LOBBY_NET_VERSION + 1;
    guest.receive(hostPeer, 'inputs', bad);
    expect(guest.status()).toBe('versionMismatch');
  });

  it('a well-formed frame from the host that does not fit the state is never stepped: the guest resyncs', () => {
    const forged: { name: string; frame: (tick: number, slots: readonly (string | null)[]) => Frame }[] = [
      // Codes for three slots where two are occupied.
      { name: 'mask', frame: (tick) => ({ tick, events: [], mask: 0b111, codes: lobbyInputs(), hash: null }) },
      // A join into the guest's own, occupied slot.
      { name: 'occupied', frame: (tick) => ({ tick, events: [{ slot: 1, peer: peer(9) }], mask: 0b11, codes: lobbyInputs(), hash: null }) },
      // A removal of an empty slot.
      { name: 'empty', frame: (tick) => ({ tick, events: [{ slot: 5, peer: null }], mask: 0b11, codes: lobbyInputs(), hash: null }) },
    ];
    for (const { name, frame } of forged) {
      const { sim, clients } = perfectLobby(1, { ...PERFECT, delay: 30 }, 3);
      const client = clients[0]!;
      const guest = guestNet(client);
      expect(guest.slots.filter((slot) => slot !== null).length, name).toBe(2);
      // The first tick it has no frame for yet, so the host's real one comes after and is a duplicate.
      const tick = guest.tick()! + guest.buffered();
      guest.receive(sim.host.peer, 'inputs', encodeFramesPacket(tick, [encodeFrame(frame(tick, guest.slots))], 0));
      for (let i = 0; i < 100 && guest.tick() !== null; i++) sim.run(5);
      expect(guest.tick(), name).toBe(null);
      expect(client.last, name).toBe(tick);
      expect(guest.stats.resyncReasons.frame, name).toBe(1);
      sim.run(2_000);
      expect(guest.status(), name).toBe('running');
      expect(guest.stats.snapshotsApplied, name).toBe(2);
      expect(sim.mismatches(), name).toEqual([]);
    }
  });

  it('a hello flood from a member or a stranger costs bounded work and changes nothing', () => {
    const sim = new Sim(12);
    sim.addHost();
    const guests = Array.from({ length: MAX_PLAYERS }, (_, i) => sim.addGuest(i + 1, { ...PERFECT, delay: 10 }));
    sim.run(2_000);
    const host = sim.host.net as LobbyHost;
    const full = guests[MAX_PLAYERS - 1]!; // a member with no slot left
    expect(host.slotOf(full.peer)).toBe(-1);
    let polls = 0;
    const members = sim.members.bind(sim);
    sim.members = () => {
      polls++;
      return members();
    };
    const before = { ...host.stats };
    const slots = [...host.slots];
    const tick = host.world.state.tick;
    const flood = 10_000;
    for (const from of [peer(42), guests[0]!.peer, full.peer]) for (let i = 0; i < flood; i++) host.receive(from, 'control', encodeHello());
    expect(host.stats.hellosServed - before.hellosServed).toBeLessThanOrEqual(1);
    expect(host.stats.hellosRefused - before.hellosRefused).toBeGreaterThanOrEqual(3 * flood - 1);
    // The members are read once per stranger's hello, never for one already in, and once more by the one poll the
    // member with no slot gets.
    expect(polls).toBeLessThanOrEqual(flood + 2);
    expect(host.world.state.tick - tick).toBeLessThanOrEqual(1);
    expect(host.slots).toEqual(slots);
    expect(host.stats.snapshotsSent).toBe(before.snapshotsSent);
    sim.run(3_000);
    expect(host.slots).toEqual(slots);
    expect(sim.mismatches()).toEqual([]);
    for (const guest of guests.slice(0, -1)) expect(guestNet(guest).stats.resyncRequests).toBe(0);
  });

  it('a snapshot of a state that could never be is refused', () => {
    const world = lobbyWorld();
    addCar(world, 0);
    world.state.cars[0]!.velocityX = 1e6;
    const bytes = encodeSnapshot({ digest: 1, slots: [peer(0), null, null, null, null, null, null, null], state: world.state });
    expect(decodeSnapshot(bytes).ok).toBe(false);
    const empty = emptyLobbyState();
    const mismatched = encodeSnapshot({ digest: 1, slots: [peer(0), null, null, null, null, null, null, null], state: empty });
    expect(decodeSnapshot(mismatched).ok).toBe(false);
  });
});

// Over the simulated links: how much a guest's own input waits for the round trip and the playout buffer, how
// often the host fills in a missing input, how often anyone resyncs.
describe('lobby net: measured', { timeout: 300_000 }, () => {
  it('delay × loss with 3 guests, jitter a tenth of the delay plus 2 ms', () => {
    const rows: string[] = ['one-way ms | loss | substituted | own input latency ticks (mean, max) | lead | stalls/s | resyncs | frames B/s per guest | inputs B/s per guest'];
    for (const delay of [0, 20, 80, 150]) {
      for (const loss of [0, 0.02, 0.1]) {
        const sim = new Sim(delay * 7 + Math.round(loss * 100));
        sim.addHost();
        const link: LinkConfig = { delay, jitter: delay / 10 + 2, loss, reorder: loss / 2, duplicate: 0 };
        const guests = [1, 2, 3].map((i) => sim.addGuest(i, link, 1 + (i - 2) * 0.001));
        const seconds = 20;
        sim.run(3_000);
        const host = hostStats(sim);
        const start = { used: host.inputsUsed, substituted: host.substituted, frames: sim.traffic.frames.bytes, inputs: sim.traffic.inputs.bytes };
        const own = guests.map((g) => ({ ...guestNet(g).stats }));
        sim.run(seconds * 1000);
        expect(sim.mismatches()).toEqual([]);
        const used = host.inputsUsed - start.used;
        const substituted = host.substituted - start.substituted;
        let latency = 0;
        let count = 0;
        let max = 0;
        let stalls = 0;
        let resyncs = 0;
        for (const [i, g] of guests.entries()) {
          const stats = guestNet(g).stats;
          latency += stats.latencySum - own[i]!.latencySum;
          count += stats.ownInputs - own[i]!.ownInputs;
          max = Math.max(max, stats.latencyMax);
          stalls += stats.stalls - own[i]!.stalls;
          resyncs += stats.resyncRequests;
        }
        const leads = guests.map((g) => guestNet(g).stats.lead).join('/');
        rows.push(
          [
            delay,
            `${loss * 100}%`,
            `${((100 * substituted) / (used + substituted)).toFixed(2)}%`,
            `${(latency / count).toFixed(1)}, ${max}`,
            leads,
            (stalls / guests.length / seconds).toFixed(2),
            resyncs,
            Math.round((sim.traffic.frames.bytes - start.frames) / guests.length / seconds),
            Math.round((sim.traffic.inputs.bytes - start.inputs) / guests.length / seconds),
          ].join(' | '),
        );
        console.log(rows[rows.length - 1]);
        if (loss === 0) expect(substituted / (used + substituted)).toBeLessThan(0.002);
        if (loss <= 0.02) expect(resyncs).toBe(0);
        expect(resyncs).toBeLessThanOrEqual(1);
      }
    }
    console.log(rows.join('\n'));
  });

  it('eight players: packet sizes and rates', () => {
    const { sim, clients } = perfectLobby(7, { ...PERFECT, delay: 20, jitter: 4 }, 12);
    expect(sim.mismatches()).toEqual([]);
    const { frames, inputs } = sim.traffic;
    const seconds = 12;
    console.log(
      `8 players: frames ${frames.packets / 7 / seconds} packets/s per guest, mean ${(frames.bytes / frames.packets).toFixed(1)} B, largest ${frames.largest} B; ` +
        `inputs ${(inputs.packets / 7 / seconds).toFixed(1)} packets/s per guest, mean ${(inputs.bytes / inputs.packets).toFixed(1)} B; host sends ${Math.round(frames.bytes / seconds)} B/s`,
    );
    expect(frames.largest).toBeLessThan(200);
    expect(clients.length).toBe(7);
  });
});
