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

// The top of each shape, from its model.
const heights = new Map<CarShape, number>();
export function carHeight(shape: CarShape): number {
  let height = heights.get(shape);
  if (height === undefined) {
    const vertices = carVertices(shape);
    height = 0;
    for (let i = 1; i < vertices.length; i += FLOATS_PER_VERTEX) height = Math.max(height, vertices[i]);
    heights.set(shape, height);
  }
  return height;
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

export function lookKey(shape: CarShape, color: CarColor): string {
  return `${shape} ${color.id}`;
}

// One mesh per (shape, colour) pair in use: built the first time a car needs it, kept while one does, released by
// `retain` once none does, and all at `clear`.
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

  // Releases every mesh no car in `cars` uses.
  retain(cars: readonly { shape: CarShape; color: CarColor }[]): void {
    const used = new Set(cars.map(({ shape, color }) => lookKey(shape, color)));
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
