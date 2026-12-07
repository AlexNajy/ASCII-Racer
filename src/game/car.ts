import type { CarInput } from './carInput.ts';
import { TICK_SECONDS } from './clock.ts';
import type { Rect } from './city.ts';
import { collidersIn, pushOutOfRect, type Collider } from './collision.ts';
import { atan2, cos, hypot, sin } from '../math/deterministic.ts';

// Collision box, metres.
export const CAR_LENGTH = 4.5;
export const CAR_WIDTH = 1.8;
export const CAR_HEIGHT = 1.4;

export interface CarSettings {
  acceleration: number; // m/s², from standstill
  topSpeed: number; // m/s
  coastDecel: number; // m/s², no pedal
  turnSpeed: number; // radians/s at full steer, not drifting
  driftTurnSpeed: number; // radians/s at full steer
  // How fast the velocity's direction catches up with the nose, per second (higher is tighter).
  driftFollow: number; // while drifting, so the car slides
  gripFollow: number; // otherwise
  tractionTime: number; // s, to blend fully between gripping and sliding
  // After the drift button is released the car slides on until its sideways speed drops below this.
  regripSpeed: number; // m/s
  // Rubber sliding on asphalt slows the whole car, at full strength when fully sideways.
  slipDecel: number; // m/s²
  fullTurnSpeed: number; // m/s, turning grows from nothing at standstill to full at this speed
  wallBounce: number; // share of the speed into a wall that comes back out, 0 to 1
}

export const DEFAULT_CAR_SETTINGS: CarSettings = {
  acceleration: 10,
  topSpeed: 32,
  coastDecel: 4,
  turnSpeed: 0.6,
  driftTurnSpeed: 2,
  driftFollow: 2,
  gripFollow: 20,
  tractionTime: 0.3,
  regripSpeed: 1.5,
  slipDecel: 16,
  fullTurnSpeed: 5,
  wallBounce: 0.2,
};

// Heading uses the camera's yaw convention: 0 faces -Z, positive turns left. Radians.
export interface Car {
  x: number;
  z: number;
  heading: number;
  velocityX: number; // m/s, world space
  velocityZ: number;
  drifting: boolean;
  traction: number; // 0 sliding to 1 gripping, eases towards the drift state
}

export function createCar(x: number, z: number, heading: number): Car {
  return { x, z, heading, velocityX: 0, velocityZ: 0, drifting: false, traction: 1 };
}

// The car part of the way (0 to 1) from `from` to `to`, for drawing between two ticks.
export function blendCars(from: Car, to: Car, share: number): Car {
  const blend = (a: number, b: number) => a + (b - a) * share;
  return {
    ...to,
    x: blend(from.x, to.x),
    z: blend(from.z, to.z),
    heading: from.heading + wrapAngle(to.heading - from.heading) * share,
    velocityX: blend(from.velocityX, to.velocityX),
    velocityZ: blend(from.velocityZ, to.velocityZ),
  };
}

// Clamped at 0 so slowing down never pushes the other way.
function slowDown(speed: number, decel: number): number {
  return Math.sign(speed) * Math.max(0, Math.abs(speed) - decel * TICK_SECONDS);
}

function forward(heading: number): [number, number] {
  return [-sin(heading), -cos(heading)];
}

export function wrapAngle(angle: number): number {
  return angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI));
}

// Same turn as adding `angle` to a heading.
function rotate(x: number, z: number, angle: number): [number, number] {
  const c = cos(angle);
  const s = sin(angle);
  return [x * c + z * s, z * c - x * s];
}

export function stepCar(car: Car, input: CarInput, settings: CarSettings): void {
  let [forwardX, forwardZ] = forward(car.heading);
  let speed = car.velocityX * forwardX + car.velocityZ * forwardZ; // negative when reversing

  // Traction eases towards the drift state, so every switch between gripping and sliding blends.
  const tractionStep = TICK_SECONDS / settings.tractionTime;
  const tractionTarget = car.drifting ? 0 : 1;
  car.traction += Math.max(-tractionStep, Math.min(tractionStep, tractionTarget - car.traction));
  const mix = (sliding: number, gripping: number) => sliding + (gripping - sliding) * car.traction;

  // Only the nose turns here; the velocity catches up below.
  const turnSpeed = mix(settings.driftTurnSpeed, settings.turnSpeed);
  // Negative when reversing, which flips the steering like a real car.
  const turnFactor = Math.max(-1, Math.min(1, speed / settings.fullTurnSpeed));
  car.heading += input.steer * turnSpeed * turnFactor * TICK_SECONDS;

  // Rotate the velocity part of the way towards the nose (or the tail when reversing), keeping its speed.
  const travelHeading = atan2(-car.velocityX, -car.velocityZ);
  const targetHeading = speed < 0 ? car.heading + Math.PI : car.heading;
  const follow = mix(settings.driftFollow, settings.gripFollow);
  const lag = wrapAngle(targetHeading - travelHeading);
  [car.velocityX, car.velocityZ] = rotate(car.velocityX, car.velocityZ, lag * Math.min(1, follow * TICK_SECONDS));

  // The pedals only change the forward part of the velocity; the sideways part is the slide.
  [forwardX, forwardZ] = forward(car.heading);
  const rightX = -forwardZ; // forward turned a quarter clockwise seen from above
  const rightZ = forwardX;
  speed = car.velocityX * forwardX + car.velocityZ * forwardZ;
  let sideways = car.velocityX * rightX + car.velocityZ * rightZ;

  const before = hypot(speed, sideways);
  const slip = before > 0 ? (Math.abs(sideways) / before) * (1 - car.traction) : 0; // 0 gripping or straight, 1 fully sideways

  const pedal = input.throttle - input.brake; // -1 to 1
  if (pedal === 0) speed = slowDown(speed, settings.coastDecel);
  else {
    // Fades to 0 as the car nears top speed in the pedal's direction.
    const falloff = 1 - (pedal * speed) / settings.topSpeed;
    // Sliding tyres can't put all the power down, so the rubber always wins and the slide dies out.
    speed += pedal * settings.acceleration * falloff * (1 - slip) * TICK_SECONDS;
  }

  const total = hypot(speed, sideways);
  if (total > 0) {
    const scale = slowDown(total, settings.slipDecel * slip) / total;
    speed *= scale;
    sideways *= scale;
  }

  // Pressing drift starts it at once; releasing only ends it once the slide has died down.
  if (input.drift) car.drifting = true;
  else if (Math.abs(sideways) < settings.regripSpeed) car.drifting = false;

  car.velocityX = forwardX * speed + rightX * sideways;
  car.velocityZ = forwardZ * speed + rightZ * sideways;
  car.x += car.velocityX * TICK_SECONDS;
  car.z += car.velocityZ * TICK_SECONDS;
}

// Seen from above the car is a capsule as wide as it: a circle swept along the centre line, its round ends
// reaching the nose and tail, so they glance off corners instead of catching on them. Being convex it has
// no notch a pole can hook into, so a car pressed between a pole and a wall can always slide out one way.
export const COLLISION_RADIUS = CAR_WIDTH / 2;
export const COLLISION_REACH = (CAR_LENGTH - CAR_WIDTH) / 2; // from the centre to the end circles' centres
// The tick's move is resolved in steps no longer than this, so nothing thin is skipped past or squeezed through.
export const MAX_COLLISION_STEP = 0.1; // m
// Pushing out of one collider can push into another; each step repeats until clear or this many passes.
export const COLLISION_PASSES = 4;
// A step that leaves the car deeper than this inside a collider doesn't fit, so the car doesn't make it.
export const FIT_TOLERANCE = 1e-3; // m
// Colliders further than this from the tick's move can't be reached by the car.
export const NEARBY_MARGIN = CAR_LENGTH; // m
// Colliders this close are taken to touch, so a wall cut into pieces has no corners at its seams.
export const SEAM_GAP = 1e-3; // m

// How hard the car hit something this tick: the speed it had into the wall, and the wall's outward direction.
export interface Impact {
  speed: number; // m/s
  normalX: number;
  normalZ: number;
}

// The point of the segment from (ax, az) to (bx, bz) nearest the rectangle, seen from above: the nearest pair
// is an end of the segment or the segment's nearest point to a corner. The rectangle's centre covers a segment
// running right through it.
function nearestOnSegment(ax: number, az: number, bx: number, bz: number, rect: Rect): [number, number] {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSquared = dx * dx + dz * dz;
  const along = (px: number, pz: number) => Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / lengthSquared));
  const candidates = [
    0,
    1,
    along(rect.minX, rect.minZ),
    along(rect.maxX, rect.minZ),
    along(rect.minX, rect.maxZ),
    along(rect.maxX, rect.maxZ),
    along((rect.minX + rect.maxX) / 2, (rect.minZ + rect.maxZ) / 2),
  ];
  let bestX = ax;
  let bestZ = az;
  let best = Infinity;
  for (const t of candidates) {
    const x = ax + dx * t;
    const z = az + dz * t;
    const outX = x - Math.min(Math.max(x, rect.minX), rect.maxX);
    const outZ = z - Math.min(Math.max(z, rect.minZ), rect.maxZ);
    const distanceSquared = outX * outX + outZ * outZ;
    if (distanceSquared < best) {
      best = distanceSquared;
      bestX = x;
      bestZ = z;
    }
  }
  return [bestX, bestZ];
}

function covers(colliders: Collider[], x: number, z: number): Rect | null {
  let found: Rect | null = null;
  for (const { rect } of colliders) {
    if (x >= rect.minX && x <= rect.maxX && z >= rect.minZ && z <= rect.maxZ) found = rect;
  }
  return found;
}

// The rectangle to push the segment out of, and the segment's point nearest it. Where that point lies past a
// corner and a touching neighbour carries the face on beyond it, the rectangle is stretched over the neighbour,
// so a flat wall made of several colliders pushes straight out like one, never off a seam.
function faceOf(ax: number, az: number, bx: number, bz: number, rect: Rect, colliders: Collider[]): [Rect, number, number] {
  let [nearX, nearZ] = nearestOnSegment(ax, az, bx, bz, rect);
  for (let i = 0; i < colliders.length; i++) {
    const sideX = nearX < rect.minX ? -1 : nearX > rect.maxX ? 1 : 0;
    const sideZ = nearZ < rect.minZ ? -1 : nearZ > rect.maxZ ? 1 : 0;
    if (sideX === 0 || sideZ === 0) break;
    const cornerX = sideX < 0 ? rect.minX : rect.maxX;
    const cornerZ = sideZ < 0 ? rect.minZ : rect.maxZ;
    // Just past the corner along each face, inside the face line.
    const alongX = covers(colliders, cornerX + sideX * SEAM_GAP, cornerZ - sideZ * SEAM_GAP);
    const alongZ = covers(colliders, cornerX - sideX * SEAM_GAP, cornerZ + sideZ * SEAM_GAP);
    if (alongX && !alongZ) {
      rect = sideX < 0 ? { ...rect, minX: alongX.minX } : { ...rect, maxX: alongX.maxX };
    } else if (alongZ && !alongX) {
      rect = sideZ < 0 ? { ...rect, minZ: alongZ.minZ } : { ...rect, maxZ: alongZ.maxZ };
    } else {
      break;
    }
    [nearX, nearZ] = nearestOnSegment(ax, az, bx, bz, rect);
  }
  return [rect, nearX, nearZ];
}

// Whether the capsule centred on (x, z) is inside no collider by more than FIT_TOLERANCE.
function fits(x: number, z: number, reachX: number, reachZ: number, colliders: Collider[]): boolean {
  for (const { rect } of colliders) {
    const [nearX, nearZ] = nearestOnSegment(x - reachX, z - reachZ, x + reachX, z + reachZ, rect);
    const [outX, outZ] = pushOutOfRect(nearX, nearZ, COLLISION_RADIUS, rect);
    const dx = outX - nearX;
    const dz = outZ - nearZ;
    if (dx * dx + dz * dz > FIT_TOLERANCE * FIT_TOLERANCE) return false;
  }
  return true;
}

// Whether pushCarOut's last call left the capsule where it fits.
let pushedOut = true;

// Moves the capsule centred on (x, z) out of the colliders. Returns the new centre.
function pushCarOut(x: number, z: number, reachX: number, reachZ: number, colliders: Collider[]): [number, number] {
  pushedOut = true;
  for (let pass = 0; pass < COLLISION_PASSES; pass++) {
    let pushed = false;
    for (const collider of colliders) {
      const ax = x - reachX;
      const az = z - reachZ;
      const bx = x + reachX;
      const bz = z + reachZ;
      const [nearX, nearZ] = nearestOnSegment(ax, az, bx, bz, collider.rect);
      const [outX, outZ] = pushOutOfRect(nearX, nearZ, COLLISION_RADIUS, collider.rect);
      if (outX === nearX && outZ === nearZ) continue;
      const [rect, faceX, faceZ] = faceOf(ax, az, bx, bz, collider.rect, colliders);
      const [faceOutX, faceOutZ] = pushOutOfRect(faceX, faceZ, COLLISION_RADIUS, rect);
      x += faceOutX - faceX;
      z += faceOutZ - faceZ;
      pushed = true;
    }
    if (!pushed) return [x, z];
  }
  // Every pass still pushed: pushes from opposite sides may be cancelling.
  pushedOut = fits(x, z, reachX, reachZ, colliders);
  return [x, z];
}

// The point `step` steps of `steps` along the move from `from` to `end`, on one axis.
function alongMove(from: number, end: number, step: number, steps: number): number {
  return step === steps ? end : from + ((end - from) * step) / steps;
}

// Where walkMove stopped: its push so far, and how many steps fitted.
let walkPushX = 0;
let walkPushZ = 0;

// Walks the move in `steps` steps with the capsule along (reachX, reachZ), pushing each step clear of the colliders.
// With `hold` it stops before the first step it can't clear. Returns the steps done.
function walkMove(
  fromX: number,
  fromZ: number,
  endX: number,
  endZ: number,
  steps: number,
  reachX: number,
  reachZ: number,
  colliders: Collider[],
  hold: boolean,
): number {
  // The pushes add up separately, so a move that hits nothing ends exactly where stepCar put it.
  let pushX = 0;
  let pushZ = 0;
  walkPushX = 0;
  walkPushZ = 0;
  for (let step = 1; step <= steps; step++) {
    const x = alongMove(fromX, endX, step, steps) + pushX;
    const z = alongMove(fromZ, endZ, step, steps) + pushZ;
    const [outX, outZ] = pushCarOut(x, z, reachX, reachZ, colliders);
    if (hold && !pushedOut) return step - 1;
    pushX += outX - x;
    pushZ += outZ - z;
    walkPushX = pushX;
    walkPushZ = pushZ;
  }
  return steps;
}

const nearbyScratch: Collider[] = []; // collideCar's colliders near the move, refilled every call

// Resolves the tick's move from (fromX, fromZ, fromHeading) to where stepCar put the car. A car can't drive over
// anything solid, however low, so `top` is ignored. The car never ends inside anything: the move stops at the last
// step that fits, and a turn is not made in a tick whose move it would cut short if the move gets further without it.
export function collideCar(
  car: Car,
  fromX: number,
  fromZ: number,
  fromHeading: number,
  colliders: Collider[],
  settings: CarSettings,
): Impact | null {
  const endX = car.x;
  const endZ = car.z;
  const lowX = Math.min(fromX, endX) - NEARBY_MARGIN;
  const highX = Math.max(fromX, endX) + NEARBY_MARGIN;
  const lowZ = Math.min(fromZ, endZ) - NEARBY_MARGIN;
  const highZ = Math.max(fromZ, endZ) + NEARBY_MARGIN;
  const nearby = nearbyScratch;
  collidersIn(colliders, lowX, highX, lowZ, highZ, nearby);
  const steps = Math.max(1, Math.ceil(hypot(endX - fromX, endZ - fromZ) / MAX_COLLISION_STEP));
  let [forwardX, forwardZ] = forward(car.heading);
  let done = walkMove(fromX, fromZ, endX, endZ, steps, forwardX * COLLISION_REACH, forwardZ * COLLISION_REACH, nearby, true);
  if (done < steps && car.heading !== fromHeading) {
    // The turn cut the move short: it is not made if the move gets further without it.
    const turnedDone = done;
    const turnedPushX = walkPushX;
    const turnedPushZ = walkPushZ;
    const [straightX, straightZ] = forward(fromHeading);
    done = walkMove(fromX, fromZ, endX, endZ, steps, straightX * COLLISION_REACH, straightZ * COLLISION_REACH, nearby, true);
    if (done > turnedDone || turnedDone === 0) {
      car.heading = fromHeading;
      forwardX = straightX;
      forwardZ = straightZ;
    } else {
      done = turnedDone;
      walkPushX = turnedPushX;
      walkPushZ = turnedPushZ;
    }
  }
  const reachX = forwardX * COLLISION_REACH;
  const reachZ = forwardZ * COLLISION_REACH;
  if (done === 0 && !fits(fromX, fromZ, reachX, reachZ, nearby)) {
    // Only a car placed inside something starts the tick there: the walls push it out as far as they can.
    done = walkMove(fromX, fromZ, endX, endZ, steps, reachX, reachZ, nearby, false);
  }
  let pushX = walkPushX;
  let pushZ = walkPushZ;
  if (done < steps) {
    pushX = (done === 0 ? fromX : alongMove(fromX, endX, done, steps)) + walkPushX - endX;
    pushZ = (done === 0 ? fromZ : alongMove(fromZ, endZ, done, steps)) + walkPushZ - endZ;
  }
  car.x = endX + pushX;
  car.z = endZ + pushZ;

  // The tick's whole push, from where stepCar put the car to where it stays, points out of the wall.
  const push = hypot(pushX, pushZ);
  if (push === 0) return null;
  const normalX = pushX / push;
  const normalZ = pushZ / push;
  const into = car.velocityX * normalX + car.velocityZ * normalZ; // negative when moving into the wall
  if (into >= 0) return null;
  // Remove the speed into the wall and send some of it back; the speed along the wall is kept, so the car scrapes along.
  car.velocityX -= (1 + settings.wallBounce) * into * normalX;
  car.velocityZ -= (1 + settings.wallBounce) * into * normalZ;
  return { speed: -into, normalX, normalZ };
}
