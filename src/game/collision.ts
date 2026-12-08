import type { Vec3 } from '../math/mat4.ts';
import { FENCE_HEIGHT } from './fences.ts';
import { CURB_HEIGHT, type Rect } from './city.ts';
import {
  STOP_SIGN_HEIGHT,
  STOP_SIGN_POLE_WIDTH,
  TRAFFIC_LIGHT_POLE_HEIGHT,
  TRAFFIC_LIGHT_POLE_WIDTH,
  WALK_POLE_HEIGHT,
  type Intersections,
} from './intersections.ts';
import { STREET_LIGHT_POLE_HEIGHT, STREET_LIGHT_POLE_WIDTH, type StreetLight } from './streetLights.ts';

// Something solid, seen from above, standing on the pavement up to `top`.
export interface Collider {
  rect: Rect;
  top: number;
  building?: boolean; // part of a building model, so props can be told apart; behaves the same
}

// Pushes a circle (centre x, z) out of a rectangle, seen from above. Returns the new centre,
// unchanged if they don't overlap. Only the overlapping part of a move is undone, so the circle slides along walls.
// Math.sqrt is exact in every browser.
export function pushOutOfRect(x: number, z: number, radius: number, rect: Rect): [number, number] {
  const closestX = Math.min(Math.max(x, rect.minX), rect.maxX);
  const closestZ = Math.min(Math.max(z, rect.minZ), rect.maxZ);
  const dx = x - closestX;
  const dz = z - closestZ;
  const distanceSquared = dx * dx + dz * dz;
  if (distanceSquared >= radius * radius) return [x, z];

  if (distanceSquared > 0) {
    const distance = Math.sqrt(distanceSquared);
    const push = (radius - distance) / distance;
    return [x + dx * push, z + dz * push];
  }

  const toMinX = x - rect.minX;
  const toMaxX = rect.maxX - x;
  const toMinZ = z - rect.minZ;
  const toMaxZ = rect.maxZ - z;
  const nearest = Math.min(toMinX, toMaxX, toMinZ, toMaxZ);
  if (nearest === toMinX) return [rect.minX - radius, z];
  if (nearest === toMaxX) return [rect.maxX + radius, z];
  if (nearest === toMinZ) return [x, rect.minZ - radius];
  return [x, rect.maxZ + radius];
}

// A square pole centred on (x, z).
function pole(x: number, z: number, width: number, height: number): Collider {
  const half = width / 2;
  return { rect: { minX: x - half, minZ: z - half, maxX: x + half, maxZ: z + half }, top: CURB_HEIGHT + height };
}

// Everything in the city the camera (later the car) can bump into. Only poles for the street furniture:
// arms, signal heads and signs hang overhead, above anything driving. Frozen, as the grid kept for it must stay true.
export function cityColliders(
  models: Collider[],
  fences: Rect[],
  streetLights: StreetLight[],
  intersections: Intersections,
): Collider[] {
  return Object.freeze([
    ...models,
    ...fences.map((rect) => ({ rect, top: CURB_HEIGHT + FENCE_HEIGHT })),
    ...streetLights.map(({ x, z }) => pole(x, z, STREET_LIGHT_POLE_WIDTH, STREET_LIGHT_POLE_HEIGHT)),
    ...intersections.trafficLights.map(({ x, z, heads }) =>
      pole(x, z, TRAFFIC_LIGHT_POLE_WIDTH, heads.length > 0 ? TRAFFIC_LIGHT_POLE_HEIGHT : WALK_POLE_HEIGHT),
    ),
    ...intersections.stopSigns.map(({ x, z }) => pole(x, z, STOP_SIGN_POLE_WIDTH, STOP_SIGN_HEIGHT)),
  ]) as Collider[];
}

// Colliders whose top is below the position are skipped, so the fly camera can pass over them.
export function pushOutOfColliders(position: Vec3, radius: number, colliders: Collider[]): void {
  for (const { rect, top } of colliders) {
    if (position[1] > top) continue;
    [position[0], position[2]] = pushOutOfRect(position[0], position[2], radius, rect);
  }
}

// How far along the segment from `from` to `to` it first enters a collider, from 0 to 1; 1 if it hits nothing.
// Colliders are boxes from the ground (y 0) up to `top`. Ones the segment starts inside are skipped.
// The nearest entry doesn't depend on the order the boxes are tried in, so the grid's cells are walked as they come.
export function segmentHit(from: Vec3, to: Vec3, colliders: Collider[]): number {
  let nearest = 1;
  const lowX = Math.min(from[0], to[0]);
  const highX = Math.max(from[0], to[0]);
  const lowZ = Math.min(from[2], to[2]);
  const highZ = Math.max(from[2], to[2]);
  const grid = colliderGrid(colliders);
  if (!grid || !visitCells(grid, lowX, highX, lowZ, highZ)) {
    for (const { rect, top } of colliders) nearest = boxEntry(from, to, rect, top, lowX, highX, lowZ, highZ, nearest);
    return nearest;
  }
  const { columns, starts, items, firstColumn, firstRow } = grid;
  for (let row = visitRow0; row <= visitRow1; row++) {
    for (let column = visitColumn0; column <= visitColumn1; column++) {
      const cell = row * columns + column;
      for (let k = starts[cell]!; k < starts[cell + 1]!; k++) {
        const i = items[k]!;
        if (Math.max(firstColumn[i]!, visitColumn0) !== column || Math.max(firstRow[i]!, visitRow0) !== row) continue;
        const { rect, top } = colliders[i]!;
        nearest = boxEntry(from, to, rect, top, lowX, highX, lowZ, highZ, nearest);
      }
    }
  }
  return nearest;
}

// segmentHit's test of one box: the smaller of `nearest` and where the segment enters the box.
function boxEntry(from: Vec3, to: Vec3, rect: Rect, top: number, lowX: number, highX: number, lowZ: number, highZ: number, nearest: number): number {
  // A box wholly to one side of the segment can't be hit (the slab test below would say so too).
  if (rect.maxX < lowX || rect.minX > highX || rect.maxZ < lowZ || rect.minZ > highZ) return nearest;
  // Slab test: on each axis the segment is between the box's two faces for one stretch of t;
  // it is inside the box where all three stretches overlap.
  let enter = 0;
  let exit = nearest;
  for (let axis = 0; axis < 3 && enter <= exit; axis++) {
    const min = axis === 0 ? rect.minX : axis === 1 ? 0 : rect.minZ;
    const max = axis === 0 ? rect.maxX : axis === 1 ? top : rect.maxZ;
    const start = from[axis];
    const delta = to[axis] - start;
    if (delta === 0) {
      if (start < min || start > max) exit = -1;
      continue;
    }
    const t1 = (min - start) / delta;
    const t2 = (max - start) / delta;
    enter = Math.max(enter, Math.min(t1, t2));
    exit = Math.min(exit, Math.max(t1, t2));
  }
  const startsInside = enter === 0;
  return enter <= exit && !startsInside ? enter : nearest;
}

// Every collider whose rect overlaps the box (lowX, highX, lowZ, highZ) with room to spare (strictly) on both axes,
// in the list's order, into `into` (emptied first).
export function collidersIn(colliders: readonly Collider[], lowX: number, highX: number, lowZ: number, highZ: number, into: Collider[]): void {
  into.length = 0;
  const grid = colliderGrid(colliders);
  if (!grid || !visitCells(grid, lowX, highX, lowZ, highZ)) {
    for (const collider of colliders) {
      const { rect } = collider;
      if (rect.maxX > lowX && rect.minX < highX && rect.maxZ > lowZ && rect.minZ < highZ) into.push(collider);
    }
    return;
  }
  const { columns, starts, items, firstColumn, firstRow } = grid;
  let count = 0;
  for (let row = visitRow0; row <= visitRow1; row++) {
    for (let column = visitColumn0; column <= visitColumn1; column++) {
      const cell = row * columns + column;
      for (let k = starts[cell]!; k < starts[cell + 1]!; k++) {
        const i = items[k]!;
        // Each collider once: in the first visited cell it lies in.
        if (Math.max(firstColumn[i]!, visitColumn0) !== column || Math.max(firstRow[i]!, visitRow0) !== row) continue;
        const { rect } = colliders[i]!;
        if (!(rect.maxX > lowX && rect.minX < highX && rect.maxZ > lowZ && rect.minZ < highZ)) continue;
        // Kept in list order (an insertion sort: a query finds a few dozen).
        let at = count++;
        while (at > 0 && hits[at - 1]! > i) {
          hits[at] = hits[at - 1]!;
          at--;
        }
        hits[at] = i;
      }
    }
  }
  for (let k = 0; k < count; k++) into.push(colliders[hits[k]!]!);
}

// A uniform grid over a frozen collider list, so a query looks only at the colliders in the cells its box touches.
// Each collider is entered in every cell its rect touches, edges included; `starts` (one per cell, plus the end)
// indexes `items`, the colliders' places in the list, in list order within a cell.
export const GRID_CELL = 16; // m
const GRID_MIN_COLLIDERS = 64; // shorter lists are scanned whole
export const GRID_MAX_CELLS = 65_536; // a list spread over more cells (a real city has under 3 000) is scanned whole
const GRID_SCAN_SHARE = 4; // a query whose box covers more than a quarter of the cells scans the whole list

export interface ColliderGrid {
  originX: number;
  originZ: number;
  columns: number;
  rows: number;
  starts: Int32Array;
  items: Int32Array;
  firstColumn: Int32Array; // per collider, the first column and row it lies in
  firstRow: Int32Array;
}

const grids = new WeakMap<readonly Collider[], ColliderGrid | null>();
const hits: number[] = []; // collidersIn's found places, reused from query to query
// The cells a query visits, set by visitCells.
let visitColumn0 = 0;
let visitColumn1 = 0;
let visitRow0 = 0;
let visitRow1 = 0;

// Floating-point subtraction and division by a positive number are monotone, and so is floor: a larger coordinate
// never falls in an earlier cell. That is what makes a box's cells meet the cells of every rect it touches.
function cellOf(value: number, origin: number): number {
  return Math.floor((value - origin) / GRID_CELL);
}

// The grid for a list, built on its first query; null for a list that is scanned whole (short, not frozen so it may
// still change, holding a rect that isn't finite and ordered, or spread over more than GRID_MAX_CELLS cells).
export function colliderGrid(colliders: readonly Collider[]): ColliderGrid | null {
  if (colliders.length < GRID_MIN_COLLIDERS || !Object.isFrozen(colliders)) return null;
  let grid = grids.get(colliders);
  if (grid === undefined) {
    grid = buildGrid(colliders);
    grids.set(colliders, grid);
  }
  return grid;
}

function buildGrid(colliders: readonly Collider[]): ColliderGrid | null {
  let originX = Infinity;
  let originZ = Infinity;
  let farX = -Infinity;
  let farZ = -Infinity;
  for (const { rect } of colliders) {
    const { minX, minZ, maxX, maxZ } = rect;
    if (!Number.isFinite(minX) || !Number.isFinite(minZ) || !Number.isFinite(maxX) || !Number.isFinite(maxZ)) return null;
    if (!(minX <= maxX && minZ <= maxZ)) return null;
    originX = Math.min(originX, minX);
    originZ = Math.min(originZ, minZ);
    farX = Math.max(farX, maxX);
    farZ = Math.max(farZ, maxZ);
  }
  const columns = cellOf(farX, originX) + 1;
  const rows = cellOf(farZ, originZ) + 1;
  if (!(columns * rows <= GRID_MAX_CELLS)) return null;
  const firstColumn = new Int32Array(colliders.length);
  const firstRow = new Int32Array(colliders.length);
  const lastColumn = new Int32Array(colliders.length);
  const lastRow = new Int32Array(colliders.length);
  const starts = new Int32Array(columns * rows + 1);
  colliders.forEach(({ rect }, i) => {
    firstColumn[i] = cellOf(rect.minX, originX);
    lastColumn[i] = cellOf(rect.maxX, originX);
    firstRow[i] = cellOf(rect.minZ, originZ);
    lastRow[i] = cellOf(rect.maxZ, originZ);
    for (let row = firstRow[i]!; row <= lastRow[i]!; row++) {
      for (let column = firstColumn[i]!; column <= lastColumn[i]!; column++) starts[row * columns + column + 1]!++;
    }
  });
  for (let cell = 1; cell < starts.length; cell++) starts[cell]! += starts[cell - 1]!;
  const items = new Int32Array(starts[columns * rows]!);
  const filled = starts.slice(0, columns * rows);
  colliders.forEach((_, i) => {
    for (let row = firstRow[i]!; row <= lastRow[i]!; row++) {
      for (let column = firstColumn[i]!; column <= lastColumn[i]!; column++) items[filled[row * columns + column]!++] = i;
    }
  });
  return { originX, originZ, columns, rows, starts, items, firstColumn, firstRow };
}

// Sets the cells the box covers, clamped to the grid; false when the whole list is to be scanned instead: a box with
// NaN in it or inside out (the comparisons of a scan answer those), or one covering much of the grid.
// Every rect with maxX >= lowX and minX <= highX (and the same in z) lies in a visited cell: its cells are
// cellOf(minX)..cellOf(maxX), all within the grid, and cellOf(minX) <= cellOf(highX), cellOf(maxX) >= cellOf(lowX).
// An infinite bound clamps to the grid's edge; a box past the edge visits nothing, and nothing lies there.
function visitCells(grid: ColliderGrid, lowX: number, highX: number, lowZ: number, highZ: number): boolean {
  if (!(lowX <= highX && lowZ <= highZ)) return false;
  visitColumn0 = Math.max(0, cellOf(lowX, grid.originX));
  visitColumn1 = Math.min(grid.columns - 1, cellOf(highX, grid.originX));
  visitRow0 = Math.max(0, cellOf(lowZ, grid.originZ));
  visitRow1 = Math.min(grid.rows - 1, cellOf(highZ, grid.originZ));
  if (visitColumn0 > visitColumn1 || visitRow0 > visitRow1) return true;
  const cells = (visitColumn1 - visitColumn0 + 1) * (visitRow1 - visitRow0 + 1);
  return cells * GRID_SCAN_SHARE <= grid.columns * grid.rows;
}
