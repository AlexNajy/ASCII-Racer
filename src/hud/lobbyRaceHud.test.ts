import { describe, expect, it } from 'vitest';
import type { BoardRow } from '../app/lobbyRaceScreen.ts';
import { DEFAULT_CITY_SETTINGS, generateCity } from '../game/city.ts';
import { COUNTDOWN_TICKS, createRace } from '../game/race.ts';
import { roadGraph } from '../game/roadGraph.ts';
import { generateRoute } from '../game/route.ts';
import { drawHud, END_RACE_QUESTION, GIVE_UP_QUESTION, type HudValues, type Rect } from './hud.ts';
import { lobbyPanelSize, withoutNames, type LobbyHudValues } from './lobbyHud.ts';
import { boardLine, boardSize, lineSize } from './lobbyRaceHud.ts';
import { createMinimap } from './minimap.ts';
import { BANNER_FORMS, BANNER_HEIGHT, raceBanner, TIMER_HEIGHT, TIMER_WIDTH } from './raceHud.ts';
import { TextGrid } from './textGrid.ts';

const city = generateCity({ ...DEFAULT_CITY_SETTINGS });
const route = generateRoute(roadGraph(city), 1);
const lobby = { code: 'ABC234', players: 3, hint: 'enter: race   l: settings' };
const rows: BoardRow[] = [
  { place: 1, nickname: 'Kat', color: 0x22ff22, ticks: 3725, own: false },
  { place: 2, nickname: 'me', color: 0x2222ff, ticks: 4001, own: true },
  { place: null, nickname: 'player 4', color: 0x909090, ticks: null, own: false },
];
const board = { rows, hint: 'enter: next race' };

function line(grid: TextGrid, row: number): string {
  let text = '';
  for (let x = 0; x < grid.columns; x++) text += String.fromCharCode(grid.get(x, row)?.code || 32);
  return text;
}
const text = (grid: TextGrid) => Array.from({ length: grid.rows }, (_, y) => line(grid, y)).join('\n');

function drawn(columns: number, rows: number, values: Partial<HudValues>): TextGrid {
  const grid = new TextGrid(columns, rows);
  drawHud(grid, { speed: 3, topSpeed: 32, lobby, ...values });
  return grid;
}

describe('the lobby race board', () => {
  it('lists the places, names and times in order, the own row marked, did not finish spelt out', () => {
    const shown = text(drawn(160, 50, { board }));
    expect(shown).toContain('RESULTS');
    const rowsShown = shown.split('\n').filter((row) => /Kat|me |player 4/.test(row));
    expect(rowsShown).toHaveLength(3);
    expect(rowsShown[0]).toMatch(/1\. {2}Kat +1:02\.083/);
    expect(rowsShown[1]).toMatch(/> 2\. {2}me +1:06\.683/);
    expect(rowsShown[2]).toMatch(/player 4 +did not finish/);
    expect(shown).toContain('enter: next race');
    expect(shown).toContain('LOBBY ABC234');
  });

  it("writes each name in its car's colour", () => {
    const grid = drawn(160, 50, { board });
    for (const { nickname, color } of rows) {
      const y = text(grid).split('\n').findIndex((row) => row.includes(` ${nickname} `));
      const x = line(grid, y).indexOf(` ${nickname} `) + 1;
      const cell = grid.get(x, y)!;
      expect(cell.color).toBe(color);
    }
  });

  it('writes every cell once: the same board drawn again leaves the grid clean', () => {
    const grid = drawn(160, 50, { board });
    grid.dirty = false;
    drawHud(grid, { speed: 3, topSpeed: 32, lobby, board });
    expect(grid.dirty).toBe(false);
  });

  it('takes the compact form, then one line, as the grid shrinks, and never covers the speedometer', () => {
    const full = boardSize(board, false);
    const compact = boardSize(board, true);
    expect(compact.height).toBeLessThan(full.height);
    const small = text(drawn(70, 16, { board }));
    expect(small).toContain('RESULTS');
    expect(small).toContain('DNF');
    expect(small).not.toContain('did not finish');
    const tiny = text(drawn(60, 16, { board }));
    expect(tiny).toContain(boardLine(rows)!);
    expect(boardLine(rows)).toBe('you: 2nd 1:06.683');
    expect(boardLine([rows[0]])).toBe('1st Kat 1:02.083');
    expect(tiny).toContain('km/h');
  });
});

// The grids main.ts makes of these windows at glyph sizes 4 to 16 (cells 1.75 times as high as wide), in a 6, 8 and
// 10 block city, with 2, 5 and 8 players, after a race and while one runs.
const MARGIN = 1;
const CELL_ASPECT = 1.75;
const gridOf = (width: number, height: number, glyph: number): [number, number] => [Math.floor(width / glyph), Math.floor(height / Math.round(glyph * CELL_ASPECT))];
const WINDOWS: [number, number][] = [[640, 400], [800, 500], [800, 600], [1024, 640], [1280, 720], [1366, 768], [1440, 900], [1920, 1080], [2560, 1440]];
const GLYPHS = Array.from({ length: 13 }, (_, i) => 4 + i);
const TOWNS = [6, 8, 10].map((blocks) => {
  const town = generateCity({ ...DEFAULT_CITY_SETTINGS, blocksPerSide: blocks });
  return { blocks, city: town, route: generateRoute(roadGraph(town), 1) };
});
const FORMS = ['none', 'line', 'compact', 'full'] as const;
type Form = (typeof FORMS)[number];
const playersOf = (count: number): LobbyHudValues => ({
  code: 'ABC234',
  players: count,
  names: Array.from({ length: count }, (_, i) => ({ nickname: `racer ${i}`, host: i === 0, you: i === 1 })),
  hint: 'the host starts races',
});
const boardOf = (count: number) => ({
  rows: Array.from({ length: count }, (_, i): BoardRow => ({ place: i < 6 ? i + 1 : null, nickname: `racer ${i}`, color: 0xffffff, ticks: i < 6 ? 3000 + 90 * i : null, own: i === 1 })),
  hint: 'enter: next race',
});
const sized = (rect: Rect, size: { width: number; height: number }) => rect.width === size.width && rect.height === size.height;
const apart = (a: Rect, b: Rect) =>
  a.left + a.width + MARGIN <= b.left || b.left + b.width + MARGIN <= a.left || a.top + a.height + MARGIN <= b.top || b.top + b.height + MARGIN <= a.top;
const insideOf = (columns: number, rows: number, rect: Rect) => rect.left >= MARGIN && rect.top >= 0 && rect.left + rect.width + MARGIN <= columns && rect.top + rect.height + MARGIN <= rows;

type Phase = 'after' | 'running' | 'countdown';
const PANEL_FORMS = ['none', 'without names', 'with names'] as const;
type PanelForm = (typeof PANEL_FORMS)[number];
const BANNER_TOP = MARGIN + TIMER_HEIGHT + MARGIN;

interface BoardCase {
  form: Form;
  board: Rect | null;
  panelForm: PanelForm;
  banner: number; // index into BANNER_FORMS; BANNER_FORMS.length: the timer's frame, or no banner due
  others: Rect[]; // everything else placed
  // The same with only the top centre tried for the board (before 2026-12-03), everything after it placed as drawHud does.
  topCentre: { form: Form; panelForm: PanelForm; banner: number };
}

function boardCase(columns: number, rows: number, town: (typeof TOWNS)[number], count: number, phase: Phase): BoardCase {
  const grid = new TextGrid(columns, rows);
  const placed: Rect[] = [];
  const lobby = playersOf(count);
  const board = boardOf(count);
  const timed =
    phase === 'running' ? { race: { ...createRace(town.route, 0), phase: 'running' as const }, tick: COUNTDOWN_TICKS + 200 } : phase === 'countdown' ? { race: createRace(town.route, 0), tick: 1 } : null;
  const race = timed ? { ...timed, guidance: null } : undefined;
  drawHud(grid, { speed: 3, topSpeed: 32, minimap: { minimap: createMinimap(town.city), car: { ...town.route.pose } }, lobby, board, race }, placed);
  const due = timed ? raceBanner(timed.race, timed.tick) : null;
  const sizes = due ? BANNER_FORMS.map((form) => form.size(due)) : [];
  const formOf = (rect: Rect) => sizes.findIndex((size) => size !== null && sized(rect, size));
  const bannerRect = placed.find((rect) => rect.top === BANNER_TOP && rect.height >= 3 && rect.left === Math.floor((columns - rect.width) / 2) && formOf(rect) >= 0);
  const full = placed.find((rect) => sized(rect, boardSize(board, false)));
  const compact = placed.find((rect) => sized(rect, boardSize(board, true)));
  const line = placed.find((rect) => sized(rect, lineSize(boardLine(board.rows)!)));
  const panels = [withoutNames(lobby), lobby].map((values) => ({ left: MARGIN, top: MARGIN, ...lobbyPanelSize(values) }));
  const panel = placed.find((rect) => panels.some((other) => sized(rect, other) && rect.left === MARGIN && rect.top === MARGIN)) ?? null;
  const panelFormOf = (rect: Rect | null): PanelForm => (rect ? (sized(rect, panels[1]) ? 'with names' : 'without names') : 'none');
  const shown = full ?? compact ?? line ?? null;
  // The large banner is a race element, placed before the board; the smaller forms are placed last.
  const fitted = bannerRect && formOf(bannerRect) > 0 ? bannerRect : undefined;
  const before = placed.filter((rect) => rect !== shown && rect !== panel && rect !== fitted);
  const fits = (rect: Rect, around: Rect[]) => insideOf(columns, rows, rect) && around.every((other) => apart(rect, other));

  const centred = (size: { width: number; height: number }, top: number): Rect => ({ left: Math.floor((columns - size.width) / 2), top, ...size });
  const oldBoard = [boardSize(board, false), boardSize(board, true)].map((size) => centred(size, MARGIN)).find((rect) => fits(rect, before));
  const oldLine = oldBoard
    ? undefined
    : [MARGIN, BANNER_TOP, BANNER_TOP + BANNER_HEIGHT + MARGIN].map((top) => centred(lineSize(boardLine(board.rows)!), top)).find((rect) => fits(rect, before));
  const withBoard = [...before, ...(oldBoard ? [oldBoard] : []), ...(oldLine ? [oldLine] : [])];
  const oldPanel = [...panels].reverse().find((rect) => fits(rect, withBoard)) ?? null;
  const timerShown = before.some((rect) => rect.top === MARGIN && sized(rect, { width: TIMER_WIDTH, height: TIMER_HEIGHT }));
  const oldBanner = bannerRect && formOf(bannerRect) === 0
    ? 0
    : !timerShown ? BANNER_FORMS.length : sizes.findIndex((size) => size !== null && fits(centred(size, BANNER_TOP), [...withBoard, ...(oldPanel ? [oldPanel] : [])]));
  return {
    form: full ? 'full' : compact ? 'compact' : line ? 'line' : 'none',
    board: shown,
    panelForm: panelFormOf(panel),
    banner: bannerRect ? formOf(bannerRect) : BANNER_FORMS.length,
    others: placed.filter((rect) => rect !== shown),
    topCentre: {
      form: oldBoard ? (sized(oldBoard, boardSize(board, false)) ? 'full' : 'compact') : oldLine ? 'line' : 'none',
      panelForm: panelFormOf(oldPanel),
      banner: oldBanner < 0 ? BANNER_FORMS.length : oldBanner,
    },
  };
}

describe('where the lobby race board goes', () => {
  it('is shown whole at 1280 x 720 with glyph sizes 10, 12 and 13, where the top centre has the minimap in the way', () => {
    for (const glyph of [10, 12, 13]) {
      for (const town of TOWNS) {
        const { form, board } = boardCase(...gridOf(1280, 720, glyph), town, 8, 'after');
        expect(form, `glyph ${glyph}, ${town.blocks} blocks`).toBe('full');
        expect(board!.top).toBe(MARGIN);
      }
    }
  });

  // The board is only drawn after a race has ended (LobbyResults.board); the phases with a race are layouts play
  // never shows, kept to show the rule holds with the race elements too.
  it('is never a smaller form than the top centre alone gives, nor are the lobby panel and the banner after it', () => {
    const counts = new Map<string, number>();
    const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const town of TOWNS) {
      for (const players of [2, 5, 8]) {
        for (const phase of ['after', 'running', 'countdown'] as const) {
          for (const [width, height] of WINDOWS) {
            for (const glyph of GLYPHS) {
              const [columns, rows] = gridOf(width, height, glyph);
              const label = `${width} x ${height} glyph ${glyph}, ${town.blocks} blocks, ${players} players, ${phase}`;
              const { form, board, panelForm, banner, others, topCentre } = boardCase(columns, rows, town, players, phase);
              expect(FORMS.indexOf(form), label).toBeGreaterThanOrEqual(FORMS.indexOf(topCentre.form));
              expect(PANEL_FORMS.indexOf(panelForm), label).toBeGreaterThanOrEqual(PANEL_FORMS.indexOf(topCentre.panelForm));
              expect(banner, label).toBeLessThanOrEqual(topCentre.banner);
              if (board) {
                expect(insideOf(columns, rows, board), label).toBe(true);
                for (const other of others) expect(apart(board, other), label).toBe(true);
              }
              count(`${phase} board ${topCentre.form} -> ${form}`);
              if (panelForm !== topCentre.panelForm) count(`panel ${topCentre.panelForm} -> ${panelForm}`);
              if (banner !== topCentre.banner) count(`banner ${topCentre.banner} -> ${banner}`);
            }
          }
        }
      }
    }
    // Measured 2026-12-03: after a race 143 compact boards and 39 lines became full boards, 2 lines compact ones; the
    // lobby panel appeared in 16 cases and got its names in 1, the banner (countdown) took a larger form in 27.
    expect(counts.get('after board compact -> full')).toBeGreaterThan(0);
    expect(counts.get('after board line -> full')).toBeGreaterThan(0);
  });
});

describe('the lobby race line and question', () => {
  it('puts a line for a player not racing at the top, centred, clear of the panel', () => {
    const shown = drawn(120, 40, { raceLine: 'race on: you join the next one' });
    const y = text(shown).split('\n').findIndex((row) => row.includes('race on'));
    expect(y).toBe(1);
    expect(text(shown)).toContain('LOBBY ABC234');
  });

  it("asks the host's question over a running race and leaves the grid clean when drawn again", () => {
    const race = { race: createRace(route, 0), tick: 300, guidance: null };
    const asked = drawn(160, 50, { race, question: { asked: true, texts: END_RACE_QUESTION } });
    expect(text(asked)).toContain(END_RACE_QUESTION.full);
    expect(text(asked)).not.toContain('give up');
    const quiet = drawn(160, 50, { race, question: { asked: false, texts: END_RACE_QUESTION } });
    expect(text(quiet)).not.toContain('end race?');
    quiet.dirty = false;
    drawHud(quiet, { speed: 3, topSpeed: 32, lobby, race, question: { asked: false, texts: END_RACE_QUESTION } });
    expect(quiet.dirty).toBe(false);
  });

  it("gives the question's place to what the names keep clear of", () => {
    const race = { race: createRace(route, 0), tick: 300, guidance: null };
    const placed: { left: number; top: number; width: number; height: number }[] = [];
    drawHud(new TextGrid(160, 50), { speed: 3, topSpeed: 32, lobby, race, question: { asked: false, texts: END_RACE_QUESTION } }, placed);
    const without: typeof placed = [];
    drawHud(new TextGrid(160, 50), { speed: 3, topSpeed: 32, lobby, race }, without);
    expect(placed).toHaveLength(without.length + 1);
    expect(placed.at(-1)!.width).toBe(END_RACE_QUESTION.full.length + 4);
  });

  it("keeps the daily's question as it was", () => {
    const race = { race: createRace(route, 0), tick: 300, guidance: null, giveUp: true };
    const grid = new TextGrid(160, 50);
    drawHud(grid, { speed: 3, topSpeed: 32, race });
    expect(text(grid)).toContain(GIVE_UP_QUESTION.full);
  });

  it('makes the panel a row taller for its hint, and as wide as the hint needs', () => {
    const plain = lobbyPanelSize({ code: 'ABC234', players: 3 });
    const hinted = lobbyPanelSize(lobby);
    expect(hinted.height).toBe(plain.height + 1);
    expect(hinted.width).toBe(Math.max(plain.width, lobby.hint.length + 4));
    expect(text(drawn(120, 40, {}))).toContain(lobby.hint);
  });
});
