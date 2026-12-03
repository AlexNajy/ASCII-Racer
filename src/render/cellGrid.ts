// The canvas and its cells from the window's CSS size, the device pixel ratio and the glyph size (CSS px of cell
// width). Cells are whole device pixels; the text grid covers only whole cells, the scene every partly shown one.
export const CELL_ASPECT = 1.75;

export interface CellGridInput {
  cssWidth: number; // the canvas's CSS size
  cssHeight: number;
  pixelRatio: number; // device px per CSS px
  glyphSize: number;
  supersample: number;
  atlasColumns: number; // the glyph atlas's size in cells
  atlasRows: number;
  maxSize: number; // the largest texture or renderbuffer side the GPU takes
}

export interface CellGrid {
  canvasWidth: number; // device px
  canvasHeight: number;
  cellWidth: number; // device px
  cellHeight: number;
  columns: number; // the scene's cells, a partly shown one at the right and top included
  rows: number;
  textColumns: number; // whole cells only
  textRows: number;
}

export function cellGrid(input: CellGridInput): CellGrid {
  const { cssWidth, cssHeight, pixelRatio, glyphSize, supersample, atlasColumns, atlasRows, maxSize } = input;
  const canvasWidth = Math.floor(cssWidth * pixelRatio);
  const canvasHeight = Math.floor(cssHeight * pixelRatio);
  // Only at sizes no browser zoom reaches on common GPUs: the atlas must fit in a texture and the scene's samples in a
  // renderbuffer, so the cell is as close to the glyph size as both allow.
  const sceneCells = Math.max(1, Math.floor(maxSize / supersample));
  const fit = (size: number, atlasCells: number, canvasSize: number) => {
    const largest = Math.max(1, Math.floor(maxSize / atlasCells));
    const smallest = Math.ceil(canvasSize / sceneCells);
    return Math.max(1, smallest, Math.min(largest, size));
  };
  const cellWidth = fit(Math.round(glyphSize * pixelRatio), atlasColumns, canvasWidth);
  const cellHeight = fit(Math.round(glyphSize * CELL_ASPECT * pixelRatio), atlasRows, canvasHeight);
  return {
    canvasWidth,
    canvasHeight,
    cellWidth,
    cellHeight,
    columns: Math.ceil(canvasWidth / cellWidth),
    rows: Math.ceil(canvasHeight / cellHeight),
    textColumns: Math.floor(canvasWidth / cellWidth),
    textRows: Math.floor(canvasHeight / cellHeight),
  };
}
