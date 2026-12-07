import { describe, expect, it } from 'vitest';
import { createRandom } from '../math/random.ts';
import { MAX_CONTROL_BYTES, MAX_INPUTS_BYTES } from '../app/peerMesh.ts';
import { NO_INPUT } from './carInput.ts';
import { createDriver, driverInput, type DriverState } from './driver.ts';
import { inputCode, isInputCode } from './inputLog.ts';
import {
  decodeFillRequest,
  decodeFramesPacket,
  decodeHello,
  decodeInputPacket,
  decodeResyncRequest,
  decodeSnapshot,
  encodeFillRequest,
  encodeFrame,
  encodeFramesPacket,
  encodeHello,
  encodeInputPacket,
  encodeResyncRequest,
  encodeSnapshot,
  FILL_BYTES_LIMIT,
  FILL_WINDOW,
  HELD_TICKS,
  FRAME_REDUNDANCY,
  FRAME_HISTORY,
  frameBytes,
  frameFits,
  HASH_EVERY,
  hasRaceEvents,
  LINK_GRACE_TICKS,
  LOBBY_NET_VERSION,
  LobbyGuest,
  LobbyHost,
  MAX_CONTROL_MESSAGE_BYTES,
  START_LEAD,
  MAX_LEAD,
  MIN_LEAD,
  MIN_RACE_START_GAP,
  RACE_LEAD,
  ROUTE_BURST,
  ROUTE_REFILL_MS,
  MAX_PREDICTED_STEPS_PER_PUMP,
  MAX_PREDICTION_TICKS,
  REPLAY_STEPS_PER_TICK,
  MAX_PACKET_BYTES,
  MAX_SNAPSHOT_BYTES,
  PLAYOUT_FRAMES,
  RESYNC_LIMIT,
  RESYNC_WINDOW,
  settingsDigest,
  TICK_MS,
  type Frame,
  type NetMember,
} from './lobbyNet.ts';
import { defaultLobbySettings, MAX_PLAYERS, type LobbySettings } from './lobbySettings.ts';
import type { LobbyRaceEvents } from './lobbyRace.ts';
import { addCar, createLobbyWorld, emptyLobbyState, hashLobbyState, lobbyInputs, startLobbyRace, type LobbyState, type LobbyWorld } from './lobbyWorld.ts';
import { LOBBY_RACE_GRACE, NO_TICK, racerTicks, type LobbyRace } from './lobbyRace.ts';
import { COUNTDOWN_TICKS, type RacePhase } from './race.ts';
import { TICKS_PER_SECOND } from './clock.ts';
import { LobbyLink, type LinkMesh } from '../app/lobbyLink.ts';
import type { CityData } from './world.ts';

const NO_INPUT_CODE = inputCode(NO_INPUT);
const FRAMES_HEADER_BYTES = 8;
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
const SLOW_FRAME_MS = 110; // a page drawing 9 frames a second (three pages under software WebGL in CI), 55 to 165 ms apart
const LANDING_WATCH_MS = 6_000;
// Ticks after a guest's car appears (or its resync's snapshot is taken) by which every input it gives lands: the
// join's own first frames and one round trip to learn the lead, more on a slow page.
const LANDS_WITHIN = { near: 12, far: 75, busy: 180 };
const MOST_SUBSTITUTED = { near: 6, far: 70, busy: 20, hitching: 30 }; // of them, over LANDING_WATCH_MS
const HITCH_MS = 70;
const HITCH_EVERY_MS = 500;
const SLOW_LATE_SHARE = 0.01; // of a slow guest's inputs substituted by the host once its lead has settled
const CI_FRAME_MS = 350; // 2.8 frames a second, as CI's pages drew (175 to 525 ms apart)
const CI_LATE_SHARE = 0.12;
const REORDER_MS = 40;
// A link down this long, under the grace, leaves a gap older than the host's frames: a snapshot, not a fill.
const PAST_HISTORY_MS = Math.ceil(((FRAME_HISTORY + 20) / TICKS_PER_SECOND) * 1000);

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
  busy: boolean; // a slow page: its main thread busy from one frame to the next, messages handled at the next frame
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
  held: number | null; // a code held instead of random keys
  script: ((ms: number) => number) | null; // the code by true ms
  watch: Watch | null; // what the guest showed, when watched
  link: LobbyLink | null; // a guest run through LobbyLink (addLinkedGuest)
  listeners: Record<'inputs' | 'control', ((peer: string, bytes: Uint8Array) => void)[]>;
  thrown: (Hit & { late: number })[]; // a linked guest's thrown impacts; `late`: its shown tick minus the impact's
  drive: { driver: DriverState; carry: number; race: number } | null; // the test driver races its car
  confirmedReports: Map<number, string>; // per confirmed step that reported on the race: the report
  steppedTicks: Set<number>; // confirmed steps
  shownReports: ShownReport[];
  raceConfirmed: { restored: boolean; tick: number; race: LobbyRace | null }[]; // a linked guest's raceConfirmed calls
  newSimulation: boolean; // its next snapshot is of a simulation the host started again: it may go back, once
}
interface ShownReport {
  tick: number; // of the shown step that reported it
  race: number; // the race's start tick
  kind: 'countdown' | 'gate' | 'finished';
  slot: number;
  value: number;
}
function describeReport(world: LobbyWorld): string | null {
  const { countdown, gates, finished, ended } = world.raceEvents;
  const parts: string[] = [];
  if (countdown !== null) parts.push(`countdown ${countdown}`);
  gates.forEach((gate, slot) => gate >= 0 && parts.push(`gate ${slot}:${gate}`));
  finished.forEach((ticks, slot) => ticks >= 0 && parts.push(`finished ${slot}:${ticks}`));
  if (ended) parts.push('ended');
  return parts.length > 0 ? `${world.state.race!.startTick}: ${parts.join(', ')}` : null;
}

// A guest's predicted states as shown at the end of each call, and the effects it made.
interface Shown {
  at: number;
  confirmed: number; // the confirmed state's tick
  shown: number;
  hash: number;
  own: number;
  shownMask: number;
  confirmedMask: number;
  given: Int16Array; // the player's code for each tick from confirmed to shown, -1 none
  sinceSnapshot: boolean; // no frame applied since the last snapshot
  replaying: boolean; // a restarted prediction not finished in the call: the old one still shown
  age: number; // ticks from the confirmed tick the shown prediction was started from to the confirmed tick now
}
interface Watch {
  shown: Shown[];
  lastFresh: number;
  twice: number; // a fresh tick at or before one already fresh
  steps: number; // the guest's predicted steps before the current call
  maxSteps: number;
  sinceSnapshot: boolean;
  corrections: number;
  rosterChanges: number;
  lastCall: { world: LobbyWorld; tick: number } | null; // of the last `shown` callback
  stalePose: number; // calls after which the last callback was not the shown state as it now is
}
interface Hit {
  slot: number;
  tick: number; // of the step that made it
  speed: number;
}
const occupancy = (world: LobbyWorld) => world.state.cars.reduce((mask, car, slot) => (car ? mask | (1 << slot) : mask), 0);

class Sim {
  time = 0;
  private seq = 0;
  private queue = new Queue();
  readonly random: () => number;
  readonly clients = new Map<string, Client>();
  // darkFrom to darkUntil: a dropout, every inputs packet on the way lost, control messages retransmitted after it.
  readonly links = new Map<string, { config: LinkConfig; up: boolean; lastControl: number; darkFrom: number; darkUntil: number }>();
  readonly traffic = { frames: { packets: 0, bytes: 0, largest: 0 }, inputs: { packets: 0, bytes: 0, largest: 0 }, control: { packets: 0, bytes: 0, largest: 0 }, hostControl: { packets: 0, bytes: 0, largest: 0 } };
  host!: Client;
  inputChange = { min: 100, max: 1000 }; // ms a random key combination is held
  readonly settings: LobbySettings;

  constructor(seed: number, settings: LobbySettings = SETTINGS) {
    this.random = createRandom(seed);
    this.settings = settings;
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
      world: lobbyWorld(this.settings),
      rate,
      offset: 1_000_000 * random(),
      frameMs: TICK_MS * (0.98 + 0.04 * random()),
      frameJitter: 2,
      stalledUntil: 0,
      hidden: false,
      hiddenMs: HIDDEN_TIMER_MS,
      busy: false,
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
      held: null,
      script: null,
      watch: null,
      link: null,
      listeners: { inputs: [], control: [] },
      thrown: [],
      drive: null,
      confirmedReports: new Map(),
      steppedTicks: new Set(),
      shownReports: [],
      raceConfirmed: [],
      newSimulation: false,
    };
  }

  now(client: Client) {
    return client.offset + this.time * client.rate;
  }

  private input(client: Client) {
    if (client.drive) return this.driven(client);
    if (client.script) return client.script(this.time);
    if (client.held !== null) return client.held;
    if (this.time >= client.nextChange) {
      client.code = VALID_CODES[Math.floor(client.random() * VALID_CODES.length)]!;
      client.nextChange = this.time + this.inputChange.min + client.random() * (this.inputChange.max - this.inputChange.min);
    }
    return client.code;
  }

  // The test driver on what the client shows: its own racer's keys, none outside a race.
  private driven(client: Client): number {
    const net = client.net;
    const world = net instanceof LobbyGuest ? net.shownWorld() : client.world;
    const slot = net instanceof LobbyGuest ? net.shownSlot() : net.slotOf(client.peer);
    const race = world.state.race;
    const racer = race?.racers[slot];
    const drive = client.drive!;
    if (!race || !racer || racer.left || race.phase === 'ended' || !world.route) return NO_INPUT_CODE;
    if (drive.race !== race.startTick) Object.assign(drive, { driver: createDriver(), carry: 0, race: race.startTick });
    const phase: RacePhase = race.phase === 'countdown' ? 'countdown' : racer.finishTick === NO_TICK ? 'running' : 'finished';
    const car = world.state.cars[slot]!;
    const input = driverInput({ car, race: { route: world.route, phase, startTick: race.startTick, nextGate: racer.nextGate, finishTick: racer.finishTick } }, drive.driver);
    drive.carry += input.steer;
    const steer = drive.carry >= 0.5 ? 1 : drive.carry <= -0.5 ? -1 : 0;
    drive.carry -= steer;
    return inputCode({ ...input, steer });
  }

  drive(client: Client) {
    client.drive = { driver: createDriver(), carry: 0, race: -1 };
  }

  private raceShown(client: Client, events: LobbyRaceEvents, world: LobbyWorld) {
    const race = world.state.race!.startTick;
    const tick = world.state.tick;
    if (events.ended) client.errors.push(`shown report with an end at ${tick}`);
    if (events.countdown !== null) client.shownReports.push({ tick, race, kind: 'countdown', slot: -1, value: events.countdown });
    events.gates.forEach((gate, slot) => gate >= 0 && client.shownReports.push({ tick, race, kind: 'gate', slot, value: gate }));
    events.finished.forEach((ticks, slot) => ticks >= 0 && client.shownReports.push({ tick, race, kind: 'finished', slot, value: ticks }));
  }

  private record(client: Client, restored: boolean) {
    const { tick } = client.world.state;
    if (restored && client.newSimulation) {
      client.newSimulation = false;
      this.forget(client);
    }
    if (!restored) {
      client.steppedTicks.add(tick - 1);
      const report = describeReport(client.world);
      if (report) client.confirmedReports.set(tick - 1, report);
    }
    if (restored) {
      if (client.last >= 0 && tick < client.last) client.errors.push(`restored back to ${tick} from ${client.last}`);
      if (client.last >= 0) client.resyncs++;
    } else if (client.last >= 0 && tick !== client.last + 1) client.errors.push(`stepped to ${tick} after ${client.last}`);
    else if (client.last < 0 && client !== this.host) client.errors.push(`stepped before a snapshot`);
    client.last = tick;
    client.hashes.set(tick, hashLobbyState(client.world.state));
    if (client === this.host && this.recordImpacts) client.world.impacts.forEach((hit, slot) => hit && this.hostImpacts.push({ slot, tick: tick - 1, speed: hit.speed }));
    const watch = client.watch;
    if (!watch) return;
    watch.sinceSnapshot = restored;
  }

  private shown(client: Client, world: LobbyWorld, fresh: boolean) {
    const watch = client.watch;
    if (!watch) return;
    watch.lastCall = { world, tick: world.state.tick };
    const tick = world.state.tick - 1;
    if (!fresh) return;
    if (tick <= watch.lastFresh) watch.twice++;
    watch.lastFresh = Math.max(watch.lastFresh, tick);
  }

  watch(client: Client) {
    client.watch = {
      shown: [],
      lastFresh: -1,
      twice: 0,
      steps: 0,
      maxSteps: 0,
      sinceSnapshot: true,
      corrections: 0,
      rosterChanges: 0,
      lastCall: null,
      stalePose: 0,
    };
    this.recordFrames = true;
  }

  // The frames the host sent, by tick.
  readonly frames = new Map<number, Frame>();
  readonly frameSentAt = new Map<number, number>(); // true ms
  private recordFrames = false;

  addHost(rate = 1) {
    const client = this.client(0, rate);
    this.host = client;
    this.clients.set(client.peer, client);
    this.hostNet(client);
    this.loop(client);
    return client;
  }

  private hostNet(client: Client) {
    client.net = new LobbyHost({
      world: client.world,
      self: client.peer,
      transport: this.transport(client),
      now: () => this.now(client),
      input: () => this.input(client),
      stepped: () => this.record(client, false),
      members: () => this.members(),
      random: createRandom(4242),
      raceShown: (events, world) => this.raceShown(client, events, world),
    });
    client.last = client.world.state.tick;
    client.hashes.set(client.last, hashLobbyState(client.world.state));
  }

  // The host applies other settings: a new simulation on their city, its links and members kept.
  rebuildHost(settings: LobbySettings) {
    const client = this.host;
    client.net.close();
    client.world = lobbyWorld(settings);
    client.hashes.clear();
    this.hostNet(client);
  }

  // What a guest recorded was of a simulation the host no longer runs.
  forget(client: Client) {
    client.hashes.clear();
    client.last = -1;
  }

  // A guest's settings arrive: a new simulation on their city, its link to the host kept.
  rebuildGuest(client: Client, settings: LobbySettings) {
    client.net.close();
    client.world = lobbyWorld(settings);
    this.forget(client);
    client.carAt = null;
    this.guestNet(client);
  }

  addGuest(index: number, link: LinkConfig = PERFECT, rate = 1, back: LinkConfig = link) {
    const client = this.client(index, rate);
    this.clients.set(client.peer, client);
    this.links.set(`${this.host.peer}>${client.peer}`, { config: link, up: true, lastControl: 0, darkFrom: 0, darkUntil: 0 });
    this.links.set(`${client.peer}>${this.host.peer}`, { config: back, up: true, lastControl: 0, darkFrom: 0, darkUntil: 0 });
    client.linkedAt = this.time;
    this.guestNet(client);
    this.loop(client);
    return client;
  }

  private guestNet(client: Client) {
    client.net = new LobbyGuest({
      world: client.world,
      self: client.peer,
      host: this.host.peer,
      transport: this.transport(client),
      now: () => this.now(client),
      input: () => this.input(client),
      stepped: () => this.record(client, false),
      restored: () => this.record(client, true),
      shown: (world, _own, fresh) => this.shown(client, world, fresh),
      raceShown: (events, world) => this.raceShown(client, events, world),
      corrected: () => client.watch && client.watch.corrections++,
      rosterChanged: () => client.watch && client.watch.rosterChanges++,
    });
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

  // Everything between host and guest lost for `ms` while the link stays open (the round 1 probe's loss of 1 both ways).
  blackout(client: Client, ms: number) {
    for (const key of [`${this.host.peer}>${client.peer}`, `${client.peer}>${this.host.peer}`]) Object.assign(this.links.get(key)!, { darkFrom: this.time, darkUntil: this.time + ms });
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
    if (channel === 'control' && from === this.host) {
      this.traffic.hostControl.packets++;
      this.traffic.hostControl.bytes += bytes.length;
      this.traffic.hostControl.largest = Math.max(this.traffic.hostControl.largest, bytes.length);
    }
    const copy = bytes.slice();
    if (this.recordFrames && from === this.host && channel === 'inputs') {
      const decoded = decodeFramesPacket(copy);
      if (decoded.ok) {
        for (const frame of decoded.value.frames) {
          if (this.frames.has(frame.tick)) continue;
          this.frames.set(frame.tick, frame);
          this.frameSentAt.set(frame.tick, this.time);
        }
      }
    }
    const { config } = link;
    if (channel === 'control') {
      let delay = config.delay + this.random() * config.jitter;
      while (this.random() < config.loss) delay += RTO_MS;
      const at = Math.max(this.time + delay, link.lastControl, this.time < link.darkUntil ? link.darkUntil + config.delay : 0);
      link.lastControl = at;
      this.at(at, () => this.deliver(from.peer, to, channel, copy));
      return true;
    }
    if (this.random() < config.loss || this.time < link.darkUntil) return true;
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
    if (channel === 'inputs' && this.time >= link.darkFrom && this.time < link.darkUntil) return;
    if (this.time < client.stalledUntil) return this.at(client.stalledUntil, () => this.deliver(from, to, channel, bytes));
    if (client.link) client.listeners[channel].forEach((listener) => listener(from, bytes));
    else client.net.receive(from, channel, bytes);
    this.pump(client);
  }

  // The host's impacts (the truth), recorded once a linked guest is there.
  readonly hostImpacts: Hit[] = [];
  private recordImpacts = false;

  // A guest run through LobbyLink, as the app runs it: the impacts it throws are recorded with how far its shown
  // state was ahead of them.
  addLinkedGuest(index: number, link: LinkConfig) {
    const client = this.client(index, 1);
    this.clients.set(client.peer, client);
    this.links.set(`${this.host.peer}>${client.peer}`, { config: link, up: true, lastControl: 0, darkFrom: 0, darkUntil: 0 });
    this.links.set(`${client.peer}>${this.host.peer}`, { config: link, up: true, lastControl: 0, darkFrom: 0, darkUntil: 0 });
    client.linkedAt = this.time;
    this.recordImpacts = true;
    const mesh: LinkMesh = {
      peers: () => new Map([[this.host.peer, { state: 'open', rtt: null, jitter: null }]]),
      sendInputs: (to, bytes) => (this.send(client, to, 'inputs', bytes) ? 1 : 0),
      sendControl: (to, bytes) => this.send(client, to, 'control', bytes),
      onInputs: (listener) => (client.listeners.inputs.push(listener), () => {}),
      onControl: (listener) => (client.listeners.control.push(listener), () => {}),
    };
    client.link = new LobbyLink({
      role: 'guest',
      world: client.world,
      self: client.peer,
      host: this.host.peer,
      mesh,
      members: () => [],
      now: () => this.now(client),
      input: () => this.input(client),
      random: () => 0,
      stepped: () => {},
      restored: () => {},
      impacts: (world) => {
        client.hashes.set(world.state.tick, hashLobbyState(world.state));
        client.last = world.state.tick;
        const shown = client.link!.world().state.tick;
        world.impacts.forEach((hit, slot) => hit && client.thrown.push({ slot, tick: world.state.tick - 1, speed: hit.speed, late: shown - world.state.tick }));
      },
      raceConfirmed: (world) => client.raceConfirmed.push({ restored: !hasRaceEvents(world.raceEvents), tick: world.state.tick, race: structuredClone(world.state.race) }),
      every: () => () => {},
    });
    client.net = client.link.net;
    this.loop(client);
    return client;
  }

  private pump(client: Client) {
    if (client.watch && client.net instanceof LobbyGuest) client.watch.steps = client.net.stats.predictedSteps;
    if (client.link) client.link.pump('frame');
    else client.net.advance();
    if (client.carAt === null && client.net instanceof LobbyGuest && client.net.ownSlot() >= 0) client.carAt = this.time;
    const watch = client.watch;
    const net = client.net;
    if (!watch || !(net instanceof LobbyGuest)) return;
    watch.maxSteps = Math.max(watch.maxSteps, net.stats.predictedSteps - watch.steps);
    if (net.status() !== 'running') return;
    const shownWorld = net.shownWorld();
    const call = watch.lastCall;
    if (shownWorld !== client.world && call && (call.world !== shownWorld || call.tick !== shownWorld.state.tick)) watch.stalePose++;
    const confirmed = client.world.state.tick;
    const shown = shownWorld.state.tick;
    const given = new Int16Array(Math.max(0, shown - confirmed));
    for (let t = confirmed; t < shown; t++) given[t - confirmed] = net.givenInput(t) ?? -1;
    watch.shown.push({
      at: this.time,
      confirmed,
      shown,
      hash: hashLobbyState(shownWorld.state),
      own: net.shownSlot(),
      shownMask: occupancy(shownWorld),
      confirmedMask: occupancy(client.world),
      given,
      sinceSnapshot: watch.sinceSnapshot,
      replaying: net.replaying(),
      age: net.shownAge() ?? 0,
    });
  }

  private loop(client: Client) {
    const next = () => {
      if (!client.alive) return;
      if (this.time < client.stalledUntil) return this.at(client.stalledUntil, next);
      this.pump(client);
      const period = client.hidden ? client.hiddenMs : client.frameMs + (this.random() - 0.5) * client.frameJitter;
      // Busy until just before its next frame, when the messages that came meanwhile are handled.
      if (client.busy && !client.hidden) client.stalledUntil = this.time + (period - 1) / client.rate;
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
    return { tick, events, race: null, mask, codes, hash };
  };

  it('stay inside the mesh limits', () => {
    expect(MAX_PACKET_BYTES).toBe(MAX_INPUTS_BYTES);
    expect(MAX_CONTROL_MESSAGE_BYTES).toBe(MAX_CONTROL_BYTES);
    expect(MAX_SNAPSHOT_BYTES).toBeLessThan(MAX_CONTROL_BYTES);
  });

  it('round-trip: frames, inputs, resync requests and snapshots', () => {
    const frames = [
      frame(100),
      frame(101, [{ slot: 3, peer: null }, { slot: 3, peer: peer(9) }]),
      frame(102, [], 0xdeadbeef),
      { ...frame(103, [{ slot: 2, peer: null }], 7), race: { kind: 'start', seed: 0xfffffffe } } satisfies Frame,
      { ...frame(104), race: { kind: 'end' } } satisfies Frame,
    ];
    const bytes = encodeFramesPacket(100, frames.map(encodeFrame), -3);
    const decoded = decodeFramesPacket(bytes);
    expect(decoded.ok && decoded.value).toEqual({ margin: -3, frames });
    const none = decodeFramesPacket(encodeFramesPacket(100, frames.map(encodeFrame), null));
    expect(none.ok && none.value.margin).toBe(null);
    const inputs = decodeInputPacket(encodeInputPacket(500, Uint8Array.of(1, 2, 4, 5)));
    expect(inputs.ok && { first: inputs.value.first, codes: [...inputs.value.codes] }).toEqual({ first: 497, codes: [1, 2, 4, 5] });
    const resync = decodeResyncRequest(encodeResyncRequest('hash'));
    expect(resync.ok && resync.value).toBe('hash');
    const fill = decodeFillRequest(encodeFillRequest(123_456, 255));
    expect(fill.ok && fill.value).toEqual({ first: 123_456, count: 255 });
    expect(encodeFillRequest(1, 1).length).toBe(7);
    // No count, a tick that can't be, a negative one.
    expect(decodeFillRequest(encodeFillRequest(5, 0)).ok).toBe(false);
    expect(decodeFillRequest(encodeFillRequest(0xffffff00, 1)).ok).toBe(false);
    expect(decodeFillRequest(encodeFillRequest(-1, 1)).ok).toBe(false);
    expect(encodeHello().length).toBe(2);
    expect(decodeHello(encodeHello()).ok).toBe(true);
    const world = lobbyWorld();
    addCar(world, 0);
    addCar(world, 5);
    world.state.tick = 777;
    const slots = [peer(0), null, null, null, null, peer(5), null, null];
    const snapshot = decodeSnapshot(encodeSnapshot({ digest: 42, slots, racePeers: Array.from({ length: MAX_PLAYERS }, () => null), state: world.state }));
    expect(snapshot.ok && snapshot.value).toEqual({ digest: 42, slots, racePeers: Array.from({ length: MAX_PLAYERS }, () => null), state: world.state });
    // With a race: who drove each racer slot, the racer in slot 0 since gone and the slot taken by another player.
    expect(startLobbyRace(world, 5)).toBe(true);
    world.state.race!.racers[0]!.left = true;
    const racePeers = [peer(7), null, null, null, null, peer(5), null, null];
    const raced = decodeSnapshot(encodeSnapshot({ digest: 42, slots, racePeers, state: world.state }), world);
    expect(raced.ok && raced.value).toEqual({ digest: 42, slots, racePeers, state: world.state });
  });

  it('report their sizes at eight players', () => {
    const steady = frame(30);
    const hashed = frame(30, [], 1);
    expect(frameBytes(steady)).toBe(10);
    expect(frameBytes(hashed)).toBe(14);
    expect(frameBytes({ ...steady, race: { kind: 'start', seed: 1 } })).toBe(14);
    expect(frameBytes({ ...steady, race: { kind: 'end' } })).toBe(10);
    const packet = encodeFramesPacket(23, Array.from({ length: FRAME_REDUNDANCY }, (_, i) => encodeFrame(i === 7 ? hashed : steady)), 2);
    expect(packet.length).toBe(8 + 8 * 10 + 4);
    expect(encodeInputPacket(10, new Uint8Array(8)).length).toBe(15);
    const full = lobbyWorld();
    for (let slot = 0; slot < MAX_PLAYERS; slot++) addCar(full, slot);
    expect(startLobbyRace(full, 1)).toBe(true); // the largest state has a race with eight racers
    const all = Array.from({ length: MAX_PLAYERS }, (_, i) => peer(i));
    expect(encodeSnapshot({ digest: 0, slots: all, racePeers: all, state: full.state }).length).toBe(MAX_SNAPSHOT_BYTES);
    expect(MAX_SNAPSHOT_BYTES).toBe(597);
  });

  it('refuse another protocol version, by name', () => {
    const world = lobbyWorld();
    const messages = [
      [encodeFramesPacket(1, [encodeFrame(frame(1))], 0), decodeFramesPacket],
      [encodeInputPacket(5, Uint8Array.of(0)), decodeInputPacket],
      [encodeResyncRequest('gap'), decodeResyncRequest],
      [encodeSnapshot({ digest: 0, slots: Array.from({ length: MAX_PLAYERS }, () => null), racePeers: Array.from({ length: MAX_PLAYERS }, () => null), state: world.state }), decodeSnapshot],
      [encodeHello(), decodeHello],
      [encodeFillRequest(5, 3), decodeFillRequest],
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
      encodeFramesPacket(1000, [frame(1000), frame(1001, [{ slot: 2, peer: null }, { slot: 2, peer: peer(3) }], 99), { ...frame(1002), race: { kind: 'start', seed: 9 } } satisfies Frame].map(encodeFrame), 5),
      encodeInputPacket(70, Uint8Array.of(0, 1, 4, 5, 8, 9, 16, 17)),
      encodeResyncRequest('frame'),
      (() => {
        const world = lobbyWorld();
        addCar(world, 1);
        return encodeSnapshot({ digest: 7, slots: [null, peer(1), null, null, null, null, null, null], racePeers: Array.from({ length: MAX_PLAYERS }, () => null), state: world.state });
      })(),
      encodeHello(),
      encodeFillRequest(1000, 20),
      (() => {
        const world = lobbyWorld();
        addCar(world, 1);
        addCar(world, 3);
        startLobbyRace(world, 2);
        return encodeSnapshot({ digest: 7, slots: [null, peer(1), null, peer(3), null, null, null, null], racePeers: [null, peer(1), null, peer(3), null, null, null, null], state: world.state });
      })(),
    ];
    const decoders = [decodeFramesPacket, decodeInputPacket, decodeResyncRequest, decodeSnapshot, decodeHello, decodeFillRequest];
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
    // Both race flags at once.
    const both = encodeFramesPacket(5, [encodeFrame({ ...frame(5), race: { kind: 'end' } })], 0);
    both[FRAMES_HEADER_BYTES + 1]! |= 4;
    expect(decodeFramesPacket(both).ok).toBe(false);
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
    const at = (events: Frame['events'], mask: number): Frame => ({ tick: 0, events, mask, codes: lobbyInputs(), hash: null, race: null });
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

// A frame that doesn't fit (codes for every slot) at the first tick the guest has no frame for yet, so the host's real
// one is a duplicate: once it reaches it, the guest asks for a resync.
function misfit(sim: Sim, client: Client): boolean {
  const net = guestNet(client);
  const tick = net.tick()! + net.buffered();
  net.receive(sim.host.peer, 'inputs', encodeFramesPacket(tick, [encodeFrame({ tick, events: [], mask: (1 << MAX_PLAYERS) - 1, codes: lobbyInputs(), hash: null, race: null })], null));
  return true;
}

describe('lobby net: a host and its guests', { timeout: 120_000 }, () => {
  // The join as real browsers had it at 60 frames a second: a page that hitches now and then (here 70 ms every half
  // second) disturbs almost every window. Before the fix the lead taken at the join was too low (4 here, 2 in the
  // browser) and disturbed windows could not raise it: 151 of the first 360 inputs substituted, the last at the end of
  // the watch (in the browser 183 of 188).
  it('a just-joined guest on a 60 frames a second page that hitches lands its inputs', () => {
    const sim = new Sim(14);
    sim.addHost();
    sim.run(1_000);
    const guest = sim.addGuest(1, { ...PERFECT, delay: 10, jitter: 10 });
    guest.frameJitter = 8;
    const hitch = () => {
      sim.stall(guest, HITCH_MS);
      sim.at(sim.time + HITCH_EVERY_MS, hitch);
    };
    sim.at(sim.time + 100, hitch);
    const joined = landing(sim, guest, () => guest.carAt !== null);
    console.log(`hitching page: ${joined.substituted} substituted, the last ${joined.last} ticks after the car, lowest lead ${joined.lowestLead}`);
    expect(joined.substituted).toBeLessThanOrEqual(MOST_SUBSTITUTED.hitching);
  });

  // A resync's snapshot landing while the lead is still being taken (within ACQUIRE_TICKS of the first fresh margin)
  // once left no margin to take it from: the lead went to MIN_LEAD and stayed there. Found by searching link drops
  // right after the join; two that hit it, a 60 frames a second page and a 3 frames a second one. Their gaps are filled
  // now; the resync is asked at the moment the gap's was (`asked`, ms after the link is back) by a frame that doesn't fit.
  for (const [frame, after, down, asked] of [[TICK_MS, 50, 150, 150], [CI_FRAME_MS, 0, 600, 170]] as const) {
    it(`a snapshot while the lead is being taken starts taking it again (${Math.round(1000 / frame)} frames a second)`, () => {
      const sim = new Sim(13);
      sim.addHost();
      sim.run(1_000);
      const guest = sim.addGuest(1, { ...PERFECT, delay: 20, jitter: 4 });
      if (frame !== TICK_MS) {
        guest.busy = true;
        guest.frameMs = frame;
        guest.frameJitter = frame / 4;
      }
      while (guestNet(guest).stats.snapshotsApplied === 0) sim.run(5);
      sim.run(after);
      sim.linkDown(guest, down);
      const back = sim.time + down;
      let forged = false;
      const landed = landing(sim, guest, () => {
        if (!forged && sim.time >= back + asked - PLAYOUT_FRAMES * TICK_MS) forged = misfit(sim, guest);
        return guestNet(guest).stats.snapshotsApplied === 2;
      });
      expect(guestNet(guest).stats.resyncReasons.frame).toBe(1);
      console.log(`${Math.round(1000 / frame)} frames a second: lowest lead ${landed.lowestLead}, ${landed.substituted} substituted after the second snapshot, the last ${landed.last} ticks after it`);
      expect(landed.lowestLead).toBeGreaterThan(MIN_LEAD);
    });

    // The real drop: filled at 60 frames a second, a snapshot over FILL_SNAPSHOT_FRAMES at 3.
    it(`the same link drop while the lead is being taken, through a fill request (${Math.round(1000 / frame)} frames a second)`, () => {
      const sim = new Sim(13);
      sim.addHost();
      sim.run(1_000);
      const guest = sim.addGuest(1, { ...PERFECT, delay: 20, jitter: 4 });
      if (frame !== TICK_MS) {
        guest.busy = true;
        guest.frameMs = frame;
        guest.frameJitter = frame / 4;
      }
      while (guestNet(guest).stats.snapshotsApplied === 0) sim.run(5);
      sim.run(after);
      sim.linkDown(guest, down);
      const back = sim.time + down;
      const landed = landing(sim, guest, () => sim.time > back && guestNet(guest).stats.fillRequests > 0 && guestNet(guest).buffered() > 0);
      console.log(`${Math.round(1000 / frame)} frames a second, real drop: ${guestNet(guest).stats.snapshotsApplied - 1} snapshots, lowest lead ${landed.lowestLead}, highest ${landed.highestLead}, ${landed.substituted} substituted after the fill request, the last ${landed.last} ticks after it`);
      expect(guestNet(guest).stats.resyncRequests).toBe(0);
      expect(landed.lowestLead).toBeGreaterThan(MIN_LEAD);
    });
  }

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

  // A guest's own inputs from the moment its car appears (or a resync's snapshot is taken): steering that flips every
  // tick, so any input the host substituted shows. Gives the ticks from then to the last substituted one within
  // LANDING_WATCH_MS, and how many there were.
  function landing(sim: Sim, guest: Client, from: () => boolean): { last: number; substituted: number; lowestLead: number; highestLead: number } {
    guest.script = (ms) => code({ throttle: 1, steer: Math.floor(ms / TICK_MS) % 2 ? 1 : -1 });
    while (!from()) sim.run(10);
    const start = sim.time;
    const base = guestNet(guest).stats.ownSubstituted;
    let seen = base;
    let last = 0;
    let lowestLead = guestNet(guest).stats.lead;
    let highestLead = lowestLead;
    while (sim.time - start < LANDING_WATCH_MS) {
      sim.run(10);
      lowestLead = Math.min(lowestLead, guestNet(guest).stats.lead);
      highestLead = Math.max(highestLead, guestNet(guest).stats.lead);
      const now = guestNet(guest).stats.ownSubstituted;
      if (now > seen) last = Math.round((sim.time - start) / TICK_MS);
      seen = now;
    }
    expect(sim.mismatches()).toEqual([]);
    return { last, substituted: seen - base, lowestLead, highestLead };
  }

  // Before the fix the lead was taken from the first margin, about inputs aimed from the newest frame seen before the
  // join's snapshot moved the base back, and the windows after the snapshot were disturbed, so it could not rise: on a
  // slow page a just-joined guest's inputs were substituted for 2.5 to 3 s, in real browsers at 60 frames a second
  // almost all of them (a lead of 2).
  const JOINS: [string, LinkConfig, boolean, keyof typeof LANDS_WITHIN][] = [
    ['0 ms one way', PERFECT, false, 'near'],
    ['80 ms', { ...PERFECT, delay: 80, jitter: 8 }, false, 'near'],
    ['250 ms', { ...PERFECT, delay: 250, jitter: 25 }, false, 'far'],
    ['20 ms on a busy page', { ...PERFECT, delay: 20, jitter: 4 }, true, 'busy'],
  ];
  for (const [name, link, busy, kind] of JOINS) {
    const within = LANDS_WITHIN[kind];
    const most = MOST_SUBSTITUTED[kind];
    it(`a guest that has just joined lands its inputs within ${within} ticks of its car appearing (${name}), and again after a resync and a filled gap`, () => {
      const sim = new Sim(11);
      sim.addHost();
      sim.run(2_000);
      const guest = sim.addGuest(1, link);
      guest.frameJitter = 12;
      if (busy) {
        guest.busy = true;
        guest.frameMs = SLOW_FRAME_MS;
        guest.frameJitter = SLOW_FRAME_MS;
      }
      const joined = landing(sim, guest, () => guest.carAt !== null);
      console.log(`${name}: joined, last substituted ${joined.last} ticks after the car, ${joined.substituted} in all`);
      expect(joined.last).toBeLessThanOrEqual(within);
      expect(joined.substituted).toBeLessThanOrEqual(most);
      const snapshots = guestNet(guest).stats.snapshotsApplied;
      sim.linkDown(guest, 1_000);
      const resynced = landing(sim, guest, () => guestNet(guest).stats.snapshotsApplied > snapshots);
      console.log(`${name}: resynced, last substituted ${resynced.last} ticks after the snapshot, ${resynced.substituted} in all`);
      // Its fill request is answered with a snapshot (a gap over FILL_SNAPSHOT_FRAMES, one allowed).
      expect(hostStats(sim).resyncsServed).toBeGreaterThan(0);
      expect(resynced.last).toBeLessThanOrEqual(within);
      expect(resynced.substituted).toBeLessThanOrEqual(most);
      // A shorter drop is filled: its inputs land as well once the guest has caught up.
      sim.run(2_000);
      const fills = guestNet(guest).stats.fillRequests;
      const usual = sim.host.last - guest.last;
      sim.linkDown(guest, 300);
      const back = sim.time + 300;
      const filled = landing(sim, guest, () => sim.time > back && guestNet(guest).stats.fillRequests > fills && sim.host.last - guest.last <= usual + NEAR_BASE);
      console.log(`${name}: filled, last substituted ${filled.last} ticks after catching up, ${filled.substituted} in all, lead ${guestNet(guest).stats.lead}`);
      expect(guestNet(guest).stats.snapshotsApplied).toBe(snapshots + 1);
      expect(filled.last).toBeLessThanOrEqual(within);
      expect(filled.substituted).toBeLessThanOrEqual(most);
    });
  }

  // Inputs aimed at the confirmed tick while it waited for a fill and caught up reached the host late, and the margins
  // about them took the lead to 40 after 1 s down at 20 ms one way, 120 after 3 s; the snapshots spent here, so even the
  // long gaps are filled.
  for (const [delay, kind] of [[20, 'near'], [80, 'near'], [250, 'far']] as const) {
    it(`after a filled gap (${delay} ms one way) the lead stays and the inputs land`, () => {
      const rows: string[] = [];
      for (const down of [500, 1_000, 3_000]) {
        const sim = new Sim(31);
        sim.addHost();
        const guest = sim.addGuest(1, { ...PERFECT, delay, jitter: delay / 10 });
        sim.run(5_000);
        for (let i = 0; i < RESYNC_LIMIT; i++) {
          (sim.host.net as LobbyHost).receive(guest.peer, 'control', encodeResyncRequest('gap'));
          sim.run(300);
        }
        const net = guestNet(guest);
        const lead = net.stats.lead;
        const usual = sim.host.last - guest.last;
        sim.linkDown(guest, down);
        const back = sim.time + down;
        let highest = lead;
        const landed = landing(sim, guest, () => {
          highest = Math.max(highest, net.stats.lead);
          return sim.time > back && net.stats.fillRequests > 0 && sim.host.last - guest.last <= usual + NEAR_BASE;
        });
        highest = Math.max(highest, net.stats.lead);
        rows.push(`${down / 1000} s: lead ${lead}, at most ${highest}; last substituted ${landed.last} ticks after catching up, ${landed.substituted} in all`);
        expect(net.stats.snapshotsApplied).toBe(1);
        expect(highest - lead).toBeLessThanOrEqual(LEAD_FEW);
        expect(landed.last).toBeLessThanOrEqual(LANDS_WITHIN[kind]);
        expect(landed.substituted).toBeLessThanOrEqual(MOST_SUBSTITUTED[kind]);
      }
      console.log(`${delay} ms one way, filled: ${rows.join('; ')}`);
    });
  }

  it('pages at 3 frames a second (CI under software WebGL, round trips about a second): most inputs still land', () => {
    const sim = new Sim(12);
    const host = sim.addHost();
    sim.run(1_000);
    const guests = [1, 2].map((i) => sim.addGuest(i, { ...PERFECT, delay: 20, jitter: 4 }));
    for (const client of [host, ...guests]) {
      client.busy = true;
      client.frameMs = CI_FRAME_MS;
      client.frameJitter = CI_FRAME_MS;
    }
    sim.run(5_000);
    const before = guests.map((g) => ({ ...guestNet(g).stats }));
    sim.run(25_000);
    expect(sim.mismatches()).toEqual([]);
    for (const [i, g] of guests.entries()) {
      const { stats } = guestNet(g);
      const inputs = stats.ownInputs - before[i]!.ownInputs;
      console.log(`3 frames a second: guest ${i + 1} ${stats.ownSubstituted - before[i]!.ownSubstituted} of ${inputs} substituted, lead ${stats.lead}`);
      expect(stats.ownSubstituted - before[i]!.ownSubstituted).toBeLessThanOrEqual(inputs * CI_LATE_SHARE);
      expect(stats.lead).toBeLessThan(MAX_LEAD);
    }
  });

  // Before the fix a slow page's every call counted as a stall of its own (more than 3 ticks due) and a slow host's
  // every pump as a late burst, so the lead never rose, and an input packet carried only the last 8 codes, so a frame
  // of more than 8 ticks never sent the older ones: 5 to 14 % of a slow guest's inputs were substituted.
  for (const slowHost of [false, true]) {
    it(`a slow page (9 frames a second, messages handled between frames) as guest${slowHost ? ' and host' : ''}: the lead rises until its inputs are on time`, () => {
      const sim = new Sim(10);
      const host = sim.addHost();
      const guests = [1, 2].map((i) => sim.addGuest(i, { ...PERFECT, delay: 20, jitter: 4 }));
      for (const client of slowHost ? [host, ...guests] : guests) {
        client.busy = true;
        client.frameMs = SLOW_FRAME_MS;
        client.frameJitter = SLOW_FRAME_MS;
      }
      sim.run(5_000);
      const before = guests.map((g) => ({ ...guestNet(g).stats }));
      sim.run(20_000);
      expect(sim.mismatches()).toEqual([]);
      for (const [i, g] of guests.entries()) {
        const { stats } = guestNet(g);
        const inputs = stats.ownInputs - before[i]!.ownInputs;
        expect(inputs).toBeGreaterThan(19 * 60);
        expect(stats.ownSubstituted - before[i]!.ownSubstituted).toBeLessThanOrEqual(inputs * SLOW_LATE_SHARE);
        expect(stats.lead).toBeGreaterThan(START_LEAD);
        expect(stats.resyncRequests).toBe(0);
      }
    });
  }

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

  it('after a blackout longer than the frames repeat, a guest is running again well before 2 s, its gap filled', () => {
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
    expect(guestNet(guest).stats.fillRequests).toBe(1);
    expect(guestNet(guest).stats.resyncRequests).toBe(0);
    expect(guestNet(guest).stats.snapshotsApplied).toBe(1);
    sim.run(2_000);
    expect(sim.mismatches()).toEqual([]);
  });

  // The host dropped its car after LINK_GRACE_TICKS and sends the join's snapshot once the link is back; the guest,
  // still synced on its old state, used to ignore it, ask for a resync the host refused (it had just sent one) and
  // get its snapshot only from a second request.
  for (const [delay, down] of [[0, 25_000], [20, 25_000], [80, 25_000], [20, 7_000], [80, 7_000]] as const) {
    it(`a guest whose link was down past the grace takes the join's snapshot: no resync request (${delay} ms, ${down / 1000} s down)`, () => {
      const sim = new Sim(12);
      sim.addHost();
      const client = sim.addGuest(1, { ...PERFECT, delay, jitter: delay / 10 });
      sim.run(3_000);
      const guest = guestNet(client);
      expect(guest.ownSlot()).toBe(1);
      sim.linkDown(client, down);
      sim.run(down);
      expect((sim.host.net as LobbyHost).slotOf(client.peer)).toBe(-1);
      const before = { requests: guest.stats.resyncRequests, snapshots: guest.stats.snapshotsApplied, served: hostStats(sim).resyncsServed + hostStats(sim).resyncsRefused };
      sim.run(3_000);
      expect(guest.status()).toBe('running');
      expect(guest.ownSlot()).toBeGreaterThan(0);
      expect(sim.host.last - client.last).toBeLessThan(10);
      expect(guest.stats.snapshotsApplied - before.snapshots).toBe(1);
      expect(guest.stats.resyncRequests - before.requests).toBe(0);
      expect(hostStats(sim).resyncsServed + hostStats(sim).resyncsRefused - before.served).toBe(0);
      expect(sim.mismatches()).toEqual([]);
    });
  }

  it('a delayed snapshot older than the state is ignored: the guest never goes backwards', () => {
    const { sim, clients } = perfectLobby(1, { ...PERFECT, delay: 50 }, 3);
    const client = clients[0]!;
    const guest = guestNet(client);
    const host = sim.host.net as LobbyHost;
    const old = encodeSnapshot({ digest: settingsDigest(host.world), slots: host.slots, racePeers: Array.from({ length: MAX_PLAYERS }, () => null), state: host.world.state });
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

  it("a guest left on the old city by the host's apply spends none of the snapshots its rebuild needs", () => {
    const other = { ...SETTINGS, seed: 2 };
    const sim = new Sim(8);
    sim.addHost();
    const guest = sim.addGuest(1, { ...PERFECT, delay: 20, jitter: 3 });
    sim.run(3_000);
    expect(guestNet(guest).ownSlot()).toBeGreaterThanOrEqual(0);
    sim.host.net.close();
    sim.run(1_000);
    sim.rebuildHost(other);
    // Its copy of the settings is late: it stays on the old city for 16 s, its link held.
    sim.run(16_000);
    expect(guestNet(guest).status()).toBe('otherCity');
    expect(guestNet(guest).ownSlot()).toBe(-1);
    expect(guestNet(guest).stats.resyncRequests).toBeLessThanOrEqual(2);
    sim.run(1_000);
    sim.rebuildGuest(guest, other);
    const rebuilt = sim.time;
    sim.run(5_000);
    expect(guest.carAt).not.toBeNull();
    expect(guest.carAt! - rebuilt).toBeLessThan(1_500);
    expect(guestNet(guest).status()).toBe('running');
    expect(hostStats(sim).resyncsRefused).toBe(0);
    expect(sim.mismatches()).toEqual([]);
  });

  it('a guest that never left the city the host comes back to (A, B, A) drives as a guest new to it would', () => {
    const other = { ...RACE_SETTINGS, seed: 4 };
    const link = { ...PERFECT, delay: 20, jitter: 3 };
    const sim = new Sim(9, RACE_SETTINGS);
    sim.drive(sim.addHost());
    const guest = sim.addGuest(1, link);
    sim.drive(guest);
    // A minute on A with a race, so its counters and its last race are far past where the new A starts.
    sim.run(50_000);
    expect(hostOf(sim).startRace()).toBe(true);
    expect(runUntil(sim, () => raceOf(sim.host)?.phase === 'ended', 300_000)).toBe(true);
    sim.run(Math.max(0, 60_000 - sim.time));
    const oldTick = guest.world.state.tick;
    expect(shownReports(guest, raceOf(sim.host)!.startTick).countdown).toEqual([3, 2, 1, 0]);
    sim.rebuildHost(other);
    sim.run(3_000);
    expect(guestNet(guest).status()).toBe('otherCity');
    guest.newSimulation = true;
    sim.rebuildHost(RACE_SETTINGS);
    // A guest new to the lobby, joined at the same moment, on the same kind of link.
    const fresh = sim.addGuest(2, link);
    sim.drive(fresh);
    const pair = [guest, fresh];
    for (const client of pair) {
      client.carAt = null;
      sim.watch(client);
    }
    const back = sim.time;
    sim.run(1_000);
    for (const client of pair) {
      expect(client.carAt).not.toBeNull();
      expect(client.carAt! - back).toBeLessThan(1_000);
    }
    expect(guest.world.state.tick).toBeLessThan(oldTick / 10);
    const before = pair.map((client) => ({ ...guestNet(client).stats }));
    const fresh0 = pair.map((client) => client.watch!.lastFresh);
    expect(hostOf(sim).startRace()).toBe(true);
    expect(runUntil(sim, () => raceOf(sim.host)?.phase === 'ended', 300_000)).toBe(true);
    const race = raceOf(sim.host)!.startTick;
    const reports = pair.map((client) => {
      const net = guestNet(client);
      const shown = shownReports(client, race);
      const slot = net.ownSlot();
      return { countdown: shown.countdown, gates: shown.gates(slot).length, finished: shown.finished(slot).length, own: net.stats.ownInputs - before[pair.indexOf(client)]!.ownInputs, substituted: net.stats.ownSubstituted - before[pair.indexOf(client)]!.ownSubstituted, lead: net.stats.lead, fresh: client.watch!.lastFresh - fresh0[pair.indexOf(client)]! };
    });
    expect(reports[0]!.countdown).toEqual([3, 2, 1, 0]);
    expect(reports[0]!.gates).toBeGreaterThan(0);
    expect(reports[0]!.finished).toBe(1);
    expect(reports[0]!.own).toBeGreaterThan(300);
    expect(reports[0]!.substituted).toBe(0);
    expect(reports[0]!.fresh).toBeGreaterThan(300);
    // The same as the new guest from there on (their clocks are a tick apart at most).
    expect({ ...reports[0], own: 0 }).toEqual({ ...reports[1], own: 0 });
    expect(Math.abs(reports[0]!.own - reports[1]!.own)).toBeLessThanOrEqual(1);
    expect(hostStats(sim).resyncsRefused).toBe(0);
    expect(sim.mismatches()).toEqual([]);
    expect(guest.hashes.size).toBeGreaterThan(300);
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
    host.receive(a.peer, 'inputs', encodeFramesPacket(tick, [encodeFrame({ tick, events: [], mask: 1, codes: lobbyInputs(), hash: null, race: null })], 0));
    host.receive(a.peer, 'inputs', encodeInputPacket(tick + 100_000, Uint8Array.of(1)));
    expect(host.world.state.tick).toBe(tick);
    sim.run(5_000);
    expect(sim.mismatches()).toEqual([]);
    expect(guestNet(b).status()).toBe('running');
    expect(host.stats.badPackets).toBeGreaterThan(4_000);
  });

  it('a guest survives a hostile host: garbage, frames that do not fit, huge ticks, other versions', () => {
    // The whole scenario three times, the one-off recovery included; the quickest must take under 5 s of real time, so
    // one pause on a loaded machine can't fail it, but work that grows with the garbage received or a stalled recovery would.
    let quickest = Infinity;
    for (let repeat = 0; repeat < 3; repeat++) {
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
      guest.receive(hostPeer, 'inputs', encodeFramesPacket(next, [encodeFrame({ tick: next, events: [{ slot: 6, peer: null }], mask: 0, codes: lobbyInputs(), hash: null, race: null })], 0));
      guest.receive(hostPeer, 'inputs', encodeFramesPacket(0x7ffffff0, [encodeFrame({ tick: 0, events: [], mask: 3, codes: lobbyInputs(), hash: null, race: null })], 0));
      const started = performance.now();
      sim.run(3_000);
      quickest = Math.min(quickest, performance.now() - started);
      expect(guest.stats.badPackets).toBeGreaterThan(4_000);
      expect(guest.stats.resyncRequests).toBeGreaterThan(0);
      expect(sim.mismatches()).toEqual([]);
      expect(guest.status()).toBe('running');
      const bad = encodeInputPacket(1, Uint8Array.of(0));
      bad[0] = 1;
      bad[1] = LOBBY_NET_VERSION + 1;
      guest.receive(hostPeer, 'inputs', bad);
      expect(guest.status()).toBe('versionMismatch');
    }
    expect(quickest).toBeLessThan(5_000);
  });

  it('a well-formed frame from the host that does not fit the state is never stepped: the guest resyncs', () => {
    const forged: { name: string; frame: (tick: number, slots: readonly (string | null)[]) => Frame }[] = [
      // Codes for three slots where two are occupied.
      { name: 'mask', frame: (tick) => ({ tick, events: [], mask: 0b111, codes: lobbyInputs(), hash: null, race: null }) },
      // A join into the guest's own, occupied slot.
      { name: 'occupied', frame: (tick) => ({ tick, events: [{ slot: 1, peer: peer(9) }], mask: 0b11, codes: lobbyInputs(), hash: null, race: null }) },
      // A removal of an empty slot.
      { name: 'empty', frame: (tick) => ({ tick, events: [{ slot: 5, peer: null }], mask: 0b11, codes: lobbyInputs(), hash: null, race: null }) },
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

  it('fill requests for ticks not built, far past or in every packet, from a guest or a stranger: bounded, harmless', () => {
    const { sim, clients } = perfectLobby(2, { ...PERFECT, delay: 10 }, 6);
    const host = sim.host.net as LobbyHost;
    const [a, b] = clients as [Client, Client];
    const tick = host.world.state.tick;
    const before = { ...host.stats, bytes: sim.traffic.hostControl.bytes };
    host.receive(a.peer, 'control', encodeFillRequest(tick, 10));
    host.receive(a.peer, 'control', encodeFillRequest(tick + 1_000, 10));
    host.receive(peer(42), 'control', encodeFillRequest(tick - 20, 10));
    expect(host.stats.fillsRefused - before.fillsRefused).toBe(3);
    expect(sim.traffic.hostControl.bytes).toBe(before.bytes);
    // Older than the frames it keeps: a resync request, within its limits.
    for (let i = 0; i < 100; i++) host.receive(a.peer, 'control', encodeFillRequest(0, 255));
    expect(host.stats.resyncsServed - before.resyncsServed).toBe(1);
    expect(host.stats.fillsServed).toBe(before.fillsServed);
    // The most it may ask for, every 5 ms for 10 s.
    const start = { bytes: sim.traffic.hostControl.bytes, served: host.stats.fillsServed, refused: host.stats.fillsRefused };
    let windowBytes = sim.traffic.hostControl.bytes;
    let worstSecond = 0;
    for (let ms = 0; ms < 10_000; ms += 5) {
      host.receive(a.peer, 'control', encodeFillRequest(host.world.state.tick - FRAME_HISTORY + 1, 255));
      sim.run(5);
      if ((ms + 5) % 1_000 === 0) {
        worstSecond = Math.max(worstSecond, sim.traffic.hostControl.bytes - windowBytes);
        windowBytes = sim.traffic.hostControl.bytes;
      }
    }
    const sent = sim.traffic.hostControl.bytes - start.bytes;
    const windows = Math.ceil((10 * TICKS_PER_SECOND) / FILL_WINDOW) + 1;
    console.log(`fill flood: ${host.stats.fillsServed - start.served} served, ${host.stats.fillsRefused - start.refused} refused, ${(sent / 10).toFixed(0)} B/s, worst second ${worstSecond} B`);
    expect(sent).toBeLessThanOrEqual(windows * (FILL_BYTES_LIMIT + 3 * FRAMES_HEADER_BYTES));
    expect(worstSecond).toBeLessThanOrEqual(2 * (FILL_BYTES_LIMIT + 3 * FRAMES_HEADER_BYTES));
    expect(host.stats.caught).toBe(0);
    expect(sim.mismatches()).toEqual([]);
    for (const client of [a, b]) expect(guestNet(client).status()).toBe('running');
    expect(guestNet(b).stats.fillRequests + guestNet(b).stats.resyncRequests).toBe(0);
  });

  it('a snapshot of a state that could never be is refused', () => {
    const world = lobbyWorld();
    addCar(world, 0);
    world.state.cars[0]!.velocityX = 1e6;
    const bytes = encodeSnapshot({ digest: 1, slots: [peer(0), null, null, null, null, null, null, null], racePeers: Array.from({ length: MAX_PLAYERS }, () => null), state: world.state });
    expect(decodeSnapshot(bytes).ok).toBe(false);
    const empty = emptyLobbyState();
    const mismatched = encodeSnapshot({ digest: 1, slots: [peer(0), null, null, null, null, null, null, null], racePeers: Array.from({ length: MAX_PLAYERS }, () => null), state: empty });
    expect(decodeSnapshot(mismatched).ok).toBe(false);
  });
});

// Over the simulated links: how much a guest's own input waits for the round trip and the playout buffer, how
// often the host fills in a missing input, how often anyone resyncs.
describe('lobby net: measured', { timeout: 300_000 }, () => {
  it('delay × loss with 3 guests, jitter a tenth of the delay plus 2 ms', () => {
    const rows: string[] = [
      'one-way ms | loss | substituted | own input latency ticks (mean, max) | shown (mean, max) | lead | stalls/s | resyncs | rewinds/s | replayed ticks/s | most steps a call | horizon max | frames B/s per guest | inputs B/s per guest',
    ];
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
        const shown = { sum: 0, count: 0, max: 0, rewinds: 0, replayed: 0, steps: 0, horizon: 0 };
        for (const [i, g] of guests.entries()) {
          const stats = guestNet(g).stats;
          latency += stats.latencySum - own[i]!.latencySum;
          count += stats.ownInputs - own[i]!.ownInputs;
          max = Math.max(max, stats.latencyMax);
          stalls += stats.stalls - own[i]!.stalls;
          resyncs += stats.resyncRequests;
          shown.sum += stats.shownLatencySum - own[i]!.shownLatencySum;
          shown.count += stats.shownInputs - own[i]!.shownInputs;
          shown.max = Math.max(shown.max, stats.shownLatencyMax);
          shown.rewinds += stats.rewinds - own[i]!.rewinds;
          shown.replayed += stats.replayedTicks - own[i]!.replayedTicks;
          shown.steps = Math.max(shown.steps, stats.maxStepsPerPump);
          shown.horizon = Math.max(shown.horizon, stats.maxHorizon);
        }
        const leads = guests.map((g) => guestNet(g).stats.lead).join('/');
        rows.push(
          [
            delay,
            `${loss * 100}%`,
            `${((100 * substituted) / (used + substituted)).toFixed(2)}%`,
            `${(latency / count).toFixed(1)}, ${max}`,
            `${(shown.sum / shown.count).toFixed(2)}, ${shown.max}`,
            leads,
            (stalls / guests.length / seconds).toFixed(2),
            resyncs,
            (shown.rewinds / guests.length / seconds).toFixed(1),
            Math.round(shown.replayed / guests.length / seconds),
            shown.steps,
            shown.horizon,
            Math.round((sim.traffic.frames.bytes - start.frames) / guests.length / seconds),
            Math.round((sim.traffic.inputs.bytes - start.inputs) / guests.length / seconds),
          ].join(' | '),
        );
        console.log(rows[rows.length - 1]);
        if (loss === 0) expect(substituted / (used + substituted)).toBeLessThan(0.002);
        if (loss <= 0.02) expect(resyncs).toBe(0);
        expect(resyncs).toBeLessThanOrEqual(1);
        // The player's own input is in its shown car on the local tick it was sampled.
        expect(shown.count).toBeGreaterThan(guests.length * seconds * 55);
        expect(shown.max).toBeLessThanOrEqual(1);
        expect(shown.sum / shown.count).toBeLessThan(0.01);
        expect(shown.steps).toBeLessThanOrEqual(MAX_PREDICTED_STEPS_PER_PUMP);
        expect(shown.horizon).toBeLessThanOrEqual(MAX_PREDICTION_TICKS);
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

// Short dropouts (round 1's probe: everything between host and guest lost for `ms` every `every` ms, the link open):
// the host's keys follow its own tick and the guest holds its keys, so what the host builds doesn't depend on the
// network and a run without dropouts gives the same states. Lag: the host's tick minus the guest's confirmed one,
// sampled every SAMPLE_MS; `base` its most in the 2 s before the first dropout.
const SAMPLE_MS = 10;
const NEAR_BASE = 2; // ticks over the base lag counted as recovered
interface DropoutRun {
  sim: Sim;
  guest: Client;
  base: number;
  worst: number[]; // most lag over base after each dropout
  recovered: number[]; // ms from each dropout's end to the lag within NEAR_BASE of base, -1 never
  settled: number[]; // and back at base
  behindMs: number; // ms more than a second behind its usual lag
  heldMs: number; // ms the guest said it was held
  longestHeldMs: number;
  leadBefore: number; // the guest's input lead before the first dropout
  maxLead: number;
  highLeadMs: number; // ms its lead was more than LEAD_FEW over leadBefore
}
const LEAD_FEW = 4; // ticks of lead over the usual counted as a few
// With `spend`, the guest's snapshots for the resync window are used up first (as a guest asking for one in every
// packet would), so every gap is filled.
function dropoutRun(delay: number, ms: number, every: number, seconds: number, link: Partial<LinkConfig> = {}, seed = 31, spend = false): DropoutRun {
  const sim = new Sim(seed);
  const host = sim.addHost();
  host.script = () => code({ throttle: 1, steer: (host.world.state.tick >> 5) % 3 - 1 });
  const guest = sim.addGuest(1, { ...PERFECT, delay, jitter: delay / 10, ...link });
  guest.held = code({ throttle: 1, steer: 1 });
  sim.run(1_000);
  let base = 0;
  for (let t = 0; t < 2_000; t += SAMPLE_MS) {
    sim.run(SAMPLE_MS);
    base = Math.max(base, sim.host.last - guest.last);
  }
  if (spend) {
    for (let i = 0; i < RESYNC_LIMIT; i++) {
      (sim.host.net as LobbyHost).receive(guest.peer, 'control', encodeResyncRequest('gap'));
      sim.run(300);
    }
  }
  const leadBefore = guestNet(guest).stats.lead;
  const run: DropoutRun = { sim, guest, base, worst: [], recovered: [], settled: [], behindMs: 0, heldMs: 0, longestHeldMs: 0, leadBefore, maxLead: leadBefore, highLeadMs: 0 };
  let held = 0;
  for (let start = 0; start < seconds * 1000; start += every) {
    if (ms > 0) sim.blackout(guest, ms);
    let worst = 0;
    let recovered = -1;
    let settled = -1;
    for (let t = 0; t < every; t += SAMPLE_MS) {
      sim.run(SAMPLE_MS);
      const lag = sim.host.last - guest.last;
      worst = Math.max(worst, lag - base);
      if (recovered < 0 && t >= ms && lag <= base + NEAR_BASE) recovered = t + SAMPLE_MS - ms;
      if (settled < 0 && t >= ms && lag <= base) settled = t + SAMPLE_MS - ms;
      if (lag - base > TICKS_PER_SECOND) run.behindMs += SAMPLE_MS;
      held = guestNet(guest).held() ? held + SAMPLE_MS : 0;
      if (held > 0) run.heldMs += SAMPLE_MS;
      run.longestHeldMs = Math.max(run.longestHeldMs, held);
      const { lead } = guestNet(guest).stats;
      run.maxLead = Math.max(run.maxLead, lead);
      if (lead > leadBefore + LEAD_FEW) run.highLeadMs += SAMPLE_MS;
    }
    run.worst.push(worst);
    run.recovered.push(recovered);
    run.settled.push(settled);
  }
  return run;
}

describe('lobby net: short dropouts', { timeout: 300_000 }, () => {
  // Before the fill a gap longer than the frames repeat cost a snapshot, 10 a minute: 150 ms every 3 s held the guest
  // up to about 30 s, more than a second behind for 55.7 of 120 s (round 1, 30 ms one way).
  for (const delay of [0, 20, 80, 250]) {
    it(`150 ms lost every 3 s for 120 s (${delay} ms one way): every gap filled from the host's frames, no snapshot, never held`, () => {
      const run = dropoutRun(delay, 150, 3_000, 120);
      const { sim, guest } = run;
      const net = guestNet(guest);
      const host = hostStats(sim);
      const recovered = run.recovered.filter((ms) => ms >= 0);
      const settled = run.settled.filter((ms) => ms >= 0);
      console.log(
        `${delay} ms: base lag ${run.base}, worst over it (mean, max) ${stats(run.worst)}, within ${NEAR_BASE} of base after ${recovered.length ? stats(recovered) : '-'} ms, ` +
          `${run.recovered.length - recovered.length} of ${run.recovered.length} never, at base after ${settled.length ? stats(settled) : '-'} ms; >1 s behind ${run.behindMs} ms, held ${run.heldMs} ms (longest ${run.longestHeldMs}); ` +
          `requests ${net.stats.resyncRequests} ${JSON.stringify(net.stats.resyncReasons)}, served ${host.resyncsServed}, refused ${host.resyncsRefused}, snapshots ${net.stats.snapshotsApplied}; ` +
          `fills ${net.stats.fillRequests} asked, ${host.fillsServed} served; lead ${run.leadBefore}, at most ${run.maxLead}`,
      );
      expect(host.resyncsRefused).toBe(0);
      expect(net.stats.resyncRequests).toBe(0);
      expect(net.stats.snapshotsApplied).toBe(1);
      expect(run.heldMs).toBe(0);
      expect(run.behindMs).toBe(0);
      expect(run.maxLead - run.leadBefore).toBeLessThanOrEqual(LEAD_FEW);
      expect(sim.mismatches()).toEqual([]);
      // The filled frames are the ones it would have had: every state as in a run without dropouts.
      const clean = dropoutRun(delay, 0, 3_000, 120);
      let compared = 0;
      for (const [tick, hash] of guest.hashes) {
        if (!clean.sim.host.hashes.has(tick)) continue;
        expect(hash).toBe(clean.sim.host.hashes.get(tick));
        compared++;
      }
      expect(compared).toBeGreaterThan(120 * TICKS_PER_SECOND);
      // One request per hole, each answered: at 250 ms one way a dropout makes two (the packets on their way and those
      // sent during it), asked within one round trip.
      expect(net.stats.fillRequests).toBeGreaterThanOrEqual(40);
      expect(net.stats.fillRequests).toBeLessThanOrEqual(80);
      expect(host.fillsServed).toBe(net.stats.fillRequests);
      // The dropout itself, one round trip for the fill and a few ticks.
      expect(Math.max(...run.worst)).toBeLessThanOrEqual(Math.ceil((150 + 2 * delay) / TICK_MS) + 6);
      // The frames after it (one way), the fill's round trip, the catch-up.
      expect(run.recovered.every((ms) => ms >= 0 && ms < 3 * delay + 300)).toBe(true);
      expect(run.settled.every((ms) => ms >= 0)).toBe(true);
    });
  }

  // One dropout, link back to the confirmed state within NEAR_BASE of its usual lag. Before the fill a snapshot did it
  // in 70 to 85 ms at 20 ms one way, 250 to 285 at 80, about 800 at 250 (round 2's review).
  it('one dropout: a short gap filled, a long one a snapshot while the guest may have one, else filled; the lead kept', () => {
    const rows = ['one-way ms | down ms | snapshots allowed | worst over base | back within 2 ms | snapshots | fills asked/served | lead before, max, ms over by more than a few'];
    for (const delay of [20, 80, 250]) {
      for (const ms of [300, 500, 1_000, 2_000, 3_000, 4_000, 6_000]) {
        for (const spend of [false, true]) {
          const run = dropoutRun(delay, ms, 10_000, 10, {}, 31, spend);
          const net = guestNet(run.guest);
          const host = hostStats(run.sim);
          rows.push([delay, ms, spend ? 'no' : 'yes', run.worst[0], run.recovered[0], net.stats.snapshotsApplied - 1, `${net.stats.fillRequests}/${host.fillsServed}`, `${run.leadBefore}, ${run.maxLead}, ${run.highLeadMs}`].join(' | '));
          expect(run.sim.mismatches()).toEqual([]);
          const past = ms + 2 * delay > (FRAME_HISTORY / TICKS_PER_SECOND) * 1000;
          // Past the history a snapshot is the only way: with none allowed the guest waits for the window, held.
          if (past && spend) continue;
          expect(net.stats.resyncRequests).toBe(0);
          expect(net.status()).toBe('running');
          expect(run.recovered[0]).toBeGreaterThanOrEqual(0);
          expect(run.heldMs).toBe(0);
          expect(run.highLeadMs).toBe(0);
          // A gap over FILL_SNAPSHOT_FRAMES: 0.5 s down is one at 250 ms one way, not at 20 or 80.
          if (spend || ms <= 300) {
            expect(net.stats.snapshotsApplied - 1).toBe(past ? 1 : 0);
            expect(host.fillsServed).toBe(1);
          } else if (ms >= 1_000) {
            expect(net.stats.snapshotsApplied - 1).toBe(1);
            expect(host.resyncsServed).toBe(1);
          }
        }
      }
    }
    console.log(rows.join('\n'));
  });

  it('random loss of 5 and 20 % with reordering: every state equal, no snapshot, the frames sent as before', () => {
    const rows = ['one-way ms | loss | fills asked/served/frames | resyncs | stalls/s | frames B/s per guest | fill B/s per guest'];
    for (const delay of [0, 20, 80, 150]) {
      for (const loss of [0.05, 0.2]) {
        const sim = new Sim(delay * 3 + loss * 100);
        sim.addHost();
        const guests = [1, 2, 3].map((i) => sim.addGuest(i, { delay, jitter: delay / 10 + 2, loss, reorder: loss / 2, duplicate: 0 }, 1 + (i - 2) * 0.001));
        sim.run(3_000);
        const start = { frames: sim.traffic.frames.bytes, control: sim.traffic.hostControl.bytes, stalls: guests.map((g) => guestNet(g).stats.stalls) };
        const seconds = 20;
        sim.run(seconds * 1000);
        expect(sim.mismatches()).toEqual([]);
        const host = hostStats(sim);
        const fills = guests.reduce((sum, g) => sum + guestNet(g).stats.fillRequests, 0);
        const resyncs = guests.reduce((sum, g) => sum + guestNet(g).stats.resyncRequests, 0);
        const stalls = guests.reduce((sum, g, i) => sum + guestNet(g).stats.stalls - start.stalls[i]!, 0);
        rows.push(
          [
            delay,
            `${loss * 100}%`,
            `${fills}/${host.fillsServed}/${host.framesFilled}`,
            resyncs,
            (stalls / 3 / seconds).toFixed(2),
            Math.round((sim.traffic.frames.bytes - start.frames) / 3 / seconds),
            Math.round((sim.traffic.hostControl.bytes - start.control) / 3 / seconds),
          ].join(' | '),
        );
        expect(resyncs).toBe(0);
        expect(host.resyncsRefused).toBe(0);
        for (const g of guests) expect(guestNet(g).stats.snapshotsApplied).toBe(1);
      }
    }
    console.log(rows.join('\n'));
  });

  it('eight players: what the host sends with and without dropouts', () => {
    const rates: number[] = [];
    for (const dropouts of [false, true]) {
      const { sim, clients } = perfectLobby(7, { ...PERFECT, delay: 20, jitter: 4 }, 3);
      const start = { frames: sim.traffic.frames.bytes, control: sim.traffic.hostControl.bytes };
      const seconds = 12;
      for (let ms = 0; ms < seconds * 1000; ms += 3_000) {
        if (dropouts) for (const [i, client] of clients.entries()) sim.at(sim.time + i * 400, () => sim.blackout(client, 150));
        sim.run(3_000);
      }
      expect(sim.mismatches()).toEqual([]);
      const frames = (sim.traffic.frames.bytes - start.frames) / seconds;
      const fills = (sim.traffic.hostControl.bytes - start.control) / seconds;
      console.log(`8 players${dropouts ? ', each guest 150 ms lost every 3 s' : ''}: host sends ${Math.round(frames)} B/s of frames, ${Math.round(fills)} B/s of fills; fills served ${hostStats(sim).fillsServed}, resyncs ${hostStats(sim).resyncsServed}`);
      rates.push(frames + fills);
      for (const client of clients) expect(guestNet(client).stats.snapshotsApplied).toBe(1);
    }
    expect(rates[1]!).toBeLessThan(rates[0]! * 1.05);
  });

  it('a guest held behind the host (its snapshot refused) says so after HELD_TICKS, and no longer once it is back', () => {
    const { sim, clients } = perfectLobby(1, { ...PERFECT, delay: 20, jitter: 2 }, 2);
    const client = clients[0]!;
    const net = guestNet(client);
    const host = sim.host.net as LobbyHost;
    for (let i = 0; i < RESYNC_LIMIT; i++) {
      host.receive(client.peer, 'control', encodeResyncRequest('gap'));
      sim.run(300);
    }
    sim.blackout(client, PAST_HISTORY_MS);
    sim.run(PAST_HISTORY_MS);
    while (net.stats.fillRequests === 0) sim.run(5);
    const asked = sim.time;
    let heldAt = -1;
    while (heldAt < 0 && sim.time - asked < 3_000) {
      sim.run(5);
      if (net.held()) heldAt = sim.time;
    }
    expect(net.status()).toBe('running');
    expect(host.stats.resyncsRefused).toBeGreaterThan(0);
    expect(heldAt - asked).toBeGreaterThanOrEqual((HELD_TICKS - 1) * TICK_MS);
    expect(heldAt - asked).toBeLessThanOrEqual((HELD_TICKS + 2) * TICK_MS);
    while (net.held()) sim.run(100);
    expect(net.stats.snapshotsApplied).toBe(2);
    expect(net.status()).toBe('running');
    expect(sim.mismatches()).toEqual([]);
  });
});

// Whether a shown state could have been known when it was shown: from the confirmed tick to the shown one, every
// other slot's code the last confirmed one, the player's own the one it gave (or, with none given, its last
// confirmed one), and no roster change.
function predictable(sim: Sim, shown: Shown): boolean {
  const last = sim.frames.get(shown.confirmed - 1);
  if (!last) return false;
  for (let tick = shown.confirmed; tick < shown.shown; tick++) {
    const frame = sim.frames.get(tick);
    if (!frame || frame.events.length > 0 || frame.race || frame.mask !== shown.confirmedMask) return false;
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      if (!(frame.mask & (1 << slot))) continue;
      const given = shown.given[tick - shown.confirmed]!;
      const expected = slot === shown.own && given >= 0 ? given : last.codes[slot]!;
      if (frame.codes[slot] !== expected) return false;
    }
  }
  return true;
}

// For each tick another player's input or the roster changed at: ms from the host sending its frame to the guest's
// confirmed state passing it (from then on its shown state can be right again), and from the guest first showing that
// tick (wrong unless it guessed) to then.
function changeLatencies(sim: Sim, client: Client, from: number) {
  const records = client.watch!.shown;
  const out = { confirmed: [] as number[], shown: [] as number[] };
  let first = 0;
  let passed = 0;
  for (const [tick, frame] of [...sim.frames].sort((a, b) => a[0] - b[0])) {
    const previous = sim.frames.get(tick - 1);
    const sent = sim.frameSentAt.get(tick)!;
    if (!previous || sent < from) continue;
    const own = (sim.host.net as LobbyHost).slotOf(client.peer);
    let changed = frame.events.length > 0 || frame.race !== null || frame.mask !== previous.mask;
    for (let slot = 0; slot < MAX_PLAYERS && !changed; slot++) changed = slot !== own && (frame.mask & (1 << slot)) !== 0 && frame.codes[slot] !== previous.codes[slot];
    if (!changed) continue;
    while (first < records.length && records[first]!.shown <= tick) first++;
    while (passed < records.length && records[passed]!.confirmed <= tick) passed++;
    if (passed >= records.length || first >= records.length) break;
    out.confirmed.push(records[passed]!.at - sent);
    out.shown.push(records[passed]!.at - records[first]!.at);
  }
  return out;
}

// Every shown state against the host's at its tick, from `from` ms on.
function predictionCheck(sim: Sim, client: Client, from = 0) {
  const watch = client.watch!;
  const out = { shown: 0, right: 0, predictable: 0, replaying: 0, older: 0, wrongPredictable: [] as string[], wrongRuns: [] as number[], appeared: [] as string[], appearedSettled: [] as string[] };
  let wrongSince: number | null = null;
  for (const record of watch.shown) {
    if (record.at < from) continue;
    if (record.shown < record.confirmed) out.older++;
    if (record.shownMask !== record.confirmedMask) out.appeared.push(`at ${record.at}: shown ${record.shownMask} confirmed ${record.confirmedMask}`);
    // Its roster can only be an older confirmed one while a replay of the change is on its way.
    if (record.shownMask !== record.confirmedMask && !record.replaying) out.appearedSettled.push(`at ${record.at}: shown ${record.shownMask} confirmed ${record.confirmedMask}`);
    const host = sim.host.hashes.get(record.shown);
    if (host === undefined) continue;
    out.shown++;
    const right = host === record.hash;
    if (right) out.right++;
    if (!right && wrongSince === null) wrongSince = record.at;
    if (right && wrongSince !== null) {
      out.wrongRuns.push(record.at - wrongSince);
      wrongSince = null;
    }
    if (record.replaying) out.replaying++;
    if (record.sinceSnapshot || record.replaying || !predictable(sim, record)) continue;
    out.predictable++;
    if (!right && out.wrongPredictable.length < 10) out.wrongPredictable.push(`at ${record.at}: confirmed ${record.confirmed} shown ${record.shown}`);
  }
  return out;
}

const code = (input: Partial<typeof NO_INPUT>) => inputCode({ ...NO_INPUT, ...input });
const runs = (ms: number[]) => (ms.length === 0 ? 'none' : `${ms.length}, mean ${(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(0)} ms, max ${Math.max(...ms).toFixed(0)} ms`);

describe('lobby net: prediction', { timeout: 300_000 }, () => {
  it('a guest alone with a host that holds its keys never rewinds, and shows the host\'s state at every tick', () => {
    for (const loss of [0, 0.02]) {
      const sim = new Sim(21 + loss * 100);
      const host = sim.addHost();
      host.held = code({ throttle: 1, steer: 1 });
      const client = sim.addGuest(1, { delay: 80, jitter: 10, loss, reorder: loss / 2, duplicate: 0 });
      sim.watch(client);
      sim.run(3_000);
      const net = guestNet(client);
      const before = { ...net.stats, rewindReasons: { ...net.stats.rewindReasons } };
      sim.run(15_000);
      const check = predictionCheck(sim, client, 3_000);
      const substituted = net.stats.ownSubstituted - before.ownSubstituted;
      console.log(`alone, ${loss * 100}% loss: ${check.right}/${check.shown} shown states right, ${net.stats.rewinds - before.rewinds} rewinds, own inputs replaced ${substituted}, rebases ${net.stats.rebases - before.rebases}`);
      expect(sim.mismatches()).toEqual([]);
      expect(net.stats.rewindReasons.roster - before.rewindReasons.roster).toBe(0);
      expect(net.stats.rewindReasons.snapshot - before.rewindReasons.snapshot).toBe(0);
      // Only an input of its own the host had to replace can be a difference.
      expect(net.stats.rewindReasons.input - before.rewindReasons.input).toBeLessThanOrEqual(substituted);
      if (loss === 0) expect(net.stats.rewinds - before.rewinds).toBe(0);
      expect(check.shown).toBeGreaterThan(15 * 60);
      if (substituted === 0) expect(check.right).toBe(check.shown);
      expect(check.wrongPredictable).toEqual([]);
      expect(check.appeared).toEqual([]);
      expect(net.stats.shownLatencyMax).toBe(0);
    }
  });

  it('a shown state is the confirmed one whenever it could be known, and is right again once a changed input is confirmed', () => {
    const rows: string[] = ['one-way ms | loss | shown states right | could be known | frame sent to confirmed (mean, max ms) | shown wrong for (mean, max ms) | rewinds/s | corrections/s'];
    for (const [delay, loss] of [[20, 0], [80, 0.1], [150, 0.02]] as const) {
      const sim = new Sim(31 + delay);
      sim.addHost();
      const link: LinkConfig = { delay, jitter: delay / 10 + 2, loss, reorder: loss / 2, duplicate: 0.01 };
      const guests = [1, 2, 3].map((i) => sim.addGuest(i, link, 1 + (i - 2) * 0.001));
      for (const guest of guests) sim.watch(guest);
      sim.run(18_000);
      expect(sim.mismatches()).toEqual([]);
      let right = 0;
      let shown = 0;
      let known = 0;
      const confirmedAfter: number[] = [];
      const wrongFor: number[] = [];
      let rewinds = 0;
      let corrections = 0;
      for (const guest of guests) {
        const check = predictionCheck(sim, guest, 3_000);
        expect(check.wrongPredictable).toEqual([]);
        expect(check.appeared).toEqual([]);
        expect(guest.watch!.twice).toBe(0);
        right += check.right;
        shown += check.shown;
        known += check.predictable;
        const changes = changeLatencies(sim, guest, 3_000);
        confirmedAfter.push(...changes.confirmed);
        wrongFor.push(...changes.shown);
        rewinds += guestNet(guest).stats.rewinds;
        corrections += guest.watch!.corrections;
      }
      // A change is in the shown state once its frame is applied: the delay and the playout buffer after it was sent.
      const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
      expect(confirmedAfter.length).toBeGreaterThan(100);
      expect(mean(confirmedAfter)).toBeLessThan(delay + link.jitter + (PLAYOUT_FRAMES + 2) * TICK_MS);
      expect(Math.max(...confirmedAfter)).toBeLessThan(delay + link.jitter + REORDER_MS + (PLAYOUT_FRAMES + 6) * TICK_MS);
      const ms = (list: number[]) => `${mean(list).toFixed(0)}, ${Math.max(...list).toFixed(0)}`;
      rows.push([delay, `${loss * 100}%`, `${((100 * right) / shown).toFixed(1)}%`, `${((100 * known) / shown).toFixed(1)}%`, ms(confirmedAfter), ms(wrongFor), (rewinds / 3 / 18).toFixed(1), (corrections / 3 / 15).toFixed(1)].join(' | '));
    }
    console.log(rows.join('\n'));
  });

  it('replay per call stays within its bound, and the prediction recovers after a stall, a hidden tab and a snapshot', () => {
    const sim = new Sim(41);
    sim.inputChange = { min: 1_000, max: 3_000 };
    sim.addHost();
    const link: LinkConfig = { delay: 150, jitter: 17, loss: 0.02, reorder: 0.01, duplicate: 0 };
    const [stalled, hidden, resynced] = [1, 2, 3].map((i) => sim.addGuest(i, link)) as [Client, Client, Client];
    for (const guest of [stalled, hidden, resynced]) sim.watch(guest);
    sim.run(3_000);
    sim.stall(stalled, 2_000);
    hidden.hidden = true;
    sim.linkDown(resynced, 2_000);
    sim.run(5_000);
    hidden.hidden = false;
    sim.run(6_000);
    expect(sim.mismatches()).toEqual([]);
    expect(guestNet(resynced).stats.snapshotsApplied).toBeGreaterThanOrEqual(2);
    // Catching up after its stall, the confirmed state passed the shown one: it was replaced, never shown older.
    expect(guestNet(stalled).stats.rebases).toBeGreaterThan(0);
    for (const guest of [stalled, hidden, resynced]) {
      const net = guestNet(guest);
      expect(guest.watch!.maxSteps).toBeLessThanOrEqual(MAX_PREDICTED_STEPS_PER_PUMP);
      expect(net.stats.maxHorizon).toBeLessThanOrEqual(MAX_PREDICTION_TICKS);
      expect(guest.watch!.twice).toBe(0);
      const all = predictionCheck(sim, guest, 3_000);
      expect(all.wrongPredictable).toEqual([]);
      expect(all.appeared).toEqual([]);
      expect(all.older).toBe(0);
      expect(guest.watch!.stalePose).toBe(0);
      // Back to showing every predictable state right, its own input on the tick it was sampled.
      const after = predictionCheck(sim, guest, 9_000);
      expect(after.predictable).toBeGreaterThan(after.shown * 0.1);
      expect(net.status()).toBe('running');
      expect(net.shownSlot()).toBe(net.ownSlot());
      console.log(`${guest.peer}: ${all.right}/${all.shown} right, ${all.replaying} while replaying, wrong runs ${runs(all.wrongRuns)}, rewinds ${net.stats.rewinds}, rebases ${net.stats.rebases}, most steps a call ${guest.watch!.maxSteps}, horizon max ${net.stats.maxHorizon}`);
    }
  });

  it('joins, leaves and a full resync while predicting: cars appear and vanish only at confirmed ticks', () => {
    const sim = new Sim(61);
    sim.addHost(0.999);
    const rough: LinkConfig = { delay: 60, jitter: 12, loss: 0.05, reorder: 0.03, duplicate: 0.02 };
    const guests = [1, 2, 3].map((i) => sim.addGuest(i, rough, 1 + (i - 2) * 0.001));
    for (const guest of guests) sim.watch(guest);
    sim.run(3_000);
    const late = sim.addGuest(4, rough);
    sim.watch(late);
    sim.run(2_000);
    sim.leave(guests[2]!);
    sim.run(2_000);
    // A hash that differs: a full resync while it predicts.
    guests[0]!.world.state.cars[0]!.x += 1e-9;
    sim.run(3_000);
    sim.linkDown(guests[1]!, 1_500);
    sim.run(5_000);
    // Only the corrupted guest's ticks before its snapshot differ.
    expect(sim.mismatches().filter((line) => !line.startsWith(guests[0]!.peer))).toEqual([]);
    const corrupted = guests[0]!;
    expect([...corrupted.hashes].filter(([tick]) => tick > corrupted.last - 300).every(([tick, hash]) => sim.host.hashes.get(tick) === hash)).toBe(true);
    expect(guestNet(corrupted).stats.resyncReasons.hash).toBe(1);
    const host = sim.host.net as LobbyHost;
    for (const guest of [guests[0]!, guests[1]!, late]) {
      const net = guestNet(guest);
      const check = predictionCheck(sim, guest, 3_000);
      expect(check.wrongPredictable).toEqual([]);
      expect(check.appeared).toEqual([]);
      expect(guest.watch!.twice).toBe(0);
      expect(net.shownSlots()).toEqual(host.slots);
      expect(net.shownSlot()).toBe(host.slotOf(guest.peer));
      expect(net.stats.rewindReasons.roster).toBeGreaterThanOrEqual(1);
      expect(guest.watch!.rosterChanges).toBeGreaterThanOrEqual(1);
      expect(guest.watch!.stalePose).toBe(0);
    }
    expect(guestNet(guests[0]!).stats.rewindReasons.snapshot).toBeGreaterThanOrEqual(2);
  });
});

// A linked guest's thrown impacts against the host's over the ticks the guest stepped: equal, each once, in order.
function impactCheck(sim: Sim, client: Client) {
  const ticks = [...client.hashes.keys()];
  const first = Math.min(...ticks) - 1;
  const last = Math.max(...ticks) - 1;
  const key = ({ slot, tick, speed }: Hit) => `${tick}:${slot}:${speed}`;
  const expected = sim.hostImpacts.filter((hit) => hit.tick >= first && hit.tick <= last).map(key);
  const thrown = client.thrown.map(key);
  return { expected, thrown, unique: new Set(thrown).size === thrown.length, late: client.thrown.map((hit) => hit.late) };
}
const stats = (list: number[]) => `${(list.reduce((a, b) => a + b, 0) / list.length).toFixed(1)}, ${Math.max(...list)}`;

describe('lobby net: prediction under late inputs', { timeout: 300_000 }, () => {
  it("impacts come from the confirmed steps: each confirmed one thrown once, none other, whatever rewinds happen", () => {
    const rows: string[] = ['scenario | one-way ms | loss | runs | impacts (hard) | rewinds | late against the shown tick (mean, max ticks)'];
    for (const delay of [80, 150]) {
      for (const loss of [0, 0.05]) {
        let impacts = 0;
        let hard = 0;
        let rewinds = 0;
        const late: number[] = [];
        let runs = 0;
        for (const reverse of [100, 116, 120, 124, 132, 140]) {
          for (const forward of [10, 30]) {
            const sim = new Sim(51 + reverse + forward);
            const host = sim.addHost();
            host.held = NO_INPUT_CODE;
            const link: LinkConfig = { delay, jitter: 10, loss, reorder: loss / 2, duplicate: 0 };
            const guests = [1, 2, 3].map((i) => sim.addGuest(i, link));
            const victim = sim.addLinkedGuest(4, link);
            for (const guest of [...guests, victim]) guest.held = NO_INPUT_CODE;
            const driver = guests[1]!;
            // Slot 2 backs north into slot 4's standing car, changing keys just before it hits.
            const start = 3_000;
            driver.script = (ms) => {
              const t = (ms - start) / TICK_MS;
              if (t < 60) return NO_INPUT_CODE;
              if (t < 60 + reverse) return code({ brake: 1 });
              if (t < 60 + reverse + forward) return code({ throttle: 1 });
              return code({ brake: 1 });
            };
            sim.run(start + 5_000);
            const name = `${delay} ms, ${loss * 100}%, back ${reverse}, forward ${forward}`;
            expect(sim.mismatches(), name).toEqual([]);
            expect((sim.host.net as LobbyHost).slotOf(victim.peer), name).toBe(4);
            const check = impactCheck(sim, victim);
            expect(check.thrown, name).toEqual(check.expected);
            expect(check.unique, name).toBe(true);
            const hits = victim.thrown.filter((hit) => (hit.slot === 2 || hit.slot === 4) && hit.speed > 5);
            expect(hits.length, name).toBeGreaterThan(0);
            impacts += check.thrown.length;
            hard += hits.length;
            rewinds += guestNet(victim).stats.rewinds;
            late.push(...hits.map((hit) => hit.late));
            runs++;
          }
        }
        rows.push(['hit by a car that just changed keys', delay, `${loss * 100}%`, runs, `${impacts} (${hard})`, rewinds, stats(late)].join(' | '));
      }
    }
    for (const delay of [20, 80, 150]) {
      const sim = new Sim(71 + delay);
      sim.addHost();
      const link: LinkConfig = { delay, jitter: delay / 10 + 2, loss: 0.02, reorder: 0.01, duplicate: 0.01 };
      [1, 2].forEach((i) => sim.addGuest(i, link));
      const guests = [3, 4].map((i) => sim.addLinkedGuest(i, link));
      sim.run(20_000);
      expect(sim.mismatches()).toEqual([]);
      for (const guest of guests) {
        const check = impactCheck(sim, guest);
        expect(check.thrown.length).toBeGreaterThan(10);
        expect(check.thrown).toEqual(check.expected);
        expect(check.unique).toBe(true);
        rows.push(['random keys', delay, '2%', 1, check.thrown.length, guestNet(guest).stats.rewinds, stats(check.late)].join(' | '));
      }
    }
    console.log(rows.join('\n'));
  });

  it('a snapshot that puts other players in the slots says so for each, as the frames do for joins and leaves', () => {
    const sim = new Sim(81);
    sim.addHost();
    [1, 2].forEach((i) => sim.addGuest(i, { ...PERFECT, delay: 30 }));
    sim.run(2_000);
    const late = sim.addGuest(3, { ...PERFECT, delay: 30 });
    sim.watch(late);
    sim.run(2_000);
    // Three cars already in from its snapshot, then its own join in a frame.
    expect(late.watch!.rosterChanges).toBe(4);
  });

  it('a guest changing keys every tick costs the others at most REPLAY_STEPS_PER_TICK a tick and never starves their prediction', () => {
    const rows: string[] = ['one-way ms | others | steps per local tick | rewinds/s | swaps/s | age of the others\' inputs shown (mean, max ticks) | shown = confirmed | own input late (mean, max ticks)'];
    for (const [delay, togglers] of [[150, 1], [250, 1], [400, 1], [250, 3], [400, 3], [250, 0]] as const) {
      const toggler = togglers > 0;
      const sim = new Sim(77);
      const host = sim.addHost();
      host.held = NO_INPUT_CODE;
      const link: LinkConfig = { delay, jitter: 5, loss: 0.02, reorder: 0.01, duplicate: 0 };
      const victim = sim.addGuest(1, link);
      const others = [2, 3, 4, 5, 6, 7].map((i) => sim.addGuest(i, link));
      victim.script = (ms) => (Math.floor(ms / 700) % 2 ? code({ throttle: 1, steer: 1 }) : code({ brake: 1 }));
      if (toggler) {
        for (const other of others) other.held = NO_INPUT_CODE;
        for (const other of others.slice(0, togglers)) other.script = (ms) => code({ throttle: 1, steer: Math.floor(ms / TICK_MS) % 2 ? 1 : -1 });
      }
      sim.watch(victim);
      sim.run(4_000);
      const net = guestNet(victim);
      const before = { ...net.stats };
      const from = victim.watch!.shown.length;
      sim.run(10_000);
      expect(sim.mismatches()).toEqual([]);
      const records = victim.watch!.shown.slice(from);
      const confirmedShown = records.filter((record) => record.shown === record.confirmed).length;
      const perTick = (net.stats.predictedSteps - before.predictedSteps) / (10_000 / TICK_MS);
      const inputs = net.stats.shownInputs - before.shownInputs;
      const late = (net.stats.shownLatencySum - before.shownLatencySum) / inputs;
      const swaps = (net.stats.swaps - before.swaps) / 10;
      const ages = records.map((record) => record.age);
      const meanAge = ages.reduce((a, b) => a + b, 0) / ages.length;
      rows.push([delay, toggler ? `${togglers} toggling every tick` : '6 on random keys', perTick.toFixed(1), ((net.stats.rewinds - before.rewinds) / 10).toFixed(1), swaps.toFixed(1), `${meanAge.toFixed(1)}, ${Math.max(...ages)}`, `${confirmedShown}/${records.length}`, `${late.toFixed(2)}, ${net.stats.shownLatencyMax}`].join(' | '));
      // Replays finish: the others' inputs in the shown state are never older than a replay or two.
      expect(meanAge).toBeLessThan(40);
      expect(Math.max(...ages)).toBeLessThanOrEqual(MAX_PREDICTION_TICKS);
      if (toggler) expect(swaps).toBeGreaterThan(4);
      expect(perTick).toBeLessThanOrEqual(1.05 + REPLAY_STEPS_PER_TICK);
      expect(confirmedShown).toBeLessThanOrEqual(records.length / 100);
      expect(inputs).toBeGreaterThan(550);
      expect(late).toBeLessThan(0.5);
      expect(net.stats.shownLatencyMax).toBeLessThanOrEqual(3);
    }
    console.log(rows.join('\n'));
  });
});

// Counts the routes really generated into a world's cache (every generation is one entry set), while `on`.
function countGenerations(world: LobbyWorld) {
  const counter = { count: 0, on: true };
  const set = world.routes.set.bind(world.routes);
  world.routes.set = (seed, route) => {
    if (counter.on) counter.count++;
    return set(seed, route);
  };
  return counter;
}

const RACE_SETTINGS: LobbySettings = { ...defaultLobbySettings(3), size: 'small', routeLength: 'short' };
const hostOf = (sim: Sim) => sim.host.net as LobbyHost;
const raceOf = (client: Client) => client.world.state.race;

function runUntil(sim: Sim, done: () => boolean, ms: number) {
  const end = sim.time + ms;
  while (!done() && sim.time < end) sim.run(100);
  return done();
}

// A guest's confirmed race reports equal the host's on every tick it stepped, each once.
function reportCheck(sim: Sim, client: Client): string[] {
  const out: string[] = [];
  for (const [tick, report] of client.confirmedReports) if (sim.host.confirmedReports.get(tick) !== report) out.push(`${tick}: ${report} vs ${sim.host.confirmedReports.get(tick)}`);
  for (const [tick, report] of sim.host.confirmedReports) if (client.steppedTicks.has(tick) && !client.confirmedReports.has(tick)) out.push(`${tick}: missing ${report}`);
  return out;
}

// What one client's shown steps reported for one race: the countdown numbers in order, each slot's gates.
function shownReports(client: Client, race: number) {
  const reports = client.shownReports.filter((report) => report.race === race);
  const gates = (slot: number) => reports.filter((report) => report.kind === 'gate' && report.slot === slot).map((report) => report.value);
  const finished = (slot: number) => reports.filter((report) => report.kind === 'finished' && report.slot === slot).map((report) => report.value);
  const countdown = reports.filter((report) => report.kind === 'countdown');
  return { countdown: countdown.map((report) => report.value), countdownTicks: countdown.map((report) => report.tick), gates, finished };
}

// The race ops in the frames a guest applied.
const raceOps = (sim: Sim, client: Client) => [...sim.frames.values()].filter((frame) => frame.race && client.steppedTicks.has(frame.tick)).length;

describe('lobby net: races', { timeout: 120_000 }, () => {
  it('a race over a rough network: every state equal through starts, the countdown, gates, finishes, joins, a leaver and ends', () => {
    const sim = new Sim(91, RACE_SETTINGS);
    sim.addHost();
    const links: LinkConfig[] = [
      PERFECT,
      { delay: 80, jitter: 10, loss: 0.05, reorder: 0.03, duplicate: 0.02 },
      { delay: 150, jitter: 17, loss: 0.1, reorder: 0.05, duplicate: 0.02 },
    ];
    const guests = links.map((link, i) => sim.addGuest(i + 1, link, 1 + (i - 1) * 0.001));
    for (const client of [sim.host, ...guests]) sim.drive(client);
    for (const guest of guests) sim.watch(guest);
    const host = hostOf(sim);
    sim.run(2_000);
    expect(host.endRace()).toBe(false); // nothing to end
    expect(host.startRace()).toBe(true);
    expect(host.startRace()).toBe(false); // one already scheduled
    sim.run(500);
    expect(host.startRace()).toBe(false); // within MIN_RACE_START_GAP of it
    const first = raceOf(sim.host)!;
    expect(first.racers.map(Boolean)).toEqual([true, true, true, true, false, false, false, false]);
    // After go the player's own input is in its shown car on the tick it was sampled.
    sim.run(3_500);
    expect(raceOf(sim.host)!.phase).toBe('running');
    const atGo = guests.map((guest) => ({ ...guestNet(guest).stats }));
    sim.run(6_500);
    for (const [i, guest] of guests.entries()) {
      const stats = guestNet(guest).stats;
      expect(stats.shownInputs - atGo[i]!.shownInputs).toBeGreaterThan(6 * 55);
      expect((stats.shownLatencySum - atGo[i]!.shownLatencySum) / (stats.shownInputs - atGo[i]!.shownInputs)).toBeLessThan(0.01);
    }
    // Through the race a guest stalls and another's tab is hidden for a while.
    sim.stall(guests[0]!, 500);
    guests[1]!.hidden = true;
    sim.run(3_000);
    guests[1]!.hidden = false;
    expect(runUntil(sim, () => raceOf(sim.host)!.phase === 'ended', 90_000)).toBe(true);
    sim.run(1_000);
    // Ended because every racer finished.
    const ended = raceOf(sim.host)!;
    expect(ended.endTick).toBe(Math.max(...ended.racers.map((racer) => racer?.finishTick ?? 0)));
    const results = [0, 1, 2, 3].map((slot) => racerTicks(ended, slot));
    expect(results.every((ticks) => ticks !== null)).toBe(true);
    // A guest joining after the end starts from a snapshot with the race and who raced, and is no racer.
    const after = sim.addGuest(4, { ...PERFECT, delay: 40, jitter: 5 });
    sim.watch(after);
    sim.run(1_500);
    for (const client of [...guests, after]) {
      expect(raceOf(client), client.peer).toEqual(ended);
      expect(guestNet(client).racePeers).toEqual(host.racePeers);
    }
    expect(host.racePeers).toEqual([...[0, 1, 2, 3].map(peer), null, null, null, null]);
    expect(host.slotOf(after.peer)).toBe(4);
    expect(ended.racers[4]).toBe(null);

    // A second race: a guest joins in its countdown, a racer leaves, a guest takes its slot mid-race.
    expect(host.startRace()).toBe(true);
    sim.run(RACE_LEAD * TICK_MS + 1_000);
    const second = raceOf(sim.host)!;
    expect(second.startTick).toBeGreaterThan(ended.endTick);
    expect(second.phase).toBe('countdown');
    const inCountdown = sim.addGuest(5, { ...PERFECT, delay: 60, jitter: 6 });
    sim.watch(inCountdown);
    sim.run(5_000);
    sim.leave(guests[1]!);
    sim.run(3_000);
    const midRace = sim.addGuest(6, { ...PERFECT, delay: 30, jitter: 4 });
    sim.watch(midRace);
    sim.run(3_000);
    expect(host.slotOf(inCountdown.peer)).toBe(5);
    expect(host.slotOf(midRace.peer)).toBe(2); // the leaver's slot, which is still its racer's
    const running = raceOf(sim.host)!;
    expect(running.phase).toBe('running');
    expect(running.racers[2]!.left).toBe(true);
    expect(running.racers[5]).toBe(null);
    expect(host.racePeers[2]).toBe(guests[1]!.peer);
    for (const client of [guests[0]!, guests[2]!, after, inCountdown, midRace]) {
      expect(guestNet(client).racePeers, client.peer).toEqual(host.racePeers);
      expect(guestNet(client).status()).toBe('running');
    }
    // A start while it runs replaces it; the host then ends that one.
    expect(host.startRace()).toBe(true);
    sim.run(4_000);
    const third = raceOf(sim.host)!;
    expect(third.startTick).toBeGreaterThan(second.startTick);
    expect(third.racers.map(Boolean)).toEqual([true, true, true, true, true, true, false, false]);
    expect(host.racePeers[2]).toBe(midRace.peer);
    expect(host.endRace()).toBe(true);
    sim.run(1_000);
    expect(raceOf(sim.host)!.phase).toBe('ended');
    expect(raceOf(sim.host)!.endTick).toBe(third.startTick + Math.round(4_000 / TICK_MS));
    sim.run(1_000);

    expect(sim.mismatches()).toEqual([]);
    const present = [guests[0]!, guests[2]!, after, inCountdown, midRace];
    for (const client of present) {
      const net = guestNet(client);
      expect(raceOf(client), client.peer).toEqual(raceOf(sim.host));
      expect(net.racePeers).toEqual(host.racePeers);
      expect(reportCheck(sim, client), client.peer).toEqual([]);
      const check = predictionCheck(sim, client, 3_000);
      expect(check.wrongPredictable, client.peer).toEqual([]);
      expect(check.appearedSettled, client.peer).toEqual([]);
      expect(client.watch!.twice).toBe(0);
      expect(client.watch!.stalePose).toBe(0);
      // A race operation is one rewind at most.
      expect(net.stats.rewindReasons.race).toBeLessThanOrEqual(raceOps(sim, client));
      expect(net.stats.routeGenerations).toBeLessThanOrEqual(3);
      expect(net.stats.routesRefused).toBe(0);
    }
    // Shown reports: each countdown number once and in order, each own gate once and in order, each finish once.
    const hostFirst = shownReports(sim.host, first.startTick);
    expect(hostFirst.countdown).toEqual([3, 2, 1, 0]);
    for (const [i, client] of [guests[0]!, guests[2]!].entries()) {
      const slot = [1, 3][i]!;
      const shown = shownReports(client, first.startTick);
      expect(shown.countdown, client.peer).toEqual([3, 2, 1, 0]);
      // 2, 1 and go on the tick they show, as the host's.
      expect(shown.countdownTicks.slice(1)).toEqual(hostFirst.countdownTicks.slice(1));
      expect(shown.gates(slot)).toEqual(hostFirst.gates(slot));
      expect(shown.finished(slot).length).toBe(1);
    }
    expect(shownReports(after, first.startTick).countdown).toEqual([]);
    expect(shownReports(inCountdown, second.startTick).countdown).toEqual([1, 0]);
    // Results from the confirmed state: each finish reported once, the host's.
    const finishes = [...sim.host.confirmedReports.values()].filter((report) => report.startsWith(`${first.startTick}:`) && report.includes('finished'));
    expect(finishes.join(' ').match(/finished/g)!.length).toBe(4);
    for (const client of [guests[0]!, guests[2]!]) {
      expect([...client.confirmedReports.values()].filter((report) => report.startsWith(`${first.startTick}:`) && report.includes('finished'))).toEqual(finishes);
    }
  });
});

describe('lobby net: race prediction and bounds', { timeout: 120_000 }, () => {
  it('a start and an end are one rewind each, the shown race on time from the countdown on, and reports once', () => {
    for (const [delay, loss] of [[80, 0.02], [150, 0]] as const) {
      const sim = new Sim(93 + delay, RACE_SETTINGS);
      sim.addHost().held = NO_INPUT_CODE;
      const link: LinkConfig = { delay, jitter: delay / 10 + 2, loss, reorder: loss / 2, duplicate: 0.01 };
      const guests = [1, 2].map((i) => sim.addGuest(i, link));
      for (const guest of guests) {
        guest.held = NO_INPUT_CODE;
        sim.watch(guest);
      }
      sim.run(2_000);
      const before = guests.map((guest) => guestNet(guest).stats.rewinds);
      const host = hostOf(sim);
      expect(host.startRace()).toBe(true);
      sim.run(5_000);
      expect(raceOf(sim.host)!.phase).toBe('running');
      expect(host.endRace()).toBe(true);
      sim.run(2_000);
      const race = raceOf(sim.host)!;
      expect(race.phase).toBe('ended');
      expect(sim.mismatches()).toEqual([]);
      const hostReports = shownReports(sim.host, race.startTick);
      expect(hostReports.countdown).toEqual([3, 2, 1, 0]);
      for (const guest of guests) {
        const net = guestNet(guest);
        expect(net.stats.rewinds - before[guests.indexOf(guest)]!).toBe(2);
        expect(net.stats.rewindReasons.race).toBe(2);
        const check = predictionCheck(sim, guest, 2_000);
        expect(check.wrongPredictable).toEqual([]);
        expect(check.appeared).toEqual([]);
        // Wrong only where a start or an end wasn't confirmed yet, or its replay was still on its way.
        const near = (tick: number, at: number) => tick >= at && tick <= at + net.stats.maxHorizon + REPLAY_STEPS_PER_TICK;
        const wrong = guest.watch!.shown.filter((record) => record.at >= 2_000 && sim.host.hashes.has(record.shown) && sim.host.hashes.get(record.shown) !== record.hash);
        expect(wrong.length).toBeGreaterThan(0);
        expect(wrong.filter((record) => !near(record.shown, race.startTick) && !near(record.shown, race.endTick)).map((record) => record.shown)).toEqual([]);
        const shown = shownReports(guest, race.startTick);
        expect(shown.countdown).toEqual([3, 2, 1, 0]);
        // 3 when the start is confirmed, 2, 1 and go on their tick.
        expect(shown.countdownTicks[0]).toBe(race.startTick + 1);
        expect(shown.countdownTicks.slice(1)).toEqual(hostReports.countdownTicks.slice(1));
        expect(reportCheck(sim, guest)).toEqual([]);
        expect(guest.confirmedReports.get(race.endTick)).toBe(`${race.startTick}: ended`);
        expect(net.stats.routeGenerations).toBe(1);
        console.log(`${delay} ms: ${check.right}/${check.shown} shown states right, rewinds ${net.stats.rewinds}, horizon max ${net.stats.maxHorizon}`);
      }
    }
  });

  it('an honest host starting as often as it may: no start or snapshot held for the route budget, no frame resync', () => {
    const sim = new Sim(101, RACE_SETTINGS);
    sim.addHost();
    const lossy = (delay: number): LinkConfig => ({ delay, jitter: delay / 10 + 2, loss: 0.05, reorder: 0.03, duplicate: 0.01 });
    const guests = [sim.addGuest(1, lossy(80)), sim.addGuest(2, lossy(250)), sim.addGuest(3, lossy(80))];
    const host = hostOf(sim);
    sim.run(2_000);
    let starts = 0;
    for (let t = 0; t < 30_000; t += 20) {
      if (host.startRace()) starts++;
      if (t === 4_000) sim.stall(guests[0]!, 3_000);
      if (t === 12_000) sim.stall(guests[1]!, 9_000);
      if (t === 20_000) guests[2]!.hidden = true;
      if (t === 25_000) guests[2]!.hidden = false;
      sim.run(20);
    }
    sim.run(4_000);
    expect(starts).toBeGreaterThanOrEqual(Math.floor(30_000 / ((MIN_RACE_START_GAP + RACE_LEAD) * TICK_MS)));
    expect(sim.mismatches()).toEqual([]);
    for (const guest of guests) {
      const net = guestNet(guest);
      expect(net.status(), guest.peer).toBe('running');
      expect(net.stats.routesRefused, guest.peer).toBe(0);
      expect(net.stats.resyncReasons.frame, guest.peer).toBe(0);
      expect(raceOf(guest)).toEqual(raceOf(sim.host));
      expect(net.racePeers).toEqual(host.racePeers);
    }
    console.log(`honest starts: ${starts} in 30 s; resync requests ${guests.map((guest) => guestNet(guest).stats.resyncRequests).join('/')}`);
  });

  it('a hostile host: starts without a route, a start every frame, snapshots of races that can not be; bounded and recovered', () => {
    const sim = new Sim(97, RACE_SETTINGS);
    sim.addHost();
    const client = sim.addGuest(1, { ...PERFECT, delay: 30, jitter: 3 });
    sim.run(2_000);
    const guest = guestNet(client);
    const hostPeer = sim.host.peer;
    const host = hostOf(sim);
    const forgeAt = () => guest.tick()! + guest.buffered();
    const frameAt = (tick: number, race: Frame['race']): Frame => ({ tick, events: [], race, mask: 0b11, codes: lobbyInputs(), hash: null });
    // frameFits refuses seeds that aren't uint32 and needs no route for them.
    for (const seed of [-1, 1.5, 2 ** 32, NaN]) expect(frameFits(client.world, guest.slots, frameAt(guest.tick()!, { kind: 'start', seed }))).toBe(false);
    expect(frameFits(client.world, guest.slots, frameAt(guest.tick()!, { kind: 'end' }))).toBe(false); // no race
    // A start its world has no route for: a frame that doesn't fit, a resync, never a throw.
    client.world.routes.set(123, null);
    let tick = forgeAt();
    guest.receive(hostPeer, 'inputs', encodeFramesPacket(tick, [encodeFrame(frameAt(tick, { kind: 'start', seed: 123 }))], 0));
    sim.run(1_000);
    expect(guest.stats.resyncReasons.frame).toBe(1);
    expect(guest.status()).toBe('running');
    expect(raceOf(client)).toBe(null);
    // A start in every frame, each with another seed, and a snapshot with another race in every message.
    const started = performance.now();
    const generated = countGenerations(client.world);
    const local = Math.floor(sim.now(client) / TICK_MS);
    let snapshots = 0;
    for (let i = 0; i < 180; i++) {
      tick = forgeAt();
      const frames = Array.from({ length: 8 }, (_, k) => encodeFrame(frameAt(tick + k, { kind: 'start', seed: 1000 + i * 8 + k })));
      guest.receive(hostPeer, 'inputs', encodeFramesPacket(tick, frames, 0));
      const state = structuredClone(client.world.state) as LobbyState;
      state.race = { seed: 50_000 + i, phase: 'countdown', startTick: state.tick, endTick: NO_TICK, racers: state.cars.map((car) => (car ? { nextGate: 0, finishTick: NO_TICK, left: false } : null)) };
      guest.receive(hostPeer, 'control', encodeSnapshot({ digest: settingsDigest(client.world), slots: [...guest.slots], racePeers: [...guest.slots], state }));
      snapshots++;
      sim.run(16);
    }
    const seconds = (Math.floor(sim.now(client) / TICK_MS) - local) / 60;
    const cost = performance.now() - started;
    console.log(`hostile starts: ${generated.count} routes generated in ${seconds.toFixed(1)} s, ${guest.stats.routesRefused} held, ${snapshots} snapshots, ${cost.toFixed(0)} ms`);
    expect(generated.count).toBeLessThanOrEqual(ROUTE_BURST + Math.ceil((seconds * 1000) / ROUTE_REFILL_MS));
    expect(guest.stats.routesRefused).toBeGreaterThan(0);
    expect(client.world.routes.size).toBeLessThanOrEqual(4);
    // A joiner waiting for its first snapshot (its link not up yet) gets snapshots of races no step reaches, who-raced
    // lists that don't fit, and races its world can't hold (a seed with no route there, a gate past the route's).
    const joiner = sim.addGuest(2, { ...PERFECT, delay: 30, jitter: 3 });
    sim.linkDown(joiner, 1_000);
    const fresh = guestNet(joiner);
    const base = structuredClone(host.world.state) as LobbyState;
    const racers = base.cars.map((car) => (car ? { nextGate: 0, finishTick: NO_TICK, left: false } : null));
    const race = (fields: Partial<LobbyRace>): LobbyRace => ({ seed: 7, phase: 'running', startTick: base.tick - COUNTDOWN_TICKS - 10, endTick: NO_TICK, racers: structuredClone(racers), ...fields });
    const pastGates = race({});
    pastGates.racers[1] = { nextGate: 200, finishTick: NO_TICK, left: false };
    joiner.world.routes.set(77, null);
    const nobody = Array.from({ length: MAX_PLAYERS }, () => null);
    const forged: [string, LobbyState, (string | null)[], boolean][] = [
      ['running before go', { ...base, race: race({ startTick: base.tick - 10 }) }, [...host.slots], false],
      ['who raced missing', { ...base, race: race({}) }, [host.slots[0]!, ...nobody.slice(1)], false],
      ['a racer in the race with another player', { ...base, race: race({}) }, [host.slots[1]!, host.slots[0]!, ...nobody.slice(2)], false],
      ['who raced without a race', base, [...host.slots], false],
      ['no route there', { ...base, race: race({ seed: 77 }) }, [...host.slots], true],
      ['a gate past the route', { ...base, race: pastGates }, [...host.slots], true],
    ];
    const joinerGenerations = countGenerations(joiner.world);
    for (const [name, state, racePeers, decodes] of forged) {
      const bytes = encodeSnapshot({ digest: settingsDigest(joiner.world), slots: [...host.slots], racePeers, state });
      expect(decodeSnapshot(bytes).ok, name).toBe(decodes);
      joinerGenerations.on = false;
      expect(decodeSnapshot(bytes, joiner.world).ok, name).toBe(false);
      joinerGenerations.on = true;
      fresh.receive(hostPeer, 'control', bytes);
    }
    const duplicate = encodeSnapshot({ digest: 0, slots: [...host.slots], racePeers: [host.slots[0]!, host.slots[0]!, ...nobody.slice(2)], state: { ...base, race: race({}) } });
    expect(decodeSnapshot(duplicate).ok).toBe(false);
    expect(fresh.stats.badPackets).toBe(forged.length);
    expect(fresh.stats.snapshotsApplied).toBe(0);
    expect(joinerGenerations.count).toBe(0); // seed 7's was cached by the test's own decode above
    for (const net of [guest, fresh]) expect(net.stats.caught).toBe(0);
    // The host behaves again: the guest recovers and stays with it, through a real race (once the resync window the
    // forged storm's requests used up at the real host has passed).
    sim.run(RESYNC_WINDOW * TICK_MS + 3_000);
    expect(host.startRace()).toBe(true);
    sim.run(5_000);
    for (const each of [client, joiner]) {
      expect(guestNet(each).status()).toBe('running');
      expect(raceOf(each)).toEqual(raceOf(sim.host));
      expect(guestNet(each).racePeers).toEqual(host.racePeers);
      const last = Math.max(...each.hashes.keys());
      const recent = [...each.hashes].filter(([t]) => t > last - 300);
      expect(recent.every(([t, hash]) => sim.host.hashes.get(t) === hash)).toBe(true);
    }
    expect(guestNet(joiner).ownSlot()).toBe(2);
    expect(raceOf(joiner)!.racers[2]).not.toBe(null);
    expect(cost).toBeLessThan(3_000);
  });

  it('a finish and an end a snapshot jumps over still reach the screen through raceConfirmed', () => {
    const lobby = () => {
      const sim = new Sim(103, RACE_SETTINGS);
      sim.addHost();
      sim.drive(sim.host);
      const guest = sim.addLinkedGuest(1, { delay: 40, jitter: 4, loss: 0, reorder: 0, duplicate: 0 });
      guest.held = NO_INPUT_CODE;
      sim.run(1_000);
      expect(hostOf(sim).startRace()).toBe(true);
      return { sim, guest };
    };
    // The same run twice: the first finds when the host finishes.
    const twin = lobby().sim;
    expect(runUntil(twin, () => (raceOf(twin.host)?.racers[0]?.finishTick ?? NO_TICK) !== NO_TICK, 120_000)).toBe(true);
    const { sim, guest } = lobby();
    const host = hostOf(sim);
    sim.run(twin.time - sim.time - 1_500);
    // Its link down over the host's finish, then over the host's end.
    sim.linkDown(guest, 3_000);
    sim.run(1_600);
    expect(raceOf(sim.host)!.racers[0]!.finishTick).not.toBe(NO_TICK);
    const finish = raceOf(sim.host)!.racers[0]!.finishTick;
    sim.run(4_000);
    const afterFinish = guest.raceConfirmed.filter((call) => call.restored && call.race?.racers[0]?.finishTick === finish);
    expect(afterFinish.length).toBeGreaterThan(0);
    // The finish's step itself was jumped over.
    expect(guest.raceConfirmed.some((call) => !call.restored && call.tick === finish)).toBe(false);
    sim.linkDown(guest, 3_000);
    sim.run(500);
    expect(host.endRace()).toBe(true);
    sim.run(5_000);
    expect(raceOf(sim.host)!.phase).toBe('ended');
    const ended = guest.raceConfirmed.filter((call) => call.race?.phase === 'ended');
    expect(ended.length).toBeGreaterThan(0);
    expect(ended[0]!.restored).toBe(true);
    expect(ended[0]!.race).toEqual(raceOf(sim.host));
    expect(guestNet(guest).stats.snapshotsApplied).toBeGreaterThanOrEqual(3);
    expect(sim.mismatches()).toEqual([]);
  });

  it('a race ends by its grace after the first finish, every state equal', () => {
    const sim = new Sim(99, RACE_SETTINGS);
    sim.addHost().held = NO_INPUT_CODE; // the host's racer stays on the grid
    const guest = sim.addGuest(1, { delay: 20, jitter: 4, loss: 0.02, reorder: 0.01, duplicate: 0 });
    sim.drive(guest);
    sim.run(1_000);
    expect(hostOf(sim).startRace()).toBe(true);
    expect(runUntil(sim, () => raceOf(sim.host)?.phase === 'ended', 150_000)).toBe(true);
    sim.run(500);
    const race = raceOf(sim.host)!;
    expect(race.racers[1]!.finishTick).toBeGreaterThan(0);
    expect(race.racers[0]!.finishTick).toBe(NO_TICK);
    expect(race.endTick).toBe(race.racers[1]!.finishTick + LOBBY_RACE_GRACE);
    expect(raceOf(guest)).toEqual(race);
    expect(sim.mismatches()).toEqual([]);
    expect(reportCheck(sim, guest)).toEqual([]);
  });
});
