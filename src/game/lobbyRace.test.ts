import { describe, expect, it } from 'vitest';
import { CAR_LENGTH, COLLISION_RADIUS, COLLISION_REACH, createCar, DEFAULT_CAR_SETTINGS, type Car, type Impact } from './car.ts';
import type { CarInput } from './carInput.ts';
import { subtract, type Rect } from './city.ts';
import { createDriver, driveRace, driverInput, type DriverState } from './driver.ts';
import { codeInput, inputCode } from './inputLog.ts';
import {
  gridSpot,
  LOBBY_RACE_GRACE,
  LOBBY_RACE_LIMIT,
  lobbyRaceTicks,
  NO_TICK,
  racerTicks,
  type LobbyRace,
} from './lobbyRace.ts';
import {
  addCar,
  captureLobbyState,
  copyLobbyWorld,
  createLobbyWorld,
  decodeLobbyState,
  emptyLobbyState,
  encodeLobbyState,
  endLobbyRace,
  hashLobbyState,
  lobbyInputs,
  lobbyRoute,
  lobbyStateFits,
  MAX_LOBBY_STATE_BYTES,
  removeCar,
  restoreLobbyState,
  startLobbyRace,
  stepLobbyWorld,
  type LobbyState,
  type LobbyWorld,
} from './lobbyWorld.ts';
import { defaultLobbySettings, LOBBY_ROUTE_LENGTHS, LOBBY_SIZES, lobbyCitySettings, lobbyRouteLength, MAX_PLAYERS, type LobbySettings } from './lobbySettings.ts';
import { COUNTDOWN_TICKS, type RacePhase } from './race.ts';
import { generateRoute, START_GRID_LENGTH } from './route.ts';
import { createRaceWorld, stepWorld } from './world.ts';
import { createRandom } from '../math/random.ts';

const templates = new Map<string, LobbyWorld>();

// Generation is the slow part: a fresh lobby world shares a cached city (and its routes).
function freshLobby(settings: LobbySettings): LobbyWorld {
  const key = JSON.stringify(settings);
  let template = templates.get(key);
  if (!template) {
    template = createLobbyWorld(settings, false);
    templates.set(key, template);
  }
  const world = createLobbyWorld(settings, false, template.city);
  world.routes = template.routes;
  return world;
}

const medium = (seed: number): LobbySettings => defaultLobbySettings(seed);

const THROTTLE = inputCode({ throttle: 1, brake: 0, steer: 0, drift: 0 });
const NONE = inputCode({ throttle: 0, brake: 0, steer: 0, drift: 0 });

// A car's exact bytes, through the lobby's own hash.
function exact(car: Car | null): number {
  const state = emptyLobbyState();
  state.cars[0] = car;
  return hashLobbyState(state);
}

function sameImpact(a: Impact | null, b: Impact | null): boolean {
  if (!a || !b) return a === b;
  return Object.is(a.speed, b.speed) && Object.is(a.normalX, b.normalX) && Object.is(a.normalZ, b.normalZ);
}

function race(world: LobbyWorld): LobbyRace {
  return world.state.race!;
}

// Every state a step leaves decodes, against the world too.
function decodes(world: LobbyWorld): void {
  const decoded = decodeLobbyState(encodeLobbyState(world.state), world);
  if (!decoded.ok) expect.fail(`tick ${world.state.tick}: ${decoded.fault}, ${JSON.stringify(world.state.race)}`);
}

function steps(world: LobbyWorld, count: number, code = NONE): void {
  const inputs = lobbyInputs().fill(code);
  for (let i = 0; i < count; i++) {
    stepLobbyWorld(world, inputs);
    decodes(world);
  }
}

describe('lobby race: a lone racer drives as in single player', { timeout: 60000 }, () => {
  const CASES: [string, LobbySettings, number, number][] = [
    ['seed 2, medium city and route', medium(2), 4, 2],
    ['seed 7, small city, short route', { ...medium(7), size: 'small', routeLength: 'short' }, 0, 77],
    ['seed 9, large city, long route', { ...medium(9), size: 'large', routeLength: 'long' }, 7, 9],
    ['seed 11, the largest settings', { ...medium(11), size: 'large', downtown: 'large', avenues: 'many' }, 3, 123456789],
  ];

  it.each(CASES)('bit for bit, gate for gate, to the same finish tick: %s', (_, settings, slot, routeSeed) => {
    const lobby = freshLobby(settings);
    addCar(lobby, slot);
    steps(lobby, 25, THROTTLE);
    expect(startLobbyRace(lobby, routeSeed)).toBe(true);
    const grid = { ...lobby.state.cars[slot]! };
    expect(grid).toEqual(createCar(gridSpot(lobby.route!, 0).x, gridSpot(lobby.route!, 0).z, gridSpot(lobby.route!, 0).heading));

    const single = () => {
      const world = createRaceWorld(lobbyCitySettings(settings), { ...DEFAULT_CAR_SETTINGS }, routeSeed, { length: lobbyRouteLength(settings) }, false);
      world.car = { ...grid };
      world.previousCar = { ...grid };
      return world;
    };
    const driven = driveRace(single(), 20000, true);
    expect(driven.finished).toBe(true);
    const reference = single();
    expect(lobby.route!.gates).toEqual(reference.race!.route.gates);

    const inputs = lobbyInputs();
    let gates = 0;
    let differences = 0;
    for (const input of driven.inputs) {
      inputs[slot] = inputCode(input);
      const lobbyImpact = stepLobbyWorld(lobby, inputs)[slot] ?? null;
      const result = stepWorld(reference, codeInput(inputs[slot]!));
      if (exact(lobby.state.cars[slot] ?? null) !== exact(reference.car) || !sameImpact(lobbyImpact, result.impact)) differences++;
      const events = lobby.raceEvents;
      const event = result.race;
      if (event?.kind === 'go') expect(events.countdown).toBe(0);
      if (event?.kind === 'gate' || event?.kind === 'finish') {
        gates++;
        expect(events.gates[slot]).toBe(event.gate);
      } else expect(events.gates[slot]).toBe(-1);
      expect(events.finished[slot]).toBe(event?.kind === 'finish' ? event.ticks : -1);
    }
    expect(differences).toBe(0);
    expect(gates).toBe(reference.race!.route.gates.length);
    expect(race(lobby).phase).toBe('ended');
    expect(lobby.raceEvents.ended).toBe(true);
    expect(racerTicks(race(lobby), slot)).toBe(driven.raceTicks);
    expect(race(lobby).endTick).toBe(lobby.state.tick);
  });
});

// The capsule's centre segment as a (thin) rectangle; grid spots face a whole quarter turn, so it is axis-aligned.
function spine(x: number, z: number, quarterTurns: number): Rect {
  const alongX = Math.abs(quarterTurns) === 1;
  return {
    minX: x - (alongX ? COLLISION_REACH : 0),
    maxX: x + (alongX ? COLLISION_REACH : 0),
    minZ: z - (alongX ? 0 : COLLISION_REACH),
    maxZ: z + (alongX ? 0 : COLLISION_REACH),
  };
}

function gap(a: Rect, b: Rect): number {
  return Math.hypot(Math.max(0, a.minX - b.maxX, b.minX - a.maxX), Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ));
}

const TIMING_REPEATS = 3;
const GRID_SEEDS = 40;
const GRID_MARGIN = 1; // m of clearance at least, capsule to collider and capsule to capsule

// Grid spots for 8: on the road, clear of every collider, apart, facing along the road, inside the clear road
// behind the start line. Fewer racers take the first spots. Gives the problems and the smallest clearances.
function gridProblems(world: LobbyWorld, problems: string[], clearance: { collider: number; car: number; kerb: number }): void {
  const route = world.route!;
  const data = world.city;
  const roads = subtract(data.city.bounds, data.city.blocks.map(({ rect }) => rect));
  const onRoad = (x: number, z: number) => roads.some((r) => x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ);
  const spots = Array.from({ length: MAX_PLAYERS }, (_, index) => gridSpot(route, index));
  const { direction, point } = route.start;
  spots.forEach((spot, index) => {
    const name = `${JSON.stringify(world.settings)} route ${route.seed} place ${index}`;
    if (spot.heading !== route.pose.heading) problems.push(`${name}: heading`);
    const body = spine(spot.x, spot.z, spot.quarterTurns);
    const half = COLLISION_RADIUS + GRID_MARGIN;
    const corners: [number, number][] = [
      [body.minX - half, body.minZ - half],
      [body.maxX + half, body.minZ - half],
      [body.minX - half, body.maxZ + half],
      [body.maxX + half, body.maxZ + half],
    ];
    if (!corners.every(([x, z]) => onRoad(x, z))) problems.push(`${name}: not on the road`);
    const across = Math.abs(direction.x !== 0 ? spot.z - point.z : spot.x - point.x);
    clearance.kerb = Math.min(clearance.kerb, route.start.width / 2 - across - COLLISION_RADIUS);
    // Along the road: the nose behind the start line, the tail inside its clear road.
    const behind = (point.x - spot.x) * direction.x + (point.z - spot.z) * direction.z;
    if (behind - CAR_LENGTH / 2 <= 0 || behind + CAR_LENGTH / 2 > START_GRID_LENGTH) problems.push(`${name}: ${behind} m behind the line`);
    for (const { rect } of data.colliders) {
      const distance = gap(body, rect) - COLLISION_RADIUS;
      clearance.collider = Math.min(clearance.collider, distance);
      if (distance < GRID_MARGIN) problems.push(`${name}: touches a collider at ${rect.minX}, ${rect.minZ}`);
    }
    for (let other = index + 1; other < MAX_PLAYERS; other++) {
      const them = spots[other]!;
      const distance = gap(body, spine(them.x, them.z, them.quarterTurns)) - 2 * COLLISION_RADIUS;
      clearance.car = Math.min(clearance.car, distance);
      if (distance < GRID_MARGIN) problems.push(`${name}: places ${index} and ${other} overlap`);
    }
  });
}

// The distance between two cars' capsules (negative: inside each other).
function capsuleGap(a: Car, b: Car): number {
  const ends = (car: Car): [number, number, number, number] => {
    const fx = -Math.sin(car.heading) * COLLISION_REACH;
    const fz = -Math.cos(car.heading) * COLLISION_REACH;
    return [car.x - fx, car.z - fz, car.x + fx, car.z + fz];
  };
  const [ax, az, bx, bz] = ends(a);
  const [cx, cz, dx, dz] = ends(b);
  const pointSegment = (px: number, pz: number, x0: number, z0: number, x1: number, z1: number) => {
    const ux = x1 - x0;
    const uz = z1 - z0;
    const t = Math.min(1, Math.max(0, ((px - x0) * ux + (pz - z0) * uz) / (ux * ux + uz * uz)));
    return Math.hypot(x0 + ux * t - px, z0 + uz * t - pz);
  };
  const cross = (x0: number, z0: number, x1: number, z1: number, px: number, pz: number) => (x1 - x0) * (pz - z0) - (z1 - z0) * (px - x0);
  const crossing =
    Math.sign(cross(ax, az, bx, bz, cx, cz)) * Math.sign(cross(ax, az, bx, bz, dx, dz)) < 0 &&
    Math.sign(cross(cx, cz, dx, dz, ax, az)) * Math.sign(cross(cx, cz, dx, dz, bx, bz)) < 0;
  const distance = crossing
    ? 0
    : Math.min(pointSegment(ax, az, cx, cz, dx, dz), pointSegment(bx, bz, cx, cz, dx, dz), pointSegment(cx, cz, ax, az, bx, bz), pointSegment(dx, dz, ax, az, bx, bz));
  return distance - 2 * COLLISION_RADIUS;
}

const PAIR_OVERLAP_BOUND = 0.03; // m, as carContact.test.ts's

describe('lobby race: the start grid', { timeout: 120000 }, () => {
  it('is clear, on the road and inside the clear road behind the line in every city, size and route length', () => {
    const problems: string[] = [];
    const clearance = { collider: Infinity, car: Infinity, kerb: Infinity };
    let routes = 0;
    const check = (settings: LobbySettings, routeSeed: number) => {
      const world = freshLobby(settings);
      addCar(world, 0);
      if (!startLobbyRace(world, routeSeed)) {
        problems.push(`${JSON.stringify(settings)}: no route for ${routeSeed}`);
        return;
      }
      routes++;
      gridProblems(world, problems, clearance);
    };
    for (const size of LOBBY_SIZES) {
      for (let seed = 1; seed <= GRID_SEEDS; seed++) {
        for (const routeLength of LOBBY_ROUTE_LENGTHS) check({ ...medium(seed), size, routeLength }, seed * 7919);
      }
      for (let seed = 1; seed <= 10; seed++) {
        check({ ...medium(seed), size, downtown: 'large', avenues: 'many', routeLength: 'long' }, seed);
        check({ ...medium(seed), size, downtown: 'small', avenues: 'few', routeLength: 'short' }, seed);
      }
    }
    expect(problems).toEqual([]);
    expect(routes).toBe(3 * (GRID_SEEDS * 3 + 20));
    expect(clearance.car).toBeGreaterThanOrEqual(GRID_MARGIN);
    expect(clearance.collider).toBeGreaterThanOrEqual(GRID_MARGIN);
    expect(clearance.kerb).toBeGreaterThanOrEqual(GRID_MARGIN);
  });

  it('takes every car present in slot order, front first, standing, for 1 to 8 racers', () => {
    const random = createRandom(5);
    for (let count = 1; count <= MAX_PLAYERS; count++) {
      const world = freshLobby(medium(3));
      const slots = Array.from({ length: MAX_PLAYERS }, (_, slot) => slot)
        .sort(() => random() - 0.5)
        .slice(0, count);
      for (const slot of slots) addCar(world, slot);
      steps(world, 40, THROTTLE);
      expect(startLobbyRace(world, 1000 + count)).toBe(true);
      const ordered = [...slots].sort((a, b) => a - b);
      ordered.forEach((slot, place) => {
        const spot = gridSpot(world.route!, place);
        expect(world.state.cars[slot]).toEqual(createCar(spot.x, spot.z, spot.heading));
        expect(world.previousCars[slot]).toEqual(world.state.cars[slot]);
      });
      expect(race(world).racers.map((racer) => racer !== null)).toEqual(world.state.cars.map((car) => car !== null));
    }
  });

  it('lets 8 cars on throttle leave it with nothing beyond ordinary contact', () => {
    let nearest = Infinity;
    let deepest = -Infinity;
    for (const size of LOBBY_SIZES) {
      for (let seed = 1; seed <= 4; seed++) {
        const world = freshLobby({ ...medium(seed), size });
        for (let slot = 0; slot < MAX_PLAYERS; slot++) addCar(world, slot);
        expect(startLobbyRace(world, seed * 31)).toBe(true);
        const start = world.state.cars.map((car) => ({ ...car! }));
        steps(world, COUNTDOWN_TICKS, THROTTLE);
        expect(world.state.cars).toEqual(start);
        const inputs = lobbyInputs().fill(THROTTLE);
        for (let tick = 0; tick < 150; tick++) {
          stepLobbyWorld(world, inputs);
          for (let a = 0; a < MAX_PLAYERS; a++) {
            for (let b = a + 1; b < MAX_PLAYERS; b++) {
              const distance = capsuleGap(world.state.cars[a]!, world.state.cars[b]!);
              if (tick < 90) nearest = Math.min(nearest, distance);
              deepest = Math.max(deepest, -distance);
            }
          }
        }
      }
    }
    expect(nearest).toBeGreaterThan(1); // the first 1.5 s: side by side and nose to tail, untouched
    expect(deepest).toBeLessThan(PAIR_OVERLAP_BOUND);
  });
});

// Puts a racer's car a step behind gate `index`'s line on the centre line, facing through it at 20 m/s.
function beforeGate(world: LobbyWorld, slot: number, index: number, backwards = false): void {
  const gate = world.route!.gates[index]!;
  const sign = backwards ? -1 : 1;
  const x = gate.point.x - gate.direction.x * sign * 0.2;
  const z = gate.point.z - gate.direction.z * sign * 0.2;
  const heading = world.route!.pose.heading;
  const car = createCar(x, z, heading);
  car.velocityX = gate.direction.x * sign * 20;
  car.velocityZ = gate.direction.z * sign * 20;
  world.state.cars[slot] = car;
  world.previousCars[slot] = { ...car };
}

// Drives a racer through every gate it has left, one step each; the other cars standing.
function finish(world: LobbyWorld, slot: number): void {
  const racer = race(world).racers[slot]!;
  while (racer.finishTick === NO_TICK) {
    const next = racer.nextGate;
    beforeGate(world, slot, next);
    steps(world, 1);
    expect(world.raceEvents.gates[slot]).toBe(next);
  }
}

// A race in its running phase with racers in slots 0, 1 and 2.
function running(settings = medium(1), seed = 17): LobbyWorld {
  const world = freshLobby(settings);
  for (const slot of [0, 1, 2]) addCar(world, slot);
  expect(startLobbyRace(world, seed)).toBe(true);
  steps(world, COUNTDOWN_TICKS);
  expect(race(world).phase).toBe('running');
  return world;
}

describe('lobby race: rules', () => {
  it('counts down 3, 2, 1, go with the racers held and their inputs ignored, then lets them go', () => {
    const world = freshLobby(medium(1));
    addCar(world, 1);
    addCar(world, 6);
    steps(world, 10);
    expect(startLobbyRace(world, 5)).toBe(true);
    const start = world.state.tick;
    const held = captureLobbyState(world);
    const shown: [number, number][] = [];
    const inputs = lobbyInputs().fill(inputCode({ throttle: 1, brake: 0, steer: 1, drift: 1 }));
    while (world.state.tick < start + COUNTDOWN_TICKS) {
      stepLobbyWorld(world, inputs);
      if (world.raceEvents.countdown !== null) shown.push([world.state.tick - start, world.raceEvents.countdown]);
      expect(world.impacts.every((impact) => impact === null)).toBe(true);
    }
    expect(shown).toEqual([
      [1, 3],
      [60, 2],
      [120, 1],
      [180, 0],
    ]);
    expect(world.state.cars).toEqual(held.cars);
    expect(race(world).phase).toBe('running');
    expect(lobbyRaceTicks(race(world), world.state.tick)).toBe(0);
    stepLobbyWorld(world, inputs);
    expect(world.raceEvents.countdown).toBeNull();
    expect(world.state.cars[1]).not.toEqual(held.cars[1]);
    expect(lobbyRaceTicks(race(world), world.state.tick)).toBe(1);
  });

  // Steps the countdown out with every racer's input ignored: each held racer stands after every tick, and a racer no
  // car touched is still on its grid spot at go. Gives the racers pushed off their spots.
  function holdThrough(world: LobbyWorld, freeCodes: Map<number, number>): number[] {
    const inputs = lobbyInputs().fill(inputCode({ throttle: 1, brake: 0, steer: 1, drift: 1 }));
    for (const [slot, code] of freeCodes) inputs[slot] = code;
    const grid = world.state.cars.map((car) => (car ? { x: car.x, z: car.z } : null));
    const racers = race(world).racers.flatMap((racer, slot) => (racer && !racer.left ? [slot] : []));
    while (race(world).phase === 'countdown') {
      stepLobbyWorld(world, inputs);
      decodes(world);
      for (const slot of racers) {
        const car = world.state.cars[slot]!;
        expect([car.velocityX, car.velocityZ]).toEqual([0, 0]);
      }
    }
    expect(racers.every((slot) => race(world).racers[slot]!.nextGate === 0)).toBe(true);
    return racers.filter((slot) => world.state.cars[slot]!.x !== grid[slot]!.x || world.state.cars[slot]!.z !== grid[slot]!.z);
  }

  // After go, on throttle: every racer gets well along the road and no pair sinks into another.
  function leavesGrid(world: LobbyWorld, racers: number[], others: number[] = []): void {
    const { direction } = world.route!.start;
    const from = world.state.cars.map((car) => (car ? { ...car } : null));
    const inputs = lobbyInputs().fill(THROTTLE);
    for (const slot of others) inputs[slot] = NONE;
    let deepest = -Infinity;
    for (let tick = 0; tick < 120; tick++) {
      stepLobbyWorld(world, inputs);
      decodes(world);
      const cars = world.state.cars.filter((car): car is Car => car !== null);
      for (let a = 0; a < cars.length; a++) for (let b = a + 1; b < cars.length; b++) deepest = Math.max(deepest, -capsuleGap(cars[a]!, cars[b]!));
    }
    for (const slot of racers) {
      const car = world.state.cars[slot]!;
      expect((car.x - from[slot]!.x) * direction.x + (car.z - from[slot]!.z) * direction.z).toBeGreaterThan(15);
    }
    expect(deepest).toBeLessThan(PAIR_OVERLAP_BOUND);
  }

  it('holds racers a free car drives into in the countdown where the push leaves them, standing, then lets them go', () => {
    const world = freshLobby(medium(1));
    for (const slot of [0, 1, 2, 3]) addCar(world, slot);
    expect(startLobbyRace(world, 17)).toBe(true);
    // A joiner behind the grid at 15 m/s on throttle, lined up with the second row's right-hand car.
    addCar(world, 6);
    const { direction } = world.route!.start;
    const behind = gridSpot(world.route!, 4);
    const joiner = createCar(behind.x - direction.x * 6, behind.z - direction.z * 6, behind.heading);
    joiner.velocityX = direction.x * 15;
    joiner.velocityZ = direction.z * 15;
    world.state.cars[6] = joiner;
    world.previousCars[6] = { ...joiner };
    const pushed = holdThrough(world, new Map([[6, THROTTLE]]));
    expect(pushed).toContain(2);
    expect(pushed).not.toContain(1);
    expect(pushed).not.toContain(3);
    leavesGrid(world, [0, 1, 2, 3], [6]);
  });

  it('holds a racer a joiner spawns onto in the countdown, standing, then lets it go', () => {
    // Small seed 3, route 32: slot 0's spawn spot lies 4 cm from the seventh grid place.
    const world = freshLobby({ ...medium(3), size: 'small' });
    for (let slot = 1; slot < MAX_PLAYERS; slot++) addCar(world, slot);
    expect(startLobbyRace(world, 32)).toBe(true);
    steps(world, 30);
    addCar(world, 0);
    expect(capsuleGap(world.state.cars[0]!, world.state.cars[7]!)).toBeLessThan(-1);
    const pushed = holdThrough(world, new Map([[0, THROTTLE]]));
    expect(pushed).toContain(7);
    expect(capsuleGap(world.state.cars[0]!, world.state.cars[7]!)).toBeGreaterThan(-PAIR_OVERLAP_BOUND);
    leavesGrid(world, [1, 2, 3, 4, 5, 6, 7]);
  });

  it('counts gates only in order and in their direction, each racer its own', () => {
    const world = running();
    beforeGate(world, 0, 1);
    steps(world, 1);
    expect(race(world).racers[0]!.nextGate).toBe(0);
    beforeGate(world, 0, 0, true);
    steps(world, 1);
    expect(world.raceEvents.gates[0]).toBe(-1);
    expect(race(world).racers[0]!.nextGate).toBe(0);
    beforeGate(world, 0, 0);
    steps(world, 1);
    expect(world.raceEvents.gates).toEqual([0, -1, -1, -1, -1, -1, -1, -1]);
    expect(race(world).racers.map((racer) => racer?.nextGate ?? null)).toEqual([1, 0, 0, null, null, null, null, null]);
    beforeGate(world, 0, 0);
    steps(world, 1);
    expect(race(world).racers[0]!.nextGate).toBe(1);
  });

  it('makes a car joining during a race a free driver with no gates, in the countdown too', () => {
    const world = freshLobby(medium(1));
    addCar(world, 0);
    expect(startLobbyRace(world, 17)).toBe(true);
    addCar(world, 4);
    const spawned = { ...world.state.cars[4]! };
    steps(world, 30, THROTTLE);
    expect(world.state.cars[4]).not.toEqual(spawned);
    expect(race(world).racers[4]).toBeNull();
    steps(world, COUNTDOWN_TICKS);
    beforeGate(world, 4, 0);
    steps(world, 1);
    expect(world.raceEvents.gates[4]).toBe(-1);
    expect(race(world).racers[4]).toBeNull();
  });

  it('puts a racer whose car leaves out of the race: a joiner in its slot is not it', () => {
    const world = running();
    removeCar(world, 1);
    expect(race(world).racers[1]).toEqual({ nextGate: 0, finishTick: NO_TICK, left: true });
    addCar(world, 1);
    beforeGate(world, 1, 0);
    steps(world, 1);
    expect(world.raceEvents.gates[1]).toBe(-1);
    addCar(world, 1);
    addCar(world, 2); // a car replaced in its slot leaves too
    expect(race(world).racers[2]!.left).toBe(true);
    finish(world, 0);
    expect(race(world).phase).toBe('ended');
    expect([0, 1, 2].map((slot) => racerTicks(race(world), slot) !== null)).toEqual([true, false, false]);
  });

  it('ends when every racer still present has finished, and finished racers drive on and collide', () => {
    const world = running();
    finish(world, 0);
    expect(race(world).phase).toBe('running');
    const finished = race(world).racers[0]!.finishTick;
    expect(world.raceEvents.finished[0]).toBe(finished - (race(world).startTick + COUNTDOWN_TICKS));
    const at = { ...world.state.cars[0]! };
    steps(world, 20, THROTTLE);
    expect(world.state.cars[0]).not.toEqual(at);
    expect(race(world).racers[0]!.finishTick).toBe(finished);
    finish(world, 1);
    removeCar(world, 2);
    steps(world, 1);
    expect(race(world).phase).toBe('ended');
    expect(world.raceEvents.ended).toBe(true);
    expect(race(world).endTick).toBe(world.state.tick);
  });

  it('ends LOBBY_RACE_GRACE after the first finish', () => {
    const world = running();
    finish(world, 2);
    const first = race(world).racers[2]!.finishTick;
    steps(world, first + LOBBY_RACE_GRACE - 1 - world.state.tick);
    expect(race(world).phase).toBe('running');
    steps(world, 1);
    expect(world.raceEvents.ended).toBe(true);
    expect(race(world).endTick).toBe(first + LOBBY_RACE_GRACE);
    expect([0, 1, 2].map((slot) => racerTicks(race(world), slot))).toEqual([null, null, first - (race(world).startTick + COUNTDOWN_TICKS)]);
  });

  it('ends at the timer limit, a finish on its last tick counted', () => {
    const world = running();
    const go = race(world).startTick + COUNTDOWN_TICKS;
    steps(world, go + LOBBY_RACE_LIMIT - 1 - world.state.tick);
    expect(race(world).phase).toBe('running');
    const racer = race(world).racers[1]!;
    racer.nextGate = world.route!.gates.length - 1;
    beforeGate(world, 1, racer.nextGate);
    steps(world, 1);
    expect(world.raceEvents.finished[1]).toBe(LOBBY_RACE_LIMIT);
    expect(world.raceEvents.ended).toBe(true);
    expect(race(world).endTick).toBe(go + LOBBY_RACE_LIMIT);
    expect(lobbyRaceTicks(race(world), world.state.tick + 100)).toBe(LOBBY_RACE_LIMIT);
  });

  it('ends by the operation in the countdown or running, and when every racer has left', () => {
    const world = freshLobby(medium(1));
    expect(endLobbyRace(world)).toBe(false);
    addCar(world, 0);
    expect(startLobbyRace(world, 3)).toBe(true);
    steps(world, 10);
    expect(endLobbyRace(world)).toBe(true);
    expect(race(world)).toMatchObject({ phase: 'ended', endTick: world.state.tick });
    expect(endLobbyRace(world)).toBe(false);
    const free = { ...world.state.cars[0]! };
    steps(world, 10, THROTTLE);
    expect(world.state.cars[0]).not.toEqual(free);

    const other = running();
    steps(other, 100);
    expect(endLobbyRace(other)).toBe(true);
    expect(race(other).endTick).toBe(other.state.tick);

    const empty = freshLobby(medium(1));
    addCar(empty, 3);
    expect(startLobbyRace(empty, 3)).toBe(true);
    removeCar(empty, 3);
    addCar(empty, 5);
    steps(empty, 1);
    expect(race(empty).phase).toBe('ended');
  });

  it('keeps the results while everyone drives freely, until a new race replaces them in any phase', () => {
    const world = running();
    finish(world, 0);
    endLobbyRace(world);
    const results = structuredClone(race(world));
    const cars = world.state.cars.map((car) => ({ ...car! }));
    steps(world, 120, THROTTLE);
    expect(race(world)).toEqual(results);
    expect(world.state.cars.some((car, slot) => car!.x !== cars[slot]!.x || car!.z !== cars[slot]!.z)).toBe(true);
    removeCar(world, 1);
    addCar(world, 5);
    expect(race(world).racers[0]!.finishTick).toBe(results.racers[0]!.finishTick);

    for (const phase of ['ended', 'countdown', 'running'] as const) {
      if (phase === 'running') steps(world, COUNTDOWN_TICKS);
      expect(race(world).phase).toBe(phase);
      const seed = world.state.tick;
      expect(startLobbyRace(world, seed)).toBe(true);
      expect(race(world)).toEqual({
        seed,
        phase: 'countdown',
        startTick: world.state.tick,
        endTick: NO_TICK,
        racers: world.state.cars.map((car) => (car ? { nextGate: 0, finishTick: NO_TICK, left: false } : null)),
      });
      expect(world.route!.seed).toBe(seed);
    }
  });

  it('refuses a start, changing nothing, with no car or for a seed with no route', () => {
    const world = freshLobby(medium(1));
    expect(startLobbyRace(world, 1)).toBe(false);
    expect(world.state.race).toBeNull();
    addCar(world, 0);
    expect(startLobbyRace(world, 1)).toBe(true);
    steps(world, 20);
    // A city whose roads can't hold the route.
    const tiny: LobbyWorld = { ...world, city: { ...world.city, roadGraph: { nodes: [], segments: [], links: [] } }, routes: new Map() };
    tiny.route = null;
    const before = hashLobbyState(world.state);
    expect(startLobbyRace(tiny, 2)).toBe(false);
    expect(hashLobbyState(tiny.state)).toBe(before);
    expect(tiny.route).toBeNull();
    expect(() => startLobbyRace(world, -1)).toThrow(RangeError);
    expect(() => startLobbyRace(world, 2 ** 32)).toThrow(RangeError);
  });
});

describe('lobby race: snapshots and the binary form', () => {
  function sampleRace(): LobbyWorld {
    const world = freshLobby(medium(1));
    for (let slot = 0; slot < MAX_PLAYERS; slot++) addCar(world, slot);
    expect(startLobbyRace(world, 99)).toBe(true);
    steps(world, COUNTDOWN_TICKS + 30, THROTTLE);
    return world;
  }

  it('round-trips every phase exactly; 8 cars and 8 racers are the largest state', () => {
    const world = sampleRace();
    const bytes = encodeLobbyState(world.state);
    expect(bytes.length).toBe(MAX_LOBBY_STATE_BYTES);
    expect(MAX_LOBBY_STATE_BYTES).toBe(461);
    const states: LobbyState[] = [captureLobbyState(world)];
    finish(world, 3);
    removeCar(world, 6);
    states.push(captureLobbyState(world));
    endLobbyRace(world);
    states.push(captureLobbyState(world));
    const countdown = freshLobby(medium(1));
    addCar(countdown, 2);
    startLobbyRace(countdown, 4);
    states.push(captureLobbyState(countdown));
    for (const state of states) {
      const decoded = decodeLobbyState(encodeLobbyState(state), world);
      expect(decoded).toEqual({ ok: true, state });
      if (decoded.ok) expect(hashLobbyState(decoded.state)).toBe(hashLobbyState(state));
    }
    expect(encodeLobbyState(emptyLobbyState()).length).toBe(8);
  });

  it('continues identically from a decoded state, a restored one and a copied world', () => {
    const world = sampleRace();
    const decoded = decodeLobbyState(encodeLobbyState(world.state), freshLobby(medium(1)));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    const restored = freshLobby(medium(1));
    restoreLobbyState(restored, decoded.state);
    const copied = freshLobby(medium(1));
    copyLobbyWorld(copied, world);
    expect(copied.route).toBe(world.route);
    const inputs = lobbyInputs().fill(THROTTLE);
    for (let i = 0; i < 300; i++) {
      inputs[i % MAX_PLAYERS] = inputCode({ throttle: 1, brake: 0, steer: (i % 3) - 1, drift: 0 });
      for (const other of [world, restored, copied]) stepLobbyWorld(other, inputs);
      expect(hashLobbyState(restored.state)).toBe(hashLobbyState(world.state));
      expect(hashLobbyState(copied.state)).toBe(hashLobbyState(world.state));
    }
  });

  it('refuses what no race reaches, and races that do not fit the city', () => {
    const world = sampleRace();
    const tick = world.state.tick;
    const fault = (edit: (state: LobbyState) => void, against: LobbyWorld | null = world) => {
      const state = captureLobbyState(world);
      edit(state);
      const result = decodeLobbyState(encodeLobbyState(state), against ?? undefined);
      return result.ok ? 'ok' : result.fault;
    };
    const r = (state: LobbyState) => state.race!;
    expect(fault(() => {})).toBe('ok');
    expect(fault((s) => (r(s).startTick = tick + 1))).toBe('race');
    expect(fault((s) => (r(s).phase = 'countdown'))).toBe('race');
    // Later ticks, the race started long before.
    const LATER = 100000;
    const since = (s: LobbyState, ticks: number) => {
      s.tick = LATER;
      r(s).startTick = LATER - COUNTDOWN_TICKS - ticks;
    };
    expect(fault((s) => since(s, LOBBY_RACE_LIMIT))).toBe('race');
    expect(fault((s) => since(s, LOBBY_RACE_LIMIT - 1))).toBe('ok');
    expect(fault((s) => (r(s).endTick = tick))).toBe('race');
    expect(fault((s) => (r(s).phase = 'ended'))).toBe('race');
    expect(fault((s) => Object.assign(r(s), { phase: 'ended', endTick: tick + 1 }))).toBe('race');
    expect(fault((s) => Object.assign(r(s), { phase: 'ended', endTick: tick }))).toBe('ok');
    expect(fault((s) => (r(s).racers = r(s).racers.map(() => null)))).toBe('racers');
    expect(fault((s) => (s.cars[4] = null))).toBe('racers');
    expect(
      fault((s) => {
        s.cars[4] = null;
        r(s).racers[4]!.left = true;
      }),
    ).toBe('ok');
    // Finishes: never in the countdown, after go, not after the tick, within the grace of each other while running.
    const finished = (s: LobbyState, slot: number, finishTick: number) =>
      Object.assign(r(s).racers[slot]!, { finishTick, nextGate: world.route!.gates.length });
    expect(fault((s) => finished(s, 0, tick))).toBe('ok');
    expect(fault((s) => finished(s, 0, tick + 1))).toBe('race');
    expect(fault((s) => finished(s, 0, r(s).startTick + COUNTDOWN_TICKS))).toBe('race');
    const late = (s: LobbyState, finishTick: number) => {
      since(s, LOBBY_RACE_GRACE + 10);
      finished(s, 0, finishTick);
    };
    expect(fault((s) => late(s, LATER - LOBBY_RACE_GRACE))).toBe('race');
    expect(fault((s) => late(s, LATER - LOBBY_RACE_GRACE + 1))).toBe('ok');
    // What a step would have ended, and ends no step makes.
    const go = r(world.state).startTick + COUNTDOWN_TICKS;
    const ended = (s: LobbyState, endTick: number) => Object.assign(r(s), { phase: 'ended', endTick });
    expect(fault((s) => ended(s, go))).toBe('ok');
    expect(fault((s) => ended(s, go) && (r(s).racers[0]!.nextGate = 1))).toBe('race');
    expect(fault((s) => ended(s, go + 1) && (r(s).racers[0]!.nextGate = 1))).toBe('ok');
    expect(fault((s) => r(s).racers.forEach((racer) => (racer!.left = true)))).toBe('race');
    expect(
      fault((s) => {
        r(s).racers.forEach((racer, slot) => (racer!.left = slot > 0));
        finished(s, 0, tick);
      }),
    ).toBe('race');
    const graced = (s: LobbyState, endTick: number) => {
      since(s, LOBBY_RACE_GRACE + 10);
      finished(s, 0, LATER - LOBBY_RACE_GRACE - 9);
      ended(s, endTick);
    };
    expect(fault((s) => graced(s, LATER - 9))).toBe('ok');
    expect(fault((s) => graced(s, LATER - 8))).toBe('race');
    const allFinished = (s: LobbyState, endTick: number) => {
      for (let slot = 0; slot < MAX_PLAYERS; slot++) finished(s, slot, tick - 1 - (slot % 2));
      ended(s, endTick);
    };
    expect(fault((s) => allFinished(s, tick - 1))).toBe('ok');
    expect(fault((s) => allFinished(s, tick))).toBe('race');
    const countdown = freshLobby(medium(1));
    addCar(countdown, 3);
    startLobbyRace(countdown, 8);
    steps(countdown, 5);
    race(countdown).racers[3]!.left = true;
    expect(decodeLobbyState(encodeLobbyState(countdown.state), countdown)).toEqual({ ok: false, fault: 'race' });
    // Against the route: gates within it, finished exactly past the last.
    expect(fault((s) => (r(s).racers[0]!.nextGate = world.route!.gates.length))).toBe('gate');
    expect(fault((s) => (r(s).racers[0]!.nextGate = world.route!.gates.length + 1))).toBe('gate');
    expect(fault((s) => (r(s).racers[0]!.nextGate = world.route!.gates.length - 1))).toBe('ok');
    expect(
      fault((s) => {
        finished(s, 0, tick);
        r(s).racers[0]!.nextGate = 1;
      }),
    ).toBe('gate');
    const tiny: LobbyWorld = { ...world, city: { ...world.city, roadGraph: { nodes: [], segments: [], links: [] } }, routes: new Map(), route: null };
    expect(fault(() => {}, tiny)).toBe('route');
    expect(fault((s) => (r(s).racers[0]!.nextGate = 200), null)).toBe('ok');
    expect(lobbyStateFits(world, (() => {
      const state = captureLobbyState(world);
      r(state).racers[0]!.nextGate = 200;
      return state;
    })())).toBe('gate');
    expect(() => {
      const state = captureLobbyState(world);
      r(state).racers[0]!.nextGate = 200;
      restoreLobbyState(world, state);
    }).toThrow(RangeError);
    expect(race(world).racers[0]!.nextGate).toBe(0);
  });

  it('decodes every state a race reaches between steps: odd starts and ends, a finish on the grace and the limit tick', () => {
    const same = freshLobby(medium(1));
    addCar(same, 0);
    expect(startLobbyRace(same, 3)).toBe(true);
    expect(endLobbyRace(same)).toBe(true);
    decodes(same);
    steps(same, 5);

    const alone = freshLobby(medium(1));
    addCar(alone, 4);
    expect(startLobbyRace(alone, 3)).toBe(true);
    steps(alone, 10);
    removeCar(alone, 4);
    addCar(alone, 4);
    steps(alone, 1);
    expect(race(alone).phase).toBe('ended');

    const random = createRandom(3);
    for (let i = 0; i < 6; i++) {
      const world = running();
      if (i % 2) finish(world, 1);
      steps(world, Math.floor(random() * 300));
      if (i % 3 === 0) removeCar(world, 2);
      expect(endLobbyRace(world)).toBe(true);
      decodes(world);
      steps(world, 3);
    }

    const graced = running();
    finish(graced, 2);
    const first = race(graced).racers[2]!.finishTick;
    steps(graced, first + LOBBY_RACE_GRACE - 1 - graced.state.tick);
    const racer = race(graced).racers[1]!;
    racer.nextGate = graced.route!.gates.length - 1;
    beforeGate(graced, 1, racer.nextGate);
    steps(graced, 1);
    expect(race(graced)).toMatchObject({ phase: 'ended', endTick: first + LOBBY_RACE_GRACE });
    expect(racer.finishTick).toBe(first + LOBBY_RACE_GRACE);
  });

  it('names the fault of bad race bytes', () => {
    const world = sampleRace();
    const bytes = encodeLobbyState(world.state);
    const raceAt = 7 + MAX_PLAYERS * 49;
    const edited = (edit: (b: Uint8Array) => void) => {
      const copy = bytes.slice();
      edit(copy);
      return decodeLobbyState(copy, world);
    };
    expect(edited((b) => (b[raceAt] = 4))).toEqual({ ok: false, fault: 'race' });
    expect(edited((b) => (b[raceAt] = 0))).toEqual({ ok: false, fault: 'length' });
    expect(edited((b) => (b[raceAt + 13] = 0x7f))).toEqual({ ok: false, fault: 'length' });
    expect(edited((b) => (b[raceAt + 14 + 5] = 2))).toEqual({ ok: false, fault: 'racers' });
    expect(decodeLobbyState(bytes.subarray(0, bytes.length - 1), world)).toEqual({ ok: false, fault: 'length' });
  });

  it('never throws on mutated race bytes, and whatever decodes encodes back the same, restores and steps fast', () => {
    const world = sampleRace();
    finish(world, 5);
    removeCar(world, 2);
    const valid = [encodeLobbyState(world.state)];
    endLobbyRace(world);
    valid.push(encodeLobbyState(world.state));
    const random = createRandom(31);
    const target = freshLobby(medium(1));
    const inputs = lobbyInputs().fill(THROTTLE);
    let decoded = 0;
    let slowest = 0;
    for (let i = 0; i < 4000; i++) {
      const bytes = valid[i % 2]!.slice();
      const raceAt = 7 + 7 * 49; // 7 cars
      const flips = 1 + Math.floor(random() * 3);
      for (let f = 0; f < flips; f++) {
        const at = random() < 0.8 ? raceAt + Math.floor(random() * (bytes.length - raceAt)) : Math.floor(random() * bytes.length);
        bytes[at] ^= 1 << Math.floor(random() * 8);
      }
      const result = decodeLobbyState(random() < 0.1 ? bytes.subarray(0, Math.floor(random() * bytes.length)) : bytes, target);
      if (!result.ok) continue;
      decoded++;
      expect(encodeLobbyState(result.state)).toEqual(bytes);
      let best = Infinity; // the same step three times, so one pause doesn't count
      for (let repeat = 0; repeat < TIMING_REPEATS; repeat++) {
        restoreLobbyState(target, result.state);
        const start = performance.now();
        stepLobbyWorld(target, inputs);
        best = Math.min(best, performance.now() - start);
      }
      slowest = Math.max(slowest, best);
    }
    expect(decoded).toBeGreaterThan(200);
    expect(slowest).toBeLessThan(20); // ms; a step after a route change is still only a step
  });

  it('makes a route from any seed in bounded time on the largest city', () => {
    const settings: LobbySettings = { ...medium(4), size: 'large', downtown: 'large', avenues: 'many' };
    const random = createRandom(9);
    let worst = 0;
    for (const routeLength of LOBBY_ROUTE_LENGTHS) {
      const world = freshLobby({ ...settings, routeLength });
      generateRoute(world.city.roadGraph, 1, { length: lobbyRouteLength(world.settings) }); // warm up
      for (let i = 0; i < 150; i++) {
        const seed = Math.floor(random() * 2 ** 32);
        let best = Infinity;
        for (let repeat = 0; repeat < TIMING_REPEATS; repeat++) {
          const start = performance.now();
          generateRoute(world.city.roadGraph, seed, { length: lobbyRouteLength(world.settings) });
          best = Math.min(best, performance.now() - start);
        }
        worst = Math.max(worst, best);
        expect(lobbyRoute(world, seed)).not.toBeNull();
      }
    }
    expect(worst).toBeLessThan(100); // ms; about 15 at worst on the large cities, 27 on any lobby city
  });
});

// Keyboard inputs from the test driver for a racer, steering tapped as driveRace does.
function racerCode(world: LobbyWorld, slot: number, driver: DriverState, carry: number[]): number {
  const lobbyRace = race(world);
  const racer = lobbyRace.racers[slot]!;
  const phase: RacePhase =
    lobbyRace.phase === 'countdown' ? 'countdown' : lobbyRace.phase === 'running' && racer.finishTick === NO_TICK ? 'running' : 'finished';
  const car = world.state.cars[slot]!;
  const input: CarInput = driverInput({ car, race: { route: world.route!, phase, startTick: lobbyRace.startTick, nextGate: racer.nextGate, finishTick: racer.finishTick } }, driver);
  carry[slot]! += input.steer;
  const steer = carry[slot]! >= 0.5 ? 1 : carry[slot]! <= -0.5 ? -1 : 0;
  carry[slot]! -= steer;
  return inputCode({ ...input, steer });
}

describe('lobby race: eight driven racers', { timeout: 60000 }, () => {
  it('race a short route to the end with contact, every state through the binary form', () => {
    const world = freshLobby({ ...medium(6), routeLength: 'short' });
    for (let slot = 0; slot < MAX_PLAYERS; slot++) addCar(world, slot);
    expect(startLobbyRace(world, 6)).toBe(true);
    const drivers = Array.from({ length: MAX_PLAYERS }, createDriver);
    const carry = new Array<number>(MAX_PLAYERS).fill(0);
    const inputs = lobbyInputs();
    let refused = 0;
    let contacts = 0;
    let deepest = -Infinity;
    while (race(world).phase !== 'ended' && world.state.tick < 20000) {
      for (let slot = 0; slot < MAX_PLAYERS; slot++) inputs[slot] = racerCode(world, slot, drivers[slot]!, carry);
      stepLobbyWorld(world, inputs);
      for (let a = 0; a < MAX_PLAYERS; a++) {
        for (let b = a + 1; b < MAX_PLAYERS; b++) {
          const distance = capsuleGap(world.state.cars[a]!, world.state.cars[b]!);
          if (distance < 0.01) contacts++;
          deepest = Math.max(deepest, -distance);
        }
      }
      const decoded = decodeLobbyState(encodeLobbyState(world.state), world);
      if (!decoded.ok || hashLobbyState(decoded.state) !== hashLobbyState(world.state)) refused++;
    }
    expect(refused).toBe(0);
    expect(race(world).phase).toBe('ended');
    const finished = Array.from({ length: MAX_PLAYERS }, (_, slot) => racerTicks(race(world), slot)).filter((ticks) => ticks !== null);
    expect(finished.length).toBe(MAX_PLAYERS);
    expect(deepest).toBeLessThan(PAIR_OVERLAP_BOUND);
    expect(contacts).toBeGreaterThan(0);
  });
});
