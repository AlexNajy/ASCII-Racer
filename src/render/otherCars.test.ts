import { describe, expect, it } from 'vitest';
import { createCar } from '../game/car.ts';
import { MAX_CAR_HEIGHT } from './models/car.ts';
import { carColor } from './models/palettes.ts';
import { CarMeshCache, carHeight, DEFAULT_SHAPE, otherCars, type CarLook } from './otherCars.ts';

const PEERS = ['00000000000000a0', '00000000000000a1', '00000000000000a2'];
const members: CarLook[] = [
  { peer: PEERS[0], nickname: 'me', shape: 'coupe', color: 'ember' },
  { peer: PEERS[1], nickname: 'Kat', shape: 'van', color: 'teal' },
];

describe('otherCars', () => {
  const cars = [createCar(0, 0, 0), createCar(10, 0, 0), null, createCar(20, -4, 1)];
  const previousCars = [createCar(0, 2, 0), createCar(10, 2, 0), null, null];
  const slots = [PEERS[0], PEERS[1], null, PEERS[2]];

  it('gives every occupied slot but the own, with its member garage car or the default one while unknown', () => {
    const others = otherCars({ cars, previousCars, slots }, members, 0, 1);
    expect(others.map(({ slot }) => slot)).toEqual([1, 3]);
    expect(others[0]).toMatchObject({ shape: 'van', color: carColor('teal'), nickname: 'Kat' });
    expect(others[1]).toMatchObject({ shape: DEFAULT_SHAPE, color: carColor('ember'), nickname: null });
    expect(others[0].height).toBe(carHeight('van'));
  });

  it('draws each car between its last two ticks', () => {
    const [kat] = otherCars({ cars, previousCars, slots }, members, 0, 0.25);
    expect(kat.car.z).toBeCloseTo(1.5);
    const [, unknown] = otherCars({ cars, previousCars, slots }, members, 0, 0.25);
    expect(unknown.car).toMatchObject({ x: 20, z: -4 });
  });

  it('draws every car when the player has no slot', () => {
    expect(otherCars({ cars, previousCars, slots }, members, -1, 1).map(({ slot }) => slot)).toEqual([0, 1, 3]);
  });
});

describe('carHeight', () => {
  it('is the top of each shape, the van tallest, none over MAX_CAR_HEIGHT', () => {
    for (const shape of ['coupe', 'hatchback', 'pickup', 'van', 'wedge'] as const) {
      expect(carHeight(shape)).toBeGreaterThan(1);
      expect(carHeight(shape)).toBeLessThanOrEqual(MAX_CAR_HEIGHT);
    }
    expect(carHeight('van')).toBeGreaterThan(carHeight('coupe'));
  });
});

describe('CarMeshCache', () => {
  function cache() {
    const built: string[] = [];
    const released: string[] = [];
    const meshes = new CarMeshCache<string>(
      (shape, color) => {
        built.push(`${shape} ${color.id}`);
        return `${shape} ${color.id} #${built.length}`;
      },
      (mesh) => released.push(mesh),
    );
    return { meshes, built, released };
  }

  it('builds one mesh per shape and colour pair and reuses it', () => {
    const { meshes, built } = cache();
    const a = meshes.get('van', carColor('teal'));
    expect(meshes.get('van', carColor('teal'))).toBe(a);
    meshes.get('van', carColor('rose'));
    meshes.get('coupe', carColor('teal'));
    expect(built).toEqual(['van teal', 'van rose', 'coupe teal']);
    expect(meshes.size).toBe(3);
  });

  it('releases the meshes no car uses, and all of them on leaving', () => {
    const { meshes, built, released } = cache();
    const teal = { shape: 'van' as const, color: carColor('teal') };
    const rose = { shape: 'van' as const, color: carColor('rose') };
    meshes.get(teal.shape, teal.color);
    meshes.get(rose.shape, rose.color);
    meshes.retain([teal, teal]);
    expect(released).toEqual(['van rose #2']);
    expect(meshes.size).toBe(1);
    meshes.get(teal.shape, teal.color);
    expect(built).toHaveLength(2);
    meshes.clear();
    expect(released).toEqual(['van rose #2', 'van teal #1']);
    expect(meshes.size).toBe(0);
  });
});
