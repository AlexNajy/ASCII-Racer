import { blendCars, type Car } from '../game/car.ts';
import { CAR_SHAPES, carVertices, type CarShape } from './models/car.ts';
import { FLOATS_PER_VERTEX } from './shapes.ts';
import { CAR_COLORS, carColor, type CarColor } from './models/palettes.ts';

// The other players' cars in a lobby, as drawn: each occupied slot but the player's, with its member's garage car,
// between the last two ticks. Drawing only: the lobby world is read, never changed.

export interface LobbyCars {
  cars: readonly (Car | null)[]; // by slot
  previousCars: readonly (Car | null)[];
  slots: readonly (string | null)[]; // the peer in each slot
}

export interface CarLook {
  peer: string;
  nickname: string;
  shape: CarShape;
  color: string; // a CAR_COLORS id
}

export interface OtherCar {
  slot: number;
  car: Car; // blended
  shape: CarShape;
  color: CarColor;
  nickname: string | null; // null while its member isn't known here yet
  height: number; // m, the top of its shape
}

// The top of each shape, from its model; the same in every colour.
const heights = new Map<CarShape, number>();
function topOf(vertices: readonly number[]): number {
  let height = 0;
  for (let i = 1; i < vertices.length; i += FLOATS_PER_VERTEX) height = Math.max(height, vertices[i]);
  return height;
}

// A look's model. The first of a shape also gives its height, so the shape isn't built again for that.
export function lookVertices(shape: CarShape, color: CarColor): number[] {
  const vertices = carVertices(shape, color);
  if (!heights.has(shape)) heights.set(shape, topOf(vertices));
  return vertices;
}

export function carHeight(shape: CarShape): number {
  if (!heights.has(shape)) lookVertices(shape, CAR_COLORS[0]);
  return heights.get(shape)!;
}

export const DEFAULT_SHAPE: CarShape = CAR_SHAPES[0];

export function otherCars(lobby: LobbyCars, members: readonly CarLook[], ownSlot: number, fraction: number): OtherCar[] {
  const others: OtherCar[] = [];
  lobby.cars.forEach((car, slot) => {
    if (!car || slot === ownSlot) return;
    const peer = lobby.slots[slot];
    const member = peer ? members.find((m) => m.peer === peer) : undefined;
    const shape = member?.shape ?? DEFAULT_SHAPE;
    others.push({
      slot,
      car: blendCars(lobby.previousCars[slot] ?? car, car, fraction),
      shape,
      height: carHeight(shape),
      color: member ? carColor(member.color) : CAR_COLORS[0],
      nickname: member?.nickname ?? null,
    });
  });
  return others;
}

// A guest's replay moves other cars to where their real inputs put them; drawn, the jump is eased out over a few
// frames instead. Drawing only.
export const CORRECTION_SECONDS = 0.1; // time constant of the ease
export const CORRECTION_SNAP = 10; // m: a correction this large is drawn at once
const CORRECTION_GONE = 0.001; // m and rad: below this an offset is dropped

export class CarCorrections {
  private readonly offsets = new Map<number, { x: number; z: number; heading: number }>();

  // The car in `slot` jumped by this much (where it was drawn minus where it is now).
  add(slot: number, dx: number, dz: number, heading: number): void {
    const offset = this.offsets.get(slot) ?? { x: 0, z: 0, heading: 0 };
    offset.x += dx;
    offset.z += dz;
    offset.heading += heading;
    if (Math.hypot(offset.x, offset.z) > CORRECTION_SNAP) this.offsets.delete(slot);
    else this.offsets.set(slot, offset);
  }

  // Eases every offset by `seconds` and adds it to the drawn cars; slots with no car lose theirs.
  apply(others: OtherCar[], seconds: number): void {
    if (this.offsets.size === 0) return;
    const keep = Math.exp(-seconds / CORRECTION_SECONDS);
    for (const [slot, offset] of this.offsets) {
      offset.x *= keep;
      offset.z *= keep;
      offset.heading *= keep;
      const other = others.find((car) => car.slot === slot);
      if (!other || Math.max(Math.abs(offset.x), Math.abs(offset.z), Math.abs(offset.heading)) < CORRECTION_GONE) {
        this.offsets.delete(slot);
        continue;
      }
      other.car = { ...other.car, x: other.car.x + offset.x, z: other.car.z + offset.z, heading: other.car.heading + offset.heading };
    }
  }

  // The slot's car left or another joined it.
  forget(slot: number): void {
    this.offsets.delete(slot);
  }

  clear(): void {
    this.offsets.clear();
  }
}

export function lookKey(shape: CarShape, color: CarColor): string {
  return `${shape} ${color.id}`;
}

// One mesh per (shape, colour) pair in use: built by `prepare` or the first time a car needs it, kept while a car or a
// kept look does, released by `retain` once none does, and all at `clear`.
export class CarMeshCache<M> {
  private readonly meshes = new Map<string, M>();
  private readonly build: (shape: CarShape, color: CarColor) => M;
  private readonly release: (mesh: M) => void;

  constructor(build: (shape: CarShape, color: CarColor) => M, release: (mesh: M) => void) {
    this.build = build;
    this.release = release;
  }

  get size(): number {
    return this.meshes.size;
  }

  get(shape: CarShape, color: CarColor): M {
    const key = lookKey(shape, color);
    let mesh = this.meshes.get(key);
    if (mesh === undefined) {
      mesh = this.build(shape, color);
      this.meshes.set(key, mesh);
    }
    return mesh;
  }

  // Builds the first of `looks` not built yet; false when all are. One a frame keeps a lobby filling up smooth.
  prepare(looks: readonly { shape: CarShape; color: CarColor }[]): boolean {
    for (const { shape, color } of looks) {
      if (this.meshes.has(lookKey(shape, color))) continue;
      this.get(shape, color);
      return true;
    }
    return false;
  }

  // Releases every mesh no car in `cars` and none of `kept` uses.
  retain(cars: readonly { shape: CarShape; color: CarColor }[], kept: readonly { shape: CarShape; color: CarColor }[] = []): void {
    const used = new Set([...cars, ...kept].map(({ shape, color }) => lookKey(shape, color)));
    for (const [key, mesh] of this.meshes) {
      if (used.has(key)) continue;
      this.release(mesh);
      this.meshes.delete(key);
    }
  }

  clear(): void {
    this.retain([]);
  }
}
