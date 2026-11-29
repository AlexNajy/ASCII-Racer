import { describe, expect, it } from 'vitest';
import { CAR_LENGTH, CAR_WIDTH, createCar, DEFAULT_CAR_SETTINGS, type Car, type Impact } from './car.ts';
import { subtract, type Rect } from './city.ts';
import { createDriver, driveRace, driverInput, type DriverState } from './driver.ts';
import { codeInput, inputCode } from './inputLog.ts';
import {
  addCar,
  captureLobbyState,
  copyLobbyState,
  createLobbyWorld,
  endLobbyRace,
  decodeLobbyState,
  emptyLobbyState,
  encodeLobbyState,
  hashLobbyState,
  LOBBY_CAR_SETTINGS,
  LOBBY_STATE_VERSION,
  lobbyInputs,
  lobbySpawn,
  MAX_LOBBY_HEADING,
  MAX_LOBBY_POSITION,
  MAX_LOBBY_SPEED,
  MAX_LOBBY_STATE_BYTES,
  MAX_LOBBY_TICK,
  removeCar,
  restoreLobbyState,
  startLobbyRace,
  stepLobbyWorld,
  type LobbyState,
  type LobbyWorld,
} from './lobbyWorld.ts';
import {
  defaultLobbySettings,
  LOBBY_AVENUES,
  LOBBY_DOWNTOWNS,
  LOBBY_SIZES,
  lobbyCitySettings,
  MAX_PLAYERS,
  type LobbySettings,
} from './lobbySettings.ts';
import { COUNTDOWN_TICKS, type RacePhase } from './race.ts';
import { LOBBY_RACE_GRACE, lobbyRaceEvents, NO_TICK, racerTicks } from './lobbyRace.ts';
import { cityDigest, Hasher, referenceInputs } from './referenceRun.ts';
import { LOBBY_CITY_DIGESTS, LOBBY_REFERENCE_HASH } from './referenceValues.ts';
import { ROUTE_LENGTHS } from './route.ts';
import { createRaceWorld, createWorld, generateCityData, stepWorld, type CityData, type World } from './world.ts';
import { DEFAULT_CITY_SETTINGS } from './city.ts';
import { createRandom } from '../math/random.ts';

// The reference run's script as the keyboard plays it: analogue values pressed fully.
function keyboardScript(seed: number, ticks: number): Uint8Array {
  return Uint8Array.from(referenceInputs(seed, ticks), ({ throttle, brake, steer, drift }) =>
    inputCode({ throttle: throttle > 0 ? 1 : 0, brake: brake > 0 ? 1 : 0, steer: Math.sign(steer) + 0, drift }),
  );
}

const lobbyWorlds = new Map<string, LobbyWorld>();

// Generation is the slow part: a fresh lobby world shares a cached city.
function freshLobby(settings: LobbySettings): LobbyWorld {
  const key = JSON.stringify(settings);
  let template = lobbyWorlds.get(key);
  if (!template) {
    template = createLobbyWorld(settings, false);
    lobbyWorlds.set(key, template);
  }
  const world = { ...template };
  world.raceEvents = lobbyRaceEvents();
  world.state = emptyLobbyState();
  world.previousCars = Array.from({ length: MAX_PLAYERS }, () => null);
  world.impacts = Array.from({ length: MAX_PLAYERS }, () => null);
  return world;
}

// Single player's world on the same city settings, its car standing where `car` stands.
function singleWorld(settings: LobbySettings, car: Car): World {
  const world = createWorld(lobbyCitySettings(settings), { ...DEFAULT_CAR_SETTINGS }, false);
  world.car = { ...car };
  world.previousCar = { ...car };
  return world;
}

// A car's exact bytes, through the lobby's own hash: the car alone in slot 0.
function exact(car: Car | null): number {
  const state = emptyLobbyState();
  state.cars[0] = car;
  return hashLobbyState(state);
}

function sameImpact(a: Impact | null, b: Impact | null): boolean {
  if (!a || !b) return a === b;
  return Object.is(a.speed, b.speed) && Object.is(a.normalX, b.normalX) && Object.is(a.normalZ, b.normalZ);
}

// Steps a lone lobby car and single player's car through the codes; the first tick they differ, or -1.
function firstDifference(lobby: LobbyWorld, slot: number, single: World, codes: Uint8Array): { at: number; impacts: number } {
  const inputs = lobbyInputs();
  let impacts = 0;
  for (let tick = 0; tick < codes.length; tick++) {
    inputs[slot] = codes[tick];
    const lobbyImpact = stepLobbyWorld(lobby, inputs)[slot] ?? null;
    const { impact } = stepWorld(single, codeInput(codes[tick]));
    if (impact) impacts++;
    if (exact(lobby.state.cars[slot] ?? null) !== exact(single.car) || !sameImpact(lobbyImpact, impact)) return { at: tick, impacts };
    if (lobby.state.tick !== single.tick) return { at: tick, impacts };
  }
  return { at: -1, impacts };
}

const medium = (seed: number): LobbySettings => defaultLobbySettings(seed);

describe('lobby world: a lone car drives as in single player', () => {
  it('is the default city for all-medium settings', () => {
    expect(lobbyCitySettings(medium(5))).toEqual({ ...DEFAULT_CITY_SETTINGS, seed: 5 });
    expect(LOBBY_CAR_SETTINGS).toEqual(DEFAULT_CAR_SETTINGS);
  });

  const CASES: [string, LobbySettings, number, number][] = [
    ['seed 1, medium', medium(1), 0, 10000],
    ['seed 42, medium', medium(42), 5, 10000],
    ['seed 7, small', { ...medium(7), size: 'small' }, 2, 4000],
    ['seed 9, large', { ...medium(9), size: 'large' }, 7, 4000],
    ['seed 11, large, large downtown, many avenues', { ...medium(11), size: 'large', downtown: 'large', avenues: 'many' }, 3, 4000],
    ['seed 12, small, small downtown, few avenues', { ...medium(12), size: 'small', downtown: 'small', avenues: 'few' }, 6, 4000],
  ];

  it.each(CASES)('bit for bit at every tick: %s', (_, settings, slot, ticks) => {
    const lobby = freshLobby(settings);
    addCar(lobby, slot);
    const single = singleWorld(settings, lobby.state.cars[slot]!);
    const { at, impacts } = firstDifference(lobby, slot, single, keyboardScript(settings.seed, ticks));
    expect(at).toBe(-1);
    expect(impacts).toBeGreaterThan(5);
  });

  it('in every slot', () => {
    const codes = keyboardScript(3, 1500);
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      const lobby = freshLobby(medium(3));
      addCar(lobby, slot);
      expect(firstDifference(lobby, slot, singleWorld(medium(3), lobby.state.cars[slot]!), codes).at).toBe(-1);
    }
  });

  it("ends a driven race's log exactly where the race world's car ends", { timeout: 30000 }, () => {
    const settings = medium(2);
    const race = createRaceWorld(lobbyCitySettings(settings), { ...DEFAULT_CAR_SETTINGS }, 2, { length: ROUTE_LENGTHS.medium }, false);
    const start = { ...race.car };
    const driven = driveRace(race, 20000, true);
    expect(driven.finished).toBe(true);
    const codes = Uint8Array.from(driven.inputs.slice(COUNTDOWN_TICKS), inputCode);
    const lobby = freshLobby(settings);
    lobby.state.cars[4] = { ...start };
    expect(firstDifference(lobby, 4, singleWorld(settings, start), codes).at).toBe(-1);
    expect(exact(lobby.state.cars[4] ?? null)).toBe(exact(race.car));
  });
});

// Eight slots each with their own script.
const SCRIPT_TICKS = 2000;
const SCRIPTS = Array.from({ length: MAX_PLAYERS }, (_, slot) => keyboardScript(100 + slot, SCRIPT_TICKS));

// Junctions spread over seed 1's city, one per car, so cars driving their scripts from them never meet.
const FAR_JUNCTIONS = [0, 8, 40, 72, 80, 20, 44, 60];

describe('lobby world: eight cars', () => {
  it('each drives exactly as it would alone while none touches another', () => {
    const settings = medium(1);
    const lobby = freshLobby(settings);
    FAR_JUNCTIONS.forEach((junction, slot) => {
      const { x, z } = lobby.city.city.junctions[junction]!;
      lobby.state.cars[slot] = createCar(x, z, (slot % 4) * (Math.PI / 2));
    });
    const singles = lobby.state.cars.map((car) => singleWorld(settings, car!));
    const inputs = lobbyInputs();
    let differences = 0;
    let nearest = Infinity;
    for (let tick = 0; tick < SCRIPT_TICKS; tick++) {
      for (let slot = 0; slot < MAX_PLAYERS; slot++) inputs[slot] = SCRIPTS[slot]![tick]!;
      const impacts = stepLobbyWorld(lobby, inputs);
      singles.forEach((single, slot) => {
        const { impact } = stepWorld(single, codeInput(inputs[slot]!));
        if (exact(lobby.state.cars[slot] ?? null) !== exact(single.car) || !sameImpact(impacts[slot] ?? null, impact)) differences++;
        for (let other = 0; other < slot; other++) {
          const them = singles[other]!.car;
          nearest = Math.min(nearest, Math.hypot(single.car.x - them.x, single.car.z - them.z));
        }
      });
    }
    expect(nearest).toBeGreaterThan(2 * CAR_LENGTH);
    expect(differences).toBe(0);
  });
});

// Joins and leaves at fixed ticks: [tick, slot, add].
const ROSTER: [number, number, boolean][] = [
  [0, 0, true],
  [0, 3, true],
  [40, 1, true],
  [40, 7, true],
  [200, 2, true],
  [200, 4, true],
  [200, 5, true],
  [200, 6, true],
  [700, 3, false],
  [900, 3, true],
  [1300, 0, false],
  [1300, 5, false],
  [1600, 5, true],
  [1800, 7, false],
];

type Order = (events: typeof ROSTER) => typeof ROSTER;
type ScriptedTick = (world: LobbyWorld, inputs: Uint8Array, order?: Order) => (Impact | null)[];

// One tick of the scripted lobby: the roster changes for this tick, then the step.
function scriptedTick(world: LobbyWorld, inputs: Uint8Array, order: Order = (events) => events): (Impact | null)[] {
  const tick = world.state.tick;
  for (const [, slot, add] of order(ROSTER.filter(([at]) => at === tick))) {
    if (add) addCar(world, slot);
    else removeCar(world, slot);
  }
  for (let slot = 0; slot < MAX_PLAYERS; slot++) inputs[slot] = SCRIPTS[slot]![tick % SCRIPT_TICKS]!;
  return stepLobbyWorld(world, inputs);
}

// A run made for contact: all eight back into the middle junction from their spawn spots (a pile-up), then drive
// their scripts out of it; a car is left standing on slot 2's spot and slot 2 joins onto it; two cars meet head-on.
const CONTACT_TICKS = 1500;
const PILE_UP_TICKS = 150;
const PARKED_TICK = 500;
const JOIN_ONTO_TICK = 520;
const HEAD_ON_TICK = 900;
const HEAD_ON_TICKS = 120;
const CONTACT_ROSTER: [number, number, boolean][] = [
  ...Array.from({ length: MAX_PLAYERS }, (_, slot): [number, number, boolean] => [0, slot, true]),
  [PARKED_TICK, 2, false],
  [JOIN_ONTO_TICK, 2, true],
];
const REVERSE_CODE = inputCode({ throttle: 0, brake: 1, steer: 0, drift: 0 });
const FULL_THROTTLE_CODE = inputCode({ throttle: 1, brake: 0, steer: 0, drift: 0 });
const STAND_CODE = inputCode({ throttle: 0, brake: 0, steer: 0, drift: 0 });

function contactTick(world: LobbyWorld, inputs: Uint8Array, order: Order = (events) => events): (Impact | null)[] {
  const tick = world.state.tick;
  for (const [, slot, add] of order(CONTACT_ROSTER.filter(([at]) => at === tick))) {
    if (add) addCar(world, slot);
    else removeCar(world, slot);
  }
  if (tick === PARKED_TICK) {
    const spot = lobbySpawn(world.city, 2);
    world.state.cars[6] = createCar(spot.x + 0.6, spot.z - 0.4, spot.heading + 0.3);
    world.previousCars[6] = { ...world.state.cars[6] };
  }
  if (tick === HEAD_ON_TICK) {
    // Slots 0 and 2 put nose to nose 40 m apart on the junction's east-west road.
    const { x, z } = lobbySpawn(world.city, 3);
    world.state.cars[0] = createCar(x - 20, z + 1.5, -Math.PI / 2);
    world.state.cars[2] = createCar(x + 20, z + 1, Math.PI / 2);
    world.previousCars[0] = { ...world.state.cars[0] };
    world.previousCars[2] = { ...world.state.cars[2] };
  }
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    let code = SCRIPTS[slot]![tick % SCRIPT_TICKS]!;
    if (tick < PILE_UP_TICKS) code = REVERSE_CODE;
    else if (tick >= PARKED_TICK && tick < JOIN_ONTO_TICK + 60 && (slot === 6 || slot === 2)) code = STAND_CODE;
    else if (tick >= HEAD_ON_TICK && tick < HEAD_ON_TICK + HEAD_ON_TICKS && (slot === 0 || slot === 2)) code = FULL_THROTTLE_CODE;
    inputs[slot] = code;
  }
  return stepLobbyWorld(world, inputs);
}

// The state's hash after every tick, and one hash over them and every impact.
function scriptedRun(
  world: LobbyWorld,
  order?: Order,
  ticks = SCRIPT_TICKS,
  step: ScriptedTick = scriptedTick,
): { hashes: number[]; hash: number; impacts: number } {
  const inputs = lobbyInputs();
  const hashes: number[] = [];
  const hasher = new Hasher();
  let impacts = 0;
  while (world.state.tick < ticks) {
    const tick = world.state.tick;
    step(world, inputs, order).forEach((impact, slot) => {
      if (!impact) return;
      impacts++;
      hasher.numbers([tick, slot, impact.speed, impact.normalX, impact.normalZ]);
    });
    hashes.push(hashLobbyState(world.state));
    hasher.number(hashes[hashes.length - 1]!);
  }
  return { hashes, hash: hasher.value, impacts };
}

// The cities of LOBBY_CITY_DIGESTS.
const LOBBY_CITIES: LobbySettings[] = LOBBY_CITY_DIGESTS.map(([seed, size, downtown, avenues]) => ({
  ...medium(seed),
  size: LOBBY_SIZES[size]!,
  downtown: LOBBY_DOWNTOWNS[downtown]!,
  avenues: LOBBY_AVENUES[avenues]!,
}));
const EXTREME_TICKS = 1000;

describe('lobby cities', () => {
  it('match their stored digests', () => {
    LOBBY_CITY_DIGESTS.forEach(([seed, size, downtown, avenues, stored], index) => {
      const digest = cityDigest(freshLobby(LOBBY_CITIES[index]!).city);
      expect(
        digest,
        [
          `Lobby city ${seed} ${LOBBY_SIZES[size]} ${LOBBY_DOWNTOWNS[downtown]} ${LOBBY_AVENUES[avenues]} has digest ${digest}, stored ${stored}.`,
          'What a lobby setting generates changed: players on different builds would build different cities.',
          'If it was meant, replace it in LOBBY_CITY_DIGESTS in src/game/referenceValues.ts and bump LOBBY_VERSION (see lobbyVersion.test.ts).',
        ].join('\n'),
      ).toBe(stored);
    });
  });

  it('are the smallest and the largest settings', () => {
    expect(LOBBY_CITIES.map(({ size, downtown, avenues }) => [size, downtown, avenues])).toEqual([
      ['small', 'small', 'few'],
      ['large', 'large', 'many'],
    ]);
  });

  it('stay well inside MAX_LOBBY_POSITION, wall included, at the largest settings', () => {
    let reach = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const { city } = generateCityData(lobbyCitySettings({ ...medium(seed), size: 'large', downtown: 'large', avenues: 'many' }), false);
      for (const { rect } of [{ rect: city.bounds }, ...city.wall]) {
        reach = Math.max(reach, Math.abs(rect.minX), Math.abs(rect.maxX), Math.abs(rect.minZ), Math.abs(rect.maxZ));
      }
    }
    expect(reach).toBeGreaterThan(300);
    expect(reach).toBeLessThan(MAX_LOBBY_POSITION / 4);
  });
});

// Runs the script rewinding 120 ticks at random points, checking every tick against `hashes`; gives the rewinds.
function rewound(step: ScriptedTick, ticks: number, hashes: number[], settings = medium(1)): number {
  const REWIND = 120;
  const world = freshLobby(settings);
  const snapshots: LobbyState[] = Array.from({ length: ticks }, emptyLobbyState);
  const random = createRandom(77);
  const inputs = lobbyInputs();
  let rewinds = 0;
  let next = REWIND + Math.floor(random() * 100);
  while (world.state.tick < ticks) {
    const tick = world.state.tick;
    captureLobbyState(world, snapshots[tick]);
    step(world, inputs);
    expect(hashLobbyState(world.state)).toBe(hashes[tick]);
    if (world.state.tick === next) {
      restoreLobbyState(world, snapshots[next - REWIND]!);
      while (world.state.tick < next) {
        const at = world.state.tick;
        step(world, inputs);
        expect(hashLobbyState(world.state)).toBe(hashes[at]);
      }
      rewinds++;
      next += 1 + Math.floor(random() * 100);
    }
  }
  return rewinds;
}

// A scripted lobby race on seed 1 with a short route: eight cars, the first four driven by the test driver, the rest
// on their scripts; a racer leaves and its slot joins again mid-race; the race ends LOBBY_RACE_GRACE after the first
// finish; a second race starts after it and is ended by the operation. The driver's inputs are recorded once, so the
// run can be replayed through rewinds; everything else follows from the tick and the state.
const RACE_SETTINGS: LobbySettings = { ...medium(1), routeLength: 'short' };
const RACE_SEEDS = [1, 2] as const;
const RACE_START = 120;
const DRIVEN_SLOTS = [0, 1, 2, 3];
const LEAVER = 6;
const RACE_LEAVE = RACE_START + COUNTDOWN_TICKS + 600;
const RACE_JOIN = RACE_LEAVE + 200;
const SECOND_RACE_AFTER = 300; // ticks after the first race's end
const SECOND_RACE_TICKS = COUNTDOWN_TICKS + 600; // until it is ended
const RACE_RUN_AFTER = 300; // ticks of free driving after the second race

function raceOperations(world: LobbyWorld): void {
  const { tick, race } = world.state;
  if (tick === 0) for (let slot = 0; slot < MAX_PLAYERS; slot++) addCar(world, slot);
  if (tick === RACE_START) expect(startLobbyRace(world, RACE_SEEDS[0])).toBe(true);
  if (tick === RACE_LEAVE) removeCar(world, LEAVER);
  if (tick === RACE_JOIN) addCar(world, LEAVER);
  if (race?.seed === RACE_SEEDS[0] && race.phase === 'ended' && tick === race.endTick + SECOND_RACE_AFTER) {
    expect(startLobbyRace(world, RACE_SEEDS[1])).toBe(true);
  }
  if (race?.seed === RACE_SEEDS[1] && race.phase === 'running' && tick === race.startTick + SECOND_RACE_TICKS) endLobbyRace(world);
}

function raceRunOver(world: LobbyWorld): boolean {
  const { race, tick } = world.state;
  return race?.seed === RACE_SEEDS[1] && race.phase === 'ended' && tick >= race.endTick + RACE_RUN_AFTER;
}

// Keyboard inputs from the test driver for a racer, steering tapped as driveRace does.
function racerCode(world: LobbyWorld, slot: number, driver: DriverState, carry: number[]): number {
  const race = world.state.race!;
  const racer = race.racers[slot]!;
  const phase: RacePhase = race.phase === 'countdown' ? 'countdown' : race.phase === 'running' && racer.finishTick === NO_TICK ? 'running' : 'finished';
  const car = world.state.cars[slot]!;
  const input = driverInput({ car, race: { route: world.route!, phase, startTick: race.startTick, nextGate: racer.nextGate, finishTick: racer.finishTick } }, driver);
  carry[slot]! += input.steer;
  const steer = carry[slot]! >= 0.5 ? 1 : carry[slot]! <= -0.5 ? -1 : 0;
  carry[slot]! -= steer;
  return inputCode({ ...input, steer });
}

let recordedRace: Uint8Array[] | null = null;

function raceCodes(): Uint8Array[] {
  if (recordedRace) return recordedRace;
  const world = freshLobby(RACE_SETTINGS);
  const codes: Uint8Array[] = [];
  let drivers: DriverState[] = [];
  let carry: number[] = [];
  let startTick = NO_TICK;
  for (raceOperations(world); !raceRunOver(world); raceOperations(world)) {
    const { tick, race } = world.state;
    if (race && race.startTick !== startTick) {
      startTick = race.startTick;
      drivers = Array.from({ length: MAX_PLAYERS }, createDriver);
      carry = new Array<number>(MAX_PLAYERS).fill(0);
    }
    const inputs = lobbyInputs();
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      const racer = race?.racers[slot];
      const driven = DRIVEN_SLOTS.includes(slot) && racer && !racer.left;
      inputs[slot] = driven ? racerCode(world, slot, drivers[slot]!, carry) : SCRIPTS[slot]![tick % SCRIPT_TICKS]!;
    }
    codes.push(inputs);
    stepLobbyWorld(world, inputs);
  }
  return (recordedRace = codes);
}

function raceTick(world: LobbyWorld, inputs: Uint8Array): (Impact | null)[] {
  raceOperations(world);
  inputs.set(raceCodes()[world.state.tick]!);
  return stepLobbyWorld(world, inputs);
}

// The state's hash after every tick, and one hash over them, every impact and every race event.
function raceRun(world: LobbyWorld): { hashes: number[]; hash: number } {
  const ticks = raceCodes().length;
  const inputs = lobbyInputs();
  const hashes: number[] = [];
  const hasher = new Hasher();
  while (world.state.tick < ticks) {
    const tick = world.state.tick;
    raceTick(world, inputs).forEach((impact, slot) => {
      if (impact) hasher.numbers([tick, slot, impact.speed, impact.normalX, impact.normalZ]);
    });
    const { countdown, gates, finished, ended } = world.raceEvents;
    hasher.numbers([countdown ?? -1, ...gates, ...finished, ended ? 1 : 0]);
    hashes.push(hashLobbyState(world.state));
    hasher.number(hashes[hashes.length - 1]!);
  }
  return { hashes, hash: hasher.value };
}

describe('lobby world: a scripted race', { timeout: 60000 }, () => {
  it('starts, loses a racer, takes a joiner, finishes, ends by the grace, and a second race is ended', () => {
    const world = freshLobby(RACE_SETTINGS);
    const ticks = raceCodes().length;
    let first: { finishes: (number | null)[]; endTick: number; startTick: number; firstFinish: number } | null = null;
    const inputs = lobbyInputs();
    let refused = 0;
    while (world.state.tick < ticks) {
      raceTick(world, inputs);
      if (!decodeLobbyState(encodeLobbyState(world.state), world).ok) refused++;
      const { race } = world.state;
      if (race?.seed === RACE_SEEDS[0] && race.phase === 'ended' && !first) {
        const finishes = race.racers.map((_, slot) => racerTicks(race, slot));
        const firstFinish = Math.min(...race.racers.map((racer) => (racer!.finishTick === NO_TICK ? Infinity : racer!.finishTick)));
        first = { finishes, endTick: race.endTick, startTick: race.startTick, firstFinish };
        expect(race.racers[LEAVER]!.left).toBe(true);
      }
    }
    expect(refused).toBe(0);
    expect(first).not.toBeNull();
    expect(first!.startTick).toBe(RACE_START);
    expect(first!.endTick).toBe(first!.firstFinish + LOBBY_RACE_GRACE);
    expect(first!.finishes[LEAVER]).toBeNull();
    expect(first!.finishes.filter((ticks) => ticks !== null).length).toBeGreaterThanOrEqual(2);
    const second = world.state.race!;
    expect(second.seed).toBe(RACE_SEEDS[1]);
    expect(second.endTick).toBe(second.startTick + SECOND_RACE_TICKS);
    expect(second.racers.every(Boolean)).toBe(true);
  });

  it('gives the same hashes from scratch, after rewinds and from a decoded state at any point', () => {
    const { hashes } = raceRun(freshLobby(RACE_SETTINGS));
    expect(raceRun(createLobbyWorld(RACE_SETTINGS, false)).hashes).toEqual(hashes);
    expect(rewound(raceTick, hashes.length, hashes, RACE_SETTINGS)).toBeGreaterThan(50);
    const world = freshLobby(RACE_SETTINGS);
    const inputs = lobbyInputs();
    const random = createRandom(11);
    let decoded = 0;
    while (world.state.tick < hashes.length) {
      if (random() < 0.002) {
        const bytes = encodeLobbyState(world.state);
        const other = freshLobby(RACE_SETTINGS);
        const result = decodeLobbyState(bytes, other);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        restoreLobbyState(other, result.state);
        for (let i = 0; i < 120 && other.state.tick < hashes.length; i++) {
          const at = other.state.tick;
          raceTick(other, inputs);
          expect(hashLobbyState(other.state)).toBe(hashes[at]);
        }
        decoded++;
      }
      raceTick(world, inputs);
    }
    expect(decoded).toBeGreaterThan(5);
  });
});

describe('lobby world: determinism', { timeout: 60000 }, () => {
  const settings = medium(1);
  const base = () => scriptedRun(freshLobby(settings));

  it('matches the stored reference hash', () => {
    const run = base();
    expect(run.impacts).toBeGreaterThan(20);
    // Part of the script on the extreme cities too, so what only other sizes and settings generate is pinned.
    const hasher = new Hasher();
    hasher.number(run.hash);
    const contact = scriptedRun(freshLobby(settings), undefined, CONTACT_TICKS, contactTick);
    expect(contact.impacts).toBeGreaterThan(100);
    hasher.number(contact.hash);
    for (const settings of LOBBY_CITIES) {
      const other = scriptedRun(freshLobby(settings), undefined, EXTREME_TICKS);
      expect(other.impacts).toBeGreaterThan(5);
      hasher.number(other.hash);
    }
    hasher.number(raceRun(freshLobby(RACE_SETTINGS)).hash);
    const hash = hasher.value;
    expect(
      hash,
      [
        `Lobby reference hash changed (${hash}, stored ${LOBBY_REFERENCE_HASH}).`,
        'The lobby simulation now gives different results: players on different versions would desync.',
        'If it was meant, replace LOBBY_REFERENCE_HASH in src/game/referenceValues.ts and bump LOBBY_VERSION (see lobbyVersion.test.ts).',
      ].join('\n'),
    ).toBe(LOBBY_REFERENCE_HASH);
  });

  it('gives the same hashes in a world built from scratch, with vertices, on a city built before, and in any order of joins at a tick', () => {
    const { hashes } = base();
    expect(scriptedRun(createLobbyWorld(settings, false)).hashes).toEqual(hashes);
    expect(scriptedRun(createLobbyWorld(settings, true)).hashes).toEqual(hashes);
    const built = generateCityData(lobbyCitySettings(settings), true);
    const onBuilt = createLobbyWorld(settings, true, built);
    expect(onBuilt.city).toBe(built);
    expect(scriptedRun(onBuilt).hashes).toEqual(hashes);
    expect(scriptedRun(freshLobby(settings), (events) => [...events].reverse()).hashes).toEqual(hashes);
    expect(scriptedRun(freshLobby(settings), (events) => [...events].sort((a, b) => (a[1] * 5) % 8 - (b[1] * 5) % 8)).hashes).toEqual(hashes);
  });

  it('gives the same hashes for the contact run from scratch, with vertices, in any order of joins and after rewinds', () => {
    const contact = (world: LobbyWorld, order?: Order) => scriptedRun(world, order, CONTACT_TICKS, contactTick).hashes;
    const hashes = contact(freshLobby(settings));
    expect(contact(createLobbyWorld(settings, false))).toEqual(hashes);
    expect(contact(createLobbyWorld(settings, true))).toEqual(hashes);
    expect(contact(freshLobby(settings), (events) => [...events].reverse())).toEqual(hashes);
    expect(contact(freshLobby(settings), (events) => [...events].sort((a, b) => ((a[1] * 3) % 8) - ((b[1] * 3) % 8)))).toEqual(hashes);
    expect(rewound(contactTick, CONTACT_TICKS, hashes)).toBeGreaterThan(10);
  });

  it('is not blind: another seed, other inputs or another roster change the hashes', () => {
    const { hashes } = base();
    expect(scriptedRun(freshLobby(medium(2))).hashes).not.toEqual(hashes);
    const world = freshLobby(settings);
    addCar(world, 6);
    expect(scriptedRun(world).hashes[100]).not.toBe(hashes[100]);
  });

  it('replays bit for bit after rewinding 120 ticks at random points', () => {
    expect(rewound(scriptedTick, SCRIPT_TICKS, base().hashes)).toBeGreaterThan(20);
  });

  it('restores into a reused state without new car objects', () => {
    const world = freshLobby(settings);
    for (let slot = 0; slot < MAX_PLAYERS; slot++) addCar(world, slot);
    const snapshot = captureLobbyState(world);
    const cars = [...snapshot.cars];
    stepLobbyWorld(world, lobbyInputs().fill(inputCode({ throttle: 1, brake: 0, steer: 1, drift: 0 })));
    copyLobbyState(snapshot, world.state);
    expect(snapshot.cars.every((car, slot) => car === cars[slot])).toBe(true);
    const worldCars = [...world.state.cars];
    restoreLobbyState(world, captureLobbyState(world));
    expect(world.state.cars.every((car, slot) => car === worldCars[slot])).toBe(true);
    expect(snapshot.cars[0]).not.toBe(world.state.cars[0]);
  });
});

describe('lobby world: roster', () => {
  it('adds a standing car on the spawn spot, replaces one in the slot and removes it', () => {
    const world = freshLobby(medium(1));
    addCar(world, 2);
    const spot = lobbySpawn(world.city, 2);
    expect(world.state.cars[2]).toEqual(createCar(spot.x, spot.z, spot.heading));
    stepLobbyWorld(world, lobbyInputs().fill(inputCode({ throttle: 1, brake: 0, steer: 0, drift: 0 })));
    expect(world.state.cars[2]!.velocityZ).not.toBe(0);
    addCar(world, 2);
    expect(world.state.cars[2]).toEqual(createCar(spot.x, spot.z, spot.heading));
    removeCar(world, 2);
    expect(world.state.cars[2]).toBeNull();
    removeCar(world, 2);
    expect(() => addCar(world, MAX_PLAYERS)).toThrow(RangeError);
    expect(() => removeCar(world, -1)).toThrow(RangeError);
  });

  it('ignores the input of an empty slot and refuses an invalid code before changing anything', () => {
    const world = freshLobby(medium(1));
    addCar(world, 0);
    const inputs = lobbyInputs();
    inputs[5] = 31; // steer bits 3: no input
    stepLobbyWorld(world, inputs);
    expect(world.state.tick).toBe(1);
    const before = hashLobbyState(world.state);
    inputs[0] = 31;
    expect(() => stepLobbyWorld(world, inputs)).toThrow(RangeError);
    expect(() => stepLobbyWorld(world, new Uint8Array(MAX_PLAYERS - 1))).toThrow(RangeError);
    expect(hashLobbyState(world.state)).toBe(before);
  });

  it('lets a car in the other lane of the same leg drive as alone', () => {
    const world = freshLobby(medium(1));
    addCar(world, 1);
    addCar(world, 1 + 4); // the other lane of the same leg
    const lone = freshLobby(medium(1));
    addCar(lone, 1);
    const inputs = lobbyInputs().fill(inputCode({ throttle: 1, brake: 0, steer: 0, drift: 0 }));
    for (let i = 0; i < 120; i++) {
      stepLobbyWorld(world, inputs);
      stepLobbyWorld(lone, inputs);
    }
    expect(exact(world.state.cars[1] ?? null)).toBe(exact(lone.state.cars[1] ?? null));
  });
});

// Spawn spots: on the road, clear of every collider and of each other, over many cities.
const CAR_RADIUS = CAR_WIDTH / 2; // collideCar's capsule
const CAR_REACH = (CAR_LENGTH - CAR_WIDTH) / 2;
const SPAWN_MARGIN = 1; // m of clearance at least, capsule to collider and capsule to capsule

// The capsule's centre segment as a (thin) rectangle; spots face a whole quarter turn, so it is axis-aligned.
function spine(x: number, z: number, quarterTurns: number): Rect {
  const alongX = Math.abs(quarterTurns) === 1;
  return {
    minX: x - (alongX ? CAR_REACH : 0),
    maxX: x + (alongX ? CAR_REACH : 0),
    minZ: z - (alongX ? 0 : CAR_REACH),
    maxZ: z + (alongX ? 0 : CAR_REACH),
  };
}

function gap(a: Rect, b: Rect): number {
  return Math.hypot(Math.max(0, a.minX - b.maxX, b.minX - a.maxX), Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ));
}

function spawnProblems(data: CityData): string[] {
  const roads = subtract(data.city.bounds, data.city.blocks.map(({ rect }) => rect));
  const onRoad = (x: number, z: number) => roads.some((r) => x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ);
  const spots = Array.from({ length: MAX_PLAYERS }, (_, slot) => lobbySpawn(data, slot));
  const problems: string[] = [];
  spots.forEach((spot, slot) => {
    if (!Number.isInteger(spot.quarterTurns) || spot.heading !== spot.quarterTurns * (Math.PI / 2)) problems.push(`slot ${slot} heading`);
    const body = spine(spot.x, spot.z, spot.quarterTurns);
    const half = CAR_RADIUS + SPAWN_MARGIN;
    const corners: [number, number][] = [
      [body.minX - half, body.minZ - half],
      [body.maxX + half, body.minZ - half],
      [body.minX - half, body.maxZ + half],
      [body.maxX + half, body.maxZ + half],
      [spot.x, spot.z],
    ];
    if (!corners.every(([x, z]) => onRoad(x, z))) problems.push(`slot ${slot} at ${spot.x}, ${spot.z} is not on the road`);
    for (const { rect } of data.colliders) {
      if (gap(body, rect) < CAR_RADIUS + SPAWN_MARGIN) problems.push(`slot ${slot} touches a collider at ${rect.minX}, ${rect.minZ}`);
    }
    for (let other = slot + 1; other < MAX_PLAYERS; other++) {
      const them = spots[other]!;
      if (gap(body, spine(them.x, them.z, them.quarterTurns)) < 2 * CAR_RADIUS + SPAWN_MARGIN) problems.push(`slots ${slot} and ${other} overlap`);
    }
  });
  return problems;
}

describe('lobby spawn spots', { timeout: 120000 }, () => {
  it('are a pure function of the city and the slot', () => {
    const a = generateCityData(lobbyCitySettings(medium(4)), false);
    const b = generateCityData(lobbyCitySettings(medium(4)), false);
    for (let slot = 0; slot < MAX_PLAYERS; slot++) expect(lobbySpawn(a, slot)).toEqual(lobbySpawn(b, slot));
    expect(() => lobbySpawn(a, MAX_PLAYERS)).toThrow(RangeError);
    expect(() => lobbySpawn(a, 0.5)).toThrow(RangeError);
  });

  it('are on the road, clear and apart for seeds 1-200 at every size, and the extremes for seeds 1-20', () => {
    const problems: string[] = [];
    const check = (settings: LobbySettings) => {
      const data = generateCityData(lobbyCitySettings(settings), false);
      for (const problem of spawnProblems(data)) problems.push(`${JSON.stringify(settings)}: ${problem}`);
    };
    for (const size of LOBBY_SIZES) for (let seed = 1; seed <= 200; seed++) check({ ...medium(seed), size });
    for (const size of LOBBY_SIZES) {
      for (const downtown of [LOBBY_DOWNTOWNS[0], LOBBY_DOWNTOWNS[2]]) {
        for (const avenues of [LOBBY_AVENUES[0], LOBBY_AVENUES[2]]) {
          for (let seed = 1; seed <= 20; seed++) check({ ...medium(seed), size, downtown, avenues });
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('lobby state binary form', () => {
  function sampleState(): LobbyState {
    const world = freshLobby(medium(1));
    const inputs = lobbyInputs();
    while (world.state.tick < 400) scriptedTick(world, inputs);
    return captureLobbyState(world);
  }

  it('round-trips exactly, with one encoding per state', () => {
    const state = sampleState();
    const bytes = encodeLobbyState(state);
    const occupied = state.cars.filter(Boolean).length;
    expect(occupied).toBe(8);
    expect(bytes.length).toBe(7 + 8 * 49 + 1); // the largest state has a race too (lobbyRace.test.ts)
    const decoded = decodeLobbyState(bytes);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.state).toEqual(state);
    expect(encodeLobbyState(decoded.state)).toEqual(bytes);
    expect(hashLobbyState(decoded.state)).toBe(hashLobbyState(state));

    const empty = emptyLobbyState();
    empty.tick = MAX_LOBBY_TICK - 1;
    const emptyBytes = encodeLobbyState(empty);
    expect(emptyBytes.length).toBe(8);
    expect(decodeLobbyState(emptyBytes)).toEqual({ ok: true, state: empty });
  });

  it('keeps -0 and every bit of a float', () => {
    const state = emptyLobbyState();
    state.cars[3] = { x: -0, z: Number.MIN_VALUE, heading: -Math.PI, velocityX: 31.999999999999996, velocityZ: -1 / 3, drifting: true, traction: 0.1 + 0.2 };
    const decoded = decodeLobbyState(encodeLobbyState(state));
    expect(decoded.ok && Object.is(decoded.state.cars[3]!.x, -0)).toBe(true);
    expect(decoded.ok && decoded.state.cars[3]).toEqual(state.cars[3]);
  });

  it('is what the hash is taken over: FNV-1a of the bytes', () => {
    const state = sampleState();
    let hash = 0x811c9dc5;
    for (const byte of encodeLobbyState(state)) hash = Math.imul(hash ^ byte, 0x01000193);
    expect(hashLobbyState(state)).toBe(hash >>> 0);
    for (const change of [
      (s: LobbyState) => s.tick++,
      (s: LobbyState) => (s.cars[5] = null),
      (s: LobbyState) => (s.cars[2]!.traction = s.cars[2]!.traction === 1 ? 0.5 : 1),
      (s: LobbyState) => (s.cars[7]!.drifting = !s.cars[7]!.drifting),
      (s: LobbyState) => (s.cars[0]!.heading += 1e-15),
    ]) {
      const changed = copyLobbyState(emptyLobbyState(), state);
      change(changed);
      expect(hashLobbyState(changed)).not.toBe(hashLobbyState(state));
    }
  });

  it('refuses states it cannot encode', () => {
    const state = emptyLobbyState();
    state.tick = -1;
    expect(() => encodeLobbyState(state)).toThrow(RangeError);
    state.tick = 0;
    state.cars[0] = { ...createCar(0, 0, 0), x: NaN };
    expect(() => hashLobbyState(state)).toThrow(RangeError);
  });

  it('names the fault of bad bytes', () => {
    const bytes = encodeLobbyState(sampleState());
    const with_ = (edit: (b: Uint8Array) => void, from = bytes) => {
      const copy = from.slice();
      edit(copy);
      return decodeLobbyState(copy);
    };
    expect(decodeLobbyState(new Uint8Array(0))).toEqual({ ok: false, fault: 'length' });
    expect(decodeLobbyState(bytes.subarray(0, bytes.length - 1))).toEqual({ ok: false, fault: 'length' });
    const longer = new Uint8Array(bytes.length + 1);
    longer.set(bytes);
    expect(decodeLobbyState(longer)).toEqual({ ok: false, fault: 'length' });
    expect(with_((b) => (b[0] = LOBBY_STATE_VERSION + 1))).toEqual({ ok: false, fault: 'version' });
    expect(with_((b) => (b[4] = 0x80))).toEqual({ ok: false, fault: 'tick' });
    expect(with_((b) => (b[5] = MAX_PLAYERS + 1))).toEqual({ ok: false, fault: 'slots' });
    const one = emptyLobbyState();
    one.cars[0] = createCar(0, 0, 0);
    expect(with_((b) => (b[6] = 0x03), encodeLobbyState(one))).toEqual({ ok: false, fault: 'length' });
    expect(with_((b) => new DataView(b.buffer).setFloat64(7 + 49 * 2 + 16, Infinity, true))).toEqual({ ok: false, fault: 'number' });
    expect(with_((b) => new DataView(b.buffer).setFloat64(7, NaN, true))).toEqual({ ok: false, fault: 'number' });
    expect(with_((b) => (b[7 + 48] = 2))).toEqual({ ok: false, fault: 'drifting' });
  });

  // Floats of slot 0's car: x, z, heading, velocityX, velocityZ, traction.
  const field = (index: number) => 7 + index * 8;
  const atTick = (tick: number) => {
    const state = emptyLobbyState();
    state.tick = tick;
    return decodeLobbyState(encodeLobbyState(state));
  };

  it('refuses what the simulation can never reach, and takes what lies on each bound', () => {
    const state = emptyLobbyState();
    state.cars[0] = createCar(0, 0, 0);
    const bytes = encodeLobbyState(state);
    const set = (index: number, value: number) => {
      const copy = bytes.slice();
      new DataView(copy.buffer).setFloat64(field(index), value, true);
      return decodeLobbyState(copy);
    };
    const cases: [number, number, string][] = [
      [0, MAX_LOBBY_POSITION, 'position'],
      [1, -MAX_LOBBY_POSITION, 'position'],
      [2, MAX_LOBBY_HEADING, 'heading'],
      [2, -MAX_LOBBY_HEADING, 'heading'],
      [3, MAX_LOBBY_SPEED, 'speed'],
      [4, -MAX_LOBBY_SPEED, 'speed'],
    ];
    for (const [index, bound, fault] of cases) {
      expect(set(index, bound).ok).toBe(true);
      expect(set(index, bound * (1 + 2 ** -52))).toEqual({ ok: false, fault });
      expect(set(index, bound * 2)).toEqual({ ok: false, fault });
    }
    for (const traction of [0, 1, 0.5]) expect(set(5, traction).ok).toBe(true);
    for (const traction of [-Number.MIN_VALUE, 1 + 2 ** -52, 50, -50]) expect(set(5, traction)).toEqual({ ok: false, fault: 'traction' });
    expect(atTick(MAX_LOBBY_TICK - 1).ok).toBe(true);
    expect(atTick(MAX_LOBBY_TICK)).toEqual({ ok: false, fault: 'tick' });
  });

  it('steps the worst state it accepts in microseconds', () => {
    const state = emptyLobbyState();
    state.tick = MAX_LOBBY_TICK - 2;
    const corners: [number, number][] = [
      [0, 0],
      [MAX_LOBBY_POSITION, -MAX_LOBBY_POSITION],
      [100, 260], // near the wall of seed 1, to hit it at speed
    ];
    corners.forEach(([x, z], slot) => {
      state.cars[slot] = { x, z, heading: MAX_LOBBY_HEADING, velocityX: MAX_LOBBY_SPEED, velocityZ: -MAX_LOBBY_SPEED, drifting: true, traction: 0 };
    });
    for (let slot = corners.length; slot < MAX_PLAYERS; slot++) {
      state.cars[slot] = { x: -200 + slot * 30, z: 300, heading: -MAX_LOBBY_HEADING, velocityX: -MAX_LOBBY_SPEED, velocityZ: MAX_LOBBY_SPEED, drifting: false, traction: 1 };
    }
    const decoded = decodeLobbyState(encodeLobbyState(state));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    const world = freshLobby(medium(1));
    const inputs = lobbyInputs().fill(inputCode({ throttle: 1, brake: 0, steer: 1, drift: 1 }));
    let best = Infinity;
    for (let i = 0; i < 20; i++) {
      restoreLobbyState(world, decoded.state);
      const start = performance.now();
      stepLobbyWorld(world, inputs);
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(1); // ms, for all 8 cars; about 0.1 in Node
  });

  it('refuses a step at MAX_LOBBY_TICK before changing anything', () => {
    const world = freshLobby(medium(1));
    addCar(world, 0);
    world.state.tick = MAX_LOBBY_TICK - 1;
    stepLobbyWorld(world, lobbyInputs());
    expect(world.state.tick).toBe(MAX_LOBBY_TICK);
    const before = hashLobbyState(world.state);
    expect(() => stepLobbyWorld(world, lobbyInputs())).toThrow(RangeError);
    expect(hashLobbyState(world.state)).toBe(before);
  });

  it('takes every state the simulation reaches: the reference run and long random drives with wall hits', { timeout: 60000 }, () => {
    let states = 0;
    let fastest = 0;
    const takes = (state: LobbyState) => {
      states++;
      for (const car of state.cars) if (car) fastest = Math.max(fastest, Math.abs(car.velocityX), Math.abs(car.velocityZ));
      const bytes = encodeLobbyState(state);
      const decoded = decodeLobbyState(bytes);
      return decoded.ok && encodeLobbyState(decoded.state).every((byte, i) => byte === bytes[i]);
    };
    let refused = 0;
    for (const settings of [medium(1), ...LOBBY_CITIES]) {
      const world = freshLobby(settings);
      const inputs = lobbyInputs();
      while (world.state.tick < SCRIPT_TICKS) {
        scriptedTick(world, inputs);
        if (!takes(world.state)) refused++;
      }
    }
    // Long drives: random keys held for random stretches, so cars reach top speed, drift and hit walls.
    const LONG_TICKS = 20000;
    let wallHits = 0;
    for (const settings of [medium(5), LOBBY_CITIES[1]!]) {
      const world = freshLobby(settings);
      for (let slot = 0; slot < MAX_PLAYERS; slot++) addCar(world, slot);
      const scripts = Array.from({ length: MAX_PLAYERS }, (_, slot) => keyboardScript(500 + slot + settings.seed, LONG_TICKS));
      const inputs = lobbyInputs();
      for (let tick = 0; tick < LONG_TICKS; tick++) {
        for (let slot = 0; slot < MAX_PLAYERS; slot++) inputs[slot] = scripts[slot]![tick]!;
        for (const impact of stepLobbyWorld(world, inputs)) if (impact) wallHits++;
        if (!takes(world.state)) refused++;
      }
    }
    expect(refused).toBe(0);
    expect(states).toBeGreaterThan(40000);
    expect(wallHits).toBeGreaterThan(200);
    expect(fastest).toBeGreaterThan(25);
    expect(fastest).toBeLessThan(MAX_LOBBY_SPEED / 2);
  });

  it('never throws on random or mutated bytes, and whatever decodes encodes back to the same bytes', () => {
    const random = createRandom(2024);
    const valid = [encodeLobbyState(sampleState()), encodeLobbyState(emptyLobbyState())];
    let decoded = 0;
    for (let i = 0; i < 20000; i++) {
      let bytes: Uint8Array;
      if (i % 2 === 0) {
        bytes = Uint8Array.from({ length: Math.floor(random() * (MAX_LOBBY_STATE_BYTES + 20)) }, () => Math.floor(random() * 256));
        if (bytes.length > 6 && random() < 0.5) {
          bytes[0] = LOBBY_STATE_VERSION;
          bytes[5] = MAX_PLAYERS;
          bytes[4] &= 0x7f;
        }
      } else {
        bytes = valid[i % 4 === 1 ? 0 : 1]!.slice();
        const flips = 1 + Math.floor(random() * 4);
        for (let f = 0; f < flips && bytes.length > 0; f++) bytes[Math.floor(random() * bytes.length)] ^= 1 << Math.floor(random() * 8);
        if (random() < 0.2) bytes = bytes.subarray(0, Math.floor(random() * bytes.length));
      }
      const result = decodeLobbyState(bytes);
      if (!result.ok) continue;
      decoded++;
      expect(encodeLobbyState(result.state)).toEqual(bytes);
    }
    expect(decoded).toBeGreaterThan(1000);
  });
});
