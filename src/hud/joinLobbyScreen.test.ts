import { describe, expect, it } from 'vitest';
import { JOIN_STATUS_TEXT, JOIN_STATUSES, type JoinLobbyScreen } from '../app/joinLobbyMenu.ts';
import { drawJoinLobbyScreen, joinLobbyLayout } from './joinLobbyScreen.ts';
import { TextGrid } from './textGrid.ts';

const SMALLEST: [number, number] = [40, 14]; // 640 × 400 at glyph size 16

function line(grid: TextGrid, row: number): string {
  let text = '';
  for (let x = 0; x < grid.columns; x++) text += String.fromCharCode(grid.get(x, row)?.code || 32);
  return text;
}
const text = (grid: TextGrid) => Array.from({ length: grid.rows }, (_, y) => line(grid, y)).join('\n');

describe('join lobby screen', () => {
  it('draws the title, the code and every status', () => {
    for (const status of [null, ...JOIN_STATUSES]) {
      const grid = new TextGrid(213, 65);
      drawJoinLobbyScreen(grid, { code: 'ABC2', status });
      expect(text(grid)).toContain('code   ABC 2__');
      if (status) expect(text(grid)).toContain(JOIN_STATUS_TEXT[status]);
      expect(text(grid)).toContain(status === 'joining' ? 'esc  cancel' : 'enter  join');
    }
    expect(joinLobbyLayout(213, 65)!.title.length).toBe(12);
  });

  it('draws at 640 x 400 with glyph size 16', () => {
    const grid = new TextGrid(...SMALLEST);
    drawJoinLobbyScreen(grid, { code: 'ABC234', status: 'versionMismatch' });
    expect(text(grid)).toContain('ABC 234');
    expect(text(grid)).toContain('game updated: reload');
  });

  it("keeps its panel's size for the short code's line, the longest status not longer than before", () => {
    const others = JOIN_STATUSES.filter((status) => status !== 'short').map((status) => JOIN_STATUS_TEXT[status].length);
    expect(JOIN_STATUS_TEXT.short.length).toBeLessThanOrEqual(Math.max(...others));
    for (const [columns, rows] of [SMALLEST, [100, 30], [213, 65]] as [number, number][]) {
      const grid = new TextGrid(columns, rows);
      drawJoinLobbyScreen(grid, { code: 'ABC', status: 'short' });
      expect(text(grid)).toContain('a code has 6 characters');
    }
  });

  it('fits inside the grid at many sizes and writes every cell once', () => {
    const screens: JoinLobbyScreen[] = [{ code: '', status: null }, { code: 'ABC234', status: 'notFound' }];
    for (let columns = 20; columns <= 120; columns += 3) {
      for (let rows = 6; rows <= 50; rows += 2) {
        const layout = joinLobbyLayout(columns, rows);
        if (!layout) continue;
        expect(layout.panelLeft).toBeGreaterThanOrEqual(1);
        expect(layout.panelLeft + layout.panelWidth).toBeLessThanOrEqual(columns - 1);
        expect(layout.panelTop + layout.lines.length).toBeLessThanOrEqual(rows - 1);
        expect(layout.titleTop + layout.title.length).toBeLessThanOrEqual(layout.panelTop);
        const grid = new TextGrid(columns, rows);
        for (const screen of screens) {
          drawJoinLobbyScreen(grid, screen);
          grid.dirty = false;
          drawJoinLobbyScreen(grid, screen);
          expect(grid.dirty).toBe(false);
        }
      }
    }
  });
});
