import { JOIN_STATUS_TEXT, JOIN_STATUSES, shownCode, type JoinLobbyScreen, type JoinStatus } from '../app/joinLobbyMenu.ts';
import { LOBBY_CODE_LENGTH } from '../game/lobbyCode.ts';
import { ABOVE_TITLE, BETWEEN, COMPACT_PADDING, COMPACT_TITLE_GAP, ENTRY_PADDING, MARGIN, SELECTED_COLOR, TITLE_BACKING_ROWS, TITLE_GAP, titleRows } from './menuScreen.ts';
import { FRAME_COLOR } from './raceHud.ts';
import { writeLine } from './settingsScreen.ts';
import type { TextGrid } from './textGrid.ts';

// The join lobby screen, the create screen's kind: the title in big characters and one framed panel with the code
// field, the status line and a hint. Every cell of it is written once per call.

const TITLE = { title: 'JOIN LOBBY', smallTitle: 'join lobby' };
const TITLE_COLOR = 0xffd070;
const HINT_COLOR = 0x909090;
const LABEL_COLOR = 0xd0d0d0;
const CODE_COLOR = 0xffffff;
const JOINING_COLOR = 0x80d0ff;
const WARNING_COLOR = 0xff9040;
const LABEL = 'code   ';
const HINT = 'type the code      enter  join      esc  back';
const COMPACT_HINT = 'enter join  esc back';
const JOINING_HINT = 'esc  cancel';

const STATUS_WIDTH = Math.max(...JOIN_STATUSES.map((status) => JOIN_STATUS_TEXT[status].length));
const FIELD = LABEL.length + shownCode('').length;

const STYLES: { titleScale: number; titleScaleY: number; compact: boolean }[] = [
  { titleScale: 3, titleScaleY: 2, compact: false },
  { titleScale: 2, titleScaleY: 1, compact: false },
  { titleScale: 0, titleScaleY: 0, compact: false },
  { titleScale: 0, titleScaleY: 0, compact: true },
];

type PanelLine = 'frame' | 'blank' | 'code' | 'status' | 'hint';

export interface JoinLobbyLayout {
  title: string[];
  titleLeft: number;
  titleTop: number;
  panelLeft: number;
  panelTop: number;
  panelWidth: number;
  lines: PanelLine[];
  compact: boolean;
}

function innerWidth(compact: boolean): number {
  const padding = compact ? COMPACT_PADDING : ENTRY_PADDING;
  return Math.max(FIELD, STATUS_WIDTH, (compact ? COMPACT_HINT : HINT).length) + 2 * padding;
}

const LINES: PanelLine[] = ['frame', 'blank', 'code', 'blank', 'status', 'blank', 'hint', 'blank', 'frame'];
const COMPACT_LINES: PanelLine[] = ['frame', 'code', 'status', 'hint', 'frame'];

// Where everything goes on a grid of this size, or null when not even the smallest style fits.
export function joinLobbyLayout(columns: number, rows: number): JoinLobbyLayout | null {
  for (const { titleScale, titleScaleY, compact } of STYLES) {
    const title = titleRows(TITLE, titleScale, titleScaleY, compact ? 0 : TITLE_BACKING_ROWS);
    const lines = compact ? COMPACT_LINES : LINES;
    const panelWidth = innerWidth(compact) + 2;
    const gap = compact ? COMPACT_TITLE_GAP : TITLE_GAP;
    const height = title.length + gap + lines.length;
    if (Math.max(title[0].length, panelWidth) + 2 * MARGIN > columns || height + 2 * MARGIN > rows) continue;
    const free = rows - 2 * MARGIN - height;
    const titleTop = MARGIN + Math.floor(free * ABOVE_TITLE);
    const panelTop = titleTop + title.length + gap + Math.floor(free * BETWEEN);
    return {
      title,
      titleLeft: Math.floor((columns - title[0].length) / 2),
      titleTop,
      panelLeft: Math.floor((columns - panelWidth) / 2),
      panelTop,
      panelWidth,
      lines,
      compact,
    };
  }
  return null;
}

function statusColor(status: JoinStatus): number {
  return status === 'joining' ? JOINING_COLOR : WARNING_COLOR;
}

export function drawJoinLobbyScreen(grid: TextGrid, screen: JoinLobbyScreen): void {
  const layout = joinLobbyLayout(grid.columns, grid.rows);
  if (!layout) return;
  const { title, titleLeft, titleTop, panelLeft, panelTop, panelWidth, lines, compact } = layout;
  const inner = panelWidth - 2;
  const centred = (text: string, color: number) => [{ at: Math.floor((inner - text.length) / 2), text, color }];
  title.forEach((row, y) => grid.write(titleLeft, titleTop + y, row, { color: TITLE_COLOR, background: true }));
  lines.forEach((line, y) => {
    const row = panelTop + y;
    if (line === 'frame') {
      grid.write(panelLeft, row, `+${'-'.repeat(inner)}+`, { color: FRAME_COLOR, background: true });
      return;
    }
    grid.put(panelLeft, row, '|', FRAME_COLOR, true);
    if (line === 'blank') writeLine(grid, panelLeft + 1, row, inner, []);
    else if (line === 'code') {
      const at = Math.floor((inner - FIELD) / 2);
      const complete = screen.code.length === LOBBY_CODE_LENGTH;
      writeLine(grid, panelLeft + 1, row, inner, [
        { at, text: LABEL, color: LABEL_COLOR },
        { at: at + LABEL.length, text: shownCode(screen.code), color: complete ? SELECTED_COLOR : CODE_COLOR },
      ]);
    } else if (line === 'status') {
      const text = screen.status ? JOIN_STATUS_TEXT[screen.status] : '';
      writeLine(grid, panelLeft + 1, row, inner, text ? centred(text, statusColor(screen.status!)) : []);
    } else {
      const text = screen.status === 'joining' ? JOINING_HINT : compact ? COMPACT_HINT : HINT;
      writeLine(grid, panelLeft + 1, row, inner, centred(text, HINT_COLOR));
    }
    grid.put(panelLeft + panelWidth - 1, row, '|', FRAME_COLOR, true);
  });
}
