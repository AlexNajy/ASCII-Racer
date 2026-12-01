import { describe, expect, it } from 'vitest';
import { COLLISION_RADIUS, COLLISION_REACH, createCar, DEFAULT_CAR_SETTINGS, FIT_TOLERANCE, type Car } from './car.ts';
import type { CarInput } from './carInput.ts';
import { DEFAULT_CITY_SETTINGS, type Rect } from './city.ts';
import { TICKS_PER_SECOND } from './clock.ts';
import type { Collider } from './collision.ts';
import { createWorld, stepWorld, type World } from './world.ts';
import { createRandom } from '../math/random.ts';

const input = (throttle: number, brake: number, steer: number, drift = 0): CarInput => ({ throttle, brake, steer, drift });
const THROTTLE = input(1, 0, 0);
// Measured depths are exact; the step's own fit test may round a hair differently.
const DEPTH_BOUND = FIT_TOLERANCE + 1e-9; // m
const SCAN_STEP = 0.5; // m between the points the gap search tries
const NARROW_GAP = 3; // m across, at most: wide enough for a car, too narrow to turn round in
const GAP_LENGTH = 2.5; // m clear each way along the gap from the point
const GAP_SPACING = 6; // m between two gaps of the search
const CELL = 4; // m, the side of a cell of the collider grid
const ESCAPE_DISTANCE = 5; // m
const ESCAPE_SECONDS = 3;
const K_TURN_SECONDS = 10;
const K_TURN_LEG_TICKS = 60;
const K_TURN_STOPPED = 0.3; // m/s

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

// Colliders bucketed on a grid, for checking every tick.
class Grid {
  private readonly cells = new Map<number, Rect[]>();
  constructor(colliders: Collider[]) {
    for (const { rect } of colliders) {
      for (let x = Math.floor(rect.minX / CELL); x <= Math.floor(rect.maxX / CELL); x++) {
        for (let z = Math.floor(rect.minZ / CELL); z <= Math.floor(rect.maxZ / CELL); z++) {
          const key = x * 100003 + z;
          const list = this.cells.get(key) ?? [];
          list.push(rect);
          this.cells.set(key, list);
        }
      }
    }
  }
  near(x: number, z: number, reach: number): Set<Rect> {
    const found = new Set<Rect>();
    for (let gx = Math.floor((x - reach) / CELL); gx <= Math.floor((x + reach) / CELL); gx++) {
      for (let gz = Math.floor((z - reach) / CELL); gz <= Math.floor((z + reach) / CELL); gz++) {
        for (const rect of this.cells.get(gx * 100003 + gz) ?? []) found.add(rect);
      }
    }
    return found;
  }
  // How deep the car's capsule is inside the deepest collider (negative: clear by that much).
  depth(car: Car): number {
    const fx = -Math.sin(car.heading) * COLLISION_REACH;
    const fz = -Math.cos(car.heading) * COLLISION_REACH;
    let deepest = -Infinity;
    for (const rect of this.near(car.x, car.z, COLLISION_REACH + COLLISION_RADIUS)) {
      deepest = Math.max(deepest, COLLISION_RADIUS - segmentToRect(car.x - fx, car.z - fz, car.x + fx, car.z + fz, rect));
    }
    return deepest;
  }
  // Whether the centre passed through a collider on its way from a to b.
  crossed(a: Car, b: Car): boolean {
    for (const rect of this.near(b.x, b.z, Math.hypot(b.x - a.x, b.z - a.z) + 1)) {
      if (segmentToRect(a.x, a.z, b.x, b.z, rect) === 0) return true;
    }
    return false;
  }
  // Whether a circle at (x, z) is clear of every collider.
  clear(x: number, z: number, radius: number): boolean {
    for (const r of this.near(x, z, radius)) {
      if (Math.hypot(Math.max(r.minX - x, 0, x - r.maxX), Math.max(r.minZ - z, 0, z - r.maxZ)) < radius) return false;
    }
    return true;
  }
  // How far a ray from (x, z) runs before it meets a collider, up to `max`.
  free(x: number, z: number, dx: number, dz: number, max: number): number {
    const rects = this.near(x, z, max);
    for (let d = 0; d <= max; d += SCAN_STEP / 10) {
      const px = x + dx * d;
      const pz = z + dz * d;
      for (const r of rects) if (px >= r.minX && px <= r.maxX && pz >= r.minZ && pz <= r.maxZ) return d;
    }
    return max;
  }
}

interface Gap {
  x: number;
  z: number;
  alongX: number; // the gap runs along x (1, 0) or z (0, 1)
  alongZ: number;
}

// Points where a car fits but the space across is at most NARROW_GAP: between two buildings, a building and the outer
// wall, a pole and a building, in alleys. Spread over the city, at most `count`.
function narrowGaps(world: World, grid: Grid, count: number): Gap[] {
  const { bounds } = world.city;
  const found: Gap[] = [];
  for (let x = bounds.minX - 3; x <= bounds.maxX + 3; x += SCAN_STEP) {
    for (let z = bounds.minZ - 3; z <= bounds.maxZ + 3; z += SCAN_STEP) {
      if (!grid.clear(x, z, COLLISION_RADIUS)) continue;
      for (const [alongX, alongZ] of [[1, 0], [0, 1]] as const) {
        const across = grid.free(x, z, alongZ, alongX, NARROW_GAP) + grid.free(x, z, -alongZ, -alongX, NARROW_GAP);
        if (across >= NARROW_GAP || across < 2 * COLLISION_RADIUS) continue;
        if (Math.min(grid.free(x, z, alongX, alongZ, GAP_LENGTH), grid.free(x, z, -alongX, -alongZ, GAP_LENGTH)) < GAP_LENGTH) continue;
        if (found.some((gap) => Math.abs(gap.x - x) + Math.abs(gap.z - z) < GAP_SPACING)) continue;
        found.push({ x, z, alongX, alongZ });
      }
    }
  }
  const every = Math.max(1, Math.floor(found.length / count));
  return found.filter((_, i) => i % every === 0).slice(0, count);
}

// Keys a player might hold in a gap, with the speed the car has when they start.
interface Script {
  speed: number; // m/s along the nose, negative backwards
  keys: (tick: number, random: () => number) => CarInput;
}

const SCRIPTS: Script[] = [
  { speed: 0, keys: () => input(1, 0, 1) },
  { speed: 0, keys: () => input(1, 0, -1) },
  { speed: 32, keys: () => input(1, 0, 1) },
  { speed: 32, keys: () => input(1, 0, -1, 1) },
  { speed: 3, keys: () => input(0, 0, 1) },
  { speed: 10, keys: (t) => input(1, 0, Math.floor(t / 15) % 2 ? 1 : -1) },
  { speed: 0, keys: () => input(0, 1, 1) },
  { speed: -6, keys: (t) => input(0, 1, Math.floor(t / 20) % 2 ? 1 : -1) },
  { speed: 20, keys: () => input(1, 0, 1, 1) },
  { speed: 0, keys: (t) => (Math.floor(t / 40) % 2 ? input(0, 1, 1) : input(1, 0, 1)) },
  {
    speed: 8,
    keys: (() => {
      let held = input(0, 0, 0);
      return (t: number, random: () => number) => {
        if (t % 12 === 0) {
          const pedal = Math.floor(random() * 3);
          held = input(pedal === 1 ? 1 : 0, pedal === 2 ? 1 : 0, Math.floor(random() * 3) - 1, random() < 0.2 ? 1 : 0);
        }
        return held;
      };
    })(),
  },
];
const SCRIPT_TICKS = 240;

const SIMPLE_ESCAPES = [input(0, 1, 0), THROTTLE, input(0, 1, 1), input(0, 1, -1), input(1, 0, 1), input(1, 0, -1)];

const movedAway = (world: World, from: Car) => Math.hypot(world.car.x - from.x, world.car.z - from.z) > ESCAPE_DISTANCE;

// Reverse or forward, straight or steering, within ESCAPE_SECONDS; failing those, a K-turn (forward steering one way,
// reverse steering the other, swapping when the car stops or after a leg) within K_TURN_SECONDS.
function escapes(world: World, from: Car): boolean {
  for (const keys of SIMPLE_ESCAPES) {
    world.car = { ...from };
    for (let t = 0; t < ESCAPE_SECONDS * TICKS_PER_SECOND; t++) {
      stepWorld(world, keys);
      if (movedAway(world, from)) return true;
    }
  }
  for (const side of [1, -1]) {
    world.car = { ...from };
    let forwards = true;
    let leg = 0;
    for (let t = 0; t < K_TURN_SECONDS * TICKS_PER_SECOND; t++) {
      stepWorld(world, forwards ? input(1, 0, side) : input(0, 1, -side));
      leg++;
      if (leg > K_TURN_LEG_TICKS || (leg > 10 && Math.hypot(world.car.velocityX, world.car.velocityZ) < K_TURN_STOPPED)) {
        forwards = !forwards;
        leg = 0;
      }
      if (movedAway(world, from)) return true;
    }
  }
  return false;
}

interface Search {
  ticks: number;
  deepest: number;
  crossings: number;
  trapped: string[];
}

// Every script in every gap, both ways along it, straight and a little turned, checking every tick and escaping from
// where each script ends.
function searchGaps(world: World, gaps: Gap[], search: Search): void {
  const grid = new Grid(world.colliders);
  world.race = null;
  for (const [g, gap] of gaps.entries()) {
    for (const way of [1, -1]) {
      for (const turned of [0, 0.15]) {
        const heading = Math.atan2(-gap.alongX * way, -gap.alongZ * way) + turned;
        for (const [s, script] of SCRIPTS.entries()) {
          const start = createCar(gap.x, gap.z, heading);
          if (grid.depth(start) > 0) continue;
          start.velocityX = -Math.sin(heading) * script.speed;
          start.velocityZ = -Math.cos(heading) * script.speed;
          world.car = start;
          world.previousCar = { ...start };
          const random = createRandom(g * 100 + s);
          for (let t = 0; t < SCRIPT_TICKS; t++) {
            const before = { ...world.car };
            stepWorld(world, script.keys(t, random));
            search.ticks++;
            search.deepest = Math.max(search.deepest, grid.depth(world.car));
            if (grid.crossed(before, world.car)) search.crossings++;
          }
          const end = { ...world.car };
          if (!escapes(world, end)) search.trapped.push(JSON.stringify(end));
        }
      }
    }
  }
}

describe('narrow gaps', () => {
  // A 2.11 m gap between two buildings (x -118.11 to -116.00, z 17 to 38.85) on seed 1's small city.
  it('a car steered in a gap barely wider than itself stays out of the buildings beside it (seed 1 small)', () => {
    const world = createWorld({ ...DEFAULT_CITY_SETTINGS, seed: 1, blocksPerSide: 6 }, { ...DEFAULT_CAR_SETTINGS }, false);
    world.race = null;
    const grid = new Grid(world.colliders);
    world.car = createCar(-117, 45, 0);
    world.previousCar = { ...world.car };
    let deepest = -Infinity;
    let inGap = 0;
    let turnedInGap = 0;
    for (let t = 0; t < 4 * TICKS_PER_SECOND; t++) {
      const before = { ...world.car };
      stepWorld(world, t < TICKS_PER_SECOND ? THROTTLE : input(1, 0, 1));
      deepest = Math.max(deepest, grid.depth(world.car));
      expect(grid.crossed(before, world.car)).toBe(false);
      if (world.car.z < 36 && world.car.z > 20) {
        inGap++;
        if (world.car.heading !== before.heading) turnedInGap++;
      }
    }
    expect(deepest).toBeLessThan(DEPTH_BOUND);
    // The turn didn't fit, so the car drove through the gap on the heading it had and out the far end.
    expect(inGap).toBeGreaterThan(20);
    expect(turnedInGap).toBeLessThan(inGap);
    expect(world.car.z).toBeLessThan(0);
  });

  it('never ends a tick inside a collider or past one, and can always drive away (seeds 1-2, three sizes)', { timeout: 120000 }, () => {
    const search: Search = { ticks: 0, deepest: -Infinity, crossings: 0, trapped: [] };
    let gapCount = 0;
    for (const seed of [1, 2]) {
      for (const blocksPerSide of [6, 8, 10]) {
        const world = createWorld({ ...DEFAULT_CITY_SETTINGS, seed, blocksPerSide }, { ...DEFAULT_CAR_SETTINGS }, false);
        const gaps = narrowGaps(world, new Grid(world.colliders), 6);
        gapCount += gaps.length;
        searchGaps(world, gaps, search);
      }
    }
    expect(gapCount).toBeGreaterThan(30);
    expect(search.ticks).toBeGreaterThan(150000);
    expect(search.deepest).toBeLessThan(DEPTH_BOUND);
    expect(search.crossings).toBe(0);
    expect(search.trapped).toEqual([]);
  });
});

// A straight wall along x with its face at z = 0, solid for z > 0; the car drives on the -z side.
const WALL: Collider[] = [{ rect: { minX: -200, minZ: 0, maxX: 200, maxZ: 10 }, top: 10 }];

let template: World | null = null;

// A world with only the given colliders.
function onWall(colliders: Collider[], car: Car): World {
  template ??= createWorld(DEFAULT_CITY_SETTINGS, { ...DEFAULT_CAR_SETTINGS }, false);
  return { ...template, colliders, race: null, car, previousCar: { ...car } };
}

const EAST = -Math.PI / 2; // heading 0 faces -Z, positive turns left

function moving(x: number, z: number, heading: number, speed: number): Car {
  return { ...createCar(x, z, heading), velocityX: -Math.sin(heading) * speed, velocityZ: -Math.cos(heading) * speed };
}

describe('narrow gaps: feel', () => {
  // Driving east along the wall, nose turned towards it, throttle and steering into it (right).
  it.each([
    [0.1, 10],
    [0.1, 32],
    [0.25, 20],
    [0.5, 32],
  ])('a car scraping a flat wall at %f rad and %f m/s slides along it and still turns', (angle, speed) => {
    const heading = EAST - angle;
    const world = onWall(WALL, moving(0, -COLLISION_RADIUS - 0.5, heading, speed));
    const grid = new Grid(WALL);
    let turned = 0;
    for (let t = 0; t < TICKS_PER_SECOND; t++) {
      const before = world.car.heading;
      stepWorld(world, input(1, 0, -1));
      if (world.car.heading !== before) turned++;
      expect(grid.depth(world.car)).toBeLessThan(DEPTH_BOUND);
    }
    expect(world.car.x).toBeGreaterThan(speed * 0.4);
    expect(turned).toBeGreaterThan(TICKS_PER_SECOND / 2);
  });

  it('a head-on hit still stops the car and bounces it back a little', () => {
    const world = onWall(WALL, moving(0, -5, Math.PI, 30)); // heading pi faces +z, into the wall
    let hardest = 0;
    for (let t = 0; t < 30; t++) hardest = Math.max(hardest, stepWorld(world, input(0, 0, 0)).impact?.speed ?? 0);
    expect(hardest).toBeGreaterThan(25);
    expect(world.car.velocityZ).toBeLessThan(0);
    expect(-world.car.velocityZ).toBeLessThan(30 * DEFAULT_CAR_SETTINGS.wallBounce);
  });

  // Two walls 2.0 m apart along x: a car with steering held drives straight through and turns once out.
  it('a turn that does not fit is not made, and the car turns again once out', () => {
    const walls: Collider[] = [
      { rect: { minX: 0, minZ: -11, maxX: 30, maxZ: -1 }, top: 10 },
      { rect: { minX: 0, minZ: 1, maxX: 30, maxZ: 11 }, top: 10 },
    ];
    const world = onWall(walls, moving(5, 0, EAST, 15));
    const grid = new Grid(walls);
    const headings: number[] = [];
    for (let t = 0; t < 2 * TICKS_PER_SECOND; t++) {
      stepWorld(world, input(1, 0, 1));
      expect(grid.depth(world.car)).toBeLessThan(DEPTH_BOUND);
      headings.push(world.car.heading);
    }
    expect(world.car.x).toBeGreaterThan(30 + COLLISION_REACH + COLLISION_RADIUS);
    // In the gap the heading can't stray further than the 0.2 m spare allows (sin a = 0.2 / 2.7).
    const inGap = headings.slice(10, 40).map((h) => Math.abs(h - EAST));
    expect(Math.max(...inGap)).toBeLessThan(0.08);
    expect(headings.at(-1)! - EAST).toBeGreaterThan(0.3);
  });

  // Into a 2 m gap from 3 m before its mouth, steering flipped every 10 ticks: a turn that would cut the move short is
  // not made at any speed, so the car slides in instead of stopping dead at the mouth (at 32 m/s it once hit at 31.7).
  it.each([3, 12, 32])('a turn that would stop the car short is not made at %i m/s either', (speed) => {
    const GLANCE = 4; // m/s, the hardest hit allowed: the nose glancing off the mouth's corner (3.6 at 12 m/s)
    const walls: Collider[] = [
      { rect: { minX: 0, minZ: -11, maxX: 30, maxZ: -1 }, top: 10 },
      { rect: { minX: 0, minZ: 1, maxX: 30, maxZ: 11 }, top: 10 },
    ];
    const world = onWall(walls, moving(-3, 0, EAST, speed));
    const grid = new Grid(walls);
    let hardest = 0;
    for (let t = 0; t < 4 * TICKS_PER_SECOND; t++) {
      hardest = Math.max(hardest, stepWorld(world, input(1, 0, Math.floor(t / 10) % 2 ? -1 : 1)).impact?.speed ?? 0);
      expect(grid.depth(world.car)).toBeLessThan(DEPTH_BOUND);
    }
    expect(hardest).toBeLessThan(GLANCE);
    expect(world.car.x).toBeGreaterThan(30 + COLLISION_REACH + COLLISION_RADIUS);
  });

  // Only a car put there starts a tick inside a wall: the walls push it out rather than hold it inside.
  it('a car placed partly inside a wall is pushed out, not held there', () => {
    const world = onWall(WALL, createCar(0, -COLLISION_RADIUS + 0.3, EAST));
    const grid = new Grid(WALL);
    for (let t = 0; t < 10; t++) stepWorld(world, input(1, 0, 1));
    expect(grid.depth(world.car)).toBeLessThan(DEPTH_BOUND);
    expect(world.car.x).toBeGreaterThan(0);
  });

  // Put turned across a 2 m gap, where no position fits: it isn't frozen, it drives out of the gap's end.
  it('a car placed where it cannot fit is not frozen there', () => {
    const walls: Collider[] = [
      { rect: { minX: 0, minZ: -11, maxX: 30, maxZ: -1 }, top: 10 },
      { rect: { minX: 0, minZ: 1, maxX: 30, maxZ: 11 }, top: 10 },
    ];
    const world = onWall(walls, createCar(20, 0, EAST + 0.3));
    const grid = new Grid(walls);
    for (let t = 0; t < 2 * TICKS_PER_SECOND; t++) stepWorld(world, THROTTLE);
    expect(world.car.x).toBeGreaterThan(30 + COLLISION_REACH + COLLISION_RADIUS);
    expect(grid.depth(world.car)).toBeLessThan(DEPTH_BOUND);
  });

  // A thin pole and a thin fence hit at top speed and above, square and at a slant: never passed through.
  it('never tunnels through something thin at any speed', () => {
    const thin: Collider[][] = [
      [{ rect: { minX: -0.1, minZ: -0.1, maxX: 0.1, maxZ: 0.1 }, top: 5 }],
      [{ rect: { minX: -20, minZ: -0.05, maxX: 20, maxZ: 0.05 }, top: 1 }],
    ];
    for (const colliders of thin) {
      const grid = new Grid(colliders);
      for (const speed of [8, 32, 40]) {
        for (const offset of [-1.5, -0.6, 0, 0.6, 1.5]) {
          for (const slant of [0, 0.4, -0.4]) {
            const heading = Math.PI + slant;
            const world = onWall(colliders, moving(offset, -6, heading, speed));
            for (let t = 0; t < 60; t++) {
              const before = { ...world.car };
              stepWorld(world, input(1, 0, 0, 1));
              expect(grid.crossed(before, world.car)).toBe(false);
              expect(grid.depth(world.car)).toBeLessThan(DEPTH_BOUND);
            }
            if (colliders[0]!.rect.maxX > 1) expect(world.car.z).toBeLessThan(0);
          }
        }
      }
    }
  });
});
