import { describe, expect, it } from 'vitest';
import { CAR_LENGTH, CAR_WIDTH } from '../game/car.ts';
import { MAX_CAR_HEIGHT } from './models/car.ts';
import { GARAGE_CAMERA, GARAGE_TURN_TICKS, garageFieldOfView, garageFloorVertices, garageHeading } from './garage.ts';

describe('garage preview', () => {
  it('turns the car once every GARAGE_TURN_TICKS, smoothly between ticks', () => {
    expect(garageHeading(0)).toBe(0);
    expect(garageHeading(GARAGE_TURN_TICKS / 4)).toBeCloseTo(Math.PI / 2);
    expect(garageHeading(GARAGE_TURN_TICKS + 10)).toBeCloseTo(garageHeading(10));
    expect(garageHeading(10.5)).toBeGreaterThan(garageHeading(10));
    expect(garageHeading(10.5)).toBeLessThan(garageHeading(11));
  });

  it('looks down at the car from a fixed spot', () => {
    expect(GARAGE_CAMERA.pitch).toBeLessThan(0);
    expect(GARAGE_CAMERA.position[1]).toBeGreaterThan(1);
  });

  it('lays a glowing spot flat on the ground', () => {
    const floor = garageFloorVertices();
    expect(floor.length).toBeGreaterThan(0);
    for (let i = 0; i < floor.length; i += 16) {
      expect(floor[i + 1]).toBe(0);
      expect(floor[i + 9]).toBe(1);
    }
  });

  it('keeps the whole turning car in view in a window down to half as wide as tall', () => {
    const { position, pitch } = GARAGE_CAMERA;
    let widest = 0;
    for (let tick = 0; tick < GARAGE_TURN_TICKS; tick += 1) {
      const heading = garageHeading(tick);
      for (const px of [-CAR_WIDTH / 2, CAR_WIDTH / 2]) {
        for (const pz of [-CAR_LENGTH / 2, CAR_LENGTH / 2]) {
          for (const py of [0, MAX_CAR_HEIGHT]) {
            const x = px * Math.cos(heading) + pz * Math.sin(heading);
            const z = -px * Math.sin(heading) + pz * Math.cos(heading);
            const depth = (py - position[1]) * Math.sin(pitch) + (position[2] - z) * Math.cos(pitch);
            widest = Math.max(widest, Math.abs(x) / depth);
          }
        }
      }
    }
    console.log('SWEEP', widest);
    const base = (60 * Math.PI) / 180;
    for (const aspect of [0.5, 0.64, 0.8, 1]) {
      expect(Math.tan(garageFieldOfView(base, aspect) / 2) * aspect).toBeGreaterThan(widest);
    }
  });

  it('leaves the field of view alone in wide windows', () => {
    const base = (60 * Math.PI) / 180;
    expect(garageFieldOfView(base, 16 / 9)).toBe(base);
    expect(garageFieldOfView(base, 1)).toBe(base);
    expect(garageFieldOfView(base, 0.5)).toBeGreaterThan(base);
  });
});
