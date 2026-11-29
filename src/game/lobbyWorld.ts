import { collideCar, createCar, DEFAULT_CAR_SETTINGS, stepCar, type Car, type CarSettings, type Impact } from './car.ts';
import { NO_INPUT } from './carInput.ts';
import { resolveCarContacts } from './carContact.ts';
import { codeInput, inputCode, isInputCode } from './inputLog.ts';
import { lobbyCitySettings, MAX_PLAYERS, type LobbySettings } from './lobbySettings.ts';
import { generateCityData, startJunction, type CityData } from './world.ts';

// A lobby's simulation: one city, a car per player slot, stepped from one input code per slot per tick. The city is
// generated once and never changed by a step; everything a tick changes is the LobbyState, plain data that is
// copied, restored, encoded and hashed on its own.

export const LOBBY_CAR_SETTINGS: Readonly<CarSettings> = Object.freeze({ ...DEFAULT_CAR_SETTINGS });

export interface LobbyState {
  tick: number; // whole ticks, 0 to MAX_LOBBY_TICK
  cars: (Car | null)[]; // MAX_PLAYERS slots, null when empty
}

export interface LobbyWorld {
  settings: LobbySettings;
  city: CityData;
  carSettings: Readonly<CarSettings>;
  state: LobbyState;
  previousCars: (Car | null)[]; // each car before the last tick, for drawing between ticks; not part of the state
  impacts: (Impact | null)[]; // what the last step did per slot, overwritten by the next one
}

// One 5-bit input code (inputLog.ts) per slot; an empty slot's is ignored. Make it with lobbyInputs() so every
// slot has one: the caller fills in a prediction for any input that hasn't arrived.
export type LobbyInputs = Uint8Array;

export const MAX_LOBBY_TICK = 0x7fffffff; // about 414 days at 60 Hz; the binary form holds it as a uint32

const NO_INPUT_CODE = inputCode(NO_INPUT);

export function lobbyInputs(): LobbyInputs {
  return new Uint8Array(MAX_PLAYERS).fill(NO_INPUT_CODE);
}

export function emptyLobbyState(): LobbyState {
  return { tick: 0, cars: Array.from({ length: MAX_PLAYERS }, () => null) };
}

// `city` is the city already built from lobbyCitySettings(settings), when there is one: it is only read.
export function createLobbyWorld(settings: LobbySettings, vertices = true, city?: CityData): LobbyWorld {
  return {
    settings,
    city: city ?? generateCityData(lobbyCitySettings(settings), vertices),
    carSettings: LOBBY_CAR_SETTINGS,
    state: emptyLobbyState(),
    previousCars: Array.from({ length: MAX_PLAYERS }, () => null),
    impacts: Array.from({ length: MAX_PLAYERS }, () => null),
  };
}

// Spawn spots round the middle junction: two per leg, one in each lane, SPAWN_DISTANCE out from its centre, facing
// away from it. Slots 0-3 take the right-hand lanes of north, east, south and west, 4-7 the left-hand ones.
export const SPAWN_DISTANCE = 14; // m from the junction's centre to the car's
export const SPAWN_LANE_OFFSET = 3; // m from the centre line, the middle of a street's lane

export interface SpawnSpot {
  x: number;
  z: number;
  quarterTurns: number; // left of north
  heading: number; // quarterTurns × π/2
}

// Per leg: the outward direction, and the right-hand side facing it. Heading 0 faces -Z, positive turns left.
const LEGS: readonly { quarterTurns: number; outX: number; outZ: number; rightX: number; rightZ: number }[] = [
  { quarterTurns: 0, outX: 0, outZ: -1, rightX: 1, rightZ: 0 },
  { quarterTurns: -1, outX: 1, outZ: 0, rightX: 0, rightZ: 1 },
  { quarterTurns: 2, outX: 0, outZ: 1, rightX: -1, rightZ: 0 },
  { quarterTurns: 1, outX: -1, outZ: 0, rightX: 0, rightZ: -1 },
];

function checkSlot(slot: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_PLAYERS) throw new RangeError(`Lobby slot ${slot}`);
}

export function lobbySpawn(city: CityData, slot: number): SpawnSpot {
  checkSlot(slot);
  const { x, z } = startJunction(city.city);
  const leg = LEGS[slot % LEGS.length]!;
  const side = slot < LEGS.length ? 1 : -1;
  return {
    x: x + leg.outX * SPAWN_DISTANCE + leg.rightX * side * SPAWN_LANE_OFFSET,
    z: z + leg.outZ * SPAWN_DISTANCE + leg.rightZ * side * SPAWN_LANE_OFFSET,
    quarterTurns: leg.quarterTurns,
    heading: leg.quarterTurns * (Math.PI / 2),
  };
}

// A standing car on the slot's spawn spot; one already in the slot is replaced. Another car standing on the spot is
// eased out of the way over the next ticks (carContact.ts).
export function addCar(world: LobbyWorld, slot: number): void {
  const { x, z, heading } = lobbySpawn(world.city, slot);
  const car = createCar(x, z, heading);
  world.state.cars[slot] = car;
  world.previousCars[slot] = { ...car };
  world.impacts[slot] = null;
}

export function removeCar(world: LobbyWorld, slot: number): void {
  checkSlot(slot);
  world.state.cars[slot] = null;
  world.previousCars[slot] = null;
  world.impacts[slot] = null;
}

function copyCar(into: Car | null, from: Car): Car {
  if (!into) return { ...from };
  into.x = from.x;
  into.z = from.z;
  into.heading = from.heading;
  into.velocityX = from.velocityX;
  into.velocityZ = from.velocityZ;
  into.drifting = from.drifting;
  into.traction = from.traction;
  return into;
}

// One tick for every occupied slot, in slot order, by single player's code (stepWorld's car step and collision), then
// the cars against each other (carContact.ts); cars that touch nothing move exactly as in single player. Returns
// world.impacts (per slot the hardest of its wall and car impacts), reused from step to step. Throws before changing anything if an input is not a code.
export function stepLobbyWorld(world: LobbyWorld, inputs: LobbyInputs): (Impact | null)[] {
  const { state, previousCars, impacts, carSettings } = world;
  if (inputs.length !== MAX_PLAYERS) throw new RangeError(`Lobby inputs: ${inputs.length} slots`);
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    if (state.cars[slot] && !isInputCode(inputs[slot]!)) throw new RangeError(`Lobby input code ${inputs[slot]} in slot ${slot}`);
  }
  if (state.tick >= MAX_LOBBY_TICK) throw new RangeError('Lobby tick out of range');
  const colliders = world.city.colliders;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const car = state.cars[slot];
    if (!car) {
      impacts[slot] = null;
      continue;
    }
    const previous = (previousCars[slot] = copyCar(previousCars[slot] ?? null, car));
    stepCar(car, codeInput(inputs[slot]!), carSettings);
    impacts[slot] = collideCar(car, previous.x, previous.z, colliders, carSettings);
  }
  resolveCarContacts(state.cars, previousCars, impacts, colliders, carSettings);
  state.tick++;
  return impacts;
}

// Makes `into` equal to `from`, reusing its car objects, so a reused snapshot costs no allocation.
export function copyLobbyState(into: LobbyState, from: LobbyState): LobbyState {
  into.tick = from.tick;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const car = from.cars[slot];
    into.cars[slot] = car ? copyCar(into.cars[slot] ?? null, car) : null;
  }
  return into;
}

export function captureLobbyState(world: LobbyWorld, into: LobbyState = emptyLobbyState()): LobbyState {
  return copyLobbyState(into, world.state);
}

// Makes `into` (a world on the same city) step and draw as `from`: its state and previous cars, no impacts.
export function copyLobbyWorld(into: LobbyWorld, from: LobbyWorld): void {
  copyLobbyState(into.state, from.state);
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const previous = from.previousCars[slot] ?? null;
    into.previousCars[slot] = previous ? copyCar(into.previousCars[slot] ?? null, previous) : null;
    into.impacts[slot] = null;
  }
}

// The cars are drawn standing where they were restored to until the next step.
export function restoreLobbyState(world: LobbyWorld, state: LobbyState): void {
  copyLobbyState(world.state, state);
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const car = world.state.cars[slot];
    world.previousCars[slot] = car ? copyCar(world.previousCars[slot] ?? null, car) : null;
    world.impacts[slot] = null;
  }
}

// The binary form, little endian: a version byte (LOBBY_STATE_VERSION), the tick as a uint32, the slot count
// (MAX_PLAYERS) as a byte, a bitmask of the occupied slots (bit n slot n, one byte per 8 slots, bits past the slot
// count 0), then per occupied slot in order x, z, heading, velocityX, velocityZ and traction as float64 exactly as
// they are, and drifting as a byte 0 or 1. Every number finite. So a state has exactly one encoding.
export const LOBBY_STATE_VERSION = 1;
const HEADER_BYTES = 1 + 4 + 1;
const MASK_BYTES = Math.ceil(MAX_PLAYERS / 8);
const CAR_FLOATS = 6;
const CAR_BYTES = CAR_FLOATS * 8 + 1;
export const MAX_LOBBY_STATE_BYTES = HEADER_BYTES + MASK_BYTES + MAX_PLAYERS * CAR_BYTES;

// What the decoder accepts: every state the simulation reaches, and nothing that makes a step slow or meaningless
// (collideCar walks a tick's move in 0.1 m pieces, so a huge speed is a huge loop).
// Pedals fade to nothing at top speed (32 m/s), turning keeps the speed and a wall bounce only removes some, so a car
// never gets near this. Car-against-car contact only exchanges speeds between cars and never adds any (carContact.test.ts).
export const MAX_LOBBY_SPEED = 100; // m/s, per velocity component
// The largest lobby city (10 blocks) reaches at most about 480 m from the origin, wall included, if every road were
// an avenue (424 m over seeds 1-200 at many avenues), and the car can't get past the wall; lobbyWorld.test.ts checks
// the largest cities stay under a quarter of this.
export const MAX_LOBBY_POSITION = 4096; // m, |x| and |z|
// Heading is never wrapped: at the fastest steering (2 rad/s) for every tick up to MAX_LOBBY_TICK it stays under
// 7.2e7 rad. deterministic.ts reduces any argument with + - * / and Math.round only, so it is the same everywhere;
// this keeps the reduction's rest within a few ulps of π/4.
export const MAX_LOBBY_HEADING = 2 ** 30; // rad
// Traction eases between 0 and 1 and never overshoots.
const MIN_TRACTION = 0;
const MAX_TRACTION = 1;

export type LobbyStateFault =
  | 'length'
  | 'version'
  | 'slots'
  | 'tick'
  | 'mask'
  | 'number'
  | 'drifting'
  | 'position'
  | 'heading'
  | 'speed'
  | 'traction';

export type DecodedLobbyState = { ok: true; state: LobbyState } | { ok: false; fault: LobbyStateFault };

function encodedSize(state: LobbyState): number {
  let size = HEADER_BYTES + MASK_BYTES;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) if (state.cars[slot]) size += CAR_BYTES;
  return size;
}

function writeNumber(view: DataView, offset: number, value: number): number {
  if (!Number.isFinite(value)) throw new RangeError('Lobby state: a car number is not finite');
  view.setFloat64(offset, value, true);
  return offset + 8;
}

// Writes the state's binary form into `bytes` from 0 and gives its length. Throws for a state that has none.
function writeLobbyState(state: LobbyState, view: DataView): number {
  if (!Number.isInteger(state.tick) || state.tick < 0 || state.tick > MAX_LOBBY_TICK) throw new RangeError(`Lobby tick ${state.tick}`);
  if (state.cars.length !== MAX_PLAYERS) throw new RangeError(`Lobby state: ${state.cars.length} slots`);
  view.setUint8(0, LOBBY_STATE_VERSION);
  view.setUint32(1, state.tick, true);
  view.setUint8(5, MAX_PLAYERS);
  let offset = HEADER_BYTES + MASK_BYTES;
  for (let i = 0; i < MASK_BYTES; i++) view.setUint8(HEADER_BYTES + i, 0);
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const car = state.cars[slot];
    if (!car) continue;
    const maskByte = HEADER_BYTES + (slot >> 3);
    view.setUint8(maskByte, view.getUint8(maskByte) | (1 << (slot & 7)));
    offset = writeNumber(view, offset, car.x);
    offset = writeNumber(view, offset, car.z);
    offset = writeNumber(view, offset, car.heading);
    offset = writeNumber(view, offset, car.velocityX);
    offset = writeNumber(view, offset, car.velocityZ);
    offset = writeNumber(view, offset, car.traction);
    view.setUint8(offset++, car.drifting ? 1 : 0);
  }
  return offset;
}

export function encodeLobbyState(state: LobbyState): Uint8Array {
  const bytes = new Uint8Array(encodedSize(state));
  writeLobbyState(state, new DataView(bytes.buffer));
  return bytes;
}

// Any bytes in, never a throw: a state or why not. A state at MAX_LOBBY_TICK can't be stepped, so it is refused too.
export function decodeLobbyState(bytes: Uint8Array): DecodedLobbyState {
  if (bytes.length < HEADER_BYTES + MASK_BYTES || bytes.length > MAX_LOBBY_STATE_BYTES) return { ok: false, fault: 'length' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(0) !== LOBBY_STATE_VERSION) return { ok: false, fault: 'version' };
  const tick = view.getUint32(1, true);
  if (tick >= MAX_LOBBY_TICK) return { ok: false, fault: 'tick' };
  if (view.getUint8(5) !== MAX_PLAYERS) return { ok: false, fault: 'slots' };
  let occupied = 0;
  for (let slot = 0; slot < MASK_BYTES * 8; slot++) {
    if (!(view.getUint8(HEADER_BYTES + (slot >> 3)) & (1 << (slot & 7)))) continue;
    if (slot >= MAX_PLAYERS) return { ok: false, fault: 'mask' };
    occupied++;
  }
  if (bytes.length !== HEADER_BYTES + MASK_BYTES + occupied * CAR_BYTES) return { ok: false, fault: 'length' };
  const state = emptyLobbyState();
  state.tick = tick;
  let offset = HEADER_BYTES + MASK_BYTES;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    if (!(view.getUint8(HEADER_BYTES + (slot >> 3)) & (1 << (slot & 7)))) continue;
    const values: number[] = [];
    for (let i = 0; i < CAR_FLOATS; i++) {
      const value = view.getFloat64(offset, true);
      if (!Number.isFinite(value)) return { ok: false, fault: 'number' };
      values.push(value);
      offset += 8;
    }
    const drifting = view.getUint8(offset++);
    if (drifting > 1) return { ok: false, fault: 'drifting' };
    const [x, z, heading, velocityX, velocityZ, traction] = values as [number, number, number, number, number, number];
    if (Math.abs(x) > MAX_LOBBY_POSITION || Math.abs(z) > MAX_LOBBY_POSITION) return { ok: false, fault: 'position' };
    if (Math.abs(heading) > MAX_LOBBY_HEADING) return { ok: false, fault: 'heading' };
    if (Math.abs(velocityX) > MAX_LOBBY_SPEED || Math.abs(velocityZ) > MAX_LOBBY_SPEED) return { ok: false, fault: 'speed' };
    if (!(traction >= MIN_TRACTION && traction <= MAX_TRACTION)) return { ok: false, fault: 'traction' };
    state.cars[slot] = { x, z, heading, velocityX, velocityZ, drifting: drifting === 1, traction };
  }
  return { ok: true, state };
}

// 32-bit FNV-1a over the state's binary form: the version byte, the tick, the slot count, which slots are occupied
// and every field of every car (x, z, heading, velocityX, velocityZ, traction as exact float64 bytes, drifting).
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const hashBuffer = new Uint8Array(MAX_LOBBY_STATE_BYTES);
const hashView = new DataView(hashBuffer.buffer);

export function hashLobbyState(state: LobbyState): number {
  const length = writeLobbyState(state, hashView);
  let hash = FNV_OFFSET;
  for (let i = 0; i < length; i++) hash = Math.imul(hash ^ hashBuffer[i]!, FNV_PRIME);
  return hash >>> 0;
}
