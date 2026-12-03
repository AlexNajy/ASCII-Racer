import { TICKS_PER_SECOND } from '../game/clock.ts';
import { countdownShown, formatRaceTime, raceTicks, type Race } from '../game/race.ts';
import { blockRows, blockWidth } from './blockFont.ts';
import type { Guidance } from './guidance.ts';
import type { TextGrid } from './textGrid.ts';

// The race's part of the HUD: the timer with the checkpoint count at the top centre, the guidance to its right, out
// of the line of sight where the next gate's beam stands, and the banner (countdown, finish) under the timer. Each
// element owns a fixed rectangle and writes every cell of it once per call, blank and see-through when it has
// nothing to show, so the same state leaves the grid clean.
export const FRAME_COLOR = 0x5a4a20;
const TIMER_COLOR = 0xf0f0f0;
const COUNT_COLOR = 0xc0ff40;
const LABEL_COLOR = 0xa08040;
const TURN_COLOR = 0x40d8ff; // the route's colour on the minimap
const GATE_COLOR = 0xc0ff40;
const BEARING_COLOR = 0xff9040;
const COUNTDOWN_COLOR = 0xffd070;
const GO_COLOR = 0xc0ff40;
const FINISH_WORD_COLOR = 0xffffff;
const FINISH_TIME_COLOR = 0xff99ff;

const PADDING = 1; // cells between a frame and its contents, sides only
const TIMER_TEXT = '0:00.000';
const MAX_SHOWN_TICKS = 10 * 60 * 60 - 1; // the timer has one minutes digit: 9:59.983 at most
const TIMER_DIGITS_WIDTH = blockWidth(TIMER_TEXT);
export const TIMER_WIDTH = TIMER_DIGITS_WIDTH + 2 * PADDING + 2;
// Frame, digits, frame with the count in it.
export const TIMER_HEIGHT = 5 + 2;

const ARROW_WIDTH = 7;
const ARROW_GAP = 2;
const LABEL_WIDTH = 9;
export const ARROW_PANEL_WIDTH = 2 + 2 * PADDING + ARROW_WIDTH + ARROW_GAP + LABEL_WIDTH;
export const ARROW_PANEL_HEIGHT = 5 + 2;
const MAX_DISTANCE = 9999; // m
// The gate ahead on this leg: its beam already marks it, so only a one-row readout beside the timer's middle row.
const READOUT_ROW = 3;
const READOUT_DISTANCE_WIDTH = `${MAX_DISTANCE} m`.length;
const ARROWS = {
  left: ['..#....', '.##....', '#######', '.##....', '..#....'],
  right: ['....#..', '....##.', '#######', '....##.', '....#..'],
  up: ['...#...', '..###..', '.#.#.#.', '...#...', '...#...'],
  down: ['...#...', '...#...', '.#.#.#.', '..###..', '...#...'],
};

const BANNER_SCALE = 2;
const BANNER_BACKING_COLUMNS = 2; // solid cells around the banner's characters on every side
const BANNER_BACKING_ROWS = 1;
const BANNER_LINE_GAP = 1; // rows between the word and the time
const FINISH_WORD = 'FINISH';
const GO_WORD = 'GO';
const MARKER_LEFT = '>>';
const MARKER_RIGHT = '<<';
const BLOCK_ROWS = 5;

// A block letter form: `time` puts the final time under FINISH, `backingRows` the solid rows above and below.
interface BlockStyle {
  scale: number;
  time: boolean;
  backingRows: number;
}
function blockSize({ scale, time, backingRows }: BlockStyle, word: string): { width: number; height: number } {
  const height = (time ? 2 * BLOCK_ROWS * scale + BANNER_LINE_GAP : BLOCK_ROWS * scale) + 2 * backingRows;
  return { width: blockWidth(time ? TIMER_TEXT : word, scale) + 2 * BANNER_BACKING_COLUMNS, height };
}
const LARGE: BlockStyle = { scale: BANNER_SCALE, time: true, backingRows: BANNER_BACKING_ROWS };
export const { width: BANNER_WIDTH, height: BANNER_HEIGHT } = blockSize(LARGE, FINISH_WORD);
// The finish banner shows this long from the finish tick; after it only the frozen time in the timer stays.
export const FINISH_SHOWN_TICKS = 5 * TICKS_PER_SECOND;

interface Cell {
  char: string;
  color: number;
  background: boolean;
}

type Cells = Cell[][];

// One set of cells per panel size, filled afresh by each call and flushed before the next, so a frame allocates none.
const panels = new Map<number, Cells>();
function cellsOf(width: number, height: number): Cells {
  const key = width * 1000 + height;
  let cells = panels.get(key);
  if (!cells) {
    cells = Array.from({ length: height }, () => Array.from({ length: width }, () => ({ char: ' ', color: 0, background: false })));
    panels.set(key, cells);
  }
  return cells;
}

function blank(width: number, height: number): Cells {
  const cells = cellsOf(width, height);
  for (const row of cells) {
    for (const cell of row) {
      cell.char = ' ';
      cell.color = 0;
      cell.background = false;
    }
  }
  return cells;
}

// A +-| frame with a solid inside, like the speedometer's.
function framed(width: number, height: number): Cells {
  const cells = cellsOf(width, height);
  cells.forEach((row, y) =>
    row.forEach((cell, x) => {
      const edgeX = x === 0 || x === width - 1;
      const edgeY = y === 0 || y === height - 1;
      cell.char = edgeX && edgeY ? '+' : edgeY ? '-' : edgeX ? '|' : ' ';
      cell.color = FRAME_COLOR;
      cell.background = true;
    }),
  );
  return cells;
}

// Text into the cells from (x, y); '#' and other non-space characters always, spaces only when `spaces`.
function stamp(cells: Cells, x: number, y: number, rows: string[], color: number, spaces = true): void {
  rows.forEach((row, dy) => {
    [...row].forEach((char, dx) => {
      const cell = cells[y + dy]?.[x + dx];
      if (!cell || (char === ' ' && !spaces)) return;
      cell.char = char;
      cell.color = color;
    });
  });
}

function flush(grid: TextGrid, left: number, top: number, cells: Cells): void {
  cells.forEach((row, y) => row.forEach((cell, x) => grid.put(left + x, top + y, cell.char, cell.color, cell.background)));
}

export function timerText(ticks: number): string {
  return formatRaceTime(Math.min(MAX_SHOWN_TICKS, Math.max(0, ticks)));
}

// The gates passed over all of them, the finish included, padded so the width never changes.
export function countText(passed: number, total: number): string {
  const digits = String(total).length;
  return `GATE ${String(passed).padStart(digits, ' ')}/${total}`;
}

// `banner`, when given, is the banner's last resort: its word, spaced out, in the timer's top frame line.
export function drawTimer(grid: TextGrid, left: number, top: number, ticks: number, passed: number, total: number, banner: Banner = null): void {
  const cells = framed(TIMER_WIDTH, TIMER_HEIGHT);
  const word = bannerWord(banner);
  if (word) {
    const label = ` ${spacedWord(word)} `;
    stamp(cells, Math.floor((TIMER_WIDTH - label.length) / 2), 0, [label], bannerColor(banner));
  }
  stamp(cells, 1 + PADDING, 1, blockRows(timerText(ticks)), TIMER_COLOR);
  const count = ` ${countText(passed, total)} `;
  stamp(cells, Math.floor((TIMER_WIDTH - count.length) / 2), TIMER_HEIGHT - 1, [count], COUNT_COLOR);
  flush(grid, left, top, cells);
}

function distanceText(metres: number): string {
  return `${Math.min(MAX_DISTANCE, Math.round(metres))} m`;
}

function arrowContent(guidance: Exclude<Guidance, { kind: 'gate' }>): { arrow: string[]; label: string; color: number } {
  if (guidance.kind === 'turn') {
    const { turn } = guidance;
    if (turn === 'left') return { arrow: ARROWS.left, label: 'LEFT', color: TURN_COLOR };
    if (turn === 'right') return { arrow: ARROWS.right, label: 'RIGHT', color: TURN_COLOR };
    return { arrow: ARROWS.down, label: 'TURN BACK', color: TURN_COLOR };
  }
  const arrow = { ahead: ARROWS.up, left: ARROWS.left, right: ARROWS.right, back: ARROWS.down }[guidance.bearing];
  return { arrow, label: 'TO GATE', color: BEARING_COLOR };
}

// The arrow panel: the arrow, what it means and the distance; for the gate ahead only the readout row. Nothing
// (see-through) without guidance.
export function drawArrow(grid: TextGrid, left: number, top: number, guidance: Guidance | null): void {
  if (!guidance || guidance.kind === 'gate') {
    const cells = blank(ARROW_PANEL_WIDTH, ARROW_PANEL_HEIGHT);
    if (guidance) {
      const readout = ` GATE ${distanceText(guidance.distance).padStart(READOUT_DISTANCE_WIDTH, ' ')} `;
      stamp(cells, 0, READOUT_ROW, [readout], GATE_COLOR);
      for (let x = 0; x < readout.length; x++) cells[READOUT_ROW][x].background = true;
    }
    flush(grid, left, top, cells);
    return;
  }
  const cells = framed(ARROW_PANEL_WIDTH, ARROW_PANEL_HEIGHT);
  const { arrow, label, color } = arrowContent(guidance);
  const x = 1 + PADDING;
  stamp(cells, x, 1, arrow.map((row) => row.replaceAll('.', ' ')), color);
  const textX = x + ARROW_WIDTH + ARROW_GAP;
  stamp(cells, textX, 2, [label.padEnd(LABEL_WIDTH, ' ')], LABEL_COLOR);
  stamp(cells, textX, 4, [distanceText(guidance.distance).padStart(LABEL_WIDTH, ' ')], color);
  flush(grid, left, top, cells);
}

// What the banner under the timer shows: the countdown (3, 2, 1, 0 for go) or, for FINISH_SHOWN_TICKS from the
// finish, the finish with the final time.
export type Banner = { kind: 'countdown'; shown: number } | { kind: 'finish'; ticks: number } | null;

export function raceBanner(race: Race, tick: number): Banner {
  if (race.phase === 'finished') {
    const since = tick - race.finishTick;
    return since >= 0 && since < FINISH_SHOWN_TICKS ? { kind: 'finish', ticks: raceTicks(race, tick) } : null;
  }
  const shown = countdownShown(race, tick);
  return shown === null ? null : { kind: 'countdown', shown };
}

// The forms of the banner from the largest, each centred under the timer: the block letters at twice the size with the
// finish time (a fixed rectangle, written blank when there is nothing to show), the word alone at that size, at the
// timer's size with the finish time, the word alone at that size on a solid backing, the same without the rows
// above and below, and one line: spaced letters between markers, then the word between single markers (the word
// alone was too small to catch the eye; the timer's frame reads better). `size` is the rectangle for what the banner
// shows, null when the form is not for it.
export interface BannerForm {
  size: (banner: NonNullable<Banner>) => { width: number; height: number } | null;
  draw: (grid: TextGrid, left: number, top: number, banner: Banner) => void;
}

const LINE_HEIGHT = 1 + 2 * BANNER_BACKING_ROWS;

// What the banner says in one line: the number, GO, or FINISH.
export function bannerWord(banner: Banner): string | null {
  if (banner?.kind === 'countdown') return banner.shown === 0 ? GO_WORD : String(banner.shown);
  return banner?.kind === 'finish' ? FINISH_WORD : null;
}

// The word with its letters spaced out between markers, which reads as a call rather than a label: `>>  G O  <<`.
export function spacedWord(word: string): string {
  return `${MARKER_LEFT}  ${[...word].join(' ')}  ${MARKER_RIGHT}`;
}

// The word between single markers, for where the spaced form has no room: `> FINISH <`.
export function markedWord(word: string): string {
  return `${MARKER_LEFT[0]} ${word} ${MARKER_RIGHT[0]}`;
}

function bannerColor(banner: Banner): number {
  return banner?.kind === 'countdown' ? (banner.shown === 0 ? GO_COLOR : COUNTDOWN_COLOR) : FINISH_WORD_COLOR;
}

// Big characters on a solid block reaching BANNER_BACKING_COLUMNS and `backingRows` past them on every side, so the
// scene doesn't touch the strokes; the rest of the banner's rectangle stays see-through.
function drawBlockBanner(grid: TextGrid, left: number, top: number, banner: Banner, style: BlockStyle): void {
  const word = bannerWord(banner);
  const { width, height } = blockSize(style, word ?? FINISH_WORD);
  const { scale, backingRows } = style;
  const cells = blank(width, height);
  const centred = (rows: string[], y: number, color: number) => stamp(cells, Math.floor((width - rows[0].length) / 2), backingRows + y, rows, color, false);
  if (word) centred(blockRows(word, scale), 0, bannerColor(banner));
  if (banner?.kind === 'finish' && style.time) centred(blockRows(timerText(banner.ticks), scale), BLOCK_ROWS * scale + BANNER_LINE_GAP, FINISH_TIME_COLOR);
  backBox(cells, width, height, backingRows);
  flush(grid, left, top, cells);
}

// Solid backing around whatever was stamped.
function backBox(cells: Cells, width: number, height: number, backingRows: number): void {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  cells.forEach((row, y) =>
    row.forEach((cell, x) => {
      if (cell.char === ' ') return;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }),
  );
  for (let y = Math.max(0, minY - backingRows); y <= Math.min(height - 1, maxY + backingRows); y++) {
    for (let x = Math.max(0, minX - BANNER_BACKING_COLUMNS); x <= Math.min(width - 1, maxX + BANNER_BACKING_COLUMNS); x++) cells[y][x].background = true;
  }
}

// One line of text on a solid backing a row above and below, `text` making the line of the word.
function lineForm(text: (word: string) => string): BannerForm {
  const size = (banner: NonNullable<Banner>) => ({ width: text(bannerWord(banner)!).length + 2 * BANNER_BACKING_COLUMNS, height: LINE_HEIGHT });
  const draw = (grid: TextGrid, left: number, top: number, banner: Banner) => {
    if (!banner) return;
    const { width } = size(banner);
    const cells = blank(width, LINE_HEIGHT);
    const line = text(bannerWord(banner)!);
    stamp(cells, BANNER_BACKING_COLUMNS, BANNER_BACKING_ROWS, [line], bannerColor(banner));
    backBox(cells, width, LINE_HEIGHT, BANNER_BACKING_ROWS);
    flush(grid, left, top, cells);
  };
  return { size, draw };
}

// `finishOnly`: a form whose room is for the final time, which the countdown leaves to the next form.
const blockForm = (style: BlockStyle, finishOnly = false): BannerForm => ({
  size: (banner) => (finishOnly && banner.kind !== 'finish' ? null : blockSize(style, bannerWord(banner)!)),
  draw: (grid, left, top, banner) => drawBlockBanner(grid, left, top, banner, style),
});

export const BANNER_FORMS: readonly BannerForm[] = [
  blockForm(LARGE),
  blockForm({ scale: BANNER_SCALE, time: false, backingRows: BANNER_BACKING_ROWS }),
  blockForm({ scale: 1, time: true, backingRows: BANNER_BACKING_ROWS }, true),
  blockForm({ scale: 1, time: false, backingRows: BANNER_BACKING_ROWS }),
  blockForm({ scale: 1, time: false, backingRows: 0 }),
  lineForm(spacedWord),
  lineForm(markedWord),
];

export function drawBanner(grid: TextGrid, left: number, top: number, banner: Banner): void {
  drawBlockBanner(grid, left, top, banner, LARGE);
}
