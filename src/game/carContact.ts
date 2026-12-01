import { collideCar, COLLISION_RADIUS, COLLISION_REACH, NEARBY_MARGIN, type Car, type CarSettings, type Impact } from './car.ts';
import type { Collider } from './collision.ts';
import { MAX_PLAYERS } from './lobbySettings.ts';
import { cos, sin } from '../math/deterministic.ts';

// Cars against cars, once every car has made its own move and been pushed out of the city: each car is the capsule
// collideCar uses. In up to CONTACT_PASSES passes, every touching pair is pushed apart along the contact normal and
// exchanges its speeds along the normal with CAR_RESTITUTION, keeping the speeds along each other; then every car a
// pass moved is pushed out of the city again, walking from where the pass found it as collideCar walks a move, so
// walls always win. Headings never change.
// A car the walls pushed back is blocked along that direction for the rest of the tick, and a car pressed against a
// blocked one is pinned along their normal, so a pair's push goes to the car that can move and a line of cars
// against a wall parts away from it. Within a pass the pairs are swept forwards and backwards in slot order until
// nothing moves, so no slot order resolves better than another.
// An overlap of more than CONTACT_EASE_FROM at the start of the tick can't have been left by pushing (a car added onto
// another): it is only taken back CONTACT_EASE a tick.
// A hit that changes a car's speed across its nose by SLIDE_HIT_SPEED or more makes it slide (no traction, drifting),
// so it skids sideways and scrubs the speed instead of the grip turning it along its nose. No car leaves a hit faster
// than the faster of the two was before it, or top speed when both were slower.

// Share of the closing speed that comes back out, like a wall's (CarSettings.wallBounce).
export const CAR_RESTITUTION = 0.2;
// Pushing one pair apart can push into another or into a wall; walls are applied after each pass.
export const CONTACT_PASSES = 4;
// Sweeps over the pairs within one pass, at most; they stop once none moves a car more than SWEEP_TOLERANCE.
export const CONTACT_SWEEPS = 2 * MAX_PLAYERS;
export const SWEEP_TOLERANCE = 1e-4; // m
// How much of an overlap a pair started the tick with is undone in one tick, so cars on top of each other part gently.
export const CONTACT_EASE = 0.05; // m per tick, 3 m/s
// Starting overlaps up to this are what the passes left, taken back at once; pushing never leaves more.
export const CONTACT_EASE_FROM = 0.2; // m
// A car this free along a push (share of the push it can take, 0 to 1) or less pins the other car of the pair.
export const PIN_FREEDOM = 0.5;
// Change across the car's nose from one hit that puts it into a slide.
export const SLIDE_HIT_SPEED = 4; // m/s
// Capsules whose centres are this far apart along x or z can't touch, even after the passes pushed them this much closer.
export const CONTACT_SLACK = 2; // m
// A pair the passes leave deeper than this, and deeper than it started the tick, can't be parted (walls hold them): its
// cars don't make the tick's move and stay where they started it.
export const CONTACT_HOLD_FROM = 0.01; // m
const CONTACT_RANGE = 2 * (COLLISION_REACH + COLLISION_RADIUS) + CONTACT_SLACK; // m
const CONTACT_DISTANCE = 2 * COLLISION_RADIUS; // m between centre lines when touching
// A car's nearby colliders are gathered once per tick for a region this much round its first push.
const NEARBY_SLACK = 2; // m

// Scratch, reused every tick: nothing here is state, everything is filled before it is read.
const pairs = new Uint8Array(MAX_PLAYERS * MAX_PLAYERS); // 1 when the pair is within CONTACT_RANGE
const allowed = new Float64Array(MAX_PLAYERS * MAX_PLAYERS); // overlap left to the pair this tick
const started = new Float64Array(MAX_PLAYERS * MAX_PLAYERS); // the pair's overlap at the start of the tick
const ownX = new Float64Array(MAX_PLAYERS); // each car after its own move, before contact
const ownZ = new Float64Array(MAX_PLAYERS);
// How far each car has given way to another this tick (holdUnparted).
const TURNED = 0; // its own move as made
const STRAIGHT = 1; // its move without its turn
const BACK = 2; // where it started the tick
const stage = new Uint8Array(MAX_PLAYERS);
const giving = new Uint8Array(MAX_PLAYERS);
const forwardX = new Float64Array(MAX_PLAYERS);
const forwardZ = new Float64Array(MAX_PLAYERS);
const fromX = new Float64Array(MAX_PLAYERS);
const fromZ = new Float64Array(MAX_PLAYERS);
const moved = new Uint8Array(MAX_PLAYERS);
const nearby: Collider[][] = Array.from({ length: MAX_PLAYERS }, () => []);
const region = new Float64Array(MAX_PLAYERS * 4); // per slot: min x, max x, min z, max z of what `nearby` covers
const nearbyBuilt = new Uint8Array(MAX_PLAYERS);
// Per slot, x then z, (0, 0) for none: the direction the walls last pushed the car back this tick, and the normal of a
// blocked car it is pinned against (pointing away from that car).
const wallBlock = new Float64Array(MAX_PLAYERS * 2);
const pinBlock = new Float64Array(MAX_PLAYERS * 2);
const points = new Float64Array(4);
const projected = new Float64Array(2);
const contactNormal = new Float64Array(2);

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

// The nearest points of the segments p1 + s d1 and p2 + t d2 (s, t in 0 to 1), into `points`: on the first, then the
// second. Neither segment has length 0.
function segmentPoints(p1x: number, p1z: number, d1x: number, d1z: number, p2x: number, p2z: number, d2x: number, d2z: number): void {
  const rx = p1x - p2x;
  const rz = p1z - p2z;
  const a = d1x * d1x + d1z * d1z;
  const e = d2x * d2x + d2z * d2z;
  const b = d1x * d2x + d1z * d2z;
  const c = d1x * rx + d1z * rz;
  const f = d2x * rx + d2z * rz;
  const denominator = a * e - b * b;
  let s = denominator > 0 ? clamp01((b * f - c * e) / denominator) : 0;
  let t = (b * s + f) / e;
  if (t < 0) {
    t = 0;
    s = clamp01(-c / a);
  } else if (t > 1) {
    t = 1;
    s = clamp01((b - c) / a);
  }
  points[0] = p1x + d1x * s;
  points[1] = p1z + d1z * s;
  points[2] = p2x + d2x * t;
  points[3] = p2z + d2z * t;
}

// How deep capsule a overlaps capsule b (0 or less: apart by that much), with the normal from b to a in `contactNormal`. The
// nearest points are taken both ways round and averaged, so swapping a and b gives exactly the opposite normal and
// the same depth even for parallel cars, where the nearest points are not unique.
function overlap(ax: number, az: number, afx: number, afz: number, bx: number, bz: number, bfx: number, bfz: number): number {
  const aStartX = ax - afx * COLLISION_REACH;
  const aStartZ = az - afz * COLLISION_REACH;
  const bStartX = bx - bfx * COLLISION_REACH;
  const bStartZ = bz - bfz * COLLISION_REACH;
  const aLengthX = 2 * afx * COLLISION_REACH;
  const aLengthZ = 2 * afz * COLLISION_REACH;
  const bLengthX = 2 * bfx * COLLISION_REACH;
  const bLengthZ = 2 * bfz * COLLISION_REACH;
  segmentPoints(aStartX, aStartZ, aLengthX, aLengthZ, bStartX, bStartZ, bLengthX, bLengthZ);
  const onAX = points[0]!;
  const onAZ = points[1]!;
  const onBX = points[2]!;
  const onBZ = points[3]!;
  segmentPoints(bStartX, bStartZ, bLengthX, bLengthZ, aStartX, aStartZ, aLengthX, aLengthZ);
  const dx = (onAX + points[2]!) / 2 - (onBX + points[0]!) / 2;
  const dz = (onAZ + points[3]!) / 2 - (onBZ + points[1]!) / 2;
  const distance = Math.sqrt(dx * dx + dz * dz);
  if (distance >= CONTACT_DISTANCE) return CONTACT_DISTANCE - distance;
  if (distance > 0) {
    contactNormal[0] = dx / distance;
    contactNormal[1] = dz / distance;
    return CONTACT_DISTANCE - distance;
  }
  // Centre lines crossing: apart along the line between the centres, or along +x for a car exactly on another.
  const cx = ax - bx;
  const cz = az - bz;
  const centres = Math.sqrt(cx * cx + cz * cz);
  contactNormal[0] = centres > 0 ? cx / centres : 1;
  contactNormal[1] = centres > 0 ? cz / centres : 0;
  return CONTACT_DISTANCE;
}

// The city's colliders that collideCar can take for a move between the two points, a superset kept in the city's
// order, so collideCar sees exactly what it would with all of them. Gathered for a region NEARBY_SLACK round the
// first move asked for and reused while later moves stay inside it.
function nearbyColliders(slot: number, colliders: Collider[], x0: number, z0: number, x1: number, z1: number): Collider[] {
  const list = nearby[slot]!;
  const o = slot * 4;
  const inside = (x: number, z: number) => x >= region[o]! && x <= region[o + 1]! && z >= region[o + 2]! && z <= region[o + 3]!;
  if (nearbyBuilt[slot] && inside(x0, z0) && inside(x1, z1)) return list;
  nearbyBuilt[slot] = 1;
  const minX = (region[o] = Math.min(x0, x1) - NEARBY_SLACK);
  const maxX = (region[o + 1] = Math.max(x0, x1) + NEARBY_SLACK);
  const minZ = (region[o + 2] = Math.min(z0, z1) - NEARBY_SLACK);
  const maxZ = (region[o + 3] = Math.max(z0, z1) + NEARBY_SLACK);
  list.length = 0;
  for (const collider of colliders) {
    const { rect } = collider;
    if (rect.maxX > minX - NEARBY_MARGIN && rect.minX < maxX + NEARBY_MARGIN && rect.maxZ > minZ - NEARBY_MARGIN && rect.minZ < maxZ + NEARBY_MARGIN) {
      list.push(collider);
    }
  }
  return list;
}

// Keeps the harder of the slot's impacts this tick.
function harder(impacts: (Impact | null)[], slot: number, speed: number, normalX: number, normalZ: number): void {
  const known = impacts[slot];
  if (!known || speed > known.speed) impacts[slot] = { speed, normalX, normalZ };
}

// The move in `projected` with what would go against the block (x then z per slot) taken out.
function project(block: Float64Array, slot: number): void {
  const bx = block[slot * 2]!;
  const bz = block[slot * 2 + 1]!;
  const into = projected[0]! * bx + projected[1]! * bz;
  if (into >= 0) return;
  projected[0] -= into * bx;
  projected[1] -= into * bz;
}

// The move (dx, dz) with what would go against the slot's blocks taken out, into `projected`.
function unblocked(slot: number, dx: number, dz: number): void {
  projected[0] = dx;
  projected[1] = dz;
  project(wallBlock, slot);
  project(pinBlock, slot);
}

// How much of a push along the unit (nx, nz) the slot can take, 0 to 1.
function freedom(slot: number, nx: number, nz: number): number {
  unblocked(slot, nx, nz);
  return Math.max(0, projected[0]! * nx + projected[1]! * nz);
}

// Puts a car hit hard across its nose into a slide.
function slideIfHit(car: Car, nx: number, nz: number, change: number): void {
  const across = Math.abs((nx * -cos(car.heading) + nz * sin(car.heading)) * change); // the change along the car's right
  if (across < SLIDE_HIT_SPEED) return;
  car.drifting = true;
  car.traction = 0;
}

// Scales the car's velocity down to `limit` if it is faster: the speed a hit keeps along the contact plus what it
// gains across it could otherwise be more than either car had.
function capSpeed(car: Car, limit: number): void {
  const speed = Math.sqrt(car.velocityX * car.velocityX + car.velocityZ * car.velocityZ);
  if (speed <= limit) return;
  const scale = limit / speed;
  car.velocityX *= scale;
  car.velocityZ *= scale;
}

// Pushes pair i, j apart and exchanges their speeds. Returns the larger push (0 when nothing moved).
function resolvePair(cars: (Car | null)[], i: number, j: number, impacts: (Impact | null)[], topSpeed: number): number {
  const k = i * MAX_PLAYERS + j;
  const a = cars[i]!;
  const b = cars[j]!;
  const depth = overlap(a.x, a.z, forwardX[i]!, forwardZ[i]!, b.x, b.z, forwardX[j]!, forwardZ[j]!);
  if (depth <= 0) return 0;
  const nx = contactNormal[0]!;
  const nz = contactNormal[1]!;

  // Equal masses: the normal speeds swap, CAR_RESTITUTION of the closing speed coming back out.
  const aNormal = a.velocityX * nx + a.velocityZ * nz;
  const bNormal = b.velocityX * nx + b.velocityZ * nz;
  const half = (aNormal - bNormal) / 2; // negative while closing
  let largest = 0;
  if (half < 0) {
    const limit = Math.max(
      topSpeed,
      Math.sqrt(a.velocityX * a.velocityX + a.velocityZ * a.velocityZ),
      Math.sqrt(b.velocityX * b.velocityX + b.velocityZ * b.velocityZ),
    );
    const change = -(1 + CAR_RESTITUTION) * half;
    a.velocityX += change * nx;
    a.velocityZ += change * nz;
    b.velocityX -= change * nx;
    b.velocityZ -= change * nz;
    capSpeed(a, limit);
    capSpeed(b, limit);
    slideIfHit(a, nx, nz, change);
    slideIfHit(b, nx, nz, change);
    harder(impacts, i, -2 * half, nx, nz);
    harder(impacts, j, -2 * half, -nx, -nz);
    largest = Number.MIN_VALUE;
  }

  const need = depth - allowed[k]!;
  if (need <= 0) return largest;
  // Each car takes the push in proportion to how freely it can move along it, so a blocked car leaves it to the other.
  const freeA = freedom(i, nx, nz);
  const freeB = freedom(j, -nx, -nz);
  const weight = freeA * freeA + freeB * freeB;
  const pushA = weight > 0 ? Math.min(need, (need * freeA) / weight) : need / 2;
  const pushB = weight > 0 ? Math.min(need, (need * freeB) / weight) : need / 2;
  unblocked(i, nx * pushA, nz * pushA);
  a.x += projected[0]!;
  a.z += projected[1]!;
  unblocked(j, -nx * pushB, -nz * pushB);
  b.x += projected[0]!;
  b.z += projected[1]!;
  moved[i] = 1;
  moved[j] = 1;
  if (freeA < PIN_FREEDOM && pinBlock[j * 2] === 0 && pinBlock[j * 2 + 1] === 0) {
    pinBlock[j * 2] = -nx;
    pinBlock[j * 2 + 1] = -nz;
  }
  if (freeB < PIN_FREEDOM && pinBlock[i * 2] === 0 && pinBlock[i * 2 + 1] === 0) {
    pinBlock[i * 2] = nx;
    pinBlock[i * 2 + 1] = nz;
  }
  return Math.max(largest, pushA, pushB);
}

// Resolves contact between the cars after their own moves. `previous` holds each car as it started the tick,
// `impacts` its wall impact so far, replaced by a car's when that is harder. Cars that don't touch are not changed.
export function resolveCarContacts(
  cars: (Car | null)[],
  previous: (Car | null)[],
  impacts: (Impact | null)[],
  colliders: Collider[],
  settings: CarSettings,
): void {
  let close = false;
  for (let i = 0; i < MAX_PLAYERS; i++) {
    const a = cars[i];
    for (let j = i + 1; j < MAX_PLAYERS; j++) {
      const b = cars[j];
      const near = !!a && !!b && Math.abs(a.x - b.x) < CONTACT_RANGE && Math.abs(a.z - b.z) < CONTACT_RANGE;
      pairs[i * MAX_PLAYERS + j] = near ? 1 : 0;
      close ||= near;
    }
  }
  if (!close) return;

  // An overlap a close pair started with beyond what pushing leaves is left to it, less CONTACT_EASE.
  wallBlock.fill(0);
  pinBlock.fill(0);
  for (let i = 0; i < MAX_PLAYERS; i++) {
    nearbyBuilt[i] = 0;
    const was = previous[i];
    if (!was) continue;
    forwardX[i] = -sin(was.heading);
    forwardZ[i] = -cos(was.heading);
  }
  for (let i = 0; i < MAX_PLAYERS; i++) {
    for (let j = i + 1; j < MAX_PLAYERS; j++) {
      const k = i * MAX_PLAYERS + j;
      if (!pairs[k]) continue;
      const a = previous[i]!;
      const b = previous[j]!;
      started[k] = overlap(a.x, a.z, forwardX[i]!, forwardZ[i]!, b.x, b.z, forwardX[j]!, forwardZ[j]!);
      allowed[k] = started[k]! > CONTACT_EASE_FROM ? started[k]! - CONTACT_EASE : 0;
    }
  }
  for (let i = 0; i < MAX_PLAYERS; i++) {
    const car = cars[i];
    if (!car) continue;
    forwardX[i] = -sin(car.heading);
    forwardZ[i] = -cos(car.heading);
    ownX[i] = car.x;
    ownZ[i] = car.z;
  }

  for (let pass = 0; pass < CONTACT_PASSES; pass++) {
    let changed = false;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const car = cars[i];
      moved[i] = 0;
      if (!car) continue;
      fromX[i] = car.x;
      fromZ[i] = car.z;
    }
    for (let sweep = 0; sweep < CONTACT_SWEEPS; sweep++) {
      let largest = 0;
      const backwards = sweep % 2 === 1;
      for (let n = 0; n < MAX_PLAYERS; n++) {
        const i = backwards ? MAX_PLAYERS - 1 - n : n;
        for (let m = backwards ? MAX_PLAYERS - 1 : i + 1; backwards ? m > i : m < MAX_PLAYERS; backwards ? m-- : m++) {
          if (!pairs[i * MAX_PLAYERS + m]) continue;
          largest = Math.max(largest, resolvePair(cars, i, m, impacts, settings.topSpeed));
        }
      }
      if (largest > 0) changed = true;
      if (largest <= SWEEP_TOLERANCE) break;
    }
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!moved[i]) continue;
      const car = cars[i]!;
      const pushedX = car.x;
      const pushedZ = car.z;
      const wall = collideCar(car, fromX[i]!, fromZ[i]!, car.heading, nearbyColliders(i, colliders, fromX[i]!, fromZ[i]!, car.x, car.z), settings);
      if (wall) harder(impacts, i, wall.speed, wall.normalX, wall.normalZ);
      const backX = car.x - pushedX;
      const backZ = car.z - pushedZ;
      const back = Math.sqrt(backX * backX + backZ * backZ);
      if (back > 0) {
        wallBlock[i * 2] = backX / back;
        wallBlock[i * 2 + 1] = backZ / back;
      }
    }
    if (!changed) break;
  }
  holdUnparted(cars, previous, impacts, colliders, settings);
}

// Pairs the passes couldn't part (deeper than CONTACT_HOLD_FROM and deeper than they started the tick): the car whose
// own move took it deeper, measured against where the other car started the tick, gives way; both only when neither
// did so alone. A car giving way first loses only its turn: its move is walked again on the heading it started the
// tick with, as single player refuses a turn that doesn't fit. If that still takes it deeper it goes back to where it
// started, losing its speed along the move it didn't make. Rounds repeat until no such pair is left; a round's
// decisions are all taken before any is applied, so slot order doesn't matter, and every car gives way at most twice.
function holdUnparted(
  cars: (Car | null)[],
  previous: (Car | null)[],
  impacts: (Impact | null)[],
  colliders: Collider[],
  settings: CarSettings,
): void {
  stage.fill(TURNED);
  for (let round = 0; round < 2 * MAX_PLAYERS; round++) {
    giving.fill(0);
    let any = false;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      for (let j = i + 1; j < MAX_PLAYERS; j++) {
        const k = i * MAX_PLAYERS + j;
        if (!pairs[k]) continue;
        const a = cars[i]!;
        const b = cars[j]!;
        const depth = overlap(a.x, a.z, forwardX[i]!, forwardZ[i]!, b.x, b.z, forwardX[j]!, forwardZ[j]!);
        const allowed = Math.max(CONTACT_HOLD_FROM, started[k]!);
        if (depth <= allowed) continue;
        const wasA = previous[i]!;
        const wasB = previous[j]!;
        let giveA = stage[i]! < BACK && overlap(a.x, a.z, forwardX[i]!, forwardZ[i]!, wasB.x, wasB.z, -sin(wasB.heading), -cos(wasB.heading)) > allowed;
        let giveB = stage[j]! < BACK && overlap(wasA.x, wasA.z, -sin(wasA.heading), -cos(wasA.heading), b.x, b.z, forwardX[j]!, forwardZ[j]!) > allowed;
        if (!giveA && !giveB) {
          giveA = stage[i]! < BACK;
          giveB = stage[j]! < BACK;
        }
        if (giveA) giving[i] = 1;
        if (giveB) giving[j] = 1;
        any ||= giveA || giveB;
      }
    }
    if (!any) return;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (giving[i]) giveWay(i, cars[i]!, previous[i]!, impacts, colliders, settings);
    }
  }
}

// How many times cars have given way since the module loaded, for tests to see that a scene reached it; not state.
let giveWays = 0;
export function giveWayCount(): number {
  return giveWays;
}

function giveWay(i: number, car: Car, was: Car, impacts: (Impact | null)[], colliders: Collider[], settings: CarSettings): void {
  giveWays++;
  if (stage[i] === TURNED && car.heading !== was.heading) {
    // The move without its turn, straight on along the heading it kept: its sideways speed, which carried it towards
    // the other car, goes; that and what the walls make of the move are its impact, no crash.
    stage[i] = STRAIGHT;
    const fx = -sin(was.heading);
    const fz = -cos(was.heading);
    const along = (ownX[i]! - was.x) * fx + (ownZ[i]! - was.z) * fz;
    const speed = car.velocityX * fx + car.velocityZ * fz;
    const sideX = car.velocityX - fx * speed;
    const sideZ = car.velocityZ - fz * speed;
    const side = Math.sqrt(sideX * sideX + sideZ * sideZ);
    car.heading = was.heading;
    car.velocityX = fx * speed;
    car.velocityZ = fz * speed;
    car.x = was.x + fx * along;
    car.z = was.z + fz * along;
    const wall = collideCar(car, was.x, was.z, was.heading, nearbyColliders(i, colliders, was.x, was.z, car.x, car.z), settings);
    impacts[i] = side > 0 && (!wall || side > wall.speed) ? { speed: side, normalX: -sideX / side, normalZ: -sideZ / side } : wall;
  } else {
    stage[i] = BACK;
    impacts[i] = null;
    // The move it doesn't make points back to where it started: its speed that way goes, as against a wall.
    const backX = was.x - ownX[i]!;
    const backZ = was.z - ownZ[i]!;
    const back = Math.sqrt(backX * backX + backZ * backZ);
    if (back > 0) {
      const into = (car.velocityX * backX + car.velocityZ * backZ) / back;
      if (into < 0) {
        car.velocityX -= (into * backX) / back;
        car.velocityZ -= (into * backZ) / back;
        impacts[i] = { speed: -into, normalX: backX / back, normalZ: backZ / back };
      }
    }
    car.x = was.x;
    car.z = was.z;
    car.heading = was.heading;
  }
  forwardX[i] = -sin(car.heading);
  forwardZ[i] = -cos(car.heading);
}

// How deep two cars overlap as the step sees it, in metres; negative: the gap between them.
export function carsOverlap(a: Car, b: Car): number {
  return overlap(a.x, a.z, -sin(a.heading), -cos(a.heading), b.x, b.z, -sin(b.heading), -cos(b.heading));
}
