import { NO_INPUT } from './carInput.ts';
import { TICKS_PER_SECOND } from './clock.ts';
import { inputCode, isInputCode } from './inputLog.ts';
import { clearRaceEvents, lobbyRaceEvents, type LobbyRaceEvents } from './lobbyRace.ts';
import { MAX_PLAYERS, serialiseLobbySettings } from './lobbySettings.ts';
import {
  addCar,
  copyLobbyWorld,
  createLobbyWorld,
  decodeLobbyState,
  encodeLobbyState,
  endLobbyRace,
  hashLobbyState,
  lobbyInputs,
  lobbyRoute,
  lobbyStateFits,
  MAX_LOBBY_STATE_BYTES,
  MAX_LOBBY_TICK,
  MAX_ROUTE_SEED,
  removeCar,
  restoreLobbyState,
  startLobbyRace,
  stepLobbyWorld,
  type LobbyState,
  type LobbyWorld,
} from './lobbyWorld.ts';

// The lobby simulation over the links: a star through the host. The host is the sequencer: every tick it builds one
// frame (each slot's input code, the roster events and the race start or end taking effect that tick, now and then
// the state hash), steps its
// world with it and sends it to every guest with the frames before it. Guests send the host their inputs for coming
// ticks and apply the frames strictly in tick order, each once; a gap, a hash that differs or a frame that doesn't
// fit makes them ask for a snapshot. Pure: the clock, the input and the transport are given, so N clients run in
// Node over a simulated network. Everything received is untrusted and parsed with bounds; nothing here throws on it.

export const LOBBY_NET_VERSION = 3; // in every message; another one is refused
export const TICK_MS = 1000 / TICKS_PER_SECOND;
export const MAX_PACKET_BYTES = 1_200; // the mesh's inputs channel limit (MAX_INPUTS_BYTES)
export const MAX_CONTROL_MESSAGE_BYTES = 16_384; // and its control channel's

export const FRAME_REDUNDANCY = 8; // frames per packet in steady play: up to 7 lost packets in a row cost nothing
// A guest's input packet carries every code its last INPUT_REDUNDANCY packets gave (8 at 60 frames a second, more
// on a slow page, at most MAX_INPUT_COUNT), the newest last: up to 7 lost packets in a row cost nothing.
export const INPUT_REDUNDANCY = 8;
export const HASH_EVERY = 30; // ticks between hashes in the frames (twice a second)
export const JOIN_LEAD = 6; // ticks from the host deciding a join to the frame it takes effect in
export const RACE_LEAD = JOIN_LEAD; // and a race start or end
export const RACE_SEED_TRIES = 10; // route seeds the host tries for a start
// World ticks from one race start to the next at least: the host schedules none closer and a guest takes none.
export const MIN_RACE_START_GAP = 3 * TICKS_PER_SECOND;
// Routes a guest generates for seeds from the host (up to 30 ms each on the worst city): ROUTE_BURST at once, one more
// every ROUTE_REFILL_MS of its clock (three times the fastest honest start rate). A start or snapshot past it waits,
// held, until there is one; a seed the guest knows costs nothing.
export const ROUTE_BURST = 3;
export const ROUTE_REFILL_MS = 1_000;
export const ROSTER_POLL_TICKS = 6; // the host reads the members and their links this often
export const LINK_GRACE_TICKS = 5 * TICKS_PER_SECOND; // a guest whose link is down this long loses its car
export const MAX_HOST_TICKS_PER_PUMP = 2 * TICKS_PER_SECOND; // a late host catches up at most this much per call
export const MAX_HOST_DEBT_TICKS = 10 * TICKS_PER_SECOND; // a host further behind its clock skips the rest
export const HOST_INPUT_DELAY = 0; // ticks; the host's own input goes into the frame it is sampled for
// Packets of a pump that built more frames than this and STALL_PACE times the host's usual carry no margin: a late
// host's burst says nothing of the lead, a slow host's every pump does.
export const ON_TIME_FRAMES = 2;
export const BURST_REPEAT = 3;
// Guests: a playout buffer of PLAYOUT_FRAMES frames ahead of the one applied, kept by applying 2 or 0 frames on a
// tick now and then; further behind than CATCH_UP_EXCESS it applies up to MAX_FRAMES_PER_TICK a tick.
export const PLAYOUT_FRAMES = 2;
export const PLAYOUT_GAIN = 1 / TICKS_PER_SECOND; // per tick, per frame off the target
export const CATCH_UP_EXCESS = 12;
export const MAX_FRAMES_PER_TICK = 8;
export const MAX_LOCAL_TICKS_PER_PUMP = 10; // a guest's own clock drops the rest after a stall
export const FRAME_BUFFER = 512; // frames a guest keeps ahead of the one it applies (8.5 s)
export const FRAME_HISTORY = 256; // encoded frames the host keeps for redundancy, catch-up bursts and fills (4.3 s)
// Fill: a guest whose next frame is missing while one FILL_AFTER past it came (no steady packet carries it again) asks
// the host for the frames it misses, at most MAX_FILL_FRAMES from the first; the same range again only after
// FILL_REQUEST_GAP. The host sends the ones it still keeps on the control channel (reliable), within FILL_BYTES_LIMIT
// per FILL_WINDOW of its ticks per guest; a gap older than its history is answered as a resync request, with a
// snapshot within its limits. Until the frames asked for are played out, the guest catches up at once and aims its
// inputs from the newest frame seen, and margins say nothing of its lead.
export const FILL_AFTER = FRAME_REDUNDANCY;
export const MAX_FILL_FRAMES = 255;
export const FILL_REQUEST_GAP = TICKS_PER_SECOND; // over a round trip at 400 ms one way: an answer is waited for
// A gap longer than this is answered with a snapshot while the resync limits would allow one (a snapshot catches up at
// once, a fill steps every frame); otherwise, and always for a shorter one, it is filled.
export const FILL_SNAPSHOT_FRAMES = TICKS_PER_SECOND / 2; // at least GAP_TICKS, so the guest takes it unasked
export const FILL_BYTES_LIMIT = 8_192;
export const FILL_WINDOW = TICKS_PER_SECOND;
// A guest behind and waiting for an answer this long since its first request says so (`held`).
export const HELD_TICKS = TICKS_PER_SECOND;
// Input lead: a guest aims its input at the frame `lead` ticks after the one it applies next. The host tells it in
// every packet how far ahead of the newest frame its newest input was (the margin); the guest keeps the smallest
// margin of each LEAD_WINDOW at TARGET_MARGIN: up at once when under, down by half the excess when over by more than
// LEAD_SLACK.
export const START_LEAD = 12;
export const MIN_LEAD = 1;
export const MAX_LEAD = 120;
export const TARGET_MARGIN = 2;
export const LEAD_SLACK = 2;
export const LEAD_WINDOW = TICKS_PER_SECOND;
export const LEAD_SETTLE = TICKS_PER_SECOND / 2; // margins right after a change still show the old lead
const PERSISTENT_LATE_WINDOWS = 2;
const ACQUIRE_TICKS = 8;
const NO_MARGIN = -128; // the host has no input from this guest yet
// Margins are sent clamped to ±MARGIN_LIMIT. One at the clamp says neither which input it is about (`leadFrom`) nor a
// lead that could be taken (MAX_LEAD is less), so it isn't counted: after a long outage it was about the inputs from
// before it and took the lead to MAX_LEAD.
const MARGIN_LIMIT = 127;
const INPUT_RING = 256;
export const MAX_INPUT_AHEAD = 180; // ticks past the next frame the host takes inputs for
export const MAX_INPUT_COUNT = 64;
// Resync: a guest asks when a frame came past its buffer, when a hash or a frame doesn't fit its state, when packets
// come but none it can use, or after SNAPSHOT_WAIT local ticks without a snapshot to start from (a gap it asks to be
// filled, above); it asks at most once per RESYNC_REQUEST_GAP. The host answers one request per RESYNC_MIN_GAP, at most
// RESYNC_LIMIT per RESYNC_WINDOW per guest, and ignores the rest: a guest that keeps asking waits, held, until the
// window ends. Unasked it takes only a snapshot GAP_TICKS past its state while its next frame is missing.
export const GAP_TICKS = FRAME_REDUNDANCY + 8;
export const SNAPSHOT_WAIT = TICKS_PER_SECOND / 2;
export const RESYNC_REQUEST_GAP = TICKS_PER_SECOND / 2;
export const RESYNC_MIN_GAP = TICKS_PER_SECOND / 4;
export const RESYNC_LIMIT = 10;
export const RESYNC_WINDOW = 60 * TICKS_PER_SECOND;
export const STUCK_TICKS = 2 * TICKS_PER_SECOND; // packets arriving but no usable frame this long: resync
// A guest sent another city's snapshot waits for the host's settings to rebuild on (its join is then asked on the same
// link) or for a snapshot of its city (the host back on it joins it with one), asking only once per this many local
// ticks meanwhile: at most 4 a window, so the host's RESYNC_LIMIT always has room for the join after the rebuild.
export const OTHER_CITY_REQUEST_GAP = 15 * TICKS_PER_SECOND;
// Hello: a guest says it is there as soon as its link to the host is open, again every HELLO_EVERY local ticks until
// its first frame or snapshot, so a host whose timers are throttled (a hidden tab, alone) is woken by the message and
// polls, schedules the join and sends the snapshot at once. The host acts on one per HELLO_MIN_GAP ticks of its clock.
export const HELLO_EVERY = TICKS_PER_SECOND / 2;
export const HELLO_MIN_GAP = ROSTER_POLL_TICKS;
// A guest's call with more local ticks due than STALLED_TICKS and STALL_PACE times its usual is a stall of its own; a
// page that is merely slow is not. The usual (`pace`, host and guest) is smoothed by PACE_GAIN over the calls that
// run any tick.
const STALLED_TICKS = 3;
const STALL_PACE = 2;
const PACE_GAIN = 1 / 8;
// Prediction (rollback): besides the confirmed state a guest shows a predicted one at its present tick (the newest it
// gave its own input for): the confirmed state stepped on with its own inputs and every other car's last confirmed
// one. A frame that differs from what was predicted for its tick replays it from the confirmed state. It runs at most
// MAX_PREDICTION_TICKS ahead of the confirmed state, and one call steps it at most MAX_PREDICTED_STEPS_PER_PUMP
// ticks. The shown prediction steps on first; a replay runs beside it on REPLAY_STEPS_PER_TICK steps a local tick (up
// to REPLAY_BURST saved), always runs to the present tick and is swapped in, and a difference found meanwhile is
// replayed after it.
export const MAX_PREDICTION_TICKS = 90;
export const MAX_PREDICTED_STEPS_PER_PUMP = 30;
export const REPLAY_STEPS_PER_TICK = 6;
export const REPLAY_BURST = MAX_PREDICTED_STEPS_PER_PUMP;

const FRAMES_MESSAGE = 1;
const INPUTS_MESSAGE = 2;
const RESYNC_MESSAGE = 3;
const SNAPSHOT_MESSAGE = 4;
const HELLO_MESSAGE = 5;
const FILL_MESSAGE = 6;
const FILL_BYTES = 7; // type, version, first tick u32, count
const FRAMES_HEADER = 8; // type, version, first tick u32, count, margin i8
const INPUTS_HEADER = 7; // type, version, newest tick u32, count
const SNAPSHOT_HEADER = 7; // type, version, settings digest u32, slot mask
const PEER_BYTES = 8;
const HASH_FLAG = 1;
const EVENTS_FLAG = 2;
const START_FLAG = 4;
const END_FLAG = 8;
const ADD_BIT = 0x80;
const SLOT_BITS = 0x07;
const MAX_EVENTS = 2 * MAX_PLAYERS;
const MAX_FRAMES_PER_PACKET = 255;
const NO_INPUT_CODE = inputCode(NO_INPUT);
const PEER_ID = /^[0-9a-f]{16}$/;
const ALL_SLOTS = (1 << MAX_PLAYERS) - 1;

export const RESYNC_REASONS = ['join', 'gap', 'hash', 'frame', 'behind', 'stuck'] as const;
export type ResyncReason = (typeof RESYNC_REASONS)[number];

export interface RosterEvent {
  slot: number;
  peer: string | null; // the player whose car joins the slot; null removes the slot's car
}

export type RaceOp = { kind: 'start'; seed: number } | { kind: 'end' };

export interface Frame {
  tick: number; // the state's tick it is applied to
  events: RosterEvent[]; // applied in order before the race operation and the step
  race: RaceOp | null; // applied after the events, before the step
  mask: number; // occupied slots after the events
  codes: Uint8Array; // MAX_PLAYERS input codes, NO_INPUT for empty slots
  hash: number | null; // hashLobbyState of the state before the frame (tick = this tick)
}

export interface LobbyTransport {
  sendInputs(peer: string, bytes: Uint8Array): void; // unordered, may be lost; the bytes are copied before it returns
  sendControl(peer: string, bytes: Uint8Array): boolean; // ordered and reliable; false when it couldn't be sent
}

export interface LobbyNetDeps {
  world: LobbyWorld; // a fresh one: no cars, the city everyone builds from the lobby's settings
  self: string; // own peer id
  transport: LobbyTransport;
  now(): number; // ms, monotonic
  input(): number; // the player's input code now, sampled once per tick it is needed for
  stepped?(world: LobbyWorld): void; // after every step
  restored?(world: LobbyWorld): void; // after a snapshot replaced the state
  // What a step did to the race that wasn't reported for that race before: countdown, gates and finishes, each once
  // however often a tick is replayed (`ended` always false: an end is the confirmed state's). A guest's come from its
  // predicted steps, and from its confirmed ones for what no prediction stepped (the countdown's 3 after a start, a
  // gate the prediction missed), late by its horizon; `world` is the one stepped.
  raceShown?(events: LobbyRaceEvents, world: LobbyWorld, ownSlot: number): void;
}

export interface NetMember {
  peer: string;
  open: boolean; // its direct link
}

export interface HostDeps extends LobbyNetDeps {
  members(): readonly NetMember[]; // the lobby's other members, polled every ROSTER_POLL_TICKS
  random(): number; // 0 to 1, for route seeds
}

export interface GuestDeps extends LobbyNetDeps {
  host: string; // the host's peer id: nothing from anyone else is read
  // After every predicted step and once more at the end of a call in which the shown state changed otherwise. `fresh`:
  // the first time that tick is stepped (state-driven effects such as drift sparks). `stepped` and `restored` are the
  // confirmed state's: impacts are thrown from its steps, each tick once.
  shown?(world: LobbyWorld, ownSlot: number, fresh: boolean): void;
  // The shown prediction was replaced: another player's car is drawn this much (old minus new) off where it was.
  corrected?(slot: number, dx: number, dz: number, heading: number): void;
  // A car joined or left the slot in a confirmed frame, or a snapshot put another player (or none) in it.
  rosterChanged?(slot: number): void;
}

export function settingsDigest(world: LobbyWorld): number {
  const text = serialiseLobbySettings(world.settings);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ (text.charCodeAt(i) & 255), 0x01000193);
  return hash >>> 0;
}

function popcount(mask: number): number {
  let count = 0;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) if (mask & (1 << slot)) count++;
  return count;
}

function writePeer(bytes: Uint8Array, offset: number, peer: string): void {
  for (let i = 0; i < PEER_BYTES; i++) bytes[offset + i] = parseInt(peer.slice(2 * i, 2 * i + 2), 16);
}

function readPeer(bytes: Uint8Array, offset: number): string {
  let peer = '';
  for (let i = 0; i < PEER_BYTES; i++) peer += bytes[offset + i]!.toString(16).padStart(2, '0');
  return peer;
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// A frame's binary form: the slot mask after the events, a flags byte (hash, events, race start, race end), then the
// events (a count and per event a byte: 0x80 for a join, the slot in the low 3 bits; a join's 8-byte peer id after
// it), a start's route seed as a uint32 LE, one input code per occupied slot in slot order, and the hash as a uint32 LE.
export function frameBytes(frame: Frame): number {
  let size = 2 + popcount(frame.mask) + (frame.hash === null ? 0 : 4) + (frame.race?.kind === 'start' ? 4 : 0);
  if (frame.events.length > 0) size += 1 + frame.events.reduce((sum, event) => sum + 1 + (event.peer === null ? 0 : PEER_BYTES), 0);
  return size;
}

export function encodeFrame(frame: Frame): Uint8Array {
  const bytes = new Uint8Array(frameBytes(frame));
  bytes[0] = frame.mask;
  const race = frame.race;
  bytes[1] = (frame.hash === null ? 0 : HASH_FLAG) | (frame.events.length > 0 ? EVENTS_FLAG : 0) | (race ? (race.kind === 'start' ? START_FLAG : END_FLAG) : 0);
  let offset = 2;
  if (frame.events.length > 0) {
    bytes[offset++] = frame.events.length;
    for (const { slot, peer } of frame.events) {
      bytes[offset++] = (peer === null ? 0 : ADD_BIT) | slot;
      if (peer !== null) {
        writePeer(bytes, offset, peer);
        offset += PEER_BYTES;
      }
    }
  }
  if (race?.kind === 'start') {
    view(bytes).setUint32(offset, race.seed, true);
    offset += 4;
  }
  for (let slot = 0; slot < MAX_PLAYERS; slot++) if (frame.mask & (1 << slot)) bytes[offset++] = frame.codes[slot]!;
  if (frame.hash !== null) view(bytes).setUint32(offset, frame.hash, true);
  return bytes;
}

// One frame from `offset`, or null; `end` is set to where it stopped.
function decodeFrame(bytes: Uint8Array, offset: number, tick: number, at: { end: number }): Frame | null {
  if (offset + 2 > bytes.length) return null;
  const mask = bytes[offset]!;
  const flags = bytes[offset + 1]!;
  if (mask > ALL_SLOTS || flags & ~(HASH_FLAG | EVENTS_FLAG | START_FLAG | END_FLAG) || (flags & START_FLAG && flags & END_FLAG)) return null;
  offset += 2;
  const events: RosterEvent[] = [];
  if (flags & EVENTS_FLAG) {
    if (offset >= bytes.length) return null;
    const count = bytes[offset++]!;
    if (count === 0 || count > MAX_EVENTS) return null;
    for (let i = 0; i < count; i++) {
      if (offset >= bytes.length) return null;
      const byte = bytes[offset++]!;
      if (byte & ~(ADD_BIT | SLOT_BITS) || (byte & SLOT_BITS) >= MAX_PLAYERS) return null;
      if (!(byte & ADD_BIT)) {
        events.push({ slot: byte & SLOT_BITS, peer: null });
        continue;
      }
      if (offset + PEER_BYTES > bytes.length) return null;
      events.push({ slot: byte & SLOT_BITS, peer: readPeer(bytes, offset) });
      offset += PEER_BYTES;
    }
  }
  let race: RaceOp | null = flags & END_FLAG ? { kind: 'end' } : null;
  if (flags & START_FLAG) {
    if (offset + 4 > bytes.length) return null;
    race = { kind: 'start', seed: view(bytes).getUint32(offset, true) };
    offset += 4;
  }
  const codes = lobbyInputs();
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    if (!(mask & (1 << slot))) continue;
    if (offset >= bytes.length) return null;
    const code = bytes[offset++]!;
    if (!isInputCode(code)) return null;
    codes[slot] = code;
  }
  let hash: number | null = null;
  if (flags & HASH_FLAG) {
    if (offset + 4 > bytes.length) return null;
    hash = view(bytes).getUint32(offset, true);
    offset += 4;
  }
  at.end = offset;
  return { tick, events, race, mask, codes, hash };
}

export interface FramesPacket {
  margin: number | null; // the guest's newest input tick at the host minus the newest frame's, null: none yet
  frames: Frame[]; // consecutive ticks, oldest first
}

export function encodeFramesPacket(first: number, frames: readonly Uint8Array[], margin: number | null): Uint8Array {
  const size = FRAMES_HEADER + frames.reduce((sum, frame) => sum + frame.length, 0);
  const bytes = new Uint8Array(size);
  bytes[0] = FRAMES_MESSAGE;
  bytes[1] = LOBBY_NET_VERSION;
  view(bytes).setUint32(2, first, true);
  bytes[6] = frames.length;
  setMargin(bytes, margin);
  let offset = FRAMES_HEADER;
  for (const frame of frames) {
    bytes.set(frame, offset);
    offset += frame.length;
  }
  return bytes;
}

function setMargin(bytes: Uint8Array, margin: number | null): void {
  view(bytes).setInt8(7, margin === null ? NO_MARGIN : Math.max(-MARGIN_LIMIT, Math.min(MARGIN_LIMIT, margin)));
}

export type Decoded<T> = { ok: true; value: T } | { ok: false; fault: 'type' | 'version' | 'shape' };

function header(bytes: Uint8Array, type: number, minimum: number): Decoded<null> {
  if (bytes.length < 2 || bytes[0] !== type) return { ok: false, fault: 'type' };
  if (bytes[1] !== LOBBY_NET_VERSION) return { ok: false, fault: 'version' };
  if (bytes.length < minimum) return { ok: false, fault: 'shape' };
  return { ok: true, value: null };
}

const SHAPE = { ok: false, fault: 'shape' } as const;

export function decodeFramesPacket(bytes: Uint8Array): Decoded<FramesPacket> {
  const head = header(bytes, FRAMES_MESSAGE, FRAMES_HEADER);
  if (!head.ok) return head;
  if (bytes.length > MAX_PACKET_BYTES) return SHAPE;
  const first = view(bytes).getUint32(2, true);
  const count = bytes[6]!;
  const margin = view(bytes).getInt8(7);
  if (count === 0 || first + count > MAX_LOBBY_TICK) return SHAPE;
  const frames: Frame[] = [];
  const at = { end: FRAMES_HEADER };
  for (let i = 0; i < count; i++) {
    const frame = decodeFrame(bytes, at.end, first + i, at);
    if (!frame) return SHAPE;
    frames.push(frame);
  }
  if (at.end !== bytes.length) return SHAPE;
  return { ok: true, value: { margin: margin === NO_MARGIN ? null : margin, frames } };
}

export interface InputPacket {
  first: number; // tick of the first code
  codes: Uint8Array;
}

export function encodeInputPacket(newest: number, codes: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(INPUTS_HEADER + codes.length);
  bytes[0] = INPUTS_MESSAGE;
  bytes[1] = LOBBY_NET_VERSION;
  view(bytes).setUint32(2, newest, true);
  bytes[6] = codes.length;
  bytes.set(codes, INPUTS_HEADER);
  return bytes;
}

export function decodeInputPacket(bytes: Uint8Array): Decoded<InputPacket> {
  const head = header(bytes, INPUTS_MESSAGE, INPUTS_HEADER + 1);
  if (!head.ok) return head;
  const newest = view(bytes).getUint32(2, true);
  const count = bytes[6]!;
  if (count === 0 || count > MAX_INPUT_COUNT || bytes.length !== INPUTS_HEADER + count) return SHAPE;
  if (newest >= MAX_LOBBY_TICK || newest + 1 < count) return SHAPE;
  const codes = bytes.slice(INPUTS_HEADER);
  for (const code of codes) if (!isInputCode(code)) return SHAPE;
  return { ok: true, value: { first: newest + 1 - count, codes } };
}

export function encodeResyncRequest(reason: ResyncReason): Uint8Array {
  return Uint8Array.of(RESYNC_MESSAGE, LOBBY_NET_VERSION, RESYNC_REASONS.indexOf(reason));
}

export function decodeResyncRequest(bytes: Uint8Array): Decoded<ResyncReason> {
  const head = header(bytes, RESYNC_MESSAGE, 3);
  if (!head.ok) return head;
  const reason = RESYNC_REASONS[bytes[2]!];
  return bytes.length === 3 && reason ? { ok: true, value: reason } : SHAPE;
}

// type, version.
export function encodeHello(): Uint8Array {
  return Uint8Array.of(HELLO_MESSAGE, LOBBY_NET_VERSION);
}

export function decodeHello(bytes: Uint8Array): Decoded<null> {
  const head = header(bytes, HELLO_MESSAGE, 2);
  if (!head.ok) return head;
  return bytes.length === 2 ? head : SHAPE;
}

export interface FillRequest {
  first: number; // the first tick missing
  count: number;
}

// type, version, first tick u32, count (1 to MAX_FILL_FRAMES).
export function encodeFillRequest(first: number, count: number): Uint8Array {
  const bytes = new Uint8Array(FILL_BYTES);
  bytes[0] = FILL_MESSAGE;
  bytes[1] = LOBBY_NET_VERSION;
  view(bytes).setUint32(2, first, true);
  bytes[6] = count;
  return bytes;
}

export function decodeFillRequest(bytes: Uint8Array): Decoded<FillRequest> {
  const head = header(bytes, FILL_MESSAGE, FILL_BYTES);
  if (!head.ok) return head;
  const first = view(bytes).getUint32(2, true);
  const count = bytes[6]!;
  if (bytes.length !== FILL_BYTES || count === 0 || count > MAX_FILL_FRAMES || first + count > MAX_LOBBY_TICK) return SHAPE;
  return { ok: true, value: { first, count } };
}

export interface Snapshot {
  digest: number; // settingsDigest of the host's world
  slots: (string | null)[]; // the player in each occupied slot
  racePeers: (string | null)[]; // the player in each racer slot of the state's race at its start
  state: LobbyState;
}

function writePeers(bytes: Uint8Array, offset: number, peers: readonly (string | null)[]): number {
  let mask = 0;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) if (peers[slot] !== null && peers[slot] !== undefined) mask |= 1 << slot;
  bytes[offset++] = mask;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    if (!(mask & (1 << slot))) continue;
    writePeer(bytes, offset, peers[slot]!);
    offset += PEER_BYTES;
  }
  return offset;
}

// A slot mask byte and an 8-byte peer id per slot in it, all different; null when it doesn't fit.
function readPeers(bytes: Uint8Array, at: { end: number }): (string | null)[] | null {
  let offset = at.end;
  if (offset >= bytes.length) return null;
  const mask = bytes[offset++]!;
  if (mask > ALL_SLOTS) return null;
  const peers: (string | null)[] = Array.from({ length: MAX_PLAYERS }, () => null);
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    if (!(mask & (1 << slot))) continue;
    if (offset + PEER_BYTES > bytes.length) return null;
    const peer = readPeer(bytes, offset);
    if (peers.includes(peer)) return null;
    peers[slot] = peer;
    offset += PEER_BYTES;
  }
  at.end = offset;
  return peers;
}

// type, version, settings digest u32, then the slot mask and an 8-byte peer id per occupied slot, the same for the
// race's racers (who drove each at the start), then encodeLobbyState's bytes.
export function encodeSnapshot(snapshot: Snapshot): Uint8Array {
  const state = encodeLobbyState(snapshot.state);
  const bytes = new Uint8Array(MAX_SNAPSHOT_BYTES);
  bytes[0] = SNAPSHOT_MESSAGE;
  bytes[1] = LOBBY_NET_VERSION;
  view(bytes).setUint32(2, snapshot.digest, true);
  let offset = writePeers(bytes, 6, snapshot.slots);
  offset = writePeers(bytes, offset, snapshot.racePeers);
  bytes.set(state, offset);
  return bytes.slice(0, offset + state.length);
}

export const MAX_SNAPSHOT_BYTES = SNAPSHOT_HEADER + 1 + 2 * MAX_PLAYERS * PEER_BYTES + MAX_LOBBY_STATE_BYTES;

// With the world the state is for, its race is checked against the route its seed gives there (a route generated
// once per seed); without it, that must be done before it is restored (lobbyStateFits).
export function decodeSnapshot(bytes: Uint8Array, world?: LobbyWorld): Decoded<Snapshot> {
  const head = header(bytes, SNAPSHOT_MESSAGE, SNAPSHOT_HEADER);
  if (!head.ok) return head;
  if (bytes.length > MAX_SNAPSHOT_BYTES) return SHAPE;
  const digest = view(bytes).getUint32(2, true);
  const at = { end: 6 };
  const slots = readPeers(bytes, at);
  const racePeers = slots && readPeers(bytes, at);
  if (!slots || !racePeers) return SHAPE;
  const decoded = decodeLobbyState(bytes.subarray(at.end), world);
  if (!decoded.ok) return SHAPE;
  const { state } = decoded;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    if ((state.cars[slot] !== null) !== (slots[slot] !== null)) return SHAPE;
    const racer = state.race?.racers[slot] ?? null;
    if ((racer !== null) !== (racePeers[slot] !== null)) return SHAPE;
    // A racer still in the race is the car its player had at the start.
    if (racer && !racer.left && racePeers[slot] !== slots[slot]) return SHAPE;
  }
  return { ok: true, value: { digest, slots, racePeers, state } };
}

// Whether a frame fits the world and roster it is applied to: each join into an empty slot of a player not already
// in, each removal of an occupied slot, the mask the occupancy after them; an end of a race counting down or running,
// a start with a car present, at least MIN_RACE_START_GAP after the last start, with a route on this city. `afford`
// is asked before a route not generated yet is. Changes nothing but the world's route cache.
export function frameFits(world: LobbyWorld, slots: readonly (string | null)[], frame: Frame, afford: (seed: number) => boolean = () => true): boolean {
  if (frame.tick !== world.state.tick) return false;
  const roster = [...slots];
  for (const { slot, peer } of frame.events) {
    if (peer === null) {
      if (roster[slot] === null) return false;
      roster[slot] = null;
    } else {
      if (roster[slot] !== null || roster.includes(peer) || !PEER_ID.test(peer)) return false;
      roster[slot] = peer;
    }
  }
  let mask = 0;
  roster.forEach((peer, slot) => {
    if (peer !== null) mask |= 1 << slot;
  });
  if (mask !== frame.mask) return false;
  const { race } = frame;
  const last = world.state.race;
  if (!race) return true;
  if (race.kind === 'end') return last !== null && last.phase !== 'ended';
  const { seed } = race;
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_ROUTE_SEED || mask === 0) return false;
  if (last && frame.tick - last.startTick < MIN_RACE_START_GAP) return false;
  return afford(seed) && lobbyRoute(world, seed) !== null;
}

// Applies a frame that fits: the roster events, the race operation (a start records who drives each racer slot in
// `racePeers`), then one step. An end by the operation is reported in the step's race events.
function applyFrame(world: LobbyWorld, slots: (string | null)[], racePeers: (string | null)[], frame: Frame): void {
  for (const { slot, peer } of frame.events) {
    if (peer === null) removeCar(world, slot);
    else addCar(world, slot);
    slots[slot] = peer;
  }
  const { race } = frame;
  if (race?.kind === 'start' && startLobbyRace(world, race.seed)) {
    for (let slot = 0; slot < MAX_PLAYERS; slot++) racePeers[slot] = world.state.race!.racers[slot] ? slots[slot]! : null;
  } else if (race?.kind === 'end') endLobbyRace(world);
  stepLobbyWorld(world, frame.codes);
  if (race?.kind === 'end') world.raceEvents.ended = true;
}

export function hasRaceEvents(events: LobbyRaceEvents): boolean {
  return events.countdown !== null || events.ended || events.gates.some((gate) => gate >= 0) || events.finished.some((ticks) => ticks >= 0);
}

function routeKnown(world: LobbyWorld, seed: number): boolean {
  return world.route?.seed === seed || world.routes.has(seed);
}

// The parts of a race's step reports not reported before: the countdown going down, each gate of each slot once,
// each finish once. Reports of an older race than the last one reported are dropped.
export class RaceReports {
  readonly events = lobbyRaceEvents();
  private startTick = -1;
  private countdown = Infinity;
  private gates = new Int32Array(MAX_PLAYERS);
  private finished = 0;

  take(world: LobbyWorld): boolean {
    const { race } = world.state;
    const step = world.raceEvents;
    const out = this.events;
    clearRaceEvents(out);
    if (!race || race.startTick < this.startTick) return false;
    if (race.startTick > this.startTick) {
      this.startTick = race.startTick;
      this.countdown = Infinity;
      this.gates.fill(0);
      this.finished = 0;
    }
    let any = false;
    if (step.countdown !== null && step.countdown < this.countdown) {
      out.countdown = this.countdown = step.countdown;
      any = true;
    }
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      const gate = step.gates[slot]!;
      if (gate >= this.gates[slot]!) {
        out.gates[slot] = gate;
        this.gates[slot] = gate + 1;
        any = true;
      }
      if (step.finished[slot]! >= 0 && !(this.finished & (1 << slot))) {
        out.finished[slot] = step.finished[slot]!;
        this.finished |= 1 << slot;
        any = true;
      }
    }
    return any;
  }
}

function routeSeed(random: () => number): number {
  let value = 0;
  try {
    value = random();
  } catch {
    // a seed of 0
  }
  return Number.isFinite(value) && value >= 0 && value < 1 ? Math.floor(value * (MAX_ROUTE_SEED + 1)) : 0;
}

function ownCode(deps: LobbyNetDeps): number {
  try {
    const code = deps.input();
    return isInputCode(code) ? code : NO_INPUT_CODE;
  } catch {
    return NO_INPUT_CODE;
  }
}

export interface HostStats {
  framesBuilt: number;
  substituted: number; // a guest's input missing when its frame was built
  inputsUsed: number; // a guest's input there in time
  lateInputs: number; // input packets all of whose ticks were already built
  droppedPackets: number; // from a peer with no slot, or past MAX_INPUT_AHEAD
  badPackets: number;
  caught: number; // of them, ones that threw on the way (never expected)
  refusedPackets: number; // another protocol version
  snapshotsSent: number;
  resyncsServed: number;
  resyncsRefused: number;
  fillsServed: number;
  fillsRefused: number; // from a non-member or closed link, for a tick not built, or past FILL_BYTES_LIMIT
  framesFilled: number;
  hellosServed: number;
  hellosRefused: number; // from a non-member, one already in, or within HELLO_MIN_GAP of the last
  skippedTicks: number; // the host's clock jumped past debt it could never catch up
  packetsSent: number;
  bytesSent: number;
}

interface HostLink {
  peer: string;
  open: boolean;
  lostSince: number | null; // host tick its link was first seen down
  codes: Uint8Array;
  ticks: Int32Array;
  newest: number; // newest input tick received, -1 none
  joinTick: number | null; // its car's join tick (pending or done)
  windowStart: number;
  snapshots: number;
  lastSnapshot: number;
  fillWindowStart: number;
  fillBytes: number; // sent in fills since fillWindowStart
}

export class LobbyHost {
  readonly world: LobbyWorld;
  readonly slots: (string | null)[] = Array.from({ length: MAX_PLAYERS }, () => null);
  readonly racePeers: (string | null)[] = Array.from({ length: MAX_PLAYERS }, () => null); // of the last race started
  readonly stats: HostStats = {
    framesBuilt: 0,
    substituted: 0,
    inputsUsed: 0,
    lateInputs: 0,
    droppedPackets: 0,
    badPackets: 0,
    caught: 0,
    refusedPackets: 0,
    snapshotsSent: 0,
    resyncsServed: 0,
    resyncsRefused: 0,
    fillsServed: 0,
    fillsRefused: 0,
    framesFilled: 0,
    hellosServed: 0,
    hellosRefused: 0,
    skippedTicks: 0,
    packetsSent: 0,
    bytesSent: 0,
  };
  private readonly deps: HostDeps;
  private readonly digest: number;
  private links = new Map<string, HostLink>();
  private pending: (RosterEvent & { tick: number })[] = [];
  private pendingRace: { tick: number; race: RaceOp } | null = null;
  private readonly reports = new RaceReports();
  private history: (Uint8Array | null)[] = Array.from({ length: FRAME_HISTORY }, () => null);
  private lastCodes = lobbyInputs();
  private startAt: number;
  private built = 0;
  private recent: number[] = Array.from({ length: BURST_REPEAT }, () => 0); // frames built by the last pumps
  private pace = 1; // frames built per pump that built any, smoothed
  private lastStepAt: number;
  private targets: HostLink[] = []; // open links, from the last poll
  private polling = true; // off while a hello catches the clock up, so the join comes after
  private lastHello = -Infinity; // the clock's tick at the last hello acted on
  private closed = false;

  constructor(deps: HostDeps) {
    this.deps = deps;
    this.world = deps.world;
    this.digest = settingsDigest(deps.world);
    this.startAt = this.lastStepAt = deps.now();
    this.pending.push({ tick: this.world.state.tick, slot: 0, peer: deps.self });
  }

  // Builds every frame due by the clock (at most MAX_HOST_TICKS_PER_PUMP) and sends them; gives how many.
  advance(): number {
    if (this.closed) return 0;
    const now = this.deps.now();
    let due = Math.floor((now - this.startAt) / TICK_MS) + 1 - this.built;
    if (due > MAX_HOST_DEBT_TICKS) {
      const skip = due - MAX_HOST_DEBT_TICKS;
      this.startAt += skip * TICK_MS;
      this.stats.skippedTicks += skip;
      due = MAX_HOST_DEBT_TICKS;
    }
    const count = Math.max(0, Math.min(due, MAX_HOST_TICKS_PER_PUMP));
    let built = 0;
    while (built < count && this.buildFrame()) built++;
    if (built > 0) {
      this.recent.shift();
      this.recent.push(built);
      this.sendFrames(this.recent.reduce((sum, n) => sum + n, 0), built <= Math.max(ON_TIME_FRAMES, STALL_PACE * this.pace));
      this.pace += (built - this.pace) * PACE_GAIN;
    }
    return built;
  }

  // How far the drawing is past the last step, 0 to 1 tick.
  fraction(): number {
    return Math.max(0, Math.min(1, (this.deps.now() - this.lastStepAt) / TICK_MS));
  }

  slotOf(peer: string): number {
    return this.slots.indexOf(peer);
  }

  // Schedules a race on a random route RACE_LEAD ticks ahead; false with no car, a race operation already scheduled,
  // a start within MIN_RACE_START_GAP of the last one, or no route on the seeds tried.
  startRace(): boolean {
    const { state } = this.world;
    const at = state.tick + RACE_LEAD;
    if (this.closed || this.pendingRace || !state.cars.some(Boolean)) return false;
    if (state.race && at - state.race.startTick < MIN_RACE_START_GAP) return false;
    for (let i = 0; i < RACE_SEED_TRIES; i++) {
      const seed = routeSeed(this.deps.random);
      if (!lobbyRoute(this.world, seed)) continue;
      this.pendingRace = { tick: at, race: { kind: 'start', seed } };
      return true;
    }
    return false;
  }

  // Schedules the end of the race counting down or running RACE_LEAD ticks ahead; false with none, or a race
  // operation already scheduled.
  endRace(): boolean {
    const { race } = this.world.state;
    if (this.closed || this.pendingRace || !race || race.phase === 'ended') return false;
    this.pendingRace = { tick: this.world.state.tick + RACE_LEAD, race: { kind: 'end' } };
    return true;
  }

  // The tick a guest's car joins at, or null when it has none (yet).
  joinTickOf(peer: string): number | null {
    return this.links.get(peer)?.joinTick ?? null;
  }

  receive(peer: string, channel: 'inputs' | 'control', bytes: Uint8Array): void {
    if (this.closed) return;
    try {
      if (channel === 'inputs') this.inputs(peer, bytes);
      else this.control(peer, bytes);
    } catch {
      this.stats.badPackets++;
      this.stats.caught++;
    }
  }

  close(): void {
    this.closed = true;
    this.links.clear();
    this.targets = [];
  }

  private refuse(fault: 'type' | 'version' | 'shape'): void {
    if (fault === 'version') this.stats.refusedPackets++;
    else this.stats.badPackets++;
  }

  private inputs(peer: string, bytes: Uint8Array): void {
    const decoded = decodeInputPacket(bytes);
    if (!decoded.ok) return this.refuse(decoded.fault);
    const link = this.links.get(peer);
    if (!link || link.joinTick === null) {
      this.stats.droppedPackets++;
      return;
    }
    const { first, codes } = decoded.value;
    const next = this.world.state.tick;
    const newest = first + codes.length - 1;
    if (newest >= next + MAX_INPUT_AHEAD) {
      this.stats.droppedPackets++;
      return;
    }
    // Late ones too: the margin tells the guest how much further ahead to aim.
    link.newest = Math.max(link.newest, newest);
    if (newest < next) {
      this.stats.lateInputs++;
      return;
    }
    for (let i = 0; i < codes.length; i++) {
      const tick = first + i;
      if (tick < next || tick < link.joinTick) continue;
      const index = tick % INPUT_RING;
      if (link.ticks[index] === tick) continue;
      link.ticks[index] = tick;
      link.codes[index] = codes[i]!;
    }
  }

  private control(peer: string, bytes: Uint8Array): void {
    if (bytes[0] === HELLO_MESSAGE) return this.hello(peer, bytes);
    if (bytes[0] === FILL_MESSAGE) return this.fill(peer, bytes);
    const decoded = decodeResyncRequest(bytes);
    if (!decoded.ok) return this.refuse(decoded.fault);
    this.resync(this.links.get(peer));
  }

  private resync(link: HostLink | undefined): void {
    if (!link || !link.open || !this.snapshotAllowed(link)) return void this.stats.resyncsRefused++;
    link.snapshots++;
    this.stats.resyncsServed++;
    this.sendSnapshot(link);
  }

  // Whether the resync limits allow this guest a snapshot now.
  private snapshotAllowed(link: HostLink): boolean {
    const tick = this.world.state.tick;
    if (tick - link.windowStart >= RESYNC_WINDOW) {
      link.windowStart = tick;
      link.snapshots = 0;
    }
    return link.snapshots < RESYNC_LIMIT && tick - link.lastSnapshot >= RESYNC_MIN_GAP;
  }

  // The frames a guest missed, from the history while it has every one from the first asked for, else a snapshot.
  private fill(peer: string, bytes: Uint8Array): void {
    const decoded = decodeFillRequest(bytes);
    if (!decoded.ok) return this.refuse(decoded.fault);
    const link = this.links.get(peer);
    const tick = this.world.state.tick;
    const { first, count } = decoded.value;
    if (!link || !link.open || first >= tick) return void this.stats.fillsRefused++;
    if (first < tick - Math.min(this.built, FRAME_HISTORY)) return this.resync(link);
    const last = Math.min(tick - 1, first + count - 1);
    if (last - first + 1 > FILL_SNAPSHOT_FRAMES && this.snapshotAllowed(link)) return this.resync(link);
    if (tick - link.fillWindowStart >= FILL_WINDOW) {
      link.fillWindowStart = tick;
      link.fillBytes = 0;
    }
    let size = 0;
    for (let t = first; t <= last; t++) size += this.history[t % FRAME_HISTORY]!.length;
    if (link.fillBytes + size > FILL_BYTES_LIMIT) return void this.stats.fillsRefused++;
    this.stats.fillsServed++;
    for (const packet of this.framePackets(first, last).reverse()) {
      if (!this.deps.transport.sendControl(peer, packet.bytes)) break;
      link.fillBytes += packet.bytes.length;
      this.stats.framesFilled += packet.bytes[6]!;
      this.stats.packetsSent++;
      this.stats.bytesSent += packet.bytes.length;
    }
  }

  // A guest whose link just opened: catch up the clock without polling, then poll, so it joins at the present tick.
  private hello(peer: string, bytes: Uint8Array): void {
    const decoded = decodeHello(bytes);
    if (!decoded.ok) return this.refuse(decoded.fault);
    const clock = Math.floor((this.deps.now() - this.startAt) / TICK_MS);
    const known = this.links.get(peer);
    if ((known && known.joinTick !== null) || clock - this.lastHello < HELLO_MIN_GAP) return void this.stats.hellosRefused++;
    const member = this.deps.members().slice(0, 4 * MAX_PLAYERS).some((m) => m.peer === peer && m.open === true);
    if (!member) return void this.stats.hellosRefused++;
    this.lastHello = clock;
    this.stats.hellosServed++;
    this.polling = false;
    try {
      for (let i = 0; i <= MAX_HOST_DEBT_TICKS / MAX_HOST_TICKS_PER_PUMP && this.advance() === MAX_HOST_TICKS_PER_PUMP; i++);
    } finally {
      this.polling = true;
    }
    this.poll(this.world.state.tick);
  }

  private sendSnapshot(link: HostLink): void {
    link.lastSnapshot = this.world.state.tick;
    const bytes = encodeSnapshot({ digest: this.digest, slots: this.slots, racePeers: this.racePeers, state: this.world.state });
    if (this.deps.transport.sendControl(link.peer, bytes)) this.stats.snapshotsSent++;
  }

  private newLink(peer: string): HostLink {
    return {
      peer,
      open: false,
      lostSince: null,
      codes: new Uint8Array(INPUT_RING),
      ticks: new Int32Array(INPUT_RING).fill(-1),
      newest: -1,
      joinTick: null,
      windowStart: this.world.state.tick,
      snapshots: 0,
      lastSnapshot: -Infinity,
      fillWindowStart: this.world.state.tick,
      fillBytes: 0,
    };
  }

  private poll(tick: number): void {
    const seen = new Set<string>();
    for (const { peer, open } of this.deps.members().slice(0, 4 * MAX_PLAYERS)) {
      if (peer === this.deps.self || typeof peer !== 'string' || !PEER_ID.test(peer) || seen.has(peer)) continue;
      seen.add(peer);
      let link = this.links.get(peer);
      if (!link) this.links.set(peer, (link = this.newLink(peer)));
      link.open = open === true;
      if (link.open) link.lostSince = null;
      else link.lostSince ??= tick;
    }
    this.targets = [];
    for (const link of [...this.links.values()]) {
      if (!seen.has(link.peer)) {
        this.drop(link, tick);
        this.links.delete(link.peer);
        continue;
      }
      if (link.open) this.targets.push(link);
      const inRoster = this.slots.includes(link.peer) || this.pending.some((event) => event.peer === link.peer);
      if (!link.open && link.lostSince !== null && tick - link.lostSince >= LINK_GRACE_TICKS) this.drop(link, tick);
      else if (link.open && !inRoster) this.join(link, tick);
    }
  }

  private join(link: HostLink, tick: number): void {
    const taken = (slot: number) => this.slots[slot] !== null || this.pending.some((event) => event.slot === slot);
    let slot = 0;
    while (slot < MAX_PLAYERS && taken(slot)) slot++;
    if (slot >= MAX_PLAYERS) return;
    const at = tick + JOIN_LEAD;
    this.pending.push({ tick: at, slot, peer: link.peer });
    link.joinTick = at;
    link.ticks.fill(-1);
    link.newest = -1;
    this.sendSnapshot(link);
  }

  // The player's car goes in the frame being built; a join still pending is cancelled.
  private drop(link: HostLink, tick: number): void {
    link.joinTick = null;
    this.pending = this.pending.filter((event) => event.peer !== link.peer);
    const slot = this.slots.indexOf(link.peer);
    if (slot >= 0 && !this.pending.some((event) => event.slot === slot)) this.pending.push({ tick, slot, peer: null });
  }

  private buildFrame(): boolean {
    const { world } = this;
    const tick = world.state.tick;
    if (tick >= MAX_LOBBY_TICK - 1) return false;
    if (this.polling && this.built % ROSTER_POLL_TICKS === 0) this.poll(tick);
    const hash = tick % HASH_EVERY === 0 ? hashLobbyState(world.state) : null;
    const events: RosterEvent[] = [];
    this.pending = this.pending.filter((event) => {
      if (event.tick > tick) return true;
      events.push({ slot: event.slot, peer: event.peer });
      return false;
    });
    let mask = 0;
    const roster = [...this.slots];
    for (const { slot, peer } of events) {
      roster[slot] = peer;
      this.lastCodes[slot] = NO_INPUT_CODE;
    }
    roster.forEach((peer, slot) => {
      if (peer !== null) mask |= 1 << slot;
    });
    const codes = lobbyInputs();
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      const peer = roster[slot];
      if (peer === null || peer === undefined) continue;
      let code: number;
      if (peer === this.deps.self) code = ownCode(this.deps);
      else {
        const link = this.links.get(peer);
        const index = tick % INPUT_RING;
        if (link && link.ticks[index] === tick) {
          code = link.codes[index]!;
          this.stats.inputsUsed++;
        } else {
          code = this.lastCodes[slot]!;
          this.stats.substituted++;
        }
      }
      codes[slot] = this.lastCodes[slot] = code;
    }
    let race: RaceOp | null = null;
    if (this.pendingRace && this.pendingRace.tick <= tick) {
      race = this.pendingRace.race;
      this.pendingRace = null;
    }
    const frame: Frame = { tick, events, race, mask, codes, hash };
    // A start whose cars all left, or an end of a race that ended by itself meanwhile, is dropped.
    if (race && !frameFits(world, this.slots, frame)) frame.race = null;
    this.history[tick % FRAME_HISTORY] = encodeFrame(frame);
    applyFrame(world, this.slots, this.racePeers, frame);
    this.built++;
    this.stats.framesBuilt++;
    this.lastStepAt = this.startAt + (this.built - 1) * TICK_MS;
    this.deps.stepped?.(world);
    if (this.reports.take(world)) this.deps.raceShown?.(this.reports.events, world, this.slots.indexOf(this.deps.self));
    return true;
  }

  // The frames of the last BURST_REPEAT pumps (so a late host's burst goes out more than once), FRAME_REDUNDANCY at
  // least, in packets of consecutive frames from the newest back.
  private sendFrames(count: number, onTime: boolean): void {
    if (this.targets.length === 0) return;
    const newest = this.world.state.tick - 1;
    const span = Math.min(Math.max(count, FRAME_REDUNDANCY), this.built, FRAME_HISTORY);
    const packets = this.framePackets(newest - span + 1, newest);
    for (const link of this.targets) {
      for (const packet of packets) {
        setMargin(packet.bytes, link.newest < 0 || !onTime ? null : link.newest - packet.newest);
        this.deps.transport.sendInputs(link.peer, packet.bytes);
        this.stats.packetsSent++;
        this.stats.bytesSent += packet.bytes.length;
      }
    }
  }

  // The kept frames from `oldest` to `newest` in packets of consecutive frames under MAX_PACKET_BYTES, from the newest
  // back, without a margin.
  private framePackets(oldest: number, newest: number): { bytes: Uint8Array; newest: number }[] {
    let end = newest;
    const packets: { bytes: Uint8Array; newest: number }[] = [];
    while (end >= oldest) {
      const frames: Uint8Array[] = [];
      let size = FRAMES_HEADER;
      let tick = end;
      while (tick >= oldest && frames.length < MAX_FRAMES_PER_PACKET) {
        const frame = this.history[tick % FRAME_HISTORY]!;
        if (size + frame.length > MAX_PACKET_BYTES) break;
        frames.unshift(frame);
        size += frame.length;
        tick--;
      }
      packets.push({ bytes: encodeFramesPacket(tick + 1, frames, null), newest: end });
      end = tick;
    }
    return packets;
  }
}

export type GuestStatus = 'syncing' | 'running' | 'otherCity' | 'versionMismatch';

export interface GuestStats {
  framesApplied: number;
  snapshotsApplied: number;
  resyncRequests: number;
  fillRequests: number;
  hellosSent: number;
  resyncReasons: Record<ResyncReason, number>;
  stalls: number; // local ticks with no frame to apply while running
  doubled: number; // local ticks that applied two or more frames
  skipped: number; // local ticks that applied none to grow the buffer
  badPackets: number;
  caught: number; // of them, ones that threw on the way (never expected)
  refusedPackets: number;
  stalePackets: number; // frames packets with nothing new
  ownInputs: number; // frames with the player's own slot applied
  ownSubstituted: number; // of them, with a code the player never sent for that tick
  latencySum: number; // local ticks from sampling an input to applying its frame
  latencyMax: number;
  packetsSent: number;
  bytesSent: number;
  lead: number;
  routeGenerations: number; // routes generated for seeds from the host
  routesRefused: number; // starts and snapshots held for the route budget (each once)
  rewinds: number; // predictions restarted from the confirmed state because a frame or a snapshot differed
  rewindReasons: Record<Exclude<Divergence, 'behind'>, number>;
  rebases: number; // restarted because the confirmed state had caught up with the prediction
  replayedTicks: number; // steps of a restarted prediction
  swaps: number; // replays that reached the present tick and were swapped in
  predictedSteps: number; // every predicted step, replays included
  maxStepsPerPump: number;
  horizon: number; // the shown tick minus the confirmed tick, now
  maxHorizon: number;
  shownInputs: number; // own inputs stepped into a prediction for the first time
  shownLatencySum: number; // local ticks from sampling an input to its first predicted step
  shownLatencyMax: number;
}

type Divergence = 'input' | 'roster' | 'race' | 'snapshot' | 'behind';

interface Received {
  tick: number;
  frame: Frame | null;
}

// A predicted state: stepped from the confirmed one with the roster it had then, the player's own inputs, and the
// last confirmed code of every other slot.
interface Prediction {
  world: LobbyWorld;
  slots: (string | null)[];
  own: number;
  mask: number;
  others: Uint8Array;
  from: number; // the confirmed tick it was started from
}

export class LobbyGuest {
  readonly world: LobbyWorld;
  readonly slots: (string | null)[] = Array.from({ length: MAX_PLAYERS }, () => null);
  readonly racePeers: (string | null)[] = Array.from({ length: MAX_PLAYERS }, () => null); // of the confirmed race
  readonly stats: GuestStats = {
    framesApplied: 0,
    snapshotsApplied: 0,
    resyncRequests: 0,
    fillRequests: 0,
    hellosSent: 0,
    resyncReasons: Object.fromEntries(RESYNC_REASONS.map((reason) => [reason, 0])) as Record<ResyncReason, number>,
    stalls: 0,
    doubled: 0,
    skipped: 0,
    badPackets: 0,
    caught: 0,
    refusedPackets: 0,
    stalePackets: 0,
    ownInputs: 0,
    ownSubstituted: 0,
    latencySum: 0,
    latencyMax: 0,
    packetsSent: 0,
    bytesSent: 0,
    lead: START_LEAD,
    routeGenerations: 0,
    routesRefused: 0,
    rewinds: 0,
    rewindReasons: { input: 0, roster: 0, race: 0, snapshot: 0 },
    rebases: 0,
    replayedTicks: 0,
    swaps: 0,
    predictedSteps: 0,
    maxStepsPerPump: 0,
    horizon: 0,
    maxHorizon: 0,
    shownInputs: 0,
    shownLatencySum: 0,
    shownLatencyMax: 0,
  };
  private readonly deps: GuestDeps;
  private readonly digest: number;
  private synced = false; // the world's state is the host's at some tick
  private everSynced = false;
  private wantSnapshot = true;
  // Set by a snapshot of another city, cleared only by one of this city, which starts the guest afresh (`startAfresh`).
  private otherCity = false;
  private otherCitySince = -1; // local tick
  private mismatch = false; // the host's last message was of another protocol version
  private received: Received[] = Array.from({ length: FRAME_BUFFER }, () => ({ tick: -1, frame: null }));
  private newestSeen = -1;
  private newestHeard = -1; // the newest frame tick in any packet, also past the buffer
  private overflow = false; // a frame past the buffer arrived
  private firstFrameAt = -1; // local tick
  private lastUseful = 0; // local tick a packet last brought a frame that could be applied
  private lastPacket = -1;
  private rejoinUntil = -1; // local tick until which no resync is asked: the host's join snapshot may be on its way
  private lastRequest = -Infinity;
  private lastFill = -Infinity;
  private fillTo = -1; // the tick after the last fill request's range
  private waitingSince = -1; // local tick of the first fill or resync request since a frame was last applied
  private filling = false; // a fill was asked and its frames aren't all here and played out yet
  private lastHello = -Infinity; // local tick a hello last went out
  private startAt: number;
  private localTicks = 0;
  private lastStepAt: number;
  private playoutError = 0;
  private lead = START_LEAD;
  private leadAcquired = false;
  // The newest tick given an input when the lead last changed or a snapshot moved the base: a margin about inputs up to
  // it (the host's newest input tick, margin + the packet's newest frame) still shows the old lead, however long the
  // round trip.
  private leadFrom = -1;
  private lateWindows = 0; // windows in a row whose smallest margin was under the target
  private acquireUntil = -1; // local tick the lead is taken at, from the margins since the first after leadFrom
  private settleUntil = 0;
  private windowStart = 0;
  private minMargin = Infinity;
  private disturbed = false; // the window saw the guest itself stall or catch up: its margins say nothing
  private pace = 1; // local ticks due per call, smoothed
  private marginTick = -1;
  private inputTick = -1; // the newest tick an input was given for
  private firstInputTick = -1;
  private sentNewest: number[] = Array.from({ length: INPUT_REDUNDANCY }, () => -1); // of the last packets, oldest first
  private inputCodes = new Uint8Array(INPUT_RING);
  private inputTicks = new Int32Array(INPUT_RING).fill(-1);
  private sampledAt = new Int32Array(INPUT_RING);
  private closed = false;
  private shownPath: Prediction | null = null;
  private pending: Prediction | null = null; // a restarted prediction still replaying
  private spare: LobbyWorld | null = null;
  private lastCodes = lobbyInputs(); // of the last frame applied
  private diverged: Divergence | null = null;
  private budget = 0; // predicted steps left in this call
  private effectsThrough = -1; // the newest tick any prediction has stepped
  private shownStepAt = 0;
  private lastShown: LobbyWorld | null = null; // the world of the last `shown` call in this call
  private shownChanged = false; // swapped or rebased in this call
  private predictInputs = lobbyInputs();
  private replayTokens = REPLAY_BURST;
  private routeTokens = ROUTE_BURST;
  private routeTokensAt: number; // the clock when routeTokens was last brought up to date
  private heldFor: number | null = null; // the tick of a start, or the snapshot's, held for the route budget
  private heldSnapshot: Snapshot | null = null;
  private readonly reports = new RaceReports();

  constructor(deps: GuestDeps) {
    this.deps = deps;
    this.world = deps.world;
    this.digest = settingsDigest(deps.world);
    this.startAt = this.lastStepAt = this.routeTokensAt = deps.now();
  }

  // What the screen shows: the prediction, or the confirmed state before there is one.
  shownWorld(): LobbyWorld {
    return this.shownPath?.world ?? this.world;
  }

  shownSlots(): readonly (string | null)[] {
    return this.shownPath?.slots ?? this.slots;
  }

  // The player's slot in the shown state, -1 while it has none.
  shownSlot(): number {
    return this.synced && this.shownPath ? this.shownPath.own : -1;
  }

  // Ticks between the confirmed state and the one the shown prediction was started from: how old the other players'
  // inputs in it are; null with none.
  shownAge(): number | null {
    return this.synced && this.shownPath ? this.world.state.tick - this.shownPath.from : null;
  }

  // The code the player gave for a tick, or null.
  givenInput(tick: number): number | null {
    const index = tick % INPUT_RING;
    return tick >= 0 && this.inputTicks[index] === tick ? this.inputCodes[index]! : null;
  }

  status(): GuestStatus {
    if (this.mismatch) return 'versionMismatch';
    if (this.otherCity) return 'otherCity';
    return this.synced ? 'running' : 'syncing';
  }

  // Behind and waiting for the host's answer for HELD_TICKS: its car doesn't answer (synced, or not).
  held(): boolean {
    return this.waitingSince >= 0 && this.localTicks - this.waitingSince >= HELD_TICKS;
  }

  ownSlot(): number {
    return this.synced ? this.slots.indexOf(this.deps.self) : -1;
  }

  // The next tick to apply, or null before the first snapshot.
  tick(): number | null {
    return this.synced ? this.world.state.tick : null;
  }

  // Of the shown state.
  fraction(): number {
    const at = this.shownPath ? this.shownStepAt : this.lastStepAt;
    return Math.max(0, Math.min(1, (this.deps.now() - at) / TICK_MS));
  }

  // Frames buffered and ready to apply.
  buffered(): number {
    return this.synced ? this.ready(FRAME_BUFFER) : 0;
  }

  // Runs the local ticks due by the clock: frames applied, the input sampled, the inputs sent. Gives the steps taken.
  advance(): number {
    if (this.closed) return 0;
    const now = this.deps.now();
    let due = Math.floor((now - this.startAt) / TICK_MS) + 1 - this.localTicks;
    if (due > Math.max(STALLED_TICKS, STALL_PACE * this.pace)) this.disturbed = true;
    if (due > MAX_LOCAL_TICKS_PER_PUMP) {
      this.localTicks += due - MAX_LOCAL_TICKS_PER_PUMP;
      due = MAX_LOCAL_TICKS_PER_PUMP;
    }
    if (due > 0) this.pace += (due - this.pace) * PACE_GAIN;
    let steps = 0;
    let gave = false;
    this.budget = MAX_PREDICTED_STEPS_PER_PUMP;
    this.lastShown = null;
    this.shownChanged = false;
    for (let i = 0; i < due; i++) {
      const at = this.startAt + this.localTicks * TICK_MS;
      this.localTicks++;
      if (i === 0 && this.heldSnapshot) this.takeSnapshot(this.heldSnapshot);
      steps += this.playout(at);
      this.hello();
      gave = this.sample() || gave;
      this.predict(at);
      this.adjustLead();
      this.check();
    }
    if (gave) this.sendInputs();
    this.rebaseIfBehind();
    this.stats.maxStepsPerPump = Math.max(this.stats.maxStepsPerPump, MAX_PREDICTED_STEPS_PER_PUMP - this.budget);
    const shown = this.shownPath;
    if (shown && (this.shownChanged || (this.lastShown !== null && this.lastShown !== shown.world))) this.deps.shown?.(shown.world, shown.own, false);
    return steps;
  }

  receive(peer: string, channel: 'inputs' | 'control', bytes: Uint8Array): void {
    if (this.closed || peer !== this.deps.host) return;
    try {
      // A fill's frames come on the control channel.
      if (channel === 'inputs' || bytes[0] === FRAMES_MESSAGE) this.frames(bytes);
      else this.snapshot(bytes);
    } catch {
      this.stats.badPackets++;
      this.stats.caught++;
    }
  }

  close(): void {
    this.closed = true;
  }

  private refuse(fault: 'type' | 'version' | 'shape'): void {
    if (fault === 'version') {
      this.stats.refusedPackets++;
      this.mismatch = true;
    } else this.stats.badPackets++;
  }

  private frames(bytes: Uint8Array): void {
    const decoded = decodeFramesPacket(bytes);
    if (!decoded.ok) return this.refuse(decoded.fault);
    this.mismatch = false;
    const { frames, margin } = decoded.value;
    // No frame reached it for as long as the host keeps a car whose link is down: its join's snapshot may be coming.
    if (this.synced && this.newestHeard >= 0 && frames[0]!.tick - this.newestHeard > LINK_GRACE_TICKS) this.rejoinUntil = this.localTicks + SNAPSHOT_WAIT;
    this.newestHeard = Math.max(this.newestHeard, frames[frames.length - 1]!.tick);
    this.lastPacket = this.localTicks;
    if (this.firstFrameAt < 0) this.firstFrameAt = this.localTicks;
    const next = this.synced ? this.world.state.tick : -1;
    let useful = false;
    for (const frame of frames) {
      if (this.synced) {
        if (frame.tick < next) continue;
        if (frame.tick >= next + FRAME_BUFFER) {
          this.overflow = true;
          continue;
        }
      } else if (frame.tick + FRAME_BUFFER <= this.newestSeen) continue;
      const slot = this.received[frame.tick % FRAME_BUFFER]!;
      if (slot.tick === frame.tick) continue;
      slot.tick = frame.tick;
      slot.frame = frame;
      useful = true;
      this.newestSeen = Math.max(this.newestSeen, frame.tick);
    }
    if (useful) this.lastUseful = this.localTicks;
    else this.stats.stalePackets++;
    const newest = frames[frames.length - 1]!.tick;
    if (margin !== null && newest > this.marginTick) {
      this.marginTick = newest;
      this.margin(margin, newest);
    }
  }

  private snapshot(bytes: Uint8Array): void {
    const decoded = decodeSnapshot(bytes);
    if (!decoded.ok) return this.refuse(decoded.fault);
    this.mismatch = false;
    if (decoded.value.digest !== this.digest) return this.toOtherCity();
    if (this.otherCity) this.startAfresh();
    this.takeSnapshot(decoded.value);
  }

  // A snapshot of this city, now or (held for the route budget) on a later call.
  private takeSnapshot(snapshot: Snapshot): void {
    const { slots, racePeers, state } = snapshot;
    this.heldSnapshot = null;
    // Unasked, only one the frames can't reach: the join's after the host dropped the car.
    const next = this.world.state.tick;
    if (!this.wantSnapshot && this.synced && (this.received[next % FRAME_BUFFER]!.tick === next || state.tick - next < GAP_TICKS)) return;
    if (this.everSynced && state.tick < this.world.state.tick) return;
    // Only now its race's route: a snapshot not wanted costs no generation, and one past the budget waits.
    if (state.race && !this.affordRoute(state.race.seed, state.tick)) {
      this.heldSnapshot = snapshot;
      return;
    }
    if (lobbyStateFits(this.world, state) !== null) return void this.stats.badPackets++;
    const first = !this.everSynced;
    restoreLobbyState(this.world, state);
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      if (this.slots[slot] !== slots[slot]) this.deps.rosterChanged?.(slot);
      this.slots[slot] = slots[slot]!;
      this.racePeers[slot] = racePeers[slot]!;
    }
    this.synced = this.everSynced = true;
    this.wantSnapshot = false;
    this.overflow = false;
    this.playoutError = 0;
    this.lastUseful = this.localTicks;
    this.disturbed = true;
    // The base is the snapshot's tick now: margins about inputs given before say nothing. Before the first, inputs were
    // aimed from the newest frame seen, so the lead is taken afresh from margins about inputs given from it; a lead
    // still being taken starts again from those too.
    this.leadFrom = this.inputTick;
    this.minMargin = Infinity;
    if (first || !this.leadAcquired) {
      this.leadAcquired = false;
      this.acquireUntil = -1;
    }
    this.stats.snapshotsApplied++;
    this.waitingSince = -1;
    this.filling = false;
    this.lastCodes.fill(NO_INPUT_CODE);
    this.pending = null;
    this.diverged = 'snapshot';
    this.deps.restored?.(this.world);
  }

  // A fill's catch-up is over. Its inputs were aimed at a confirmed tick standing still or catching up, so they reached
  // the host late: margins about inputs given until now say nothing of the lead, as after a snapshot.
  private filled(): void {
    this.filling = false;
    this.leadFrom = this.inputTick;
    this.minMargin = Infinity;
    this.lateWindows = 0;
    if (!this.leadAcquired) this.acquireUntil = -1;
  }

  // Consecutive frames from the next tick on, up to `limit`.
  private ready(limit: number): number {
    const next = this.world.state.tick;
    let count = 0;
    while (count < limit && this.received[(next + count) % FRAME_BUFFER]!.tick === next + count) count++;
    return count;
  }

  private playout(at: number): number {
    if (!this.synced) return 0;
    const ready = this.ready(PLAYOUT_FRAMES + CATCH_UP_EXCESS + MAX_FRAMES_PER_TICK);
    let count: number;
    if (ready === 0) {
      this.stats.stalls++;
      return 0;
    }
    // Over once every frame asked for is here and played out.
    if (this.filling && ready <= PLAYOUT_FRAMES && this.world.state.tick + ready >= this.fillTo) this.filled();
    if (ready - PLAYOUT_FRAMES > CATCH_UP_EXCESS || this.filling) {
      count = Math.min(ready - PLAYOUT_FRAMES, MAX_FRAMES_PER_TICK);
      this.playoutError = 0;
      this.disturbed = true;
    } else {
      this.playoutError += (ready - PLAYOUT_FRAMES) * PLAYOUT_GAIN;
      count = 1;
      if (this.playoutError >= 1) {
        count = 2;
        this.playoutError -= 1;
      } else if (this.playoutError <= -1) {
        count = 0;
        this.playoutError += 1;
        this.stats.skipped++;
      }
      count = Math.min(count, ready);
    }
    let steps = 0;
    while (steps < count && this.applyNext(at)) steps++;
    if (steps > 1) this.stats.doubled++;
    return steps;
  }

  private applyNext(at: number): boolean {
    const { world } = this;
    const tick = world.state.tick;
    const slot = this.received[tick % FRAME_BUFFER]!;
    const frame = slot.frame;
    if (slot.tick !== tick || !frame || tick >= MAX_LOBBY_TICK - 1) return false;
    if (frame.hash !== null && frame.hash !== hashLobbyState(world.state)) {
      this.lose('hash');
      return false;
    }
    // A start that fits but whose route can't be generated yet waits (no frame applied, like a late one), no resync.
    let waiting = false;
    const fits = frameFits(world, this.slots, frame, (seed) => this.affordRoute(seed, tick) || ((waiting = true), false));
    if (waiting) return false;
    if (!fits) {
      this.lose('frame');
      return false;
    }
    slot.tick = -1;
    slot.frame = null;
    const own = this.slots.indexOf(this.deps.self);
    applyFrame(world, this.slots, this.racePeers, frame);
    const mine = this.slots.indexOf(this.deps.self);
    if (mine >= 0 && own === mine) {
      this.stats.ownInputs++;
      const index = tick % INPUT_RING;
      if (this.inputTicks[index] === tick) {
        const latency = this.localTicks - this.sampledAt[index]!;
        this.stats.latencySum += latency;
        this.stats.latencyMax = Math.max(this.stats.latencyMax, latency);
        if (this.inputCodes[index] !== frame.codes[mine]) this.stats.ownSubstituted++;
      } else this.stats.ownSubstituted++;
    }
    this.observe(frame);
    this.waitingSince = -1;
    this.stats.framesApplied++;
    this.lastStepAt = at;
    this.deps.stepped?.(world);
    if (this.reports.take(world)) this.deps.raceShown?.(this.reports.events, world, mine);
    return true;
  }

  // Whether a route for a seed from the host may be generated now, using a token (none when the seed is known).
  // Tokens come back by the clock, so ticks a stall or a hidden tab dropped refill them too.
  private affordRoute(seed: number, tick: number): boolean {
    if (routeKnown(this.world, seed)) return true;
    const now = this.deps.now();
    this.routeTokens = Math.min(ROUTE_BURST, this.routeTokens + Math.max(0, now - this.routeTokensAt) / ROUTE_REFILL_MS);
    this.routeTokensAt = now;
    if (this.routeTokens < 1) {
      if (this.heldFor !== tick) this.stats.routesRefused++;
      this.heldFor = tick;
      return false;
    }
    this.routeTokens--;
    this.stats.routeGenerations++;
    return true;
  }

  // Until the first frame or snapshot: tried every tick while the link isn't open (the send fails), then repeated.
  private hello(): void {
    if (this.firstFrameAt >= 0 || this.everSynced || this.localTicks - this.lastHello < HELLO_EVERY) return;
    if (!this.deps.transport.sendControl(this.deps.host, encodeHello())) return;
    this.lastHello = this.localTicks;
    this.stats.hellosSent++;
  }

  // The host runs another city: nothing here is its state any more.
  private toOtherCity(): void {
    if (!this.otherCity) this.otherCitySince = this.localTicks;
    this.otherCity = true;
    this.synced = false;
    this.wantSnapshot = true;
    this.heldSnapshot = null;
    this.pending = null;
    this.diverged = null;
    this.filling = false;
  }

  // A snapshot of this city after another's is of a new simulation of the host's (its tick may be far below this
  // state's): from here on the guest is what a new one would be, every field from a fresh instance but the counters,
  // its route budget, its pace and when it last asked the host (kept on the fresh local clock, so a guest that waited
  // on another city still asks no sooner than its gap allows). Its buffered frames go too: they are the other city's
  // as well as the new simulation's, with no way to tell them apart.
  private startAfresh(): void {
    const fresh = new LobbyGuest(this.deps);
    fresh.lastRequest = this.lastRequest - this.localTicks;
    fresh.routeTokens = this.routeTokens;
    fresh.routeTokensAt = this.routeTokensAt;
    fresh.pace = this.pace;
    this.stats.lead = START_LEAD;
    Object.assign(this, fresh, { stats: this.stats });
  }

  // The state no longer matches the host's: held until a snapshot.
  private lose(reason: ResyncReason): void {
    this.synced = false;
    this.pending = null;
    this.diverged = null;
    this.request(reason);
  }

  // A frame just applied to the confirmed state: does the prediction still hold?
  private observe(frame: Frame): void {
    const path = this.pending ?? this.shownPath;
    const fits = path && this.diverged === null ? this.matches(path, frame) : null;
    for (let slot = 0; slot < MAX_PLAYERS; slot++) this.lastCodes[slot] = frame.mask & (1 << slot) ? frame.codes[slot]! : NO_INPUT_CODE;
    if (fits !== null && fits !== true) this.diverged = fits;
    for (const { slot } of frame.events) this.deps.rosterChanged?.(slot);
  }

  private matches(path: Prediction, frame: Frame): true | Divergence {
    if (path.world.state.tick <= frame.tick) return 'behind';
    if (frame.race) return 'race';
    if (frame.events.length > 0 || frame.mask !== path.mask) return 'roster';
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      if (!(frame.mask & (1 << slot))) continue;
      const predicted = slot === path.own ? this.ownPredicted(path, frame.tick) : path.others[slot]!;
      if (frame.codes[slot] !== predicted) return 'input';
    }
    return true;
  }

  private ownPredicted(path: Prediction, tick: number): number {
    return this.givenInput(tick) ?? path.others[path.own]!;
  }

  // Each local tick, after the input is given: the shown prediction stepped on to the present tick, then a replay
  // started if it no longer holds and none is running, and the running one stepped as its budget allows.
  private predict(at: number): void {
    if (!this.synced) return;
    this.replayTokens = Math.min(REPLAY_BURST, this.replayTokens + REPLAY_STEPS_PER_TICK);
    const confirmed = this.world.state.tick;
    const target = Math.max(confirmed, Math.min(this.inputTick + 1, confirmed + MAX_PREDICTION_TICKS));
    // A running replay the confirmed state has passed holds nothing worth finishing.
    if (this.diverged !== null && (!this.pending || this.pending.world.state.tick <= confirmed)) this.restart();
    if (!this.pending && !this.shownPath) this.restart();
    const before = this.shownPath?.world.state.tick ?? -1;
    this.rebaseIfBehind();
    let shown = this.shownPath;
    if (shown) this.stepPath(shown, target, this.budget);
    // A difference found while a replay ran is replayed as soon as that one is swapped in.
    for (let replays = 0; replays < 2 && this.pending; replays++) {
      const pending = this.pending;
      this.replayTokens -= this.stepPath(pending, target, Math.min(this.budget, this.replayTokens));
      if (pending.world.state.tick < target) break;
      this.swap();
      if (this.diverged !== null) this.restart();
    }
    shown = this.shownPath;
    if (!shown) return;
    const tick = shown.world.state.tick;
    if (tick > before) this.shownStepAt = at;
    this.stats.horizon = tick - confirmed;
    this.stats.maxHorizon = Math.max(this.stats.maxHorizon, this.stats.horizon);
  }

  // Never an older state than the confirmed one on screen (a guest catching up after a stall, a snapshot).
  private rebaseIfBehind(): void {
    const shown = this.shownPath;
    if (!this.synced || !shown || shown.world.state.tick >= this.world.state.tick) return;
    this.stats.rebases++;
    this.shownPath = this.fromConfirmed(shown.world);
    this.shownChanged = true;
  }

  private restart(): void {
    const reason = this.diverged ?? 'snapshot';
    this.diverged = null;
    if (reason === 'behind') this.stats.rebases++;
    else {
      this.stats.rewinds++;
      this.stats.rewindReasons[reason]++;
    }
    // One route cache for the three worlds.
    const world = this.pending?.world ?? this.spare ?? { ...createLobbyWorld(this.world.settings, false, this.world.city), carSettings: this.world.carSettings, routes: this.world.routes };
    if (world === this.spare) this.spare = null;
    this.pending = this.fromConfirmed(world);
  }

  private fromConfirmed(world: LobbyWorld): Prediction {
    copyLobbyWorld(world, this.world);
    let mask = 0;
    for (let slot = 0; slot < MAX_PLAYERS; slot++) if (this.slots[slot] !== null) mask |= 1 << slot;
    return { world, slots: [...this.slots], own: this.slots.indexOf(this.deps.self), mask, others: this.lastCodes.slice(), from: this.world.state.tick };
  }

  // Whether a difference is still being replayed (or waits for its replay), an older prediction shown meanwhile.
  replaying(): boolean {
    return this.pending !== null || this.diverged !== null;
  }

  private swap(): void {
    const old = this.shownPath;
    const next = this.pending!;
    this.pending = null;
    this.shownPath = next;
    this.shownChanged = true;
    this.stats.swaps++;
    if (!old) return;
    this.spare = old.world;
    // The two at the same tick: the old one's state against the new one's, or before its step this tick.
    const ahead = next.world.state.tick - old.world.state.tick;
    // A race started between the two: the cars were put on the grid, not moved.
    if ((ahead !== 0 && ahead !== 1) || !this.deps.corrected || old.world.state.race?.startTick !== next.world.state.race?.startTick) return;
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      const was = old.world.state.cars[slot];
      const is = ahead === 0 ? next.world.state.cars[slot] : next.world.previousCars[slot];
      if (slot === next.own || !was || !is || old.slots[slot] !== next.slots[slot]) continue;
      if (was.x !== is.x || was.z !== is.z || was.heading !== is.heading) this.deps.corrected(slot, was.x - is.x, was.z - is.z, was.heading - is.heading);
    }
  }

  // Steps a prediction towards `target`, at most `limit` steps; gives the steps taken.
  private stepPath(path: Prediction, target: number, limit: number): number {
    const replay = path === this.pending;
    let steps = 0;
    while (path.world.state.tick < target && steps < limit && this.budget > 0) {
      const tick = path.world.state.tick;
      const inputs = this.predictInputs;
      inputs.set(path.others);
      if (path.own >= 0) inputs[path.own] = this.ownPredicted(path, tick);
      stepLobbyWorld(path.world, inputs);
      steps++;
      this.budget--;
      this.stats.predictedSteps++;
      if (replay) this.stats.replayedTicks++;
      const fresh = tick > this.effectsThrough;
      if (fresh) {
        this.effectsThrough = tick;
        const index = tick % INPUT_RING;
        if (path.own >= 0 && this.inputTicks[index] === tick) {
          const latency = this.localTicks - this.sampledAt[index]!;
          this.stats.shownInputs++;
          this.stats.shownLatencySum += latency;
          this.stats.shownLatencyMax = Math.max(this.stats.shownLatencyMax, latency);
        }
      }
      this.lastShown = path.world;
      this.deps.shown?.(path.world, path.own, fresh);
      if (this.reports.take(path.world)) this.deps.raceShown?.(this.reports.events, path.world, path.own);
    }
    return steps;
  }

  private request(reason: ResyncReason): void {
    this.wantSnapshot = true;
    // One is here, waiting for its route: asking again would only use up the host's resync limit.
    if (this.heldSnapshot) return;
    if (this.localTicks - this.lastRequest < RESYNC_REQUEST_GAP) return;
    this.lastRequest = this.localTicks;
    if (this.waitingSince < 0) this.waitingSince = this.localTicks;
    this.stats.resyncRequests++;
    this.stats.resyncReasons[reason]++;
    this.deps.transport.sendControl(this.deps.host, encodeResyncRequest(reason));
  }

  // When a snapshot is needed.
  private check(): void {
    if (this.otherCity) {
      if (this.localTicks - Math.max(this.lastRequest, this.otherCitySince) >= OTHER_CITY_REQUEST_GAP) this.request(this.everSynced ? 'gap' : 'join');
      return;
    }
    if (this.synced) {
      if (this.localTicks < this.rejoinUntil) return;
      const next = this.world.state.tick;
      if (this.overflow) {
        this.overflow = false;
        return this.request('behind');
      }
      if (this.gapped()) return this.fill(next);
      if (this.lastPacket >= 0 && this.lastPacket - this.lastUseful >= STUCK_TICKS && this.localTicks - this.lastUseful >= STUCK_TICKS) return this.request('stuck');
      return;
    }
    if (this.firstFrameAt < 0 || this.localTicks - this.firstFrameAt < SNAPSHOT_WAIT) return;
    this.request(this.everSynced ? 'gap' : 'join');
  }

  // The frames from the first one missing up to the first one here, at most MAX_FILL_FRAMES: from `next`, or while that
  // was asked for less than FILL_REQUEST_GAP ago, the first missing past the range asked (a second hole) if no steady
  // packet can bring it any more.
  private fill(next: number): void {
    let from = next;
    if (next < this.fillTo && this.localTicks - this.lastFill < FILL_REQUEST_GAP) {
      from = this.fillTo;
      while (from <= this.newestSeen - FILL_AFTER && this.received[from % FRAME_BUFFER]!.tick === from) from++;
      if (from > this.newestSeen - FILL_AFTER) return;
    }
    next = from;
    let end = next + 1;
    while (end < this.newestSeen && end - next < MAX_FILL_FRAMES && this.received[end % FRAME_BUFFER]!.tick !== end) end++;
    this.lastFill = this.localTicks;
    this.fillTo = end;
    // Margins heard since the gap began are about inputs that will reach the host late.
    if (!this.filling) {
      this.minMargin = Infinity;
      this.disturbed = true;
    }
    this.filling = true;
    if (this.waitingSince < 0) this.waitingSince = this.localTicks;
    this.stats.fillRequests++;
    this.deps.transport.sendControl(this.deps.host, encodeFillRequest(next, end - next));
  }

  private sample(): boolean {
    const code = ownCode(this.deps);
    // Aimed from the newest frame seen while the confirmed state waits for a fill or catches up, as before the first
    // snapshot: from the confirmed tick they would reach the host late.
    const seen = this.newestSeen + 1 - PLAYOUT_FRAMES;
    const base = this.synced ? (this.filling ? Math.max(this.world.state.tick, seen) : this.world.state.tick) : this.newestSeen >= 0 ? seen : null;
    if (base === null) return false;
    const desired = Math.min(MAX_LOBBY_TICK - 2, Math.max(0, base + this.lead));
    if (this.inputTick < 0 || desired - this.inputTick > INPUT_RING / 2) {
      this.inputTick = desired - 1;
      this.firstInputTick = desired;
    }
    let gave = false;
    while (this.inputTick < desired) {
      const tick = ++this.inputTick;
      const index = tick % INPUT_RING;
      this.inputTicks[index] = tick;
      this.inputCodes[index] = code;
      this.sampledAt[index] = this.localTicks;
      gave = true;
    }
    return gave;
  }

  private sendInputs(): void {
    const from = Math.max(this.sentNewest[0]! + 1, this.firstInputTick, this.inputTick - MAX_INPUT_COUNT + 1);
    const count = this.inputTick - from + 1;
    this.sentNewest.shift();
    this.sentNewest.push(this.inputTick);
    const codes = new Uint8Array(count);
    for (let i = 0; i < count; i++) codes[i] = this.inputCodes[(this.inputTick - count + 1 + i) % INPUT_RING]!;
    const bytes = encodeInputPacket(this.inputTick, codes);
    this.deps.transport.sendInputs(this.deps.host, bytes);
    this.stats.packetsSent++;
    this.stats.bytesSent += bytes.length;
  }

  private setLead(lead: number): void {
    this.lead = this.stats.lead = Math.max(MIN_LEAD, Math.min(MAX_LEAD, Math.round(lead)));
    this.leadFrom = this.inputTick;
    this.settleUntil = this.localTicks + LEAD_SETTLE;
    this.windowStart = this.localTicks;
    this.minMargin = Infinity;
    this.disturbed = false;
  }

  // The next frame is missing and no steady packet can bring it any more.
  private gapped(): boolean {
    const next = this.world.state.tick;
    return this.synced && this.received[next % FRAME_BUFFER]!.tick !== next && this.newestSeen - next >= FILL_AFTER;
  }

  // Margins heard through a gap or a fill's catch-up are about inputs from before the outage or aimed at a confirmed
  // tick that was behind: they say nothing of the lead.
  private margin(margin: number, newest: number): void {
    if (this.filling || this.gapped() || margin <= -MARGIN_LIMIT || margin + newest <= this.leadFrom) return;
    if (!this.leadAcquired) {
      // Taken from the smallest margin over ACQUIRE_TICKS from the first, so a slow page's bursts count.
      if (this.acquireUntil < 0) this.acquireUntil = this.localTicks + ACQUIRE_TICKS;
      this.minMargin = Math.min(this.minMargin, margin);
      return;
    }
    if (this.localTicks < this.settleUntil) return;
    this.minMargin = Math.min(this.minMargin, margin);
  }

  private adjustLead(): void {
    if (!this.leadAcquired) {
      if (this.acquireUntil < 0 || this.localTicks < this.acquireUntil) return;
      const min = this.minMargin;
      // Never from no margin at all (it would take the lead to MIN_LEAD).
      if (min === Infinity) return void (this.acquireUntil = -1);
      this.leadAcquired = true;
      this.acquireUntil = -1;
      // Margins right after a join swing widely: the first window late after it raises the lead even if disturbed.
      this.lateWindows = PERSISTENT_LATE_WINDOWS - 1;
      return this.setLead(this.lead - min + TARGET_MARGIN);
    }
    if (this.localTicks < this.settleUntil) {
      this.windowStart = this.localTicks;
      return;
    }
    if (this.localTicks - this.windowStart < LEAD_WINDOW) return;
    const min = this.minMargin;
    const disturbed = this.disturbed;
    this.windowStart = this.localTicks;
    this.minMargin = Infinity;
    this.disturbed = false;
    if (min === Infinity) return;
    this.lateWindows = min < TARGET_MARGIN ? this.lateWindows + 1 : 0;
    // A window the guest disturbed itself says nothing alone; late in the one before too, the lateness is its pace.
    if (min < TARGET_MARGIN && (!disturbed || this.lateWindows >= PERSISTENT_LATE_WINDOWS)) this.setLead(this.lead + TARGET_MARGIN - min);
    else if (min > TARGET_MARGIN + LEAD_SLACK) this.setLead(this.lead - Math.max(1, Math.floor((min - TARGET_MARGIN) / 2)));
  }
}
