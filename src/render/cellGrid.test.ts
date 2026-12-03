import { describe, expect, it } from 'vitest';
import { cellGrid, type CellGridInput } from './cellGrid.ts';

const BASE: CellGridInput = {
  cssWidth: 1600,
  cssHeight: 900,
  pixelRatio: 1,
  glyphSize: 6,
  supersample: 3,
  atlasColumns: 13,
  atlasRows: 40,
  maxSize: 16384,
};

describe('cellGrid', () => {
  it('gives the canvas and cells of ratio 1 as before', () => {
    expect(cellGrid(BASE)).toEqual({ canvasWidth: 1600, canvasHeight: 900, cellWidth: 6, cellHeight: 11, columns: 267, rows: 82, textColumns: 266, textRows: 81 });
  });

  it('scales canvas and cells with the ratio, the grid staying the same', () => {
    const grid = cellGrid({ ...BASE, pixelRatio: 2 });
    expect(grid).toMatchObject({ canvasWidth: 3200, canvasHeight: 1800, cellWidth: 12, cellHeight: 21 });
    expect(grid.textColumns).toBe(266);
  });

  it('rounds cells of fractional ratios to whole device pixels and floors the canvas', () => {
    expect(cellGrid({ ...BASE, pixelRatio: 1.25 })).toMatchObject({ canvasWidth: 2000, canvasHeight: 1125, cellWidth: 8, cellHeight: 13 });
    expect(cellGrid({ ...BASE, pixelRatio: 1.5 })).toMatchObject({ canvasWidth: 2400, canvasHeight: 1350, cellWidth: 9, cellHeight: 16 });
    expect(cellGrid({ ...BASE, cssWidth: 411, cssHeight: 731, pixelRatio: 2.625 })).toMatchObject({ canvasWidth: 1078, canvasHeight: 1918, cellWidth: 16, cellHeight: 28 });
  });

  it('keeps at least one device pixel per cell at the smallest zoom', () => {
    const grid = cellGrid({ ...BASE, glyphSize: 4, pixelRatio: 0.1 });
    expect(grid.cellWidth).toBe(1);
    expect(grid.cellHeight).toBe(1);
  });

  it('keeps the atlas inside the largest texture', () => {
    const grid = cellGrid({ ...BASE, glyphSize: 16, pixelRatio: 10, maxSize: 4096 });
    expect(grid.cellWidth * 13).toBeLessThanOrEqual(4096);
    expect(grid.cellHeight * 40).toBeLessThanOrEqual(4096);
    expect(grid.cellHeight).toBe(102);
  });

  it("keeps the scene's samples inside the largest renderbuffer", () => {
    const grid = cellGrid({ ...BASE, cssWidth: 6000, cssHeight: 3000, glyphSize: 4, pixelRatio: 0.25, maxSize: 4096 });
    expect(grid.columns * 3).toBeLessThanOrEqual(4096);
    expect(grid.rows * 3).toBeLessThanOrEqual(4096);
  });
});
