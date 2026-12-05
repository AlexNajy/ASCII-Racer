import { describe, expect, it, vi } from 'vitest';
import { CAR_SHAPES, carVertices } from './models/car.ts';
import { CAR_COLORS, carColor } from './models/palettes.ts';
import { CarMeshCache, carHeight, lookVertices } from './otherCars.ts';
import { FLOATS_PER_VERTEX } from './shapes.ts';

vi.mock('./models/car.ts', async (original) => {
  const actual = await original<typeof import('./models/car.ts')>();
  return { ...actual, carVertices: vi.fn(actual.carVertices) };
});
const builds = vi.mocked(carVertices);

function top(vertices: readonly number[]): number {
  let height = 0;
  for (let i = 1; i < vertices.length; i += FLOATS_PER_VERTEX) height = Math.max(height, vertices[i]);
  return height;
}

describe('a look built once', () => {
  it('gives a shape its height from the mesh build, and builds each look once however often it is asked', () => {
    builds.mockClear();
    const meshes = new CarMeshCache((shape, color) => lookVertices(shape, color), () => {});
    const looks = [
      { shape: 'van' as const, color: carColor('teal') },
      { shape: 'van' as const, color: carColor('rose') },
      { shape: 'wedge' as const, color: carColor('teal') },
    ];
    expect(meshes.prepare(looks)).toBe(true);
    expect(builds).toHaveBeenCalledTimes(1);
    expect(meshes.prepare(looks)).toBe(true);
    expect(meshes.prepare(looks)).toBe(true);
    expect(meshes.prepare(looks)).toBe(false);
    expect(builds).toHaveBeenCalledTimes(3);
    expect(carHeight('van')).toBe(top(meshes.get('van', carColor('teal'))));
    carHeight('wedge');
    for (const { shape, color } of looks) meshes.get(shape, color);
    expect(builds).toHaveBeenCalledTimes(3);
  });

  it('a shape is as tall in every colour', () => {
    for (const shape of CAR_SHAPES) {
      const heights = CAR_COLORS.map((color) => top(carVertices(shape, color)));
      expect(new Set(heights).size).toBe(1);
    }
  });
});

describe('CarMeshCache keeps', () => {
  it('the looks it is told to keep though no car uses them', () => {
    const released: string[] = [];
    const meshes = new CarMeshCache<string>((shape, color) => `${shape} ${color.id}`, (mesh) => released.push(mesh));
    const teal = { shape: 'van' as const, color: carColor('teal') };
    const rose = { shape: 'coupe' as const, color: carColor('rose') };
    while (meshes.prepare([teal, rose]));
    meshes.retain([], [rose]);
    expect(released).toEqual(['van teal']);
    meshes.retain([], []);
    expect(released).toEqual(['van teal', 'coupe rose']);
  });
});
