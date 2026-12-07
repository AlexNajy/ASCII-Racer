import { describe, expect, it } from 'vitest';
import { DEFAULT_CAR_SETTINGS } from './car.ts';
import { DEFAULT_CITY_SETTINGS, type CitySettings } from './city.ts';
import { colliderGrid, collidersIn, GRID_CELL, GRID_MAX_CELLS, segmentHit, type Collider } from './collision.ts';
import { inputCode } from './inputLog.ts';
import { addCar, createLobbyWorld, hashLobbyState, lobbyInputs, stepLobbyWorld } from './lobbyWorld.ts';
import { defaultLobbySettings, lobbyCitySettings, MAX_PLAYERS } from './lobbySettings.ts';
import { createWorld, generateCityData, stepWorld, type CityData } from './world.ts';
import { createRandom } from '../math/random.ts';
import { nameOccluders } from '../hud/nameLabels.ts';
import type { Vec3 } from '../math/mat4.ts';
import collisionSource from './collision.ts?raw';

// The grid must answer exactly as a scan of the whole list: the same colliders in the same order for collidersIn,
// the same number for segmentHit. A copy of a list isn't frozen, so it is always scanned whole.

const CITIES: [string, CitySettings][] = [
  ['default 1', { ...DEFAULT_CITY_SETTINGS, seed: 1 }],
  ['default 2', { ...DEFAULT_CITY_SETTINGS, seed: 2 }],
  ['lobby small/small/few', lobbyCitySettings({ seed: 3, size: 'small', downtown: 'small', avenues: 'few', routeLength: 'medium' })],
  ['lobby large/large/many', lobbyCitySettings({ seed: 1_000_000, size: 'large', downtown: 'large', avenues: 'many', routeLength: 'medium' })],
  ['lobby large/small/few', lobbyCitySettings({ seed: 5, size: 'large', downtown: 'small', avenues: 'few', routeLength: 'medium' })],
];
const RANDOM_BOXES = 1500;
const RANDOM_SEGMENTS = 1500;
const EDGE_COLLIDERS = 300; // colliders whose exact edges are queried
const SPECIAL = [NaN, Infinity, -Infinity, 0, -0, 1e308, -1e308];

function scan(colliders: readonly Collider[], lowX: number, highX: number, lowZ: number, highZ: number): Collider[] {
  return colliders.filter(({ rect }) => rect.maxX > lowX && rect.minX < highX && rect.maxZ > lowZ && rect.minZ < highZ);
}

const cities = new Map<string, CityData>();
function city(name: string, settings: CitySettings): CityData {
  let data = cities.get(name);
  if (!data) cities.set(name, (data = generateCityData(settings, false)));
  return data;
}

describe.each(CITIES)('the collider grid in %s', (name, settings) => {
  it('is kept for the city and its name occluders', () => {
    const { colliders } = city(name, settings);
    expect(colliderGrid(colliders)).not.toBeNull();
    expect(colliderGrid(nameOccluders(colliders))).not.toBeNull();
    expect(colliderGrid([...colliders])).toBeNull();
  });

  it('finds the colliders a whole scan finds, in the same order, for any box', () => {
    const { colliders } = city(name, settings);
    const grid = colliderGrid(colliders)!;
    const random = createRandom(11);
    const width = grid.columns * GRID_CELL;
    const depth = grid.rows * GRID_CELL;
    const boxes: [number, number, number, number][] = [];
    const along = (origin: number, size: number) => origin - 30 + random() * (size + 60);
    for (let i = 0; i < RANDOM_BOXES; i++) {
      const x = along(grid.originX, width);
      const z = along(grid.originZ, depth);
      const kind = random();
      const w = kind < 0.1 ? 0 : kind < 0.15 ? random() * width : random() * 12;
      const d = kind < 0.1 ? random() * 3 : kind < 0.15 ? random() * depth : random() * 12;
      boxes.push([x, x + w, z, z + d]);
    }
    // Cell borders, a hair either side of them, and boxes of no size on them.
    for (let k = -1; k <= grid.columns + 1; k++) {
      const x = grid.originX + k * GRID_CELL;
      const z = grid.originZ + (k % grid.rows) * GRID_CELL;
      for (const [a, b] of [[x, x], [x - 1e-9, x], [x, x + 1e-9], [x - 5, x], [x, x + 5]]) {
        boxes.push([a!, b!, grid.originZ, grid.originZ + depth], [grid.originX, grid.originX + width, a! - x + z, b! - x + z]);
        boxes.push([a!, b!, z, z], [a!, b!, z - 3, z + 3]);
      }
    }
    // The colliders' own edges, from inside and outside, and boxes of no size at their corners.
    for (let i = 0; i < EDGE_COLLIDERS; i++) {
      const { rect } = colliders[Math.floor(random() * colliders.length)]!;
      boxes.push(
        [rect.maxX, rect.maxX + 1, rect.minZ, rect.maxZ],
        [rect.minX - 1, rect.minX, rect.minZ, rect.maxZ],
        [rect.minX, rect.maxX, rect.maxZ, rect.maxZ + 2],
        [rect.minX, rect.maxX, rect.minZ - 2, rect.minZ],
        [rect.minX, rect.minX, rect.minZ, rect.minZ],
        [rect.maxX, rect.maxX, rect.maxZ, rect.maxZ],
        [rect.minX, rect.maxX, rect.minZ, rect.maxZ],
        // Inside out across the collider: a scan still finds it.
        [rect.maxX - 0.01, rect.minX + 0.01, rect.maxZ - 0.01, rect.minZ + 0.01],
      );
    }
    // Outside, partly outside, the whole city and more, inside out, not finite.
    const { originX: x0, originZ: z0 } = grid;
    boxes.push(
      [x0 - 1e6, x0 - 1e6 + 1, z0, z0 + 10],
      [x0 + width + 100, x0 + width + 120, z0, z0 + 10],
      [x0 - 10, x0 + 10, z0 - 10, z0 + 10],
      [x0 + width - 10, x0 + width + 10, z0 + depth - 10, z0 + depth + 10],
      [x0 - 1, x0 + width + 1, z0 - 1, z0 + depth + 1],
      [x0 + 50, x0 + 40, z0 + 40, z0 + 50],
    );
    for (const a of SPECIAL) for (const b of SPECIAL) boxes.push([a, b, z0 + 40, z0 + 60], [x0 + 40, x0 + 60, a, b], [a, x0 + 60, b, z0 + 60]);

    const found: Collider[] = [];
    for (const [lowX, highX, lowZ, highZ] of boxes) {
      collidersIn(colliders, lowX, highX, lowZ, highZ, found);
      const expected = scan(colliders, lowX, highX, lowZ, highZ);
      if (found.length !== expected.length || found.some((collider, k) => collider !== expected[k])) {
        expect.fail(`box x ${lowX}..${highX}, z ${lowZ}..${highZ}: ${found.length} colliders, a scan finds ${expected.length}`);
      }
    }
  });

  it('gives the segment hit a whole scan gives, in the city and among the name occluders', () => {
    const { colliders } = city(name, settings);
    const occluders = nameOccluders(colliders);
    const grid = colliderGrid(colliders)!;
    const random = createRandom(12);
    const width = grid.columns * GRID_CELL;
    const depth = grid.rows * GRID_CELL;
    const segments: [Vec3, Vec3][] = [];
    for (let i = 0; i < RANDOM_SEGMENTS; i++) {
      const from: Vec3 = [grid.originX + random() * width, random() * 5, grid.originZ + random() * depth];
      const length = random() < 0.5 ? random() * 10 : random() * 150;
      const angle = random() * 2 * Math.PI;
      const to: Vec3 = [from[0] + Math.cos(angle) * length, random() * 5, from[2] + Math.sin(angle) * length];
      if (random() < 0.1) to[0] = from[0];
      if (random() < 0.1) to[2] = from[2];
      if (random() < 0.05) to[1] = from[1];
      segments.push([from, to]);
    }
    // Ending on a collider's faces and corners, along them, and on cell borders.
    for (let i = 0; i < EDGE_COLLIDERS; i++) {
      const { rect, top } = colliders[Math.floor(random() * colliders.length)]!;
      segments.push(
        [[rect.minX - 5, 1, rect.minZ], [rect.minX, 1, rect.minZ]],
        [[rect.maxX + 5, top, rect.maxZ + 5], [rect.maxX, top, rect.maxZ]],
        [[rect.minX, 1, rect.minZ - 4], [rect.minX, 1, rect.maxZ + 4]],
        [[rect.maxX + 3, 0.5, rect.minZ - 3], [rect.minX - 3, 0.5, rect.maxZ + 3]],
      );
      const borderX = grid.originX + Math.round((rect.minX - grid.originX) / GRID_CELL) * GRID_CELL;
      segments.push([[borderX, 1, rect.minZ - 8], [borderX, 1, rect.maxZ + 8]]);
    }
    const { originX: x0, originZ: z0 } = grid;
    segments.push(
      [[x0 - 100, 1, z0 - 100], [x0 + width + 100, 1, z0 + depth + 100]],
      [[x0 - 1e6, 1, z0], [x0 - 1e6 + 5, 1, z0]],
      [[x0 + 30, 1, z0 + 30], [x0 + width + 300, 1, z0 + 30]],
    );
    for (const a of SPECIAL) {
      segments.push([[a, 1, z0 + 50], [x0 + 60, 1, z0 + 50]], [[x0 + 50, 1, z0 + 50], [x0 + 60, a, a]], [[x0 + 50, a, z0 + 50], [x0 + 70, 1, z0 + 55]]);
    }

    for (const list of [colliders, occluders]) {
      const copy = [...list];
      for (const [from, to] of segments) {
        const hit = segmentHit(from, to, list);
        const expected = segmentHit(from, to, copy);
        if (!Object.is(hit, expected)) expect.fail(`segment ${from} to ${to}: ${hit}, a scan gives ${expected}`);
      }
    }
  });
});

describe('the collider grid in a world', () => {
  it("can't be made untrue: the city's colliders and the name occluders can't change", () => {
    const { colliders } = city(...CITIES[0]!);
    const pole: Collider = { rect: { minX: 0, minZ: 0, maxX: 1, maxZ: 1 }, top: 1 };
    expect(() => colliders.push(pole)).toThrow(TypeError);
    expect(() => colliders.sort(() => 0)).toThrow(TypeError);
    expect(() => nameOccluders(colliders).push(pole)).toThrow(TypeError);
  });

  it('drives a single player car and eight lobby cars exactly as a scan of the whole list does', () => {
    const settings = { ...DEFAULT_CITY_SETTINGS, seed: 4 };
    const gridded = createWorld(settings, { ...DEFAULT_CAR_SETTINGS }, false);
    const scanned = createWorld(settings, { ...DEFAULT_CAR_SETTINGS }, false);
    scanned.colliders = [...scanned.colliders];
    const random = createRandom(5);
    for (let tick = 0; tick < 1200; tick++) {
      const input = { throttle: 1, brake: 0, steer: Math.floor(random() * 3) - 1, drift: random() < 0.2 ? 1 : 0 };
      stepWorld(gridded, input);
      stepWorld(scanned, input);
    }
    expect(gridded.car).toEqual(scanned.car);

    const lobby = defaultLobbySettings(6);
    const data = generateCityData(lobbyCitySettings(lobby), false);
    const worlds = [createLobbyWorld(lobby, false, data), createLobbyWorld(lobby, false, { ...data, colliders: [...data.colliders] })];
    for (const world of worlds) for (let slot = 0; slot < MAX_PLAYERS; slot++) addCar(world, slot);
    const inputs = lobbyInputs();
    for (let tick = 0; tick < 900; tick++) {
      if (tick % 20 === 0) {
        for (let slot = 0; slot < MAX_PLAYERS; slot++) {
          inputs[slot] = inputCode({ throttle: 1, brake: 0, steer: Math.floor(random() * 3) - 1, drift: random() < 0.3 ? 1 : 0 });
        }
      }
      for (const world of worlds) stepLobbyWorld(world, inputs);
      if (tick % 60 === 0) expect(hashLobbyState(worlds[0]!.state)).toBe(hashLobbyState(worlds[1]!.state));
    }
    expect(hashLobbyState(worlds[0]!.state)).toBe(hashLobbyState(worlds[1]!.state));
  });

  it('reads no clock and nothing of the environment', () => {
    expect(collisionSource).toContain('export function segmentHit');
    expect(collisionSource).not.toMatch(/\b(process|performance|Date|globalThis|window|Math\.random)\b/);
  });
});

// What a query looks at, counted instead of timed: a frozen list behind a proxy that counts the reads of its entries.
// A scan of the whole list reads every one; a query through the grid reads the few in the cells it touches.
function counted(list: readonly Collider[]): { colliders: Collider[]; reads: () => number; reset: () => void } {
  let reads = 0;
  const colliders = new Proxy(list, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  }) as Collider[];
  return { colliders, reads: () => reads, reset: () => (reads = 0) };
}

const CAR_SIZED = 12; // m, a query box a car's move covers
const NEAR_LOOKS_MAX = 60; // colliders a car-sized query may look at; measured 21 of the 1 463 on this seed
const TICK_LOOKS_MAX = 100; // colliders a tick of the car may look at in all; measured 13

describe('what a query looks at', () => {
  const settings = { ...DEFAULT_CITY_SETTINGS, seed: 1 };

  it('is a few dozen colliders for a car-sized box and a short segment, never the whole list', () => {
    const { colliders } = city('default 1', settings);
    expect(colliders.length).toBeGreaterThan(1000);
    const grid = colliderGrid(colliders)!;
    const counter = counted(colliders);
    expect(colliderGrid(counter.colliders)).not.toBeNull();
    const random = createRandom(21);
    const width = grid.columns * GRID_CELL;
    const depth = grid.rows * GRID_CELL;
    const found: Collider[] = [];
    let most = 0;
    let mostSegment = 0;
    for (let i = 0; i < 400; i++) {
      const x = grid.originX + random() * width;
      const z = grid.originZ + random() * depth;
      counter.reset();
      collidersIn(counter.colliders, x, x + CAR_SIZED, z, z + CAR_SIZED, found);
      most = Math.max(most, counter.reads());
      counter.reset();
      segmentHit([x, 1, z], [x + CAR_SIZED, 1, z + CAR_SIZED], counter.colliders);
      mostSegment = Math.max(mostSegment, counter.reads());
    }
    expect(most).toBeLessThan(NEAR_LOOKS_MAX);
    expect(mostSegment).toBeLessThan(NEAR_LOOKS_MAX);
  });

  it("is the same for the car's own collision: a tick of a driving car looks at a few dozen, not the list", () => {
    const world = createWorld(settings, { ...DEFAULT_CAR_SETTINGS }, false);
    const counter = counted(world.colliders);
    world.colliders = counter.colliders;
    expect(colliderGrid(counter.colliders)).not.toBeNull();
    const random = createRandom(22);
    let most = 0;
    for (let tick = 0; tick < 600; tick++) {
      counter.reset();
      stepWorld(world, { throttle: 1, brake: 0, steer: Math.floor(random() * 3) - 1, drift: 0 });
      most = Math.max(most, counter.reads());
    }
    expect(most).toBeLessThan(TICK_LOOKS_MAX);
  });

  it('is the whole list when the grid is not used, so the counter can tell the two apart', () => {
    const { colliders } = city('default 1', settings);
    const counter = counted([...colliders]);
    collidersIn(counter.colliders, 0, CAR_SIZED, 0, CAR_SIZED, []);
    expect(counter.reads()).toBe(colliders.length);
  });
});

describe('a list spread over too many cells', () => {
  const rect = (minX: number, minZ: number, size: number): Collider => ({ rect: { minX, minZ, maxX: minX + size, maxZ: minZ + size }, top: 3 });
  const list = (farAway: number): Collider[] => {
    const colliders: Collider[] = [];
    for (let i = 0; i < 100; i++) colliders.push(rect(i * 10, i * 7, 4));
    colliders.push(rect(farAway, farAway, 4));
    return Object.freeze(colliders) as Collider[];
  };

  it('has no grid when it would pass the cap, and is scanned whole with the same answers', () => {
    const reach = Math.sqrt(GRID_MAX_CELLS) * GRID_CELL;
    expect(colliderGrid(list(reach * 0.9))).not.toBeNull();
    for (const farAway of [reach * 1.1, 1e6, 1e9, 1e300]) {
      const colliders = list(farAway);
      expect(colliderGrid(colliders)).toBeNull();
      const found: Collider[] = [];
      for (const [lowX, highX, lowZ, highZ] of [[0, 50, 0, 50], [farAway - 5, farAway + 5, farAway - 5, farAway + 5], [-1e12, 1e12, -1e12, 1e12]] as const) {
        collidersIn(colliders, lowX, highX, lowZ, highZ, found);
        const expected = scan(colliders, lowX, highX, lowZ, highZ);
        expect(found.length).toBe(expected.length);
        expect(found.every((collider, k) => collider === expected[k])).toBe(true);
      }
      expect(segmentHit([0, 1, 0], [100, 1, 100], colliders)).toBe(segmentHit([0, 1, 0], [100, 1, 100], [...colliders]));
    }
  });

  it('allocates no grid at 1e9 m', () => {
    const colliders = list(1e9);
    expect(() => colliderGrid(colliders)).not.toThrow(); // a grid of that many cells is a typed array too long to exist
    expect(colliderGrid(colliders)).toBeNull();
    expect(() => collidersIn(colliders, 0, 50, 0, 50, [])).not.toThrow();
  });

  it('is far above the grid of every real city', () => {
    for (const [name, settings] of CITIES) {
      const grid = colliderGrid(city(name, settings).colliders)!;
      expect(grid.columns * grid.rows).toBeLessThan(GRID_MAX_CELLS / 10);
    }
  });
});
