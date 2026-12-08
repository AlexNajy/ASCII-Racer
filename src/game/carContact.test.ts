import { describe, expect, it } from 'vitest';
import { collideCar, COLLISION_RADIUS, COLLISION_REACH, createCar, NEARBY_MARGIN, stepCar, type Car, type Impact } from './car.ts';
import { CAR_RESTITUTION, carsOverlap, resolveCarContacts, SLIDE_HIT_SPEED } from './carContact.ts';
import type { Junction, Rect } from './city.ts';
import type { Collider } from './collision.ts';
import { codeInput, inputCode } from './inputLog.ts';
import {
  captureLobbyState,
  createLobbyWorld,
  decodeLobbyState,
  emptyLobbyState,
  encodeLobbyState,
  hashLobbyState,
  LOBBY_CAR_SETTINGS,
  lobbyInputs,
  MAX_LOBBY_SPEED,
  restoreLobbyState,
  stepLobbyWorld,
  type LobbyState,
  type LobbyWorld,
} from './lobbyWorld.ts';
import { defaultLobbySettings, MAX_PLAYERS, type LobbySettings } from './lobbySettings.ts';
import { startJunction } from './world.ts';
import { createRandom } from '../math/random.ts';

const EAST = -Math.PI / 2; // heading 0 faces -Z, positive turns left
const WEST = Math.PI / 2;
const THROTTLE = inputCode({ throttle: 1, brake: 0, steer: 0, drift: 0 });
const COAST = inputCode({ throttle: 0, brake: 0, steer: 0, drift: 0 });
const BRAKE = inputCode({ throttle: 0, brake: 1, steer: 0, drift: 0 });
const NORTH = 0;
const WALL_SETBACK = 3; // m from the bounds to the outer wall's face (city.ts)

// Speeds a car can reach at all. A hit never leaves a car faster than the faster of the pair before it, or top speed
// when both were slower (carContact.ts caps it), and a wall only takes speed away, so nothing but a car's own step
// (single player's) can go past top speed: the pedals stop the forward part at 32 m/s, and only a slide's sideways
// part can add a little to that. Measured over every run here: 32.0 (a car at top speed ramming).
const REACHABLE_SPEED = 33; // m/s, far under MAX_LOBBY_SPEED
// How much deeper into a collider than its own step alone would have left it a car may be pushed by others. On its
// own a car can sit up to collideCar's FIT_TOLERANCE inside one (before simulation version 2, up to half a metre where
// a street light stands a car's width from a building), so depth alone isn't the measure. Measured over every run
// here: 0.
const PENETRATION_EPSILON = 0.002; // m
// Left between two cars at the end of a tick (worst measured 0.002, 8 cars in the corner); tunnelling needs 1.8.
// Measured from SPAWN_EASE_TICKS on, so cars set down overlapping by a test have been eased apart.
const PAIR_OVERLAP_BOUND = 0.03; // m
const SPAWN_EASE_TICKS = 20;

const templates = new Map<string, LobbyWorld>();

function freshWorld(settings: LobbySettings = defaultLobbySettings(1), colliders?: Collider[]): LobbyWorld {
  const key = JSON.stringify(settings);
  let template = templates.get(key);
  if (!template) {
    template = createLobbyWorld(settings, false);
    templates.set(key, template);
  }
  return {
    ...template,
    city: colliders ? { ...template.city, colliders } : template.city,
    state: emptyLobbyState(),
    previousCars: Array.from({ length: MAX_PLAYERS }, () => null),
    impacts: Array.from({ length: MAX_PLAYERS }, () => null),
  };
}

const grown = (rect: Rect, by: number): Rect => ({ minX: rect.minX - by, maxX: rect.maxX + by, minZ: rect.minZ - by, maxZ: rect.maxZ + by });

// A world with only the city's colliders in a square round (x, z), in the city's order. collideCar and the contact
// only take colliders within a few metres of a car's move, so while every car stays LOCAL_MARGIN inside the square
// it steps exactly as with all of them (the rewind test compares the two), several times faster.
const LOCAL_MARGIN = 10; // m
const localSquares = new WeakMap<LobbyWorld, Rect>();

function localWorld(settings: LobbySettings, x: number, z: number, half: number): LobbyWorld {
  const square: Rect = { minX: x - half, maxX: x + half, minZ: z - half, maxZ: z + half };
  const { colliders } = freshWorld(settings).city;
  const world = freshWorld(
    settings,
    colliders.filter(({ rect }) => rect.maxX > square.minX && rect.minX < square.maxX && rect.maxZ > square.minZ && rect.minZ < square.maxZ),
  );
  localSquares.set(world, grown(square, -LOCAL_MARGIN));
  return world;
}

// Whether a car of a local world has left the part of the square where it steps as in the whole city.
function strayed(world: LobbyWorld): boolean {
  const square = localSquares.get(world);
  if (!square) return false;
  return world.state.cars.some((car) => !!car && !(car.x > square.minX && car.x < square.maxX && car.z > square.minZ && car.z < square.maxZ));
}

function put(world: LobbyWorld, slot: number, car: Car): Car {
  world.state.cars[slot] = car;
  world.previousCars[slot] = { ...car };
  return car;
}

function moving(x: number, z: number, heading: number, speed: number): Car {
  return { ...createCar(x, z, heading), velocityX: -Math.sin(heading) * speed, velocityZ: -Math.cos(heading) * speed };
}

const speedOf = (car: Car) => Math.hypot(car.velocityX, car.velocityZ);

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
  return Math.min(
    pointRect(ax, az),
    pointRect(bx, bz),
    pointSegment(r.minX, r.minZ),
    pointSegment(r.maxX, r.minZ),
    pointSegment(r.minX, r.maxZ),
    pointSegment(r.maxX, r.maxZ),
  );
}

// Colliders bucketed on a coarse grid, for checking every car every tick.
class ColliderGrid {
  private readonly cells = new Map<number, Rect[]>();
  private static readonly SIZE = 16;
  constructor(colliders: Collider[]) {
    for (const { rect } of colliders) {
      for (let gx = Math.floor(rect.minX / ColliderGrid.SIZE); gx <= Math.floor(rect.maxX / ColliderGrid.SIZE); gx++) {
        for (let gz = Math.floor(rect.minZ / ColliderGrid.SIZE); gz <= Math.floor(rect.maxZ / ColliderGrid.SIZE); gz++) {
          const key = gx * 10007 + gz;
          const list = this.cells.get(key) ?? [];
          list.push(rect);
          this.cells.set(key, list);
        }
      }
    }
  }
  // How deep the car's capsule is inside the deepest collider (negative: clear).
  penetration(car: Car): number {
    const fx = -Math.sin(car.heading) * COLLISION_REACH;
    const fz = -Math.cos(car.heading) * COLLISION_REACH;
    const gx = Math.floor(car.x / ColliderGrid.SIZE);
    const gz = Math.floor(car.z / ColliderGrid.SIZE);
    let deepest = -Infinity;
    for (let x = gx - 1; x <= gx + 1; x++) {
      for (let z = gz - 1; z <= gz + 1; z++) {
        for (const rect of this.cells.get(x * 10007 + z) ?? []) {
          deepest = Math.max(deepest, COLLISION_RADIUS - segmentToRect(car.x - fx, car.z - fz, car.x + fx, car.z + fz, rect));
        }
      }
    }
    return deepest;
  }
}

interface Watch {
  speed: number;
  overlap: number;
  penetration: number; // deepest into a collider beyond the car's own step alone
  deepest: number; // deepest into a collider at all
  outside: number; // ticks with a car's centre past the wall's face
  refused: number; // states that didn't round-trip through the binary form
  turned: number; // cars whose heading differs from what their own step gave
  touching: number; // ticks with two cars within 1 cm
  strayed: number; // ticks with a car of a local world outside its square
}

function newWatch(): Watch {
  return { speed: 0, overlap: 0, penetration: -Infinity, deepest: -Infinity, outside: 0, refused: 0, turned: 0, touching: 0, strayed: 0 };
}

// Steps the world once, checking every invariant on the result.
function watchedStep(world: LobbyWorld, inputs: Uint8Array, watch: Watch, grid: ColliderGrid | null, inside: Rect | null): (Impact | null)[] {
  // Each car's own step alone, as single player would make it. collideCar is given the colliders near all the cars,
  // in the city's order: a superset of what it would pick itself, so the result is the same, only faster.
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const car of world.state.cars) {
    if (!car) continue;
    minX = Math.min(minX, car.x);
    maxX = Math.max(maxX, car.x);
    minZ = Math.min(minZ, car.z);
    maxZ = Math.max(maxZ, car.z);
  }
  const reach = NEARBY_MARGIN + 2;
  const near = world.city.colliders.filter(
    ({ rect }) => rect.maxX > minX - reach && rect.minX < maxX + reach && rect.maxZ > minZ - reach && rect.minZ < maxZ + reach,
  );
  const alone = world.state.cars.map((car, slot) => {
    if (!car) return null;
    const own = { ...car };
    stepCar(own, codeInput(inputs[slot]!), LOBBY_CAR_SETTINGS);
    collideCar(own, car.x, car.z, car.heading, near, LOBBY_CAR_SETTINGS);
    return own;
  });
  const impacts = stepLobbyWorld(world, inputs);
  const cars = world.state.cars;
  let touching = false;
  cars.forEach((car, slot) => {
    if (!car) return;
    const own = alone[slot]!;
    if (car.heading !== own.heading) watch.turned++;
    watch.speed = Math.max(watch.speed, speedOf(car));
    if (grid) {
      const depth = grid.penetration(car);
      watch.deepest = Math.max(watch.deepest, depth);
      watch.penetration = Math.max(watch.penetration, depth - Math.max(0, grid.penetration(own)));
    }
    if (inside && !(car.x > inside.minX && car.x < inside.maxX && car.z > inside.minZ && car.z < inside.maxZ)) watch.outside++;
    for (let other = slot + 1; other < MAX_PLAYERS; other++) {
      const them = cars[other];
      if (!them) continue;
      const depth = carsOverlap(car, them);
      if (world.state.tick > SPAWN_EASE_TICKS) watch.overlap = Math.max(watch.overlap, depth);
      if (depth > -0.01) touching = true;
    }
  });
  if (touching) watch.touching++;
  if (strayed(world)) watch.strayed++;
  const bytes = encodeLobbyState(world.state);
  const decoded = decodeLobbyState(bytes);
  if (!decoded.ok || hashLobbyState(decoded.state) !== hashLobbyState(world.state)) watch.refused++;
  return impacts;
}

function expectSound(watch: Watch): void {
  expect(REACHABLE_SPEED).toBeLessThan(MAX_LOBBY_SPEED / 2);
  expect(watch.refused).toBe(0);
  expect(watch.strayed).toBe(0);
  expect(watch.turned).toBe(0);
  expect(watch.outside).toBe(0);
  expect(watch.speed).toBeLessThan(REACHABLE_SPEED);
  expect(watch.overlap).toBeLessThan(PAIR_OVERLAP_BOUND);
  expect(watch.penetration).toBeLessThan(PENETRATION_EPSILON);
}

// Steps until every car stands, then checks nothing moves any more.
function expectSettles(world: LobbyWorld, watch: Watch, grid: ColliderGrid | null, inside: Rect | null): void {
  const inputs = lobbyInputs();
  for (let t = 0; t < 600; t++) watchedStep(world, inputs, watch, grid, inside);
  const before = captureLobbyState(world);
  for (let t = 0; t < 120; t++) watchedStep(world, inputs, watch, grid, inside);
  world.state.cars.forEach((car, slot) => {
    if (!car) return;
    expect(speedOf(car)).toBeLessThan(1e-9);
    expect([car.x, car.z]).toEqual([before.cars[slot]!.x, before.cars[slot]!.z]);
  });
}

// Walls round an open rectangle, 1 m thick.
function box(area: Rect): Collider[] {
  const t = 1;
  return [
    { rect: { minX: area.minX - t, maxX: area.maxX + t, minZ: area.minZ - t, maxZ: area.minZ }, top: 3 },
    { rect: { minX: area.minX - t, maxX: area.maxX + t, minZ: area.maxZ, maxZ: area.maxZ + t }, top: 3 },
    { rect: { minX: area.minX - t, maxX: area.minX, minZ: area.minZ, maxZ: area.maxZ }, top: 3 },
    { rect: { minX: area.maxX, maxX: area.maxX + t, minZ: area.minZ, maxZ: area.maxZ }, top: 3 },
  ];
}

describe('car contact: one hit', () => {
  it('a mirrored head-on gives mirrored results, exactly across, neither slot favoured', () => {
    const world = freshWorld(undefined, []);
    put(world, 0, moving(-12, 0, EAST, 25));
    put(world, 1, moving(12, 0, WEST, 25));
    const inputs = lobbyInputs().fill(THROTTLE);
    let hits = 0;
    for (let t = 0; t < 300; t++) {
      const impacts = stepLobbyWorld(world, inputs);
      const [a, b] = world.state.cars as [Car, Car];
      // === takes 0 and -0 as equal. Along z the car's own step backing off is not exactly mirrored (1e-15).
      expect(b.x === -a.x && b.velocityX === -a.velocityX && b.heading === -a.heading).toBe(true);
      expect(b.traction === a.traction && b.drifting === a.drifting).toBe(true);
      expect(Math.abs(b.z - a.z) + Math.abs(b.velocityZ - a.velocityZ)).toBeLessThan(1e-12);
      const [ia, ib] = impacts;
      expect(!!ia).toBe(!!ib);
      if (ia && ib) {
        hits++;
        expect(ib.speed === ia.speed && ib.normalX === -ia.normalX).toBe(true);
        expect(Math.abs(ib.normalZ - ia.normalZ)).toBeLessThan(1e-12);
      }
    }
    expect(hits).toBeGreaterThan(0);
  });

  it('resolves a pair exactly mirrored when the scene is mirrored and the slots swapped', () => {
    const random = createRandom(9);
    const mirror = (car: Car): Car => ({ ...car, x: -car.x, heading: -car.heading, velocityX: -car.velocityX });
    const far = (car: Car): Car => ({ ...car, x: car.x + 100 });
    const rest = Array.from({ length: MAX_PLAYERS - 2 }, () => null);
    let hits = 0;
    for (let i = 0; i < 2000; i++) {
      const make = (): Car => ({ ...createCar(random() * 4 - 2, random() * 4 - 2, random() * 7 - 3.5), velocityX: random() * 40 - 20, velocityZ: random() * 40 - 20 });
      const a = make();
      const b = make();
      const one = [{ ...a }, { ...b }, ...rest];
      const two = [mirror(b), mirror(a), ...rest];
      const oneImpacts: (Impact | null)[] = one.map(() => null);
      const twoImpacts: (Impact | null)[] = one.map(() => null);
      resolveCarContacts(one, [far(a), far(b), ...rest], oneImpacts, [], LOBBY_CAR_SETTINGS);
      resolveCarContacts(two, [mirror(far(b)), mirror(far(a)), ...rest], twoImpacts, [], LOBBY_CAR_SETTINGS);
      const [a1, b1] = one as [Car, Car];
      const [b2, a2] = two as [Car, Car];
      expect([a2.x === -a1.x, a2.z === a1.z, a2.velocityX === -a1.velocityX, a2.velocityZ === a1.velocityZ]).toEqual([true, true, true, true]);
      expect([b2.x === -b1.x, b2.z === b1.z, b2.velocityX === -b1.velocityX, b2.velocityZ === b1.velocityZ]).toEqual([true, true, true, true]);
      expect(!!oneImpacts[0]).toBe(!!twoImpacts[1]);
      if (oneImpacts[0]) {
        hits++;
        expect(twoImpacts[1]!.speed === oneImpacts[0].speed && twoImpacts[1]!.normalX === -oneImpacts[0].normalX).toBe(true);
      }
    }
    expect(hits).toBeGreaterThan(200);
  });

  it('an offset head-on is symmetric through the meeting point', () => {
    const world = freshWorld(undefined, []);
    put(world, 0, moving(-12, 0.7, EAST, 25));
    put(world, 1, moving(12, -0.7, WEST, 25));
    const inputs = lobbyInputs().fill(THROTTLE);
    let hit = false;
    for (let t = 0; t < 300; t++) {
      if (stepLobbyWorld(world, inputs)[0]) hit = true;
      const [a, b] = world.state.cars as [Car, Car];
      for (const [p, q] of [
        [a.x, -b.x],
        [a.z, -b.z],
        [a.velocityX, -b.velocityX],
        [a.velocityZ, -b.velocityZ],
      ] as const) {
        expect(Math.abs(p - q)).toBeLessThan(1e-9);
      }
    }
    expect(hit).toBe(true);
  });

  it('a moving car hitting a standing one slows, the standing one moves off, and nothing is gained', () => {
    const world = freshWorld(undefined, []);
    const mover = put(world, 0, moving(-8, 0, EAST, 20));
    const standing = put(world, 1, createCar(0, 0, EAST));
    const inputs = lobbyInputs().fill(COAST);
    let hit: Impact | null = null;
    for (let t = 0; t < 120 && !hit; t++) {
      const before = { mover: mover.velocityX, standing: standing.velocityX };
      const impacts = stepLobbyWorld(world, inputs);
      if (!impacts[0]) continue;
      hit = impacts[0];
      expect(impacts[1]).toEqual({ speed: hit.speed, normalX: -hit.normalX, normalZ: -hit.normalZ });
      // The closing speed, with this tick's coasting taken off the mover first.
      const closing = hit.speed;
      expect(closing).toBeGreaterThan(19);
      expect(closing).toBeLessThanOrEqual(before.mover);
      expect(mover.velocityX).toBeCloseTo((closing * (1 - CAR_RESTITUTION)) / 2, 9);
      expect(standing.velocityX).toBeCloseTo((closing * (1 + CAR_RESTITUTION)) / 2, 9);
      expect(mover.velocityX + standing.velocityX).toBeLessThanOrEqual(closing + 1e-12);
      expect(mover.velocityX ** 2 + standing.velocityX ** 2).toBeLessThan(closing ** 2);
    }
    expect(hit).not.toBeNull();
    // Both coast to a stop by the car rules, the hit one further on, never touching again.
    for (let t = 0; t < 360; t++) expect(stepLobbyWorld(world, inputs)[0]).toBeNull();
    expect([mover.velocityX, standing.velocityX]).toEqual([0, 0]);
    expect(standing.x - mover.x).toBeGreaterThan(10);
  });

  it('a side swipe keeps the speeds along the contact and swaps the speeds across it', () => {
    const a = { ...moving(0, 0, EAST, 20), velocityZ: 3 };
    const b = moving(1, 1.7, EAST, 10);
    const cars = [a, b, ...Array.from({ length: MAX_PLAYERS - 2 }, () => null)];
    const previous = [{ ...a, z: -1 }, { ...b }, ...cars.slice(2)];
    const impacts: (Impact | null)[] = cars.map(() => null);
    resolveCarContacts(cars, previous, impacts, [], LOBBY_CAR_SETTINGS);
    expect(impacts[0]).not.toBeNull();
    const { normalX, normalZ } = impacts[0]!;
    // Parallel cars, so the normal is straight across: along x nothing changes.
    expect([normalX, normalZ]).toEqual([0, -1]);
    expect([a.velocityX, b.velocityX]).toEqual([20, 10]);
    expect(a.velocityZ).toBeCloseTo((3 * (1 - CAR_RESTITUTION)) / 2, 12);
    expect(b.velocityZ).toBeCloseTo((3 * (1 + CAR_RESTITUTION)) / 2, 12);
    expect(carsOverlap(a, b)).toBeLessThan(1e-12);
    expect([a.heading, b.heading]).toEqual([EAST, EAST]);
  });

  it('never turns a car, whatever the angle of the hit', () => {
    for (let angle = 0; angle < 360; angle += 7) {
      const heading = (angle * Math.PI) / 180;
      const a = moving(0, 0, heading, 15);
      const b = moving(0.8, 1.1, heading * 0.37 + 1, 5);
      const cars = [a, b, ...Array.from({ length: MAX_PLAYERS - 2 }, () => null)];
      const previous = [{ ...a, x: -50 }, { ...b, x: 50 }, ...cars.slice(2)];
      resolveCarContacts(cars, previous, cars.map(() => null), [], LOBBY_CAR_SETTINGS);
      expect([a.heading, b.heading]).toEqual([heading, heading * 0.37 + 1]);
      expect(carsOverlap(a, b)).toBeLessThan(1e-9);
    }
  });

  it('a car exactly on another parts along +x, gently', () => {
    const a = createCar(5, 5, 0.3);
    const b = createCar(5, 5, 0.3);
    const cars = [a, b, ...Array.from({ length: MAX_PLAYERS - 2 }, () => null)];
    const impacts: (Impact | null)[] = cars.map(() => null);
    resolveCarContacts(cars, cars.map((car) => (car ? { ...car } : null)), impacts, [], LOBBY_CAR_SETTINGS);
    // One tick takes CONTACT_EASE off the overlap, nothing more.
    expect(carsOverlap(a, b)).toBeCloseTo(2 * COLLISION_RADIUS - 0.05, 9);
    expect(a.x).toBeGreaterThan(b.x);
    expect(impacts).toEqual(cars.map(() => null));
  });

  it('cars that touch nothing are not changed at all', () => {
    const a = moving(0, 0, 0.4, 30);
    const b = moving(-Math.sin(0.4) * 4.51, -Math.cos(0.4) * 4.51, 0.4, 30); // nose to tail, 1 cm apart
    const cars = [a, b, ...Array.from({ length: MAX_PLAYERS - 2 }, () => null)];
    const copies = cars.map((car) => (car ? { ...car } : null));
    const impacts: (Impact | null)[] = cars.map(() => null);
    expect(carsOverlap(a, b)).toBeLessThan(0);
    resolveCarContacts(cars, copies, impacts, [], LOBBY_CAR_SETTINGS);
    expect(cars).toEqual(copies);
    expect(impacts.every((impact) => impact === null)).toBe(true);
  });
});

// Passing through shows as the line between the centres flipping within a tick: two capsules are at least
// 1.8 m - overlap apart, and a tick moves them at most about 1.1 m against each other.
function expectSameSide(a: Car, b: Car, sides: number[], pair: number): void {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  if (sides.length > 2 * pair + 1) expect(dx * sides[2 * pair]! + dz * sides[2 * pair + 1]!).toBeGreaterThan(0);
  sides[2 * pair] = dx;
  sides[2 * pair + 1] = dz;
}

describe('car contact: no tunnelling', () => {
  it('cars meeting at top speed never pass through each other, at any offset or angle', () => {
    const inputs = lobbyInputs().fill(THROTTLE);
    let deepest = 0;
    for (let offset = 0; offset <= 1.2; offset += 0.1) {
      for (let angle = 0; angle <= 80; angle += 10) {
        const world = freshWorld(undefined, []);
        const turn = (angle * Math.PI) / 180;
        const sides: number[] = [];
        put(world, 0, moving(-10, offset, EAST, 32));
        put(world, 1, moving(10 * Math.cos(turn), -10 * Math.sin(turn), WEST + turn, 32));
        for (let t = 0; t < 90; t++) {
          stepLobbyWorld(world, inputs);
          const [a, b] = world.state.cars as [Car, Car];
          deepest = Math.max(deepest, carsOverlap(a, b));
          expectSameSide(a, b, sides, 0);
        }
      }
    }
    expect(deepest).toBeLessThan(0.1);
  });

  it('a car hit side-on at top speed is pushed, not driven through', () => {
    const world = freshWorld(undefined, []);
    const rammer = put(world, 0, moving(-10, 0, EAST, 32));
    const hit = put(world, 1, createCar(0, 0, 0));
    const inputs = lobbyInputs().fill(COAST);
    inputs[0] = THROTTLE;
    const sides: number[] = [];
    for (let t = 0; t < 60; t++) {
      stepLobbyWorld(world, inputs);
      expectSameSide(rammer, hit, sides, 0);
      expect(carsOverlap(rammer, hit)).toBeLessThan(0.1);
    }
  });
});

describe('car contact: nose to tail', () => {
  it('a faster car rear-ending another, both accelerating, neither sticks nor rattles', () => {
    const world = freshWorld(undefined, []);
    const back = put(world, 0, moving(-6, 0, EAST, 14));
    const front = put(world, 1, moving(0, 0, EAST, 11));
    const inputs = lobbyInputs().fill(THROTTLE);
    const hits: number[] = [];
    for (let t = 0; t < 600; t++) {
      const impact = stepLobbyWorld(world, inputs)[0];
      if (impact) hits.push(impact.speed);
      expect(back.x).toBeLessThan(front.x);
      expect(carsOverlap(back, front)).toBeLessThan(0.05);
      expect(back.velocityX).toBeGreaterThan(0);
    }
    expect(hits.length).toBeGreaterThan(0);
    // Every later touch is softer than the first, and they die out.
    expect(Math.max(...hits.slice(1))).toBeLessThan(hits[0]!);
    expect(hits.filter((speed) => speed > 0.5).length).toBeLessThan(6);
    // Off the throttle the back car drops away.
    inputs[0] = COAST;
    for (let t = 0; t < 180; t++) expect(stepLobbyWorld(world, inputs)[0]).toBeNull();
    expect(front.x - back.x).toBeGreaterThan(20);
  });
});

describe('car contact: walls win', { timeout: 120000 }, () => {
  const settings = defaultLobbySettings(1);
  const template = freshWorld(settings);
  const grid = new ColliderGrid(template.city.colliders);
  const inside = grown(template.city.city.bounds, WALL_SETBACK);
  const { bounds, junctions } = template.city.city;

  it('a car parked against the wall stays out of it, rammed at top speed from every angle', () => {
    // Half way between two junctions on the north side of the ring, side-on to the wall.
    const x0 = (junctions[3]!.x + junctions[4]!.x) / 2;
    const face = Math.max(
      ...template.city.colliders.filter(({ rect }) => rect.minX < x0 && rect.maxX > x0 && rect.maxZ < bounds.minZ + 1).map(({ rect }) => rect.maxZ),
    );
    const watch = newWatch();
    let rams = 0;
    for (let angle = 10; angle <= 170; angle += 10) {
      for (const along of [-2, 0, 2]) {
        const world = localWorld(settings, x0, face, 90);
        const parked = put(world, 0, createCar(x0, face + COLLISION_RADIUS + 1e-3, EAST));
        const turn = (angle * Math.PI) / 180;
        const dx = Math.cos(turn);
        const dz = Math.sin(turn);
        put(world, 1, moving(parked.x + along + dx * 14, parked.z + dz * 14, Math.atan2(dx, dz), 32));
        const inputs = lobbyInputs().fill(COAST);
        inputs[1] = THROTTLE;
        let touched = false;
        for (let t = 0; t < 120; t++) {
          watchedStep(world, inputs, watch, grid, inside);
          if (carsOverlap(world.state.cars[0]!, world.state.cars[1]!) > -0.01) touched = true;
        }
        if (touched) rams++;
      }
    }
    expect(rams).toBeGreaterThan(40);
    expectSound(watch);
  });

  it('a car squeezed between two others ramming it from both sides', () => {
    const world = freshWorld(undefined, []);
    const left = put(world, 0, moving(-12, 0, EAST, 32));
    const middle = put(world, 1, createCar(0, 0.4, 0.2));
    const right = put(world, 2, moving(12, 0.2, WEST, 32));
    const inputs = lobbyInputs().fill(THROTTLE);
    inputs[1] = COAST;
    const watch = newWatch();
    const sides: number[] = [];
    for (let t = 0; t < 600; t++) {
      watchedStep(world, inputs, watch, null, null);
      expectSameSide(left, middle, sides, 0);
      expectSameSide(middle, right, sides, 1);
    }
    expectSound(watch);
  });

  it.each([3, 8])('%i cars driving into the corner pile up outside the walls and settle', (count) => {
    const cornerX = bounds.minX;
    const cornerZ = bounds.minZ;
    const world = localWorld(settings, cornerX, cornerZ, 60);
    for (let slot = 0; slot < count; slot++) {
      const x = cornerX + 25 + (slot % 3) * 4;
      const z = cornerZ + 4 + Math.floor(slot / 3) * 4; // on the ring road, heading west to the corner
      put(world, slot, createCar(x, z, WEST));
    }
    const watch = newWatch();
    const inputs = lobbyInputs();
    for (let t = 0; t < 1800; t++) {
      homing(world, inputs, cornerX - WALL_SETBACK, cornerZ - WALL_SETBACK);
      watchedStep(world, inputs, watch, grid, inside);
    }
    expect(watch.touching).toBeGreaterThan(1000);
    expectSettles(world, watch, grid, inside);
    expectSound(watch);
  });

  it('8 cars driving into each other in a dead end for 10 000 ticks never pump up speed', () => {
    const area: Rect = { minX: -6, maxX: 6, minZ: -40, maxZ: 20 };
    const walls = box(area);
    const world = freshWorld(undefined, walls);
    for (let slot = 0; slot < MAX_PLAYERS; slot++) put(world, slot, createCar(-3 + (slot % 2) * 6, 15 - Math.floor(slot / 2) * 7, (slot % 4) * 0.7));
    const random = createRandom(31);
    const watch = newWatch();
    const inputs = lobbyInputs();
    const walled = new ColliderGrid(walls);
    for (let t = 0; t < 10000; t++) {
      if (t % 20 === 0) {
        for (let slot = 0; slot < MAX_PLAYERS; slot++) {
          const reverse = random() < 0.3;
          inputs[slot] = inputCode({ throttle: reverse ? 0 : 1, brake: reverse ? 1 : 0, steer: Math.floor(random() * 3) - 1, drift: random() < 0.2 ? 1 : 0 });
        }
      }
      watchedStep(world, inputs, watch, walled, area);
    }
    expect(watch.touching).toBeGreaterThan(2000);
    expectSettles(world, watch, walled, area);
    expectSound(watch);
  });
});

// Cars homing on a point at full throttle, steering left or right towards it.
function homing(world: LobbyWorld, inputs: Uint8Array, x: number, z: number): void {
  world.state.cars.forEach((car, slot) => {
    if (!car) return;
    const fx = -Math.sin(car.heading);
    const fz = -Math.cos(car.heading);
    const left = (x - car.x) * fz - (z - car.z) * fx; // to the point, across the nose: positive on the left
    inputs[slot] = inputCode({ throttle: 1, brake: 0, steer: Math.abs(left) < 0.5 ? 0 : Math.sign(left), drift: 0 });
  });
}

// A line of cars nose to tail driving at a wall, front car first along the line; `order[k]` is the slot of the k-th car,
// and a line of n cars takes the first n.
const LINE_ORDERS: [string, number[]][] = [
  ['front car in slot 0', [0, 1, 2, 3, 4, 5, 6, 7]],
  ['front car in the last slot', [7, 6, 5, 4, 3, 2, 1, 0]],
  ['shuffled slots', [3, 6, 0, 5, 2, 7, 1, 4]],
];
const LINE_COUNTS = [2, 3, 4, 5, 6, 7, 8];
const LINE_OVERLAP_BOUND = 0.01; // m, between any two cars once the line has met the wall (measured 0.0002)
const LINE_SETTLE_TICKS = 60;
const LINE_TICKS = 600; // the first version's lines had sunk 0.1 to 1.8 m into each other by then
const LINE_LONG_TICKS = 6000;
const LINE_MET_TICKS = 30; // ticks with two cars touching, at least, for a line that stays pressed together
const BUILDING_AREA = 40; // m², colliders this big seen from above are buildings

interface Pressed {
  worst: number; // the worst overlap after LINE_SETTLE_TICKS
  early: number; // the worst in the first half of that
  late: number; // and in the second
}

// Steps for `ticks`, `steer` setting the inputs first, checking every invariant, and returns the worst overlaps.
function press(world: LobbyWorld, ticks: number, watch: Watch, grid: ColliderGrid, inside: Rect | null, steer: (inputs: Uint8Array) => void): Pressed {
  const inputs = lobbyInputs();
  const result: Pressed = { worst: -Infinity, early: -Infinity, late: -Infinity };
  for (let t = 0; t < ticks; t++) {
    steer(inputs);
    watchedStep(world, inputs, watch, grid, inside);
    if (t < LINE_SETTLE_TICKS) continue;
    let worst = -Infinity;
    const cars = world.state.cars;
    for (let a = 0; a < MAX_PLAYERS; a++) {
      for (let b = a + 1; b < MAX_PLAYERS; b++) if (cars[a] && cars[b]) worst = Math.max(worst, carsOverlap(cars[a]!, cars[b]!));
    }
    if (t < (ticks + LINE_SETTLE_TICKS) / 2) result.early = Math.max(result.early, worst);
    else result.late = Math.max(result.late, worst);
  }
  result.worst = Math.max(result.early, result.late);
  return result;
}

// The line in `order` at full throttle from `speed`, the front car at (x, z); touching for at least `met` ticks.
function pressLine(world: LobbyWorld, order: number[], x: number, z: number, heading: number, gap: number, speed: number, ticks: number, grid: ColliderGrid, met: number): Pressed {
  const fx = -Math.sin(heading);
  const fz = -Math.cos(heading);
  order.forEach((slot, k) => put(world, slot, moving(x - fx * k * gap, z - fz * k * gap, heading, speed)));
  const watch = newWatch();
  const result = press(world, ticks, watch, grid, null, (inputs) => inputs.fill(THROTTLE));
  expect(watch.touching).toBeGreaterThanOrEqual(met);
  expectSound(watch);
  return result;
}

// Never deeper than LINE_OVERLAP_BOUND and never deeper later than earlier. `straight`: the line stays pressed together,
// each car within a few centimetres of the one ahead (at an angle the cars slide off along the wall and spread out, and
// against the outer wall a long line buckles and ends spread along it).
function expectLinePressed(world: LobbyWorld, order: number[], result: Pressed, straight: boolean): void {
  expect(result.worst).toBeLessThan(LINE_OVERLAP_BOUND);
  expect(result.late).toBeLessThanOrEqual(Math.max(result.early, 0) + 1e-3);
  if (!straight) return;
  for (let k = 1; k < order.length; k++) expect(carsOverlap(world.state.cars[order[k - 1]!]!, world.state.cars[order[k]!]!)).toBeGreaterThan(-0.05);
}

describe('car contact: a line pressed against a wall', { timeout: 120000 }, () => {
  const wall: Collider[] = [{ rect: { minX: -200, maxX: 200, minZ: -5, maxZ: 0 }, top: 3 }];
  const corner: Collider[] = [
    { rect: { minX: -200, maxX: 200, minZ: -5, maxZ: 0 }, top: 3 },
    { rect: { minX: -5, maxX: 0, minZ: 0, maxZ: 200 }, top: 3 },
  ];
  const cases: [string, Collider[], number, number, number][] = [
    ['straight at a wall', wall, 0, 12, NORTH],
    ['at an angle to a wall', wall, 0, 12, 0.4],
    ['into a corner', corner, 12, 12, -Math.PI / 4],
  ];
  for (const [name, colliders, x, z, heading] of cases) {
    const grid = new ColliderGrid(colliders);
    it(`2 to 8 cars ${name}, in every slot order, stay apart and never ratchet`, () => {
      // Every count from 25 m/s, the orders taken in turn, and 8 cars from standing in every order.
      const runs: [number[], number][] = LINE_COUNTS.map((count) => [LINE_ORDERS[count % LINE_ORDERS.length]![1].slice(0, count), 25]);
      for (const [, order] of LINE_ORDERS) runs.push([order, 0]);
      for (const [line, speed] of runs) {
        const world = freshWorld(undefined, colliders);
        const straight = heading === NORTH;
        expectLinePressed(world, line, pressLine(world, line, x, z, heading, 4.6, speed, LINE_TICKS, grid, straight ? LINE_MET_TICKS : 1), straight);
      }
    });
  }

  it(`8 cars straight at a wall for ${LINE_LONG_TICKS} ticks never ratchet`, () => {
    const world = freshWorld(undefined, wall);
    const order = LINE_ORDERS[2]![1];
    expectLinePressed(world, order, pressLine(world, order, 0, 12, NORTH, 4.6, 25, LINE_LONG_TICKS, new ColliderGrid(wall), LINE_MET_TICKS), true);
  });

  // Up the middle street of seed 1 to each side of the outer wall, in the right-hand lane: front car's spot and heading.
  const settings = defaultLobbySettings(1);
  const template = freshWorld(settings);
  const grid = new ColliderGrid(template.city.colliders);
  const { junctions } = template.city.city;
  const perRow = Math.round(Math.sqrt(junctions.length));
  const middle = Math.floor(perRow / 2);
  const north = junctions[middle]!;
  const south = junctions[(perRow - 1) * perRow + middle]!;
  const west = junctions[middle * perRow]!;
  const east = junctions[middle * perRow + perRow - 1]!;
  const sides: [string, Junction, number, number, number][] = [
    ['north', north, north.x + 3, north.z + 40, NORTH],
    ['east', east, east.x - 40, east.z + 3, EAST],
    ['south', south, south.x - 3, south.z - 40, Math.PI],
    ['west', west, west.x + 40, west.z - 3, WEST],
  ];

  it('2 to 8 cars up a street of seed 1 into every side of the outer wall, in every slot order, stay apart', () => {
    // Every count, the orders and sides taken in turn, and 8 cars in every order to the north and shuffled to every side.
    const runs: [number[], (typeof sides)[number]][] = LINE_COUNTS.map((count) => [
      LINE_ORDERS[count % LINE_ORDERS.length]![1].slice(0, count),
      sides[count % sides.length]!,
    ]);
    for (const [, order] of LINE_ORDERS) runs.push([order, sides[0]!]);
    for (const side of sides.slice(1)) runs.push([LINE_ORDERS[2]![1], side]);
    for (const [line, [, junction, x, z, heading]] of runs) {
      const world = localWorld(settings, junction.x, junction.z, 100);
      expectLinePressed(world, line, pressLine(world, line, x, z, heading, 6, 25, LINE_TICKS, grid, LINE_MET_TICKS), false);
    }
  });

  it(`8 cars up a street of seed 1 into the north outer wall from standing, for ${LINE_LONG_TICKS} ticks, stay apart`, () => {
    const world = localWorld(settings, north.x, north.z, 100);
    const order = LINE_ORDERS[2]![1];
    expectLinePressed(world, order, pressLine(world, order, north.x + 3, north.z + 40, NORTH, 6, 0, LINE_LONG_TICKS, grid, LINE_MET_TICKS), false);
  });

  it('2 to 8 cars driving into a building of seed 1 pile up against it and never ratchet', () => {
    // A point a little inside the face of the nearest building to the middle junction.
    const centre = startJunction(template.city.city);
    let target = { x: 0, z: 0, distance: Infinity };
    for (const { rect } of template.city.colliders) {
      if ((rect.maxX - rect.minX) * (rect.maxZ - rect.minZ) < BUILDING_AREA) continue;
      const x = Math.min(Math.max(centre.x, rect.minX), rect.maxX);
      const z = Math.min(Math.max(centre.z, rect.minZ), rect.maxZ);
      const distance = Math.hypot(x - centre.x, z - centre.z);
      if (distance < target.distance) target = { x: x + Math.sign(x - centre.x) * 2, z: z + Math.sign(z - centre.z) * 2, distance };
    }
    expect(target.distance).toBeLessThan(30);
    const heading = Math.atan2(centre.x - target.x, centre.z - target.z); // facing the target
    for (const count of LINE_COUNTS) {
      const world = localWorld(settings, centre.x, centre.z, 80);
      const order = LINE_ORDERS[count % LINE_ORDERS.length]![1].slice(0, count);
      order.forEach((slot, k) => put(world, slot, createCar(centre.x + ((k % 3) - 1) * 4, centre.z + (Math.floor(k / 3) - 1) * 6, heading)));
      const watch = newWatch();
      const result = press(world, LINE_TICKS, watch, grid, null, (inputs) => homing(world, inputs, target.x, target.z));
      expect(watch.touching).toBeGreaterThan(LINE_MET_TICKS);
      expectSound(watch);
      expectLinePressed(world, order, result, false);
    }
  });
});

describe('car contact: hard hits slide', () => {
  const along = (car: Car) => -Math.sin(car.heading) * car.velocityX - Math.cos(car.heading) * car.velocityZ;

  // A rammer at 32 m/s into the side of a car facing north, standing or driving at `speed`.
  function tBone(speed: number, victimInput: number, ticks: number, onTick: (victim: Car, sinceHit: number) => void): Car {
    const world = freshWorld(undefined, []);
    put(world, 0, moving(-10.6, 0, EAST, 32));
    const victim = put(world, 1, speed ? moving(0, 10, NORTH, speed) : createCar(0, 0, NORTH));
    const inputs = lobbyInputs().fill(THROTTLE);
    inputs[1] = victimInput;
    let hitAt = -1;
    for (let t = 0; t < ticks; t++) {
      if (stepLobbyWorld(world, inputs)[1] && hitAt < 0) {
        hitAt = t;
        expect([victim.drifting, victim.traction]).toEqual([true, 0]);
      }
      if (hitAt >= 0) onTick(victim, t - hitAt);
    }
    expect(hitAt).toBeGreaterThan(0);
    return victim;
  }

  it('a standing car T-boned at top speed slides sideways and stops, instead of driving off along its nose', () => {
    let forward = 0;
    let fastest = 0;
    let restAt = -1;
    const victim = tBone(0, COAST, 300, (car, since) => {
      forward = Math.max(forward, along(car));
      fastest = Math.max(fastest, speedOf(car));
      if (restAt < 0 && speedOf(car) < 0.01) restAt = since;
    });
    // The hit gives it (1 + CAR_RESTITUTION) / 2 of 32 m/s across; before the slide it drove off at 20.7 m/s forward.
    expect(fastest).toBeLessThanOrEqual(((1 + CAR_RESTITUTION) / 2) * 32 + 1e-9);
    expect(forward).toBeLessThan(10);
    expect(restAt).toBeGreaterThan(0);
    expect(restAt).toBeLessThan(180);
    expect(Math.hypot(victim.x, victim.z)).toBeLessThan(16);
  });

  it('holding the brake when T-boned does not launch it backwards', () => {
    // A lone car reversing from standstill, for comparison.
    const lone = createCar(0, 0, NORTH);
    const reversing: number[] = [];
    for (let t = 0; t < 120; t++) {
      stepCar(lone, codeInput(BRAKE), LOBBY_CAR_SETTINGS);
      reversing.push(-along(lone));
    }
    let extra = 0;
    tBone(0, BRAKE, 160, (car, since) => {
      if (since < 120) extra = Math.max(extra, -along(car) - reversing[since]!);
      // No more than the hit gave it plus a tick of its own pedal.
      if (since < 60) expect(speedOf(car)).toBeLessThan(((1 + CAR_RESTITUTION) / 2) * 32 + 0.2);
    });
    // Before the slide it went backwards at 23.7 m/s within half a second.
    expect(extra).toBeLessThan(9);
  });

  it('a car T-boned at top speed never gets faster than it was', () => {
    let fastest = 0;
    tBone(32, THROTTLE, 300, (car) => (fastest = Math.max(fastest, speedOf(car))));
    expect(fastest).toBeLessThanOrEqual(32 + 1e-9);
    tBone(32, COAST, 300, (car) => (fastest = Math.max(fastest, speedOf(car))));
    expect(fastest).toBeLessThanOrEqual(32 + 1e-9);
  });

  it('seven cars timing T-bones on one at top speed never pump it past top speed', () => {
    let fastest = 0;
    for (const gap of [6, 10, 15, 20, 30]) {
      for (const offset of [0, 0.8, -0.8]) {
        const world = freshWorld(undefined, []);
        const victim = put(world, 0, moving(0, 0, NORTH, 32));
        const inputs = lobbyInputs().fill(THROTTLE);
        let hitters = 0;
        for (let t = 0; t < 400; t++) {
          if (t % gap === 0 && hitters < MAX_PLAYERS - 1) {
            // Launched to meet its side in 12 ticks, alternating sides.
            const lead = 12 / 60;
            const fx = -Math.sin(victim.heading);
            const fz = -Math.cos(victim.heading);
            const side = hitters % 2 ? 1 : -1;
            const reach = 32 * lead + 1.8;
            const x = victim.x + victim.velocityX * lead - fz * side * reach + fx * offset;
            const z = victim.z + victim.velocityZ * lead + fx * side * reach + fz * offset;
            put(world, 1 + hitters, moving(x, z, Math.atan2(-fz * side, fx * side), 32));
            hitters++;
          }
          stepLobbyWorld(world, inputs);
          fastest = Math.max(fastest, speedOf(victim));
        }
      }
    }
    // Before the cap it reached 55.6 m/s.
    expect(fastest).toBeLessThanOrEqual(LOBBY_CAR_SETTINGS.topSpeed + 1e-9);
  });

  it('gentle contact never slides a car: a nudge, pushing along and pushing side-on', () => {
    const scenes: [Car, Car][] = [
      [moving(-4.6, 0, EAST, 1), createCar(0, 0, EAST)],
      [createCar(-4.5, 0, EAST), createCar(0, 0, EAST)],
      [createCar(-3.15, 0, EAST), createCar(0, 0, NORTH)],
    ];
    for (const [pusher, pushed] of scenes) {
      const world = freshWorld(undefined, []);
      put(world, 0, pusher);
      const car = put(world, 1, pushed);
      const inputs = lobbyInputs().fill(COAST);
      inputs[0] = THROTTLE;
      let touched = 0;
      for (let t = 0; t < 300; t++) {
        if (stepLobbyWorld(world, inputs)[1]) touched++;
        expect([car.drifting, car.traction]).toEqual([false, 1]);
      }
      expect(touched).toBeGreaterThan(0);
    }
    expect(SLIDE_HIT_SPEED).toBeGreaterThan(1);
  });
});

// Random keyboard inputs held for random stretches, turned back towards the middle junction whenever a car strays
// more than CHAOS_RADIUS from it, so eight cars keep meeting.
const CHAOS_RADIUS = 40; // m
const CHAOS_TICKS = 6000;
const CHAOS_SQUARE = 110; // m from the junction to the sides of the local world's square (cars measured up to 86 m out)

function chaosRun(seed: number, ticks: number, watch: Watch | null): { codes: Uint8Array[]; hashes: number[] } {
  const settings = defaultLobbySettings(seed);
  const { city } = freshWorld(settings).city;
  const centre = startJunction(city);
  const world = localWorld(settings, centre.x, centre.z, CHAOS_SQUARE);
  const grid = watch ? new ColliderGrid(world.city.colliders) : null;
  const inside = grown(city.bounds, WALL_SETBACK);
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const angle = (slot / MAX_PLAYERS) * 2 * Math.PI;
    put(world, slot, createCar(centre.x + Math.cos(angle) * 4, centre.z + Math.sin(angle) * 4, angle));
  }
  const random = createRandom(seed * 7919);
  const holds = new Array<number>(MAX_PLAYERS).fill(0);
  const inputs = lobbyInputs();
  const codes: Uint8Array[] = [];
  const hashes: number[] = [];
  let strays = 0;
  for (let t = 0; t < ticks; t++) {
    world.state.cars.forEach((car, slot) => {
      if (!car) return;
      if (--holds[slot]! <= 0) {
        holds[slot] = 5 + Math.floor(random() * 60);
        const brake = random() < 0.2 ? 1 : 0;
        inputs[slot] = inputCode({ throttle: brake ? 0 : random() < 0.85 ? 1 : 0, brake, steer: Math.floor(random() * 3) - 1, drift: random() < 0.25 ? 1 : 0 });
      }
      const dx = centre.x - car.x;
      const dz = centre.z - car.z;
      if (dx * dx + dz * dz > CHAOS_RADIUS * CHAOS_RADIUS) {
        const left = dx * -Math.cos(car.heading) - dz * -Math.sin(car.heading);
        inputs[slot] = inputCode({ throttle: 1, brake: 0, steer: Math.sign(left), drift: 0 });
      }
    });
    codes.push(inputs.slice());
    if (watch) watchedStep(world, inputs, watch, grid, inside);
    else {
      stepLobbyWorld(world, inputs);
      if (strayed(world)) strays++;
    }
    hashes.push(hashLobbyState(world.state));
  }
  expect(strays).toBe(0);
  return { codes, hashes };
}

describe('car contact: chaos', { timeout: 120000 }, () => {
  // Which seeds keep the cars meeting is chance: a stray car is driven back with throttle and steering, never reverse,
  // so one nose first against a wall stands there for good. Seed 3 ended with 7 of 8 cars so on simulation version 1
  // too; version 2 only changed when (touching 2047 ticks then, 482 now), so 6 stands in for it (5, 8, 9 failed on 1).
  it.each([1, 2, 6])('8 cars with random inputs round one junction for 6000 ticks keep every invariant: seed %i', (seed) => {
    const watch = newWatch();
    chaosRun(seed, CHAOS_TICKS, watch);
    expect(watch.touching).toBeGreaterThan(CHAOS_TICKS / 4);
    expectSound(watch);
  });

  it('is the same run again from scratch, with vertices and the whole city, and after rewinding 120 ticks through the pile-ups', () => {
    const TICKS = 2000;
    const REWIND = 120;
    const { codes, hashes } = chaosRun(4, TICKS, null);
    expect(chaosRun(4, TICKS, null).hashes).toEqual(hashes);
    // The same codes on a world with vertices and all the city's colliders, rewinding at random points.
    const world = createLobbyWorld(defaultLobbySettings(4), true);
    const centre = startJunction(world.city.city);
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      const angle = (slot / MAX_PLAYERS) * 2 * Math.PI;
      put(world, slot, createCar(centre.x + Math.cos(angle) * 4, centre.z + Math.sin(angle) * 4, angle));
    }
    const snapshots: LobbyState[] = Array.from({ length: TICKS }, emptyLobbyState);
    const random = createRandom(5);
    let next = REWIND + Math.floor(random() * 60);
    let rewinds = 0;
    while (world.state.tick < TICKS) {
      const tick = world.state.tick;
      captureLobbyState(world, snapshots[tick]);
      stepLobbyWorld(world, codes[tick]!);
      expect(hashLobbyState(world.state)).toBe(hashes[tick]);
      if (world.state.tick === next) {
        restoreLobbyState(world, snapshots[next - REWIND]!);
        while (world.state.tick < next) {
          const at = world.state.tick;
          stepLobbyWorld(world, codes[at]!);
          expect(hashLobbyState(world.state)).toBe(hashes[at]);
        }
        rewinds++;
        next += 1 + Math.floor(random() * 60);
      }
    }
    expect(rewinds).toBeGreaterThan(30);
  });
});

describe('car contact: cost', () => {
  function timeTicks(world: LobbyWorld, inputs: Uint8Array, ticks: number): number {
    const start = captureLobbyState(world);
    let best = Infinity;
    for (let round = 0; round < 5; round++) {
      restoreLobbyState(world, start);
      const begin = performance.now();
      for (let t = 0; t < ticks; t++) stepLobbyWorld(world, inputs);
      best = Math.min(best, performance.now() - begin);
    }
    return best / ticks;
  }

  it('costs next to nothing for cars far apart and stays small in a pile', () => {
    const settings = defaultLobbySettings(1);
    const far = freshWorld(settings);
    const { junctions } = far.city.city;
    [0, 8, 40, 72, 80, 20, 44, 60].forEach((junction, slot) => put(far, slot, createCar(junctions[junction]!.x, junctions[junction]!.z, 0)));
    const coast = lobbyInputs();
    const contactFree = (cars: (Car | null)[]) => {
      let best = Infinity; // the best of five, so one slow sample of a busy machine doesn't decide
      for (let sample = 0; sample < 5; sample++) {
        const begin = performance.now();
        for (let i = 0; i < 2000; i++) resolveCarContacts(cars, far.previousCars, far.impacts, far.city.colliders, LOBBY_CAR_SETTINGS);
        best = Math.min(best, (performance.now() - begin) / 2000);
      }
      return best;
    };
    // Ten times what a quiet machine takes, so a loaded CI runner doesn't fail them; they catch a real slowdown only.
    expect(contactFree(far.state.cars)).toBeLessThan(0.02); // ms, the broad phase alone (about 0.6 µs)
    expect(timeTicks(far, coast, 120)).toBeLessThan(3);

    const { codes } = chaosRun(1, 1200, null);
    const pile = freshWorld(settings);
    const centre = startJunction(pile.city.city);
    for (let slot = 0; slot < MAX_PLAYERS; slot++) put(pile, slot, createCar(centre.x + (slot % 3) * 1.5, centre.z + Math.floor(slot / 3) * 3, slot));
    const startState = captureLobbyState(pile);
    const quickest = new Float64Array(1200).fill(Infinity); // each tick's best time over the repeats
    let best = Infinity;
    for (let round = 0; round < 3; round++) {
      restoreLobbyState(pile, startState);
      const begin = performance.now();
      for (let t = 0; t < 1200; t++) {
        const tickStart = performance.now();
        stepLobbyWorld(pile, codes[t]!);
        quickest[t] = Math.min(quickest[t]!, performance.now() - tickStart);
      }
      best = Math.min(best, performance.now() - begin);
    }
    const worst = Math.max(...quickest);
    const perTick = best / 1200;
    expect(perTick).toBeLessThan(5);
    expect(worst).toBeLessThan(200);
  });
});

