import { describe, expect, it } from 'vitest';
import { createCar } from '../game/car.ts';
import { rearWheels } from './drift.ts';
import { AXLE, WHEEL_TRACK } from './models/car.ts';

describe('drift sparks', () => {
  it('come from the model\'s rear wheels', () => {
    const [left, right] = rearWheels(createCar(10, 20, 0)).sort((a, b) => a[0]! - b[0]!);
    expect(left![0]).toBeCloseTo(10 - WHEEL_TRACK);
    expect(right![0]).toBeCloseTo(10 + WHEEL_TRACK);
    expect(left![1]).toBeCloseTo(20 + AXLE);
    expect(right![1]).toBeCloseTo(20 + AXLE);
  });
});
