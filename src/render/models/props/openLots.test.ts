import { describe, expect, it } from 'vitest';
import { POND_RADIUS, POND_SIDES } from '../../../game/park.ts';
import { parkPaths } from './openLots.ts';

const RECT = { minX: -50, minZ: -40, maxX: 50, maxZ: 40 };

const MAX_OVERLAP = 0.3; // m a path may reach inside the shore, so no grass shows between path and pond

// How far inside the pond's shore a point is, negative outside. The pond has a corner on each axis and flatDisc
// goes round its corners with z = -sin.
function depthInPond(x: number, z: number): number {
  let depth = Infinity;
  for (let corner = 0; corner < POND_SIDES; corner++) {
    const a = (2 * Math.PI * corner) / POND_SIDES;
    const b = (2 * Math.PI * (corner + 1)) / POND_SIDES;
    const [ax, az, bx, bz] = [Math.cos(a) * POND_RADIUS, -Math.sin(a) * POND_RADIUS, Math.cos(b) * POND_RADIUS, -Math.sin(b) * POND_RADIUS];
    const length = Math.hypot(bx - ax, bz - az);
    depth = Math.min(depth, ((bz - az) * (x - ax) - (bx - ax) * (z - az)) / length);
  }
  return depth;
}

describe('park paths', () => {
  const paths = parkPaths(RECT);

  it('runs one from the middle of each side, none across the middle', () => {
    expect(paths).toHaveLength(4);
    const reaches = paths.map((p) => [p.minX === RECT.minX, p.maxX === RECT.maxX, p.minZ === RECT.minZ, p.maxZ === RECT.maxZ]);
    expect(reaches.filter(([a]) => a)).toHaveLength(1);
    expect(reaches.filter(([, b]) => b)).toHaveLength(1);
    expect(reaches.filter(([, , c]) => c)).toHaveLength(1);
    expect(reaches.filter(([, , , d]) => d)).toHaveLength(1);
  });

  it('tells inside the pond from outside', () => {
    expect(depthInPond(0, 0)).toBeCloseTo(POND_RADIUS * Math.cos(Math.PI / POND_SIDES));
    expect(depthInPond(0, -11)).toBeGreaterThan(0);
    expect(depthInPond(0, -13)).toBeLessThan(0);
    expect(depthInPond(1.5, -11.9)).toBeLessThan(0);
  });

  it('reaches the shore and goes no further than MAX_OVERLAP inside it', () => {
    for (const p of paths) {
      for (let x = p.minX; x <= p.maxX + 1e-9; x += (p.maxX - p.minX) / 20) {
        for (let z = p.minZ; z <= p.maxZ + 1e-9; z += (p.maxZ - p.minZ) / 20) {
          expect(depthInPond(x, z)).toBeLessThanOrEqual(MAX_OVERLAP);
        }
      }
    }
    const north = paths.find((p) => p.maxZ < 0 && p.minX > -2 && p.maxX < 2)!;
    for (const x of [north.minX, north.maxX]) expect(depthInPond(x, north.maxZ)).toBeGreaterThanOrEqual(0);
    expect(depthInPond(0, north.maxZ)).toBeGreaterThan(0);
  });
});
