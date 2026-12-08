import { describe, expect, it } from 'vitest';
import { COLLISION_RADIUS, COLLISION_REACH, createCar } from '../game/car.ts';
import { debrisOrigin } from './debrisOrigin.ts';

// Heading 0 faces -z; a wall ahead has its normal pointing back at the car, +z.
const impact = (normalX: number, normalZ: number) => ({ speed: 10, normalX, normalZ });

describe('where crash debris starts', () => {
  const car = createCar(100, 200, 0);
  const reach = COLLISION_REACH + COLLISION_RADIUS;

  it('is at the nose in a head-on hit', () => {
    const [x, z] = debrisOrigin(car, impact(0, 1));
    expect(x).toBeCloseTo(100);
    expect(z).toBeCloseTo(200 - reach);
  });

  it('is at the tail when backing into a wall', () => {
    const [x, z] = debrisOrigin(car, impact(0, -1));
    expect(x).toBeCloseTo(100);
    expect(z).toBeCloseTo(200 + reach);
  });

  it('stays at the middle of the side in a scrape along it', () => {
    const [x, z] = debrisOrigin(car, impact(1, 0));
    expect(x).toBeCloseTo(100 - COLLISION_RADIUS);
    expect(z).toBeCloseTo(200);
  });

  it('follows the heading', () => {
    const turned = createCar(0, 0, Math.PI / 2);
    const [x, z] = debrisOrigin(turned, impact(1, 0));
    expect(x).toBeCloseTo(-reach);
    expect(z).toBeCloseTo(0);
  });

  it('slides from the middle to the end as the wall squares up', () => {
    const lean = (angle: number) => debrisOrigin(car, impact(Math.sin(angle), Math.cos(angle)))[1];
    expect(lean(0.1)).toBeLessThan(lean(Math.PI / 2 - 0.1));
  });
});
