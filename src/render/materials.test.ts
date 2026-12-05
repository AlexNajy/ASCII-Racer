import { describe, expect, it } from 'vitest';
import { MATERIAL, SCATTER_SETTINGS, scatterParams } from './materials.ts';

describe('scatter parameters', () => {
  it('lays out square, patch, patchiness and smallest square in cells at each material number times 4', () => {
    const params = scatterParams();
    expect(params).toHaveLength(32 * 4);
    const { square, patch, patchiness, minCells } = SCATTER_SETTINGS.stucco!;
    const at = MATERIAL.stucco * 4;
    expect([...params.subarray(at, at + 4)]).toEqual([square, patch, patchiness, minCells].map(Math.fround));
    expect([...params.subarray(MATERIAL.default * 4, MATERIAL.default * 4 + 4)]).toEqual([0, 0, 0, 0]);
  });

  it('keeps walls on bigger squares than the ground, and every square at least a cell', () => {
    for (const settings of Object.values(SCATTER_SETTINGS)) expect(settings!.minCells).toBeGreaterThanOrEqual(1);
    expect(SCATTER_SETTINGS.stucco!.minCells).toBeGreaterThan(SCATTER_SETTINGS.grass!.minCells);
  });
});
