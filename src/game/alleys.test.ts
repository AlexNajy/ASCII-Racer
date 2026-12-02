import { describe, expect, it } from 'vitest';
import { collideCar, COLLISION_RADIUS, COLLISION_REACH, createCar, FIT_TOLERANCE, stepCar, type Car } from './car.ts';
import { CONTACT_HOLD_FROM, carsOverlap, giveWayCount } from './carContact.ts';
import type { Rect } from './city.ts';
import { TICKS_PER_SECOND } from './clock.ts';
import type { Collider } from './collision.ts';
import { codeInput, inputCode } from './inputLog.ts';
import {
  captureLobbyState,
  createLobbyWorld,
  emptyLobbyState,
  hashLobbyState,
  LOBBY_CAR_SETTINGS,
  lobbyInputs,
  restoreLobbyState,
  stepLobbyWorld,
  type LobbyState,
  type LobbyWorld,
} from './lobbyWorld.ts';
import { defaultLobbySettings, MAX_PLAYERS, type LobbySettings } from './lobbySettings.ts';
import { createRandom } from '../math/random.ts';

// Cars meeting in the 4 m alleys of mid-density blocks. The crossing of large seed 5 at (184, -332), between four
// buildings 4 m apart each way, is where two cars once jammed up to 0.94 m inside each other for 27 s.
const CROSSING = { x: 184, z: -332 };
const CROSSING_SETTINGS: LobbySettings = { ...defaultLobbySettings(5), size: 'large' };
const EAST = -Math.PI / 2; // heading 0 faces -Z, positive turns left
const WEST = Math.PI / 2;
const NORTH = 0;
const SOUTH = Math.PI;
const LOCAL = 70; // m round the crossing whose colliders a test world keeps; cars stay within RETURN_RADIUS + a car
const RETURN_RADIUS = 7; // m from the crossing beyond which a car on random keys heads back to it
const RUN_TICKS = 1500;
const SAMPLE_EVERY = 500; // ticks between the states every car must part from
const ESCAPE_DISTANCE = 5; // m
const ESCAPE_TICKS = 3 * TICKS_PER_SECOND;
const K_TURN_TICKS = 10 * TICKS_PER_SECOND;
const K_TURN_LEG_TICKS = 60;
const K_TURN_STOPPED = 0.3; // m/s
// Measured depths are exact; the step's own tests may round a hair differently.
const ROUNDING = 1e-9; // m

const code = (throttle: number, brake: number, steer: number, drift = 0) => inputCode({ throttle, brake, steer, drift });
const COAST = code(0, 0, 0);
const sign = (value: number) => (value > 0 ? 1 : value < 0 ? -1 : 0);

const templates = new Map<string, LobbyWorld>();

function worldWith(settings: LobbySettings, colliders: (all: Collider[]) => Collider[]): LobbyWorld {
  const key = JSON.stringify(settings);
  let template = templates.get(key);
  if (!template) {
    template = createLobbyWorld(settings, false);
    templates.set(key, template);
  }
  return {
    ...template,
    city: { ...template.city, colliders: colliders(template.city.colliders) },
    state: emptyLobbyState(),
    previousCars: Array.from({ length: MAX_PLAYERS }, () => null),
    impacts: Array.from({ length: MAX_PLAYERS }, () => null),
  };
}

const crossingWorld = () =>
  worldWith(CROSSING_SETTINGS, (all) =>
    all.filter(({ rect }) => rect.maxX > CROSSING.x - LOCAL && rect.minX < CROSSING.x + LOCAL && rect.maxZ > CROSSING.z - LOCAL && rect.minZ < CROSSING.z + LOCAL),
  );

function put(world: LobbyWorld, slot: number, car: Car): void {
  world.state.cars[slot] = car;
  world.previousCars[slot] = { ...car };
}

const moving = (x: number, z: number, heading: number, speed: number): Car => ({
  ...createCar(x, z, heading),
  velocityX: -Math.sin(heading) * speed,
  velocityZ: -Math.cos(heading) * speed,
});

// The distance from the segment a-b to the rectangle (0 when they cross).
function segmentToRect(ax: number, az: number, bx: number, bz: number, r: Rect): number {
  let enter = 0;
  let exit = 1;
  const clip = (start: number, delta: number, min: number, max: number) => {
    if (delta === 0) {
      if (start < min || start > max) exit = -1;
      return;
    }
    const t1 = (min - start) / delta;
    const t2 = (max - start) / delta;
    enter = Math.max(enter, Math.min(t1, t2));
    exit = Math.min(exit, Math.max(t1, t2));
  };
  clip(ax, bx - ax, r.minX, r.maxX);
  clip(az, bz - az, r.minZ, r.maxZ);
  if (enter <= exit) return 0;
  const pointRect = (x: number, z: number) => Math.hypot(Math.max(r.minX - x, 0, x - r.maxX), Math.max(r.minZ - z, 0, z - r.maxZ));
  const pointSegment = (x: number, z: number) => {
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(ax + dx * t - x, az + dz * t - z);
  };
  return Math.min(pointRect(ax, az), pointRect(bx, bz), pointSegment(r.minX, r.minZ), pointSegment(r.maxX, r.minZ), pointSegment(r.minX, r.maxZ), pointSegment(r.maxX, r.maxZ));
}

// How deep the car's capsule is inside the deepest of the colliders (negative: clear).
function depth(car: Car, colliders: Collider[]): number {
  const fx = -Math.sin(car.heading) * COLLISION_REACH;
  const fz = -Math.cos(car.heading) * COLLISION_REACH;
  let deepest = -Infinity;
  for (const { rect } of colliders) {
    if (rect.maxX < car.x - 4 || rect.minX > car.x + 4 || rect.maxZ < car.z - 4 || rect.minZ > car.z + 4) continue;
    deepest = Math.max(deepest, COLLISION_RADIUS - segmentToRect(car.x - fx, car.z - fz, car.x + fx, car.z + fz, rect));
  }
  return deepest;
}

function deepestPair(world: LobbyWorld): number {
  const cars = world.state.cars;
  let deepest = -Infinity;
  for (let i = 0; i < MAX_PLAYERS; i++) {
    for (let j = i + 1; j < MAX_PLAYERS; j++) {
      const a = cars[i];
      const b = cars[j];
      if (a && b) deepest = Math.max(deepest, carsOverlap(a, b));
    }
  }
  return deepest;
}

const movedAway = (world: LobbyWorld, slot: number, from: Car) => {
  const car = world.state.cars[slot]!;
  return Math.hypot(car.x - from.x, car.z - from.z) > ESCAPE_DISTANCE;
};

// Whether the car in `slot` gets ESCAPE_DISTANCE away with the other cars standing (no keys): reverse or forward,
// straight or steering, within ESCAPE_TICKS, else a K-turn within K_TURN_TICKS. Leaves the world as it found it.
function drivesAway(world: LobbyWorld, slot: number): boolean {
  const start = captureLobbyState(world);
  const from = { ...world.state.cars[slot]! };
  const inputs = lobbyInputs();
  try {
    for (const keys of [code(0, 1, 0), code(1, 0, 0), code(0, 1, 1), code(0, 1, -1), code(1, 0, 1), code(1, 0, -1)]) {
      restoreLobbyState(world, start);
      inputs.fill(COAST);
      inputs[slot] = keys;
      for (let t = 0; t < ESCAPE_TICKS; t++) {
        stepLobbyWorld(world, inputs);
        if (movedAway(world, slot, from)) return true;
      }
    }
    for (const side of [1, -1]) {
      restoreLobbyState(world, start);
      inputs.fill(COAST);
      let forwards = true;
      let leg = 0;
      for (let t = 0; t < K_TURN_TICKS; t++) {
        inputs[slot] = forwards ? code(1, 0, side) : code(0, 1, -side);
        stepLobbyWorld(world, inputs);
        leg++;
        const car = world.state.cars[slot]!;
        if (leg > K_TURN_LEG_TICKS || (leg > 10 && Math.hypot(car.velocityX, car.velocityZ) < K_TURN_STOPPED)) {
          forwards = !forwards;
          leg = 0;
        }
        if (movedAway(world, slot, from)) return true;
      }
    }
    return false;
  } finally {
    restoreLobbyState(world, start);
  }
}

// The cars part: one after another drives away with the rest standing, then is taken out. Returns the slots left
// when none of them can (a lock), empty when they all got away. A car boxed in by one standing in its way waits for
// that one to leave first.
function partingLeft(world: LobbyWorld): number[] {
  const start = captureLobbyState(world);
  const work = captureLobbyState(world);
  let left = work.cars.flatMap((car, slot) => (car ? [slot] : []));
  while (left.length > 0) {
    restoreLobbyState(world, work);
    const gone = left.find((slot) => drivesAway(world, slot));
    if (gone === undefined) break;
    work.cars[gone] = null;
    left = left.filter((slot) => slot !== gone);
  }
  restoreLobbyState(world, start);
  return left;
}

// 2 to 4 cars set down at the crossing, on random keys held for random stretches (a fifth braking, the rest mostly
// throttle, a quarter drifting), each heading back once it is RETURN_RADIUS out: forwards if the crossing is ahead,
// reversing if behind.
function crossingRun(run: number): { world: LobbyWorld; cars: number; keys: (tick: number) => Uint8Array } {
  const world = crossingWorld();
  const cars = 2 + (run % 3);
  const arms = run % 2 === 1;
  for (let slot = 0; slot < cars; slot++) {
    const spots = [
      { x: CROSSING.x - 6, z: CROSSING.z, heading: EAST },
      { x: CROSSING.x + 6, z: CROSSING.z, heading: WEST },
      { x: CROSSING.x, z: CROSSING.z - 6, heading: SOUTH },
      { x: CROSSING.x, z: CROSSING.z + 6, heading: NORTH },
    ];
    const spot = arms ? spots[slot]! : { x: CROSSING.x + (slot - (cars - 1) / 2) * 6, z: CROSSING.z, heading: slot % 2 ? EAST : WEST };
    put(world, slot, createCar(spot.x, spot.z, spot.heading));
  }
  const random = createRandom(1000 + run);
  const held = new Array<number>(MAX_PLAYERS).fill(0);
  const keys = lobbyInputs();
  const next = (_tick: number) => {
    for (let slot = 0; slot < cars; slot++) {
      const car = world.state.cars[slot]!;
      const dx = CROSSING.x - car.x;
      const dz = CROSSING.z - car.z;
      if (dx * dx + dz * dz > RETURN_RADIUS * RETURN_RADIUS) {
        const ahead = dx * -Math.sin(car.heading) + dz * -Math.cos(car.heading);
        const left = dx * -Math.cos(car.heading) - dz * -Math.sin(car.heading);
        keys[slot] = ahead >= 0 ? code(1, 0, sign(left)) : code(0, 1, sign(-left));
        continue;
      }
      if (--held[slot]! > 0) continue;
      held[slot] = 5 + Math.floor(random() * 60);
      keys[slot] = random() < 0.2 ? code(0, 1, Math.floor(random() * 3) - 1) : code(random() < 0.85 ? 1 : 0, 0, Math.floor(random() * 3) - 1, random() < 0.25 ? 1 : 0);
    }
    return keys;
  };
  return { world, cars, keys: next };
}

const CROSSING_RUNS = 24;

describe('alleys', { timeout: 120000 }, () => {
  it('cars at an alley crossing stay out of each other and out of the buildings, and can always part (large seed 5)', () => {
    let deepestPairSeen = -Infinity;
    let deepestCollider = -Infinity;
    let samples = 0;
    let stood = 0;
    let sentBack = 0;
    const gaveWay = giveWayCount();
    const STOOD_GAIN = (LOBBY_CAR_SETTINGS.wallBounce * LOBBY_CAR_SETTINGS.acceleration) / TICKS_PER_SECOND + 1e-9; // m/s
    const locks: string[] = [];
    for (let run = 0; run < CROSSING_RUNS; run++) {
      const { world, keys } = crossingRun(run);
      const colliders = world.city.colliders;
      for (let t = 0; t < RUN_TICKS; t++) {
        const before = world.state.cars.map((car) => (car ? { ...car } : null));
        const inputs = keys(t);
        // What each car's own step alone would make of the tick, as single player.
        const own = before.map((was, slot) => {
          if (!was) return null;
          const car = { ...was };
          stepCar(car, codeInput(inputs[slot]!), LOBBY_CAR_SETTINGS);
          collideCar(car, was.x, was.z, was.heading, colliders, LOBBY_CAR_SETTINGS);
          return car;
        });
        const gw0 = giveWayCount();
        const impacts = stepLobbyWorld(world, inputs);
        const gaveWayNow = giveWayCount() - gw0;
        // A car sent back for another (its own step would have moved it) reports exactly the speed it lost along the move
        // it didn't make: none of it is left.
        world.state.cars.forEach((car, slot) => {
          const was = before[slot];
          const alone = own[slot];
          const impact = impacts[slot];
          if (!gaveWayNow || !car || !was || !alone || !impact || car.x !== was.x || car.z !== was.z || car.heading !== was.heading) return;
          if (alone.x === was.x && alone.z === was.z) return; // held by a wall in its own step, as single player
          if (alone.x === was.x && alone.z === was.z) return;
          sentBack++;
          expect(Math.abs(car.velocityX * impact.normalX + car.velocityZ * impact.normalZ)).toBeLessThan(1e-9);
          expect(impact.speed).toBeLessThan(Math.hypot(was.velocityX, was.velocityZ) + LOBBY_CAR_SETTINGS.acceleration / TICKS_PER_SECOND + 1e-9);
        });
        // A car that ended where it started (held by a wall, or gone back for another car) kept no speed it didn't
        // use: at most a wall's bounce of one tick's throttle more than it started with, so letting go throws nothing.
        world.state.cars.forEach((car, slot) => {
          const was = before[slot];
          if (!car || !was || car.x !== was.x || car.z !== was.z || car.heading !== was.heading) return;
          stood++;
          const gained = Math.hypot(car.velocityX, car.velocityZ) - Math.hypot(was.velocityX, was.velocityZ);
          expect(gained).toBeLessThan(STOOD_GAIN);
        });
        deepestPairSeen = Math.max(deepestPairSeen, deepestPair(world));
        for (const car of world.state.cars) if (car) deepestCollider = Math.max(deepestCollider, depth(car, colliders));
        if ((t + 1) % SAMPLE_EVERY === 0) {
          samples++;
          const left = partingLeft(world);
          if (left.length > 0) locks.push(`run ${run} tick ${t}: ${JSON.stringify(left.map((slot) => world.state.cars[slot]))}`);
        }
      }
    }
    expect(samples).toBe(CROSSING_RUNS * (RUN_TICKS / SAMPLE_EVERY));
    expect(giveWayCount()).toBeGreaterThan(gaveWay);
    expect(stood).toBeGreaterThan(0);
    expect(sentBack).toBeGreaterThan(0);
    expect(deepestPairSeen).toBeLessThan(CONTACT_HOLD_FROM + ROUNDING);
    expect(deepestCollider).toBeLessThan(FIT_TOLERANCE + ROUNDING);
    expect(locks).toEqual([]);
  });

  it('replays an alley crossing run where cars give way bit for bit after rewinding at random points', () => {
    // The first of the runs above in which a car gives way to another.
    let chosen = -1;
    for (let run = 0; run < CROSSING_RUNS && chosen < 0; run++) {
      const before = giveWayCount();
      const { world, keys } = crossingRun(run);
      for (let t = 0; t < RUN_TICKS; t++) stepLobbyWorld(world, keys(t));
      if (giveWayCount() > before) chosen = run;
    }
    expect(chosen).toBeGreaterThanOrEqual(0);
    const { world, keys } = crossingRun(chosen);
    const codes: Uint8Array[] = [];
    const hashes: number[] = [];
    const snapshots: LobbyState[] = [];
    const before = giveWayCount();
    for (let t = 0; t < RUN_TICKS; t++) {
      snapshots.push(captureLobbyState(world));
      codes.push(keys(t).slice());
      stepLobbyWorld(world, codes[t]!);
      hashes.push(hashLobbyState(world.state));
    }
    expect(giveWayCount()).toBeGreaterThan(before);
    const random = createRandom(3);
    let rewinds = 0;
    for (let at = 120; at < RUN_TICKS; at += 1 + Math.floor(random() * 120)) {
      restoreLobbyState(world, snapshots[at - 120]!);
      for (let t = at - 120; t < at; t++) {
        stepLobbyWorld(world, codes[t]!);
        expect(hashLobbyState(world.state)).toBe(hashes[t]);
      }
      rewinds++;
    }
    expect(rewinds).toBeGreaterThan(10);
  });
});

// A walled passage `width` m wide along x, open at both ends.
function passage(width: number): Collider[] {
  const half = width / 2;
  return [
    { rect: { minX: -100, minZ: -half - 10, maxX: 600, maxZ: -half }, top: 10 },
    { rect: { minX: -100, minZ: half, maxX: 600, maxZ: half + 10 }, top: 10 },
  ];
}

// Two cars side by side heading east at `speed` in a passage, A (slot `a`) on the -z side, B (slot `b`) on the +z side.
function sideBySide(width: number, speed: number, a = 0, b = 1, withA = true): LobbyWorld {
  const world = worldWith(defaultLobbySettings(1), () => passage(width));
  const z = Math.min(1, width / 2 - 0.95);
  if (withA) put(world, a, moving(0, -z, EAST, speed));
  put(world, b, moving(0, z, EAST, speed));
  return world;
}

const INTO = code(1, 0, 1); // throttle, steering left: towards +z, into B
const DRIFT_INTO = code(1, 0, 1, 1);
const SPEEDS = [0, 10, 32]; // m/s

describe('alleys: one car steering into another', () => {
  // A steers into B and keeps at it; B must still be able to drive away, as if A weren't holding it.
  it.each(SPEEDS)('a car steered into in a 4 m alley still drives away while the other keeps steering (%i m/s)', (speed) => {
    const STEER_IN_TICKS = TICKS_PER_SECOND;
    const TRY_TICKS = 5 * TICKS_PER_SECOND;
    const result = (keysB: number) => {
      const world = sideBySide(4, speed);
      const inputs = lobbyInputs();
      for (let t = 0; t < STEER_IN_TICKS; t++) {
        inputs[0] = INTO;
        inputs[1] = code(1, 0, 0);
        stepLobbyWorld(world, inputs);
      }
      const from = { ...world.state.cars[1]! };
      for (let t = 0; t < TRY_TICKS; t++) {
        inputs[0] = INTO;
        inputs[1] = keysB;
        stepLobbyWorld(world, inputs);
        expect(deepestPair(world)).toBeLessThan(CONTACT_HOLD_FROM + ROUNDING);
      }
      const car = world.state.cars[1]!;
      return Math.hypot(car.x - from.x, car.z - from.z);
    };
    expect(result(code(1, 0, 0))).toBeGreaterThan(50); // m; 101 to 160 measured
    expect(result(code(0, 1, 0))).toBeGreaterThan(2); // m; reversing, 3 to 15 measured
  });

  // B going straight beside A steering or drifting into it: B keeps its speed (A gives way, only its turn when it can),
  // and a B standing still is only nudged.
  it('a car going straight or standing beside one that steers into it is not stopped', () => {
    const STRAIGHT_LOSS = 0.1; // m/s at most, against B driving alone (measured 0.00004)
    const STRAIGHT_HIT = 1; // m/s, the hardest impact B may get (measured 0.64)
    // m/s, the hardest impact a standing B may get: a car sliding into it is a real bump (2.2 measured, 1.7 before the
    // hold); giving way can't stop it, since it made no move to go back from.
    const PARKED_HIT = 3;
    for (const width of [4, 5, 6, 8]) {
      for (const speed of SPEEDS) {
        for (const keysA of [INTO, DRIFT_INTO]) {
          const run = (keysB: number, withA: boolean) => {
            const world = sideBySide(width, speed, 0, 1, withA);
            const inputs = lobbyInputs();
            let hit = 0;
            for (let t = 0; t < 3 * TICKS_PER_SECOND; t++) {
              inputs[0] = keysA;
              inputs[1] = keysB;
              hit = Math.max(hit, stepLobbyWorld(world, inputs)[1]?.speed ?? 0);
              expect(deepestPair(world)).toBeLessThan(CONTACT_HOLD_FROM + ROUNDING);
              for (const car of world.state.cars) if (car) expect(depth(car, world.city.colliders)).toBeLessThan(FIT_TOLERANCE + ROUNDING);
            }
            const car = world.state.cars[1]!;
            return { speed: Math.hypot(car.velocityX, car.velocityZ), hit };
          };
          const alone = run(code(1, 0, 0), false);
          const straight = run(code(1, 0, 0), true);
          expect(alone.speed - straight.speed).toBeLessThan(STRAIGHT_LOSS);
          expect(straight.hit).toBeLessThan(STRAIGHT_HIT);
          expect(run(COAST, true).hit).toBeLessThan(PARKED_HIT);
        }
      }
    }
  });

  // A at 32 m/s steering into B in a 4 m alley: only its turn is refused and it carries on, no crash.
  it('a car steering into another at speed carries on straight instead of stopping dead', () => {
    const world = sideBySide(4, 32);
    const inputs = lobbyInputs();
    let hardest = 0;
    for (let t = 0; t < 3 * TICKS_PER_SECOND; t++) {
      inputs[0] = INTO;
      inputs[1] = code(1, 0, 0);
      hardest = Math.max(hardest, stepLobbyWorld(world, inputs)[0]?.speed ?? 0);
    }
    expect(hardest).toBeLessThan(8); // m/s; 4.8 measured, a dead stop would be 32
    expect(world.state.cars[0]!.x).toBeGreaterThan(30); // m; 46 measured
  });

  // A held car keeps no speed it did not use, so nothing is thrown when it is let go: two cars steering into each other
  // in a 4 m alley from standstill, then straight on; speed then grows no faster than the pedal allows.
  it('a car that gave way keeps no speed it did not use, so nothing is thrown when it is let go', () => {
    const world = sideBySide(4, 0);
    const inputs = lobbyInputs();
    let gaveWay = giveWayCount();
    for (let t = 0; t < 2 * TICKS_PER_SECOND; t++) {
      inputs[0] = DRIFT_INTO;
      inputs[1] = code(1, 0, -1, 1);
      stepLobbyWorld(world, inputs);
    }
    expect(giveWayCount()).toBeGreaterThan(gaveWay);
    gaveWay = giveWayCount();
    const pedalStep = LOBBY_CAR_SETTINGS.acceleration / TICKS_PER_SECOND;
    const speeds = world.state.cars.map((car) => (car ? Math.hypot(car.velocityX, car.velocityZ) : 0));
    for (let t = 0; t < TICKS_PER_SECOND; t++) {
      inputs[0] = code(1, 0, 0);
      inputs[1] = code(1, 0, 0);
      stepLobbyWorld(world, inputs);
      world.state.cars.forEach((car, slot) => {
        if (!car) return;
        const now = Math.hypot(car.velocityX, car.velocityZ);
        expect(now - speeds[slot]!).toBeLessThan(pedalStep + 1e-9);
        speeds[slot] = now;
      });
    }
    expect(deepestPair(world)).toBeLessThan(CONTACT_HOLD_FROM + ROUNDING);
  });

  // The same scenes with the cars in other slots give the same cars bit for bit.
  it('gives the same cars whatever slots they are in', () => {
    for (const [width, speed, keysA, keysB] of [
      [4, 10, INTO, code(1, 0, 0)],
      [4, 0, DRIFT_INTO, code(1, 0, -1, 1)],
      [5, 32, DRIFT_INTO, code(1, 0, -1)],
    ] as const) {
      const run = (a: number, b: number) => {
        const world = sideBySide(width, speed, a, b);
        const inputs = lobbyInputs();
        const before = giveWayCount();
        for (let t = 0; t < 2 * TICKS_PER_SECOND; t++) {
          inputs[a] = keysA;
          inputs[b] = keysB;
          stepLobbyWorld(world, inputs);
        }
        expect(giveWayCount()).toBeGreaterThan(before);
        return [world.state.cars[a]!, world.state.cars[b]!];
      };
      const plain = run(0, 1);
      expect(run(6, 2)).toEqual(plain);
      expect(run(7, 0)).toEqual(plain);
    }
  });

  // A car that loses only its turn and carries on reports the sideways speed it lost, square to the heading it kept: a
  // bump, never more than the sideways speed its own step gave it, never a crash; the car going straight beside it
  // reports at most a nudge. Measured: 0.7 to 4.8 m/s for the car steering in at 4 m (15.9 drifting at 32 m/s in 5 m,
  // the whole slide), at most 0.64 for the other.
  it('a refused turn reports the sideways speed it took away, a bump and not a crash', () => {
    const STEER_BUMP = 5; // m/s, the hardest a car steering in may report at 4 m
    const NUDGE = 1.2; // m/s, the hardest the car going straight may report
    let checked = 0;
    for (const [width, speed, keysA] of [
      [4, 0, INTO],
      [4, 10, INTO],
      [4, 32, INTO],
      [5, 32, DRIFT_INTO],
    ] as const) {
      const world = sideBySide(width, speed);
      const inputs = lobbyInputs();
      for (let t = 0; t < 3 * TICKS_PER_SECOND; t++) {
        inputs[0] = keysA;
        inputs[1] = code(1, 0, 0);
        const was = { ...world.state.cars[0]! };
        // What A's own step alone would make of the tick, as single player.
        const own = { ...was };
        stepCar(own, codeInput(keysA), LOBBY_CAR_SETTINGS);
        collideCar(own, was.x, was.z, was.heading, world.city.colliders, LOBBY_CAR_SETTINGS);
        const before = giveWayCount();
        const impacts = stepLobbyWorld(world, inputs);
        expect(impacts[1]?.speed ?? 0).toBeLessThan(NUDGE);
        const car = world.state.cars[0]!;
        const turnRefused = giveWayCount() > before && own.heading !== was.heading && car.heading === was.heading && car.x !== was.x;
        if (!turnRefused) continue;
        checked++;
        const fx = -Math.sin(was.heading);
        const fz = -Math.cos(was.heading);
        const along = own.velocityX * fx + own.velocityZ * fz;
        const ownSide = Math.hypot(own.velocityX - fx * along, own.velocityZ - fz * along);
        const impact = impacts[0]!;
        expect(impact).not.toBeNull();
        expect(Math.abs(impact.normalX * fx + impact.normalZ * fz)).toBeLessThan(1e-9);
        expect(impact.speed).toBeLessThan(ownSide + 1e-9);
        expect(impact.speed).toBeGreaterThan(ownSide / 2);
        if (keysA === INTO) expect(impact.speed).toBeLessThan(STEER_BUMP);
      }
    }
    expect(checked).toBeGreaterThan(5);
  });

  // Mirrored across x (x -> -x, heading -> -heading, steering flipped), as the contact tests mirror, passage scenes
  // where cars give way come out mirrored bit for bit, give-way for give-way, and with the slots swapped too.
  it('mirrors bit for bit across x, give-way for give-way, also with the slots swapped', () => {
    for (const [width, speed, steerA, driftA, steerB, driftB] of [
      [4, 10, 1, 0, 0, 0],
      [4, 0, 1, 1, -1, 1],
      [5, 32, 1, 1, -1, 0],
      [4, 32, 1, 0, -1, 0],
      [6, 20, 1, 0, -1, 0],
    ] as const) {
      const half = width / 2;
      const walls: Collider[] = [
        { rect: { minX: -600, minZ: -half - 10, maxX: 600, maxZ: -half }, top: 10 },
        { rect: { minX: -600, minZ: half, maxX: 600, maxZ: half + 10 }, top: 10 },
      ];
      const run = (mirror: 1 | -1, a: number, b: number) => {
        const world = worldWith(defaultLobbySettings(1), () => walls);
        const z = Math.min(1, half - 0.95);
        put(world, a, moving(0, -z, mirror * EAST, speed));
        put(world, b, moving(0, z, mirror * EAST, speed));
        const inputs = lobbyInputs();
        const before = giveWayCount();
        const history: Car[][] = [];
        for (let t = 0; t < 2 * TICKS_PER_SECOND; t++) {
          inputs[a] = code(1, 0, mirror * steerA || 0, driftA);
          inputs[b] = code(1, 0, mirror * steerB || 0, driftB);
          stepLobbyWorld(world, inputs);
          history.push([{ ...world.state.cars[a]! }, { ...world.state.cars[b]! }]);
        }
        return { history, gaveWay: giveWayCount() - before };
      };
      const plain = run(1, 0, 1);
      expect(plain.gaveWay).toBeGreaterThan(0);
      for (const [a, b] of [[0, 1], [1, 0]]) {
        const mirrored = run(-1, a!, b!);
        expect(mirrored.gaveWay).toBe(plain.gaveWay);
        plain.history.forEach((cars, t) =>
          cars.forEach((car, i) => {
            const other = mirrored.history[t]![i]!;
            expect([other.x, other.z, other.heading, other.velocityX, other.velocityZ]).toEqual([-car.x, car.z, -car.heading, -car.velocityX, car.velocityZ]);
          }),
        );
      }
    }
  });
});
