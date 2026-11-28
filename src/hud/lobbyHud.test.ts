import { describe, expect, it } from 'vitest';
import { DEFAULT_CITY_SETTINGS, generateCity } from '../game/city.ts';
import { createRace } from '../game/race.ts';
import { roadGraph } from '../game/roadGraph.ts';
import { generateRoute } from '../game/route.ts';
import { drawHud } from './hud.ts';
import { drawLobbyPanel, linkText, lobbyLines, lobbyPanelSize, nameLine, namesShown } from './lobbyHud.ts';
import { createMinimap } from './minimap.ts';
import { TextGrid } from './textGrid.ts';

const lobby = { code: 'ABC234', players: 1 };
const city = generateCity({ ...DEFAULT_CITY_SETTINGS });
const route = generateRoute(roadGraph(city), 1);

function line(grid: TextGrid, row: number): string {
  let text = '';
  for (let x = 0; x < grid.columns; x++) text += String.fromCharCode(grid.get(x, row)?.code || 32);
  return text;
}
const text = (grid: TextGrid) => Array.from({ length: grid.rows }, (_, y) => line(grid, y)).join('\n');

describe('lobby panel', () => {
  it('says the code and how many players are in', () => {
    expect(lobbyLines(lobby)).toEqual(['LOBBY ABC234', '1/8 players']);
    expect(lobbyLines({ code: 'ABC234', players: 8 })[1]).toBe('8/8 players');
    expect(lobbyLines({ code: 'ABC234', players: 99 })[1]).toBe('8/8 players');
  });

  it('writes every cell of its rectangle once, on a solid background', () => {
    const grid = new TextGrid(40, 12);
    drawLobbyPanel(grid, 3, 2, lobby);
    const { width, height } = lobbyPanelSize(lobby);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) expect(grid.get(3 + x, 2 + y)!.background).toBe(true);
    grid.dirty = false;
    drawLobbyPanel(grid, 3, 2, lobby);
    expect(grid.dirty).toBe(false);
  });
});

const names = [
  { nickname: 'hosty', host: true, you: false },
  { nickname: 'anon', host: false, you: true },
  { nickname: 'longnickname', host: false, you: false },
];
const crowded = { code: 'ABC234', players: 3, names };

describe('lobby panel with members', () => {
  it('shows the status instead of the count, and names only with two or more', () => {
    expect(lobbyLines({ ...lobby, status: 'reconnecting' })).toEqual(['LOBBY ABC234', 'reconnecting']);
    expect(namesShown({ ...lobby, names: [names[1]] })).toBe(false);
    expect(lobbyPanelSize({ ...lobby, names: [names[1]] })).toEqual(lobbyPanelSize(lobby));
    expect(namesShown(crowded)).toBe(true);
    expect(nameLine(names[0])).toBe('hosty        host');
    expect(nameLine(names[1])).toBe('anon              you');
  });

  it('keeps one rectangle whatever the count, every cell once, see-through under the frame', () => {
    const size = lobbyPanelSize(crowded);
    expect(lobbyPanelSize({ ...crowded, names: [...names, ...names, ...names] })).toEqual(size);
    expect(size.height).toBe(4 + 8);
    const grid = new TextGrid(60, 30);
    drawLobbyPanel(grid, 1, 1, crowded);
    const rows = Array.from({ length: size.height }, (_, y) => line(grid, 1 + y));
    expect(rows[3]).toContain('hosty        host');
    expect(rows[6]).toMatch(/^ \+-+\+/);
    expect(grid.get(2, 1 + size.height - 1)!.background).toBe(false);
    grid.dirty = false;
    drawLobbyPanel(grid, 1, 1, crowded);
    expect(grid.dirty).toBe(false);
  });

  it("shows each other member's link where the player's row says you, in the same rectangle", () => {
    expect(linkText({ state: 'connecting', rtt: null })).toBe('...');
    expect(linkText({ state: 'open', rtt: 23.4 })).toBe('23ms');
    expect(linkText({ state: 'open', rtt: null })).toBe('open');
    expect(linkText({ state: 'open', rtt: 5_000 })).toBe('999ms');
    expect(linkText({ state: 'failed', rtt: null })).toBe('no link');
    const linked = {
      ...crowded,
      names: [
        { ...names[0], link: { state: 'open' as const, rtt: 41 } },
        { ...names[1], link: { state: 'open' as const, rtt: 99 } }, // the player's own: never shown
        { ...names[2], link: { state: 'failed' as const, rtt: null } },
      ],
    };
    expect(lobbyPanelSize(linked)).toEqual(lobbyPanelSize(crowded));
    const grid = new TextGrid(60, 30);
    drawLobbyPanel(grid, 1, 1, linked);
    const rows = Array.from({ length: 6 }, (_, y) => line(grid, 1 + y));
    expect(rows[3]).toContain('| hosty        host 41ms    |');
    expect(rows[4]).toContain('| anon              you     |');
    expect(rows[5]).toContain('| longnickname      no link |');
    grid.dirty = false;
    drawLobbyPanel(grid, 1, 1, linked);
    expect(grid.dirty).toBe(false);
  });

  it("writes each other member's name in its car colour, the player's own in yellow", () => {
    const grid = new TextGrid(60, 16);
    const names = [
      { nickname: 'anon', host: true, you: true, color: 0x123456 },
      { nickname: 'Kat', host: false, you: false, color: 0xff80ff },
      { nickname: 'Bo', host: false, you: false },
    ];
    drawLobbyPanel(grid, 0, 0, { code: 'ABC234', players: 3, names });
    expect(grid.get(2, 3)?.color).toBe(0xffd070);
    expect(grid.get(2, 4)?.color).toBe(0xff80ff);
    expect(grid.get(2, 5)?.color).toBe(0xd0d0d0);
  });

  it('drops the names before the panel when the grid is short', () => {
    const grid = new TextGrid(100, 12);
    drawHud(grid, { speed: 0, topSpeed: 32, lobby: crowded });
    expect(text(grid)).toContain('3/8 players');
    expect(text(grid)).not.toContain('hosty');
    const tall = new TextGrid(100, 40);
    drawHud(tall, { speed: 0, topSpeed: 32, lobby: crowded });
    expect(text(tall)).toContain('hosty');
  });
});

describe('lobby panel in the driving HUD', () => {
  const minimap = createMinimap(city);

  it('sits top left, with the speedometer, and leaves the grid clean when drawn again', () => {
    const grid = new TextGrid(100, 40);
    drawHud(grid, { speed: 0, topSpeed: 32, lobby });
    expect(line(grid, 1)).toContain('+--');
    expect(line(grid, 2)).toContain('LOBBY ABC234');
    expect(line(grid, 3)).toContain('1/8 players');
    expect(line(grid, 2).indexOf('LOBBY')).toBe(3); // frame, padding
    expect(text(grid)).toContain('km/h');
    grid.dirty = false;
    drawHud(grid, { speed: 0, topSpeed: 32, lobby });
    expect(grid.dirty).toBe(false);
  });

  it('is not drawn when the grid cannot hold it', () => {
    const grid = new TextGrid(20, 12);
    drawHud(grid, { speed: 0, topSpeed: 32, lobby });
    expect(text(grid)).not.toContain('LOBBY');
    const none = new TextGrid(100, 40);
    drawHud(none, { speed: 0, topSpeed: 32 });
    expect(text(none)).not.toContain('LOBBY');
  });

  it('shares the top with a race timer when both fit, and gives way to it when they do not', () => {
    const wide = new TextGrid(120, 40);
    drawHud(wide, { speed: 0, topSpeed: 32, lobby, race: { race: createRace(route, 0), tick: 30, guidance: null } });
    expect(text(wide)).toContain('LOBBY ABC234');
    expect(text(wide)).toContain('GATE');
    const narrow = new TextGrid(52, 40);
    drawHud(narrow, { speed: 0, topSpeed: 32, lobby, race: { race: createRace(route, 0), tick: 30, guidance: null } });
    expect(text(narrow)).not.toContain('LOBBY ABC234');
    expect(text(narrow)).toContain('GATE');
  });

  it('never overlaps the minimap', () => {
    for (const [columns, rows] of [[100, 24], [100, 30], [80, 20], [120, 40]]) {
      const grid = new TextGrid(columns, rows);
      drawHud(grid, { speed: 0, topSpeed: 32, lobby, minimap: { minimap, car: { x: 0, z: 0, heading: 0 } } });
      const only = new TextGrid(columns, rows);
      drawHud(only, { speed: 0, topSpeed: 32, minimap: { minimap, car: { x: 0, z: 0, heading: 0 } } });
      const shown = text(grid).includes('LOBBY');
      if (!shown) continue;
      const { width, height } = lobbyPanelSize(lobby);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          const inPanel = x >= 1 && x < 1 + width && y >= 1 && y < 1 + height;
          if (!inPanel) expect(grid.get(x, y)).toEqual(only.get(x, y));
        }
      }
    }
  });
});
