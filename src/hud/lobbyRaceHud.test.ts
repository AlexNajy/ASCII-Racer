import { describe, expect, it } from 'vitest';
import type { BoardRow } from '../app/lobbyRaceScreen.ts';
import { DEFAULT_CITY_SETTINGS, generateCity } from '../game/city.ts';
import { createRace } from '../game/race.ts';
import { roadGraph } from '../game/roadGraph.ts';
import { generateRoute } from '../game/route.ts';
import { drawHud, END_RACE_QUESTION, GIVE_UP_QUESTION, type HudValues } from './hud.ts';
import { lobbyPanelSize } from './lobbyHud.ts';
import { boardLine, boardSize } from './lobbyRaceHud.ts';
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
