import { CURB_HEIGHT, type City, type Rect } from '../game/city.ts';
import type { Building } from '../game/buildings.ts';
import { isLotZone, lotPavements } from '../game/lots.ts';

// Where the ground is the pavement's top and where it is the road, for things that land on it (render/particles.ts).

const GROUND_CELL = 8; // m, the side of one cell of the lookup

export interface Ground {
  heightAt(x: number, z: number): number;
}

export const FLAT_GROUND: Ground = { heightAt: () => 0 };

// The raised parts of a city: every block (a lot's sidewalk and store half only), the wall's pavement and the wall.
export function pavementRects(city: City, buildings: Building[]): Rect[] {
  return [
    ...city.blocks.flatMap((block) => (isLotZone(block.zone) ? lotPavements(block, buildings) : [block.rect])),
    ...city.wallPavement,
    ...city.wall.map(({ rect }) => rect),
  ];
}

// A uniform grid over the rects, so a query reads the few rects of one cell.
export function createGround(rects: Rect[]): Ground {
  if (rects.length === 0) return FLAT_GROUND;
  const originX = Math.min(...rects.map((r) => r.minX));
  const originZ = Math.min(...rects.map((r) => r.minZ));
  const columns = Math.floor((Math.max(...rects.map((r) => r.maxX)) - originX) / GROUND_CELL) + 1;
  const rows = Math.floor((Math.max(...rects.map((r) => r.maxZ)) - originZ) / GROUND_CELL) + 1;
  const cells: Rect[][] = Array.from({ length: columns * rows }, () => []);
  for (const rect of rects) {
    const lastColumn = Math.floor((rect.maxX - originX) / GROUND_CELL);
    const lastRow = Math.floor((rect.maxZ - originZ) / GROUND_CELL);
    for (let row = Math.floor((rect.minZ - originZ) / GROUND_CELL); row <= lastRow; row++) {
      for (let column = Math.floor((rect.minX - originX) / GROUND_CELL); column <= lastColumn; column++) cells[row * columns + column]!.push(rect);
    }
  }
  return {
    heightAt(x, z) {
      const column = Math.floor((x - originX) / GROUND_CELL);
      const row = Math.floor((z - originZ) / GROUND_CELL);
      if (!(column >= 0 && column < columns && row >= 0 && row < rows)) return 0;
      for (const rect of cells[row * columns + column]!) {
        if (x >= rect.minX && x <= rect.maxX && z >= rect.minZ && z <= rect.maxZ) return CURB_HEIGHT;
      }
      return 0;
    },
  };
}
