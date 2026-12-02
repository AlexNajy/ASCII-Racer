import { collideCar, createCar, DEFAULT_CAR_SETTINGS, stepCar, type Car, type CarSettings, type Impact } from './car.ts';
import { NO_INPUT } from './carInput.ts';
import { resolveCarContacts } from './carContact.ts';
import { codeInput, inputCode, isInputCode } from './inputLog.ts';
import {
  advanceLobbyRace,
  clearRaceEvents,
  copyLobbyRace,
  createLobbyRacer,
  endRace,
  gridSpot,
  holdsCar,
  LOBBY_RACE_GRACE,
  LOBBY_RACE_LIMIT,
  LOBBY_RACE_PHASES,
  lobbyRaceEvents,
  MAX_LOBBY_GATES,
  NO_TICK,
  type LobbyRace,
  type LobbyRaceEvents,
  type LobbyRacer,
} from './lobbyRace.ts';
import { lobbyCitySettings, lobbyRouteLength, MAX_PLAYERS, type LobbySettings } from './lobbySettings.ts';
import { COUNTDOWN_TICKS } from './race.ts';
import { generateRoute, RouteError, type Route } from './route.ts';
import { generateCityData, startJunction, type CityData } from './world.ts';

// A lobby's simulation: one city, a car per player slot, stepped from one input code per slot per tick. The city is
// generated once and never changed by a step; everything a tick changes is the LobbyState, plain data that is
// copied, restored, encoded and hashed on its own.

export const LOBBY_CAR_SETTINGS: Readonly<CarSettings> = Object.freeze({ ...DEFAULT_CAR_SETTINGS });

export interface LobbyState {
  tick: number; // whole ticks, 0 to MAX_LOBBY_TICK
  cars: (Car | null)[]; // MAX_PLAYERS slots, null when empty
  race: LobbyRace | null; // the last race started, kept with its results after its end; null before the first
}

export interface LobbyWorld {
  settings: LobbySettings;
  city: CityData;
  carSettings: Readonly<CarSettings>;
  state: LobbyState;
  previousCars: (Car | null)[]; // each car before the last tick, for drawing between ticks; not part of the state
  impacts: (Impact | null)[]; // what the last step did per slot, overwritten by the next one
  raceEvents: LobbyRaceEvents; // what the last step did to the race, overwritten by the next one
  route: Route | null; // state.race's, derived from its seed
  routes: Map<number, Route | null>; // the last few seeds' routes on this city, null where none can be made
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
  return { tick: 0, cars: Array.from({ length: MAX_PLAYERS }, () => null), race: null };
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
    raceEvents: lobbyRaceEvents(),
    route: null,
    routes: new Map(),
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

// A racer whose car is removed or replaced is out of the race; a car joining during a race is not a racer.
function leaveRace(world: LobbyWorld, slot: number): void {
  const racer = world.state.race?.racers[slot];
  if (racer) racer.left = true;
}

// A standing car on the slot's spawn spot; one already in the slot is replaced. Another car standing on the spot is
// eased out of the way over the next ticks (carContact.ts).
export function addCar(world: LobbyWorld, slot: number): void {
  const { x, z, heading } = lobbySpawn(world.city, slot);
  leaveRace(world, slot);
  const car = createCar(x, z, heading);
  world.state.cars[slot] = car;
  world.previousCars[slot] = { ...car };
  world.impacts[slot] = null;
}

export function removeCar(world: LobbyWorld, slot: number): void {
  checkSlot(slot);
  leaveRace(world, slot);
  world.state.cars[slot] = null;
  world.previousCars[slot] = null;
  world.impacts[slot] = null;
}

export const MAX_ROUTE_SEED = 0xffffffff;
const ROUTE_CACHE_SIZE = 4;

// The route a race of this lobby has for `seed`, or null where the city can't hold one. Generation is bounded by the
// route search's own limits (under 30 ms at worst on any lobby city); the last few seeds are kept.
export function lobbyRoute(world: LobbyWorld, seed: number): Route | null {
  if (world.route?.seed === seed) return world.route;
  if (world.routes.has(seed)) return world.routes.get(seed)!;
  let route: Route | null = null;
  try {
    route = generateRoute(world.city.roadGraph, seed, { length: lobbyRouteLength(world.settings) });
  } catch (error) {
    if (!(error instanceof RouteError)) throw error;
  }
  if (route && route.gates.length > MAX_LOBBY_GATES) route = null;
  if (world.routes.size >= ROUTE_CACHE_SIZE) world.routes.delete(world.routes.keys().next().value!);
  world.routes.set(seed, route);
  return route;
}

// Starts a race at the current tick, replacing any race before it: every car present is a racer, placed standing on
// the start grid in slot order. Refused (false, nothing changed) when no car is present or the seed gives no route.
export function startLobbyRace(world: LobbyWorld, seed: number): boolean {
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_ROUTE_SEED) throw new RangeError(`Route seed ${seed}`);
  const { state } = world;
  if (!state.cars.some(Boolean)) return false;
  const route = lobbyRoute(world, seed);
  if (!route) return false;
  const racers: (LobbyRacer | null)[] = [];
  let place = 0;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    world.impacts[slot] = null;
    if (!state.cars[slot]) {
      racers.push(null);
      continue;
    }
    const { x, z, heading } = gridSpot(route, place++);
    state.cars[slot] = createCar(x, z, heading);
    world.previousCars[slot] = createCar(x, z, heading);
    racers.push(createLobbyRacer());
  }
  state.race = { seed, phase: 'countdown', startTick: state.tick, endTick: NO_TICK, racers };
  world.route = route;
  clearRaceEvents(world.raceEvents);
  return true;
}

// Ends the race at the current tick (the host abandoning it); false when there is none running or counting down.
export function endLobbyRace(world: LobbyWorld): boolean {
  const { race } = world.state;
  if (!race || race.phase === 'ended') return false;
  endRace(race, world.state.tick);
  return true;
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
  const { race } = state;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const car = state.cars[slot];
    if (!car) {
      impacts[slot] = null;
      continue;
    }
    const previous = (previousCars[slot] = copyCar(previousCars[slot] ?? null, car));
    // The countdown holds a racer where it stands, its input not read, as single player's.
    if (holdsCar(race, slot)) {
      impacts[slot] = null;
      continue;
    }
    stepCar(car, codeInput(inputs[slot]!), carSettings);
    impacts[slot] = collideCar(car, previous.x, previous.z, previous.heading, colliders, carSettings);
  }
  resolveCarContacts(state.cars, previousCars, impacts, colliders, carSettings);
  // A held racer another car pushed stays standing where the push left it.
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const car = state.cars[slot];
    if (!car || !holdsCar(race, slot)) continue;
    car.velocityX = 0;
    car.velocityZ = 0;
  }
  state.tick++;
  clearRaceEvents(world.raceEvents);
  if (race && world.route) advanceLobbyRace(race, world.route, state.cars, previousCars, state.tick, world.raceEvents);
  return impacts;
}

// Makes `into` equal to `from`, reusing its car objects, so a reused snapshot costs no allocation.
export function copyLobbyState(into: LobbyState, from: LobbyState): LobbyState {
  into.tick = from.tick;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const car = from.cars[slot];
    into.cars[slot] = car ? copyCar(into.cars[slot] ?? null, car) : null;
  }
  into.race = copyLobbyRace(into.race, from.race);
  return into;
}

export function captureLobbyState(world: LobbyWorld, into: LobbyState = emptyLobbyState()): LobbyState {
  return copyLobbyState(into, world.state);
}

// Makes `into` (a world on the same city) step and draw as `from`: its state and previous cars, no impacts.
export function copyLobbyWorld(into: LobbyWorld, from: LobbyWorld): void {
  copyLobbyState(into.state, from.state);
  into.route = from.route;
  clearRaceEvents(into.raceEvents);
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const previous = from.previousCars[slot] ?? null;
    into.previousCars[slot] = previous ? copyCar(into.previousCars[slot] ?? null, previous) : null;
    into.impacts[slot] = null;
  }
}

// The cars are drawn standing where they were restored to until the next step. Throws, changing nothing, for a race
// that doesn't fit this world's city (lobbyStateFits); a decoded state given the world never does.
export function restoreLobbyState(world: LobbyWorld, state: LobbyState): void {
  const fault = lobbyStateFits(world, state);
  if (fault) throw new RangeError(`Lobby state: ${fault}`);
  copyLobbyState(world.state, state);
  world.route = state.race ? lobbyRoute(world, state.race.seed) : null;
  clearRaceEvents(world.raceEvents);
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const car = world.state.cars[slot];
    world.previousCars[slot] = car ? copyCar(world.previousCars[slot] ?? null, car) : null;
    world.impacts[slot] = null;
  }
}

// The binary form, little endian: a version byte (LOBBY_STATE_VERSION), the tick as a uint32, the slot count
// (MAX_PLAYERS) as a byte, a bitmask of the occupied slots (bit n slot n, one byte per 8 slots, bits past the slot
// count 0), then per occupied slot in order x, z, heading, velocityX, velocityZ and traction as float64 exactly as
// they are, and drifting as a byte 0 or 1. Every number finite. Then the race: a byte, 0 for none or its phase's
// index + 1, and with a race its seed, start tick and end tick as uint32 (NO_TICK as 0xffffffff), a bitmask of the
// racers' slots, and per racer in slot order its next gate as a byte, its finish tick as a uint32 (NO_TICK as
// 0xffffffff) and left as a byte 0 or 1. So a state has exactly one encoding.
export const LOBBY_STATE_VERSION = 2;
const HEADER_BYTES = 1 + 4 + 1;
const MASK_BYTES = Math.ceil(MAX_PLAYERS / 8);
const CAR_FLOATS = 6;
const CAR_BYTES = CAR_FLOATS * 8 + 1;
const RACE_HEADER_BYTES = 4 + 4 + 4 + MASK_BYTES;
const RACER_BYTES = 1 + 4 + 1;
const NO_TICK_BYTES = 0xffffffff;
export const MAX_LOBBY_STATE_BYTES = HEADER_BYTES + MASK_BYTES + MAX_PLAYERS * CAR_BYTES + 1 + RACE_HEADER_BYTES + MAX_PLAYERS * RACER_BYTES;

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
  | 'traction'
  | 'race' // a phase or a tick no race reaches
  | 'racers' // racers that don't fit the cars
  | 'route' // the seed gives no route on this city
  | 'gate'; // a gate index the route doesn't have

export type DecodedLobbyState = { ok: true; state: LobbyState } | { ok: false; fault: LobbyStateFault };

function encodedSize(state: LobbyState): number {
  let size = HEADER_BYTES + MASK_BYTES + 1;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) if (state.cars[slot]) size += CAR_BYTES;
  if (state.race) {
    size += RACE_HEADER_BYTES;
    for (let slot = 0; slot < MAX_PLAYERS; slot++) if (state.race.racers[slot]) size += RACER_BYTES;
  }
  return size;
}

function writeNumber(view: DataView, offset: number, value: number): number {
  if (!Number.isFinite(value)) throw new RangeError('Lobby state: a car number is not finite');
  view.setFloat64(offset, value, true);
  return offset + 8;
}

function writeTick(view: DataView, offset: number, tick: number): number {
  if (tick !== NO_TICK && !(Number.isInteger(tick) && tick >= 0 && tick <= MAX_LOBBY_TICK)) throw new RangeError(`Lobby race tick ${tick}`);
  view.setUint32(offset, tick === NO_TICK ? NO_TICK_BYTES : tick, true);
  return offset + 4;
}

function writeRace(race: LobbyRace, view: DataView, offset: number): number {
  const phase = LOBBY_RACE_PHASES.indexOf(race.phase);
  if (phase < 0 || !Number.isInteger(race.seed) || race.seed < 0 || race.seed > MAX_ROUTE_SEED || race.racers.length !== MAX_PLAYERS) {
    throw new RangeError('Lobby race out of range');
  }
  view.setUint8(offset++, phase + 1);
  view.setUint32(offset, race.seed, true);
  offset = writeTick(view, offset + 4, race.startTick);
  offset = writeTick(view, offset, race.endTick);
  const mask = offset;
  for (let i = 0; i < MASK_BYTES; i++) view.setUint8(offset++, 0);
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const racer = race.racers[slot];
    if (!racer) continue;
    const maskByte = mask + (slot >> 3);
    view.setUint8(maskByte, view.getUint8(maskByte) | (1 << (slot & 7)));
    if (!Number.isInteger(racer.nextGate) || racer.nextGate < 0 || racer.nextGate > MAX_LOBBY_GATES) throw new RangeError(`Lobby racer gate ${racer.nextGate}`);
    view.setUint8(offset++, racer.nextGate);
    offset = writeTick(view, offset, racer.finishTick);
    view.setUint8(offset++, racer.left ? 1 : 0);
  }
  return offset;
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
  if (!state.race) {
    view.setUint8(offset++, 0);
    return offset;
  }
  return writeRace(state.race, view, offset);
}

export function encodeLobbyState(state: LobbyState): Uint8Array {
  const bytes = new Uint8Array(encodedSize(state));
  writeLobbyState(state, new DataView(bytes.buffer));
  return bytes;
}

function readTick(view: DataView, offset: number): number {
  const value = view.getUint32(offset, true);
  return value === NO_TICK_BYTES ? NO_TICK : value;
}

// The race part of the binary form from `offset`, which must run to the end of the bytes; checked against the cars
// and the tick, everything a race can reach without its route. Never throws.
function decodeRace(view: DataView, offset: number, state: LobbyState): { ok: true; race: LobbyRace } | { ok: false; fault: LobbyStateFault } {
  if (view.byteLength < offset + RACE_HEADER_BYTES) return { ok: false, fault: 'length' };
  const phase = LOBBY_RACE_PHASES[view.getUint8(offset - 1) - 1]!;
  const seed = view.getUint32(offset, true);
  const startTick = readTick(view, offset + 4);
  const endTick = readTick(view, offset + 8);
  const mask = offset + 12;
  let racerCount = 0;
  for (let slot = 0; slot < MASK_BYTES * 8; slot++) {
    if (!(view.getUint8(mask + (slot >> 3)) & (1 << (slot & 7)))) continue;
    if (slot >= MAX_PLAYERS) return { ok: false, fault: 'mask' };
    racerCount++;
  }
  if (view.byteLength !== offset + RACE_HEADER_BYTES + racerCount * RACER_BYTES) return { ok: false, fault: 'length' };
  const { tick } = state;
  const go = startTick + COUNTDOWN_TICKS;
  if (startTick === NO_TICK || startTick > tick) return { ok: false, fault: 'race' };
  if (phase === 'countdown' && (tick >= go || endTick !== NO_TICK)) return { ok: false, fault: 'race' };
  if (phase === 'running' && (tick < go || tick - go >= LOBBY_RACE_LIMIT || endTick !== NO_TICK)) return { ok: false, fault: 'race' };
  if (phase === 'ended' && (endTick === NO_TICK || endTick < startTick || endTick > tick || endTick > go + LOBBY_RACE_LIMIT)) {
    return { ok: false, fault: 'race' };
  }
  if (racerCount === 0) return { ok: false, fault: 'racers' };
  const racers: (LobbyRacer | null)[] = [];
  let at = offset + RACE_HEADER_BYTES;
  // The last tick a step ran in this race: no gate can count before the step from go.
  const last = phase === 'ended' ? endTick : tick;
  let first = Infinity;
  let latest = -Infinity;
  let unfinished = 0;
  let finished = 0;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    if (!(view.getUint8(mask + (slot >> 3)) & (1 << (slot & 7)))) {
      racers.push(null);
      continue;
    }
    const nextGate = view.getUint8(at);
    const finishTick = readTick(view, at + 1);
    const left = view.getUint8(at + 5);
    at += RACER_BYTES;
    if (left > 1 || (left === 0 && !state.cars[slot])) return { ok: false, fault: 'racers' };
    if (last <= go && nextGate !== 0) return { ok: false, fault: 'race' };
    if (finishTick !== NO_TICK) {
      if (phase === 'countdown' || finishTick <= go || finishTick > last || finishTick > go + LOBBY_RACE_LIMIT) return { ok: false, fault: 'race' };
      first = Math.min(first, finishTick);
      latest = Math.max(latest, finishTick);
      finished++;
    } else if (left === 0) unfinished++;
    racers.push({ nextGate, finishTick, left: left === 1 });
  }
  // Between steps a race not ended has a racer still present and unfinished and no finish the grace has run out on;
  // an ended one ended at the latest by the grace, and exactly on the last finish when every racer finished.
  if (phase !== 'ended' && (unfinished === 0 || tick >= first + LOBBY_RACE_GRACE)) return { ok: false, fault: 'race' };
  if (phase === 'ended' && (endTick > first + LOBBY_RACE_GRACE || (finished === racerCount && endTick !== latest))) return { ok: false, fault: 'race' };
  return { ok: true, race: { seed, phase, startTick, endTick, racers } };
}

// Any bytes in, never a throw: a state or why not. A state at MAX_LOBBY_TICK can't be stepped, so it is refused too.
// With the world the state is for, its race is also checked against the route its seed gives on that city
// (lobbyStateFits); without it, it must be before restoreLobbyState.
export function decodeLobbyState(bytes: Uint8Array, world?: LobbyWorld): DecodedLobbyState {
  if (bytes.length < HEADER_BYTES + MASK_BYTES + 1 || bytes.length > MAX_LOBBY_STATE_BYTES) return { ok: false, fault: 'length' };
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
  const carsEnd = HEADER_BYTES + MASK_BYTES + occupied * CAR_BYTES;
  if (bytes.length < carsEnd + 1) return { ok: false, fault: 'length' };
  const racePhase = view.getUint8(carsEnd);
  if (racePhase > LOBBY_RACE_PHASES.length) return { ok: false, fault: 'race' };
  if (racePhase === 0 && bytes.length !== carsEnd + 1) return { ok: false, fault: 'length' };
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
  if (racePhase !== 0) {
    const decoded = decodeRace(view, carsEnd + 1, state);
    if (!decoded.ok) return decoded;
    state.race = decoded.race;
    const fault = world ? lobbyStateFits(world, state) : null;
    if (fault) return { ok: false, fault };
  }
  return { ok: true, state };
}

// What a state's race needs of the world it is restored into: a route from its seed on this city, and gate indexes
// within it (a racer has finished exactly when its next gate is past the last). Null when it fits.
export function lobbyStateFits(world: LobbyWorld, state: LobbyState): LobbyStateFault | null {
  const { race } = state;
  if (!race) return null;
  const route = lobbyRoute(world, race.seed);
  if (!route) return 'route';
  const gates = route.gates.length;
  for (const racer of race.racers) {
    if (racer && (racer.nextGate > gates || (racer.finishTick !== NO_TICK) !== (racer.nextGate === gates))) return 'gate';
  }
  return null;
}

// 32-bit FNV-1a over the state's binary form: the version byte, the tick, the slot count, which slots are occupied,
// every field of every car (x, z, heading, velocityX, velocityZ, traction as exact float64 bytes, drifting) and the race.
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
