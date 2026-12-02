import { describe, expect, it } from 'vitest';
import { segmentHit, type Collider } from './collision.ts';
import type { Vec3 } from '../math/mat4.ts';
import { createRandom } from '../math/random.ts';

// The slab test as it was written before it stopped allocating and skipped boxes to one side, kept as the reference.
function referenceHit(from: Vec3, to: Vec3, colliders: Collider[]): number {
  let nearest = 1;
  for (const { rect, top } of colliders) {
    let enter = 0;
    let exit = nearest;
    const mins = [rect.minX, 0, rect.minZ];
    const maxes = [rect.maxX, top, rect.maxZ];
    for (let axis = 0; axis < 3 && enter <= exit; axis++) {
      const start = from[axis];
      const delta = to[axis] - start;
      if (delta === 0) {
        if (start < mins[axis] || start > maxes[axis]) exit = -1;
        continue;
      }
      const t1 = (mins[axis] - start) / delta;
      const t2 = (maxes[axis] - start) / delta;
      enter = Math.max(enter, Math.min(t1, t2));
      exit = Math.min(exit, Math.max(t1, t2));
    }
    if (enter <= exit && enter !== 0) nearest = enter;
  }
  return nearest;
}

describe('segmentHit', () => {
  it('gives exactly what the plain slab test gives, with segments along an axis and boxes touching them', () => {
    const random = createRandom(7);
    // Whole numbers on a small grid, so faces, ends and axis-parallel segments line up often.
    const coordinate = () => Math.floor(random() * 21) - 10;
    for (let round = 0; round < 2000; round++) {
      const colliders: Collider[] = Array.from({ length: 6 }, () => {
        const [x0, x1] = [coordinate(), coordinate()].sort((a, b) => a - b);
        const [z0, z1] = [coordinate(), coordinate()].sort((a, b) => a - b);
        return { rect: { minX: x0, maxX: x1 + 1, minZ: z0, maxZ: z1 + 1 }, top: 1 + Math.floor(random() * 5) };
      });
      const from: Vec3 = [coordinate(), random() * 6, coordinate()];
      const to: Vec3 = random() < 0.3 ? [from[0], random() * 6, coordinate()] : [coordinate(), random() * 6, coordinate()];
      expect(segmentHit(from, to, colliders)).toBe(referenceHit(from, to, colliders));
    }
  });
});
