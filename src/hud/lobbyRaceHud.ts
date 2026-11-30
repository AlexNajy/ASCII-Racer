import { NICKNAME_MAX } from '../app/nickname.ts';
import { ordinal, type BoardRow } from '../app/lobbyRaceScreen.ts';
import { MAX_PLAYERS } from '../game/lobbySettings.ts';
import { FRAME_COLOR, timerText } from './raceHud.ts';
import type { TextGrid } from './textGrid.ts';

// A lobby race's own text: a line (a race on for a player not in it, or the board's one-line form) and the results
// board after the end. Each a fixed rectangle, every cell written once per call.

const LINE_COLOR = 0xffd070;
const LINE_BACKING_COLUMNS = 2;
const TITLE = 'RESULTS';
const TITLE_COLOR = 0xffd070;
const PLACE_COLOR = 0xd0d0d0;
const TIME_COLOR = 0xf0f0f0;
const OWN_TIME_COLOR = 0xff99ff; // the finish banner's
const DNF_COLOR = 0x909090;
const MARKER_COLOR = 0xffd070;
const HINT_COLOR = 0xa08040;
const PADDING = 1;
const MARKER = '>';
const DNF_TEXT = 'did not finish';
const COMPACT_DNF_TEXT = 'DNF';
const PLACE_WIDTH = String(MAX_PLAYERS).length + 1; // "8."
const GAP = 2;

const dnfText = (compact: boolean) => (compact ? COMPACT_DNF_TEXT : DNF_TEXT);
const timeWidth = (compact: boolean) => Math.max(timerText(0).length, dnfText(compact).length);
// Marker, place, name, time.
const rowWidth = (compact: boolean) => MARKER.length + 1 + PLACE_WIDTH + GAP + NICKNAME_MAX + GAP + timeWidth(compact);

export function lineSize(text: string): { width: number; height: number } {
  return { width: text.length + 2 * LINE_BACKING_COLUMNS, height: 1 };
}

export function drawLine(grid: TextGrid, left: number, top: number, text: string): void {
  const backing = ' '.repeat(LINE_BACKING_COLUMNS);
  grid.write(left, top, backing + text + backing, { color: LINE_COLOR, background: true });
}

export interface BoardValues {
  rows: readonly BoardRow[];
  hint: string | null; // under the rows: what starts the next race
}

// Where not even the compact board fits: one line, the player's result (or the winner's for a player who didn't race).
export function boardLine(rows: readonly BoardRow[]): string | null {
  const row = rows.find(({ own }) => own) ?? rows[0];
  if (!row) return null;
  const time = row.ticks === null ? COMPACT_DNF_TEXT : timerText(row.ticks);
  const place = row.place === null ? '' : `${ordinal(row.place)} `;
  return row.own ? `you: ${place}${time}` : `${place}${row.nickname.slice(0, NICKNAME_MAX)} ${time}`;
}

// Full: the title and a blank row inside the frame, the hint under the rows; compact: the title in the top frame line
// and the hint in the bottom one, so only the rows and the frame.
export function boardSize({ rows, hint }: BoardValues, compact: boolean): { width: number; height: number } {
  const inner = Math.max(rowWidth(compact), TITLE.length + 2, (hint?.length ?? 0) + 2) + 2 * PADDING;
  const height = compact ? rows.length + 2 : rows.length + 5 + (hint ? 2 : 0);
  return { width: inner + 2, height };
}

export function boardRowText(row: BoardRow, compact: boolean): { marker: string; place: string; name: string; time: string } {
  return {
    marker: row.own ? MARKER : ' ',
    place: (row.place === null ? '' : `${row.place}.`).padStart(PLACE_WIDTH, ' '),
    name: row.nickname.slice(0, NICKNAME_MAX).padEnd(NICKNAME_MAX, ' '),
    time: (row.ticks === null ? dnfText(compact) : timerText(row.ticks)).padStart(timeWidth(compact), ' '),
  };
}

interface Segment {
  text: string;
  color: number;
}

// Consecutive segments from `left`, each cell once.
function writeSegments(grid: TextGrid, left: number, top: number, segments: Segment[]): void {
  let x = left;
  for (const { text, color } of segments) {
    grid.write(x, top, text, { color, background: true });
    x += text.length;
  }
}

// A frame line, with a label in its middle or none.
function frameSegments(width: number, label: Segment | null): Segment[] {
  const inner = width - 2;
  if (!label) return [{ text: `+${'-'.repeat(inner)}+`, color: FRAME_COLOR }];
  const text = ` ${label.text} `;
  const before = Math.floor((inner - text.length) / 2);
  return [
    { text: `+${'-'.repeat(before)} `, color: FRAME_COLOR },
    label,
    { text: ` ${'-'.repeat(inner - before - text.length)}+`, color: FRAME_COLOR },
  ];
}

// A row inside the frame: the segments from `at` columns in, spaces round them.
function innerSegments(width: number, at: number, content: Segment[]): Segment[] {
  const inner = width - 2;
  const used = content.reduce((sum, { text }) => sum + text.length, 0);
  return [
    { text: '|', color: FRAME_COLOR },
    { text: ' '.repeat(at), color: FRAME_COLOR },
    ...content,
    { text: ' '.repeat(Math.max(0, inner - at - used)), color: FRAME_COLOR },
    { text: '|', color: FRAME_COLOR },
  ];
}

export function drawBoard(grid: TextGrid, left: number, top: number, values: BoardValues, compact: boolean): void {
  const { width } = boardSize(values, compact);
  const inner = width - 2;
  const lines: Segment[][] = [];
  const centred = (text: string, color: number) => innerSegments(width, Math.floor((inner - text.length) / 2), [{ text, color }]);
  const blank = () => innerSegments(width, 0, []);
  lines.push(frameSegments(width, compact ? { text: TITLE, color: TITLE_COLOR } : null));
  if (!compact) lines.push(centred(TITLE, TITLE_COLOR), blank());
  const rowAt = PADDING + Math.floor((inner - 2 * PADDING - rowWidth(compact)) / 2);
  for (const entry of values.rows) {
    const { marker, place, name, time } = boardRowText(entry, compact);
    const gap = ' '.repeat(GAP);
    lines.push(
      innerSegments(width, rowAt, [
        { text: `${marker} `, color: MARKER_COLOR },
        { text: place + gap, color: PLACE_COLOR },
        { text: name + gap, color: entry.color },
        { text: time, color: entry.ticks === null ? DNF_COLOR : entry.own ? OWN_TIME_COLOR : TIME_COLOR },
      ]),
    );
  }
  if (!compact) {
    if (values.hint) lines.push(blank(), centred(values.hint, HINT_COLOR));
    lines.push(blank());
  }
  lines.push(frameSegments(width, compact && values.hint ? { text: values.hint, color: HINT_COLOR } : null));
  lines.forEach((segments, y) => writeSegments(grid, left, top + y, segments));
}
