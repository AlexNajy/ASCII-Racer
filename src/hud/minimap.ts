import type { City } from '../game/city.ts';
import type { Route } from '../game/route.ts';
import type { TextGrid } from './textGrid.ts';

// The whole city, north (-Z) up, laid out from the road lines themselves: every road line is exactly one cell
// wide and every block the same number of cells, so roads never vanish or double on the cell lattice.
// Cells are 1.75× as tall as wide, so a block is 5 × 2 cells: (5 + 1) / (2 + 1) keeps a square city nearly square.
// Bigger cities (or smaller windows) use the next scale down; road lines stay one cell at every scale.
export interface MinimapScale {
  columns: number; // cells per block across
  rows: number; // and down
}
export const MINIMAP_SCALES: readonly MinimapScale[] = [
  { columns: 5, rows: 2 },
  { columns: 3, rows: 1 },
  { columns: 2, rows: 1 },
  { columns: 1, rows: 1 },
];
export const BLOCK_COLUMNS = MINIMAP_SCALES[0].columns;
export const BLOCK_ROWS = MINIMAP_SCALES[0].rows;
// The largest scale whose framed map is at most this share of the grid's rows is used.
export const MINIMAP_MAX_HEIGHT_SHARE = 0.45;
const PADDING_COLUMNS = 2; // between the frame and the map
const PADDING_ROWS = 1;
const FRAME_COLOR = 0x5a4a20;
const STREET_COLOR = 0x707888;
const AVENUE_COLOR = 0xc8d0e8;
const CAR_COLOR = 0xff7050;
const STREET_ACROSS = '-';
const STREET_DOWN = '|';
const AVENUE_ACROSS = '=';
const AVENUE_DOWN = 'H';
const CROSSING = '+';
const AVENUE_CROSSING = '#';
// The race's route over the roads, one bold glyph throughout so it stands out from avenues too; up to the last
// gate passed it is dimmer.
const ROUTE_COLOR = 0x40d8ff;
const ROUTE_DRIVEN_COLOR = 0x2a5868;
const ROUTE = '#';
const NEXT_GATE = { char: '@', color: 0xc0ff40 };
const UPCOMING_GATE = { char: 'o', color: 0x80a838 };
const FINISH = { char: 'F', color: 0xff99ff };
const START = { char: 'S', color: 0xd0d0d0 };
// Indexed by the heading in quarter turns: 0 faces -Z (north), positive turns left (west).
// A and V rather than ^ and v, which are too small in the font to find.
const CAR_GLYPHS = ['A', '<', 'V', '>'];
// Other players' cars in a lobby, each in its player's colour: unlike the route, the gates, the start, the finish and
// the own car's arrows.
export const OTHER_CAR_GLYPH = '*';

// One axis: world positions of the road edges and the cell positions they map to, in increasing order.
// Cell c covers [c - 0.5, c + 0.5], so road line i fills exactly cell i × (block + 1).
interface Axis {
  world: number[];
  cells: number[];
}

export interface MinimapLayout {
  scale: MinimapScale;
  columns: number; // map size in cells, without frame and padding
  rows: number;
  width: number; // panel size in cells, frame and padding included
  height: number;
  roadColumns: number[]; // the cell of each road line
  roadRows: number[];
  map: { char: string; color: number }[]; // row by row; char ' ' for blocks
  x: Axis;
  z: Axis;
}

function axis(bounds: [number, number], blockStarts: number[], blockSize: number, blockCells: number): Axis {
  const world = [bounds[0]];
  const cells = [-0.5];
  blockStarts.forEach((start, i) => {
    const roadCell = i * (blockCells + 1);
    world.push(start, start + blockSize);
    cells.push(roadCell + 0.5, roadCell + 0.5 + blockCells);
  });
  world.push(bounds[1]);
  cells.push(blockStarts.length * (blockCells + 1) + 0.5);
  return { world, cells };
}

function toCells({ world, cells }: Axis, at: number): number {
  if (at <= world[0]) return cells[0];
  for (let i = 1; i < world.length; i++) {
    if (at <= world[i]) return cells[i - 1] + ((at - world[i - 1]) / (world[i] - world[i - 1])) * (cells[i] - cells[i - 1]);
  }
  return cells[cells.length - 1];
}

export function minimapLayout(city: City, scale: MinimapScale = MINIMAP_SCALES[0]): MinimapLayout {
  const firstRow = city.blocks.filter((block) => block.row === 0);
  const firstColumn = city.blocks.filter((block) => block.column === 0);
  const blocksPerSide = firstRow.length;
  const blockSize = blocksPerSide > 0 ? firstRow[0].rect.maxX - firstRow[0].rect.minX : 0;
  const { bounds } = city;
  const x = axis([bounds.minX, bounds.maxX], firstRow.map((block) => block.rect.minX), blockSize, scale.columns);
  const z = axis([bounds.minZ, bounds.maxZ], firstColumn.map((block) => block.rect.minZ), blockSize, scale.rows);
  const roadColumns = Array.from({ length: blocksPerSide + 1 }, (_, i) => i * (scale.columns + 1));
  const roadRows = Array.from({ length: blocksPerSide + 1 }, (_, i) => i * (scale.rows + 1));
  const columns = roadColumns[blocksPerSide] + 1;
  const rows = roadRows[blocksPerSide] + 1;

  const map: { char: string; color: number }[] = [];
  for (let row = 0; row < rows; row++) {
    const rowRoad = roadRows.indexOf(row);
    for (let column = 0; column < columns; column++) {
      const columnRoad = roadColumns.indexOf(column);
      const rowAvenue = rowRoad >= 0 && city.avenues.rows.has(rowRoad);
      const columnAvenue = columnRoad >= 0 && city.avenues.columns.has(columnRoad);
      let char = ' ';
      if (rowRoad >= 0 && columnRoad >= 0) char = rowAvenue || columnAvenue ? AVENUE_CROSSING : CROSSING;
      else if (rowRoad >= 0) char = rowAvenue ? AVENUE_ACROSS : STREET_ACROSS;
      else if (columnRoad >= 0) char = columnAvenue ? AVENUE_DOWN : STREET_DOWN;
      map.push({ char, color: rowAvenue || columnAvenue ? AVENUE_COLOR : STREET_COLOR });
    }
  }
  return {
    scale,
    columns,
    rows,
    width: columns + 2 * PADDING_COLUMNS + 2,
    height: rows + 2 * PADDING_ROWS + 2,
    roadColumns,
    roadRows,
    map,
    x,
    z,
  };
}

// A world position as fractional map cells (column, row), clamped to the map. Round to get the cell.
export function minimapPosition(layout: MinimapLayout, x: number, z: number): { column: number; row: number } {
  const clamp = (value: number, last: number) => Math.min(last, Math.max(0, value));
  return { column: clamp(toCells(layout.x, x), layout.columns - 1), row: clamp(toCells(layout.z, z), layout.rows - 1) };
}

export function minimapCell(layout: MinimapLayout, x: number, z: number): { column: number; row: number } {
  const { column, row } = minimapPosition(layout, x, z);
  return { column: Math.round(column), row: Math.round(row) };
}

export function carGlyph(heading: number): string {
  const quarter = Math.round(heading / (Math.PI / 2));
  return CAR_GLYPHS[((quarter % 4) + 4) % 4];
}

export interface MapCell {
  char: string;
  color: number;
}

export interface MinimapRoute {
  route: Route;
  nextGate: number;
}

// The cells the route runs through, in driving order, one list per leg: every cell between the ends of each
// piece of the polyline (start line, junctions, finish line), both ends included.
export function routeCells(layout: MinimapLayout, route: Route): { column: number; row: number }[][] {
  const { polyline } = route;
  return route.legs.map((_, leg) => {
    const from = minimapCell(layout, polyline[leg].x, polyline[leg].z);
    const to = minimapCell(layout, polyline[leg + 1].x, polyline[leg + 1].z);
    const steps = Math.abs(to.column - from.column) + Math.abs(to.row - from.row);
    const cells: { column: number; row: number }[] = [];
    for (let i = 0; i <= steps; i++) {
      cells.push({ column: from.column + Math.sign(to.column - from.column) * i, row: from.row + Math.sign(to.row - from.row) * i });
    }
    return cells;
  });
}

// What the route puts over the map, by cell index (row × columns + column): the route line, dim up to the last
// gate passed, the upcoming gates as dots, the next gate, the finish and the start as markers.
export function routeOverlay(layout: MinimapLayout, { route, nextGate }: MinimapRoute): Map<number, MapCell> {
  const index = ({ column, row }: { column: number; row: number }) => row * layout.columns + column;
  const legs = routeCells(layout, route);
  const passed = nextGate > 0 ? route.gates[Math.min(nextGate, route.gates.length) - 1] : null;
  // Driving order of the passed gate's cell, so everything before it is dim.
  let passedOrder = -1;
  const lastOrder = new Map<number, number>();
  let order = 0;
  legs.forEach((cells, leg) => {
    const gateCell = passed && passed.leg === leg ? index(minimapCell(layout, passed.point.x, passed.point.z)) : -1;
    for (const cell of cells) {
      const i = index(cell);
      if (i === gateCell && passedOrder < 0) passedOrder = order;
      lastOrder.set(i, order++);
    }
  });
  const overlay = new Map<number, MapCell>();
  for (const [i, last] of lastOrder) overlay.set(i, { char: ROUTE, color: last < passedOrder ? ROUTE_DRIVEN_COLOR : ROUTE_COLOR });
  const mark = (x: number, z: number, cell: MapCell) => overlay.set(index(minimapCell(layout, x, z)), cell);
  const { gates, start } = route;
  // Cells shared at small scales: the next gate wins, then the finish, the start, the other gates, the route.
  for (let gate = nextGate + 1; gate < gates.length - 1; gate++) mark(gates[gate].point.x, gates[gate].point.z, UPCOMING_GATE);
  mark(start.point.x, start.point.z, START);
  const finish = gates[gates.length - 1];
  mark(finish.point.x, finish.point.z, FINISH);
  if (nextGate < gates.length - 1) mark(gates[nextGate].point.x, gates[nextGate].point.z, NEXT_GATE);
  return overlay;
}

// The layout plus what was last drawn, so a frame only touches the cells that changed: the cell the car left, the
// car's cell, and the route's cells when the next gate changes.
export interface Minimap {
  city: City;
  layout: MinimapLayout;
  drawn: {
    layout: MinimapLayout;
    grid: TextGrid;
    columns: number;
    rows: number;
    left: number;
    top: number;
    car: { column: number; row: number } | null;
    others: Map<number, MapCell>; // by cell index, as drawn
  } | null;
  route: MinimapRoute | null; // what `overlay` was made from
  overlay: Map<number, MapCell>;
}

export function createMinimap(city: City): Minimap {
  return { city, layout: minimapLayout(city), drawn: null, route: null, overlay: new Map() };
}

function panelHeight(blocksPerSide: number, scale: MinimapScale): number {
  return blocksPerSide * (scale.rows + 1) + 1 + 2 * PADDING_ROWS + 2;
}

function panelWidth(blocksPerSide: number, scale: MinimapScale): number {
  return blocksPerSide * (scale.columns + 1) + 1 + 2 * PADDING_COLUMNS + 2;
}

// The scales that fit `maxWidth` columns and that `allowed` (given the panel's width and height) accepts, largest
// first; panels of equal height keep the larger scale first. The first of them within MINIMAP_MAX_HEIGHT_SHARE of
// `rows` wins; when none is, the largest of them (the caller's `allowed` is what keeps the map from costing the
// race timer or the pre-race text their place); null when there is none, and then no map is drawn.
export function chooseMinimapScale(
  blocksPerSide: number,
  rows: number,
  maxWidth: number,
  allowed: (width: number, height: number) => boolean = () => true,
): MinimapScale | null {
  const candidates = MINIMAP_SCALES.filter(
    (scale) => panelWidth(blocksPerSide, scale) <= maxWidth && allowed(panelWidth(blocksPerSide, scale), panelHeight(blocksPerSide, scale)),
  );
  return candidates.find((scale) => panelHeight(blocksPerSide, scale) <= MINIMAP_MAX_HEIGHT_SHARE * rows) ?? candidates[0] ?? null;
}

// Picks the scale for a grid `rows` tall with `maxWidth` columns for the panel and says whether any fits. A changed
// scale makes a new layout and forgets what was drawn, so the next draw writes the whole panel.
export function fitMinimap(minimap: Minimap, rows: number, maxWidth: number, allowed?: (width: number, height: number) => boolean): boolean {
  const scale = chooseMinimapScale(minimap.city.blocks.filter((block) => block.row === 0).length, rows, maxWidth, allowed);
  if (!scale) return false;
  if (scale === minimap.layout.scale) return true;
  minimap.layout = minimapLayout(minimap.city, scale);
  minimap.drawn = null;
  minimap.route = null;
  minimap.overlay = new Map();
  return true;
}

export interface MinimapCar {
  x: number;
  z: number;
  heading: number;
}

// Another player's car: where, and its player's colour.
export interface MinimapMarker {
  x: number;
  z: number;
  color: number;
}

// The other cars' cells by cell index; of several in one cell the first in the list wins.
export function markerCells(layout: MinimapLayout, others: readonly MinimapMarker[]): Map<number, MapCell> {
  const cells = new Map<number, MapCell>();
  for (const { x, z, color } of others) {
    const { column, row } = minimapCell(layout, x, z);
    const i = row * layout.columns + column;
    if (!cells.has(i)) cells.set(i, { char: OTHER_CAR_GLYPH, color });
  }
  return cells;
}

// Draws the panel with its top left corner at (left, top). Everything is redrawn when the grid, its size or the
// place changed or the grid was cleared (the frame's corner is gone); otherwise only the cells the cars left, their
// new cells and, when the route or its next gate changed, the route cells that differ. The own car (none while the
// player has no car) is over the other cars, which are over everything else.
export function drawMinimap(
  grid: TextGrid,
  minimap: Minimap,
  left: number,
  top: number,
  car: MinimapCar | null,
  route: MinimapRoute | null = null,
  others: readonly MinimapMarker[] = [],
): void {
  const { layout } = minimap;
  const mapLeft = left + 1 + PADDING_COLUMNS;
  const mapTop = top + 1 + PADDING_ROWS;
  const drawn = minimap.drawn;
  const intact =
    drawn !== null &&
    drawn.layout === layout &&
    drawn.grid === grid &&
    drawn.columns === grid.columns &&
    drawn.rows === grid.rows &&
    drawn.left === left &&
    drawn.top === top &&
    grid.get(left, top)?.code === CROSSING.charCodeAt(0);
  const putMap = (column: number, row: number) => {
    const i = row * layout.columns + column;
    const cell = minimap.overlay.get(i) ?? layout.map[i];
    grid.put(mapLeft + column, mapTop + row, cell.char, cell.color, true);
  };
  const old = minimap.route;
  if (old?.route !== route?.route || old?.nextGate !== route?.nextGate) {
    const changed = new Set(minimap.overlay.keys());
    minimap.overlay = route ? routeOverlay(layout, route) : new Map();
    minimap.route = route && { ...route };
    if (intact) {
      for (const i of minimap.overlay.keys()) changed.add(i);
      for (const i of changed) putMap(i % layout.columns, Math.floor(i / layout.columns));
    }
  }
  if (!intact) {
    grid.box(left, top, layout.width, layout.height, FRAME_COLOR);
    for (let row = 0; row < layout.rows; row++) {
      for (let column = 0; column < layout.columns; column++) putMap(column, row);
    }
  }
  const cell = car && minimapCell(layout, car.x, car.z);
  const carIndex = cell ? cell.row * layout.columns + cell.column : -1;
  const markers = markerCells(layout, others);
  if (intact && drawn) {
    const previous = drawn.car;
    const vacated = (i: number) => i !== carIndex && !markers.has(i);
    if (previous && vacated(previous.row * layout.columns + previous.column)) putMap(previous.column, previous.row);
    for (const i of drawn.others.keys()) if (vacated(i)) putMap(i % layout.columns, Math.floor(i / layout.columns));
  }
  for (const [i, marker] of markers) {
    if (i !== carIndex) grid.put(mapLeft + (i % layout.columns), mapTop + Math.floor(i / layout.columns), marker.char, marker.color, true);
  }
  if (car && cell) grid.put(mapLeft + cell.column, mapTop + cell.row, carGlyph(car.heading), CAR_COLOR, true);
  minimap.drawn = { layout, grid, columns: grid.columns, rows: grid.rows, left, top, car: cell, others: markers };
}
