import { describe, expect, it } from 'vitest';
import { GUEST_HINT, HOST_IDLE_HINT, START_REFUSED_HINT } from '../app/lobbyMenu.ts';
import type { BoardRow } from '../app/lobbyRaceScreen.ts';
import { DEFAULT_CITY_SETTINGS, generateCity } from '../game/city.ts';
import { COUNTDOWN_TICKS, createRace } from '../game/race.ts';
import { roadGraph } from '../game/roadGraph.ts';
import { generateRoute } from '../game/route.ts';
import { cellGrid } from '../render/cellGrid.ts';
import { drawHud, drawHudSettled, type HudValues, type Rect } from './hud.ts';
import { lobbyPanelSize, withoutNames, type LobbyHudValues } from './lobbyHud.ts';
import { chooseMinimapScale, createMinimap } from './minimap.ts';
import { FINISH_SHOWN_TICKS, TIMER_HEIGHT, TIMER_WIDTH } from './raceHud.ts';
import { TextGrid } from './textGrid.ts';

const SPEEDOMETER = { width: 15, height: 9 };
const MARGIN = 1;
// Grids at most this wide are excused where no panel can sit beside the speedometer (640-736 x 400 at glyph 16, 15, 14).
const EXCUSED_COLUMNS = 46;
const WINDOWS: [number, number][] = [];
for (const width of [640, 800, 1024, 1280, 1366, 1440, 1536, 1600, 1920, 2560]) {
  for (const height of [400, 450, 500, 560, 650, 720, 730, 800, 900, 1080, 1440]) WINDOWS.push([width, height]);
}
const GLYPHS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const TOWNS = [6, 8, 10].map((blocks) => {
  const city = generateCity({ ...DEFAULT_CITY_SETTINGS, blocksPerSide: blocks });
  return { blocks, city, route: generateRoute(roadGraph(city), 1) };
});
const car = { x: 0, z: 0, heading: 0 };

function gridFor(window: [number, number], glyph: number): TextGrid {
  const { textColumns, textRows } = cellGrid({ cssWidth: window[0], cssHeight: window[1], pixelRatio: 1, glyphSize: glyph, supersample: 2, atlasColumns: 64, atlasRows: 64, maxSize: 16384 });
  return new TextGrid(textColumns, textRows);
}

function rowText(grid: TextGrid, y: number): string {
  let text = '';
  for (let x = 0; x < grid.columns; x++) text += String.fromCodePoint(grid.get(x, y)?.code || 32);
  return text;
}

const cells = (grid: TextGrid) => Array.from({ length: grid.columns * grid.rows }, (_, i) => grid.get(i % grid.columns, Math.floor(i / grid.columns))!).map((cell) => [cell.code, cell.background, cell.color]);
const clear = (a: Rect, b: Rect) => a.left >= b.left + b.width + MARGIN || b.left >= a.left + a.width + MARGIN || a.top >= b.top + b.height + MARGIN || b.top >= a.top + a.height + MARGIN;

const names = (count: number) => Array.from({ length: count }, (_, i) => ({ nickname: `racer ${i}`, host: i === 0, you: i === 1 }));
const HOST: LobbyHudValues = { code: 'SHW242', players: 3, hint: HOST_IDLE_HINT };
const HOST_NAMES: LobbyHudValues = { ...HOST, players: 8, names: names(8) };
const GUEST: LobbyHudValues = { code: 'SHW242', players: 3, status: 'connecting to host...', hint: GUEST_HINT };

function drawn(grid: TextGrid, town: (typeof TOWNS)[number] | null, rest: Partial<HudValues>) {
  const placed: Rect[] = [];
  const minimap = town ? createMinimap(town.city) : null;
  drawHud(grid, { speed: 5, topSpeed: 32, ...(minimap ? { minimap: { minimap, car } } : {}), ...rest }, placed);
  return { placed, scale: minimap ? `${minimap.layout.scale.columns}x${minimap.layout.scale.rows}` : '', mapped: minimap ? placed.some((rect) => rect.left === MARGIN && rect.top + rect.height === grid.rows - MARGIN && rect.width === minimap.layout.width && rect.height === minimap.layout.height) : false };
}

describe('the lobby panel against the minimap in free lobby driving', () => {
  it('is on the grid whenever it fits beside the speedometer, at every window, glyph size and city', () => {
    const failures: string[] = [];
    const excused: number[] = [];
    for (const town of TOWNS) {
      for (const window of WINDOWS) {
        for (const glyph of GLYPHS) {
          for (const [kind, values] of [['host', HOST], ['guest', GUEST]] as const) {
            const grid = gridFor(window, glyph);
            const label = `${kind} ${window[0]}x${window[1]} glyph ${glyph} city ${town.blocks} (${grid.columns}x${grid.rows})`;
            const panel = { left: MARGIN, top: MARGIN, ...lobbyPanelSize(withoutNames(values)) };
            const speed = { left: grid.columns - MARGIN - SPEEDOMETER.width, top: grid.rows - MARGIN - SPEEDOMETER.height, ...SPEEDOMETER };
            const hudDrawn = speed.left >= 0 && speed.top >= 0;
            const fits = hudDrawn && panel.left + panel.width + MARGIN <= grid.columns && panel.top + panel.height + MARGIN <= grid.rows && clear(panel, speed);
            const { placed } = drawn(grid, town, { lobby: values });
            if (hudDrawn && !fits) excused.push(grid.columns);
            if (!fits) continue;
            const code = rowText(grid, MARGIN + 1).includes(`LOBBY ${values.code}`);
            const last = rowText(grid, MARGIN + 3).includes(values.hint!);
            const others = placed.filter((rect) => !(rect.left === panel.left && rect.top === panel.top && rect.width === panel.width));
            if (!code || !last || !others.every((rect) => clear(panel, rect))) failures.push(label);
          }
        }
      }
    }
    expect(failures).toEqual([]);
    expect(Math.max(...excused)).toBeLessThanOrEqual(EXCUSED_COLUMNS);
  });

  it('takes the largest map that leaves the panel without names its place, also when the names would not fit', () => {
    const failures: string[] = [];
    for (const town of TOWNS) {
      for (const window of WINDOWS) {
        for (const glyph of GLYPHS) {
          const grid = gridFor(window, glyph);
          const left = grid.columns - MARGIN - SPEEDOMETER.width;
          if (left < 0 || grid.rows - MARGIN - SPEEDOMETER.height < 0) continue;
          const speed = { left, top: grid.rows - MARGIN - SPEEDOMETER.height, ...SPEEDOMETER };
          const panel = { left: MARGIN, top: MARGIN, ...lobbyPanelSize(withoutNames(HOST_NAMES)) };
          const timer = { left: Math.floor((grid.columns - TIMER_WIDTH) / 2), top: MARGIN, width: TIMER_WIDTH, height: TIMER_HEIGHT };
          const keepTimer = timer.left >= MARGIN && timer.left + TIMER_WIDTH + MARGIN <= grid.columns && TIMER_HEIGHT + 2 * MARGIN <= grid.rows && clear(timer, speed);
          const keepPanel = panel.left + panel.width + MARGIN <= grid.columns && panel.top + panel.height + MARGIN <= grid.rows && clear(panel, speed);
          const expected = chooseMinimapScale(town.blocks, grid.rows, left - 2 * MARGIN, (width, height) => {
            const rect = { left: MARGIN, top: grid.rows - MARGIN - height, width, height };
            return rect.top >= 0 && (!keepTimer || clear(timer, rect)) && (!keepPanel || clear(panel, rect));
          });
          const minimap = createMinimap(town.city);
          const placed: Rect[] = [];
          drawHud(grid, { speed: 5, topSpeed: 32, minimap: { minimap, car }, lobby: HOST_NAMES }, placed);
          const got = placed.some((rect) => rect.left === MARGIN && rect.top + rect.height === grid.rows - MARGIN && rect.width === minimap.layout.width && rect.height === minimap.layout.height) ? minimap.layout.scale : null;
          if (got !== expected) failures.push(`${window} glyph ${glyph} city ${town.blocks}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('shows the panel in the cases the sweep found it missing', () => {
    const cases: [number, [number, number], number][] = [
      [8, [1366, 650], 14],
      [6, [1280, 650], 16],
      [6, [1366, 650], 16],
      [10, [1536, 730], 13],
      [10, [1280, 650], 12],
    ];
    for (const [blocks, window, glyph] of cases) {
      const grid = gridFor(window, glyph);
      drawn(grid, TOWNS.find((town) => town.blocks === blocks)!, { lobby: HOST });
      expect(rowText(grid, MARGIN + 1), `${blocks} ${window} ${glyph}`).toContain('LOBBY SHW242');
      expect(rowText(grid, MARGIN + 3), `${blocks} ${window} ${glyph}`).toContain(HOST_IDLE_HINT);
    }
  });

  it('leaves the map as it was outside a lobby', () => {
    const scales: Record<string, string> = {};
    for (const [blocks, window, glyph] of [[8, [1366, 650], 14], [6, [1280, 650], 16], [6, [1366, 650], 16], [10, [1536, 730], 13], [10, [1280, 650], 12], [8, [1280, 720], 6]] as const) {
      const { scale } = drawn(gridFor([window[0], window[1]], glyph), TOWNS.find((town) => town.blocks === blocks)!, {});
      scales[`${blocks} ${window.join('x')} ${glyph}`] = scale;
    }
    expect(scales).toEqual({
      '8 1366x650 14': '1x1',
      '6 1280x650 16': '1x1',
      '6 1366x650 16': '1x1',
      '10 1536x730 13': '2x1',
      '10 1280x650 12': '1x1',
      '8 1280x720 6': '5x2',
    });
  });
});

const BOARD_ROWS: BoardRow[] = Array.from({ length: 5 }, (_, i) => ({ place: i + 1, nickname: `racer ${i}`, color: 0xffffff, ticks: 3000 + 90 * i, own: i === 1 }));

function raceStates(route: (typeof TOWNS)[number]['route']): Record<string, Partial<HudValues>> {
  const race = createRace(route, 0);
  const guidance = null;
  const show = (value: typeof race, tick: number) => ({ race: { race: value, tick, guidance } });
  return {
    countdown: show(race, 1),
    running: show({ ...race, phase: 'running' }, COUNTDOWN_TICKS + 200),
    finish: show({ ...race, phase: 'finished', finishTick: COUNTDOWN_TICKS + 600, nextGate: route.gates.length }, COUNTDOWN_TICKS + 600 + FINISH_SHOWN_TICKS - 1),
    board: { board: { rows: BOARD_ROWS, hint: 'enter: next race' } },
    line: { raceLine: 'race on: you join the next one' },
  };
}

describe('the lobby panel while a race, its line or the results are shown', () => {
  it('leaves the map as it is outside a lobby, for the host and a guest', () => {
    const failures: string[] = [];
    for (const town of TOWNS) {
      const states = raceStates(town.route);
      for (const window of WINDOWS) {
        for (const glyph of GLYPHS) {
          for (const [state, rest] of Object.entries(states)) {
            const free = drawn(gridFor(window, glyph), town, rest);
            for (const [kind, values] of [['host', HOST_NAMES], ['guest', GUEST]] as const) {
              const inLobby = drawn(gridFor(window, glyph), town, { ...rest, lobby: values });
              if (inLobby.scale !== free.scale || inLobby.mapped !== free.mapped) failures.push(`${kind} ${state} ${window} glyph ${glyph} city ${town.blocks}`);
            }
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

describe('the text layer after the lobby HUD changes', () => {
  const GRIDS: [number, number][] = [[40, 14], [53, 18], [77, 20], [80, 23], [82, 24], [97, 26], [106, 30], [118, 31], [126, 26], [160, 40], [213, 65]];

  it('has no leftovers of the elements that went, one state after another', () => {
    const failures: string[] = [];
    for (const town of TOWNS) {
      const states = raceStates(town.route);
      const screens: Record<string, Partial<HudValues>> = {
        idle: { lobby: HOST },
        'idle names': { lobby: { ...HOST, names: names(3) } },
        refused: { lobby: { ...HOST, hint: START_REFUSED_HINT } },
        'refused names': { lobby: { ...HOST, names: names(3), hint: START_REFUSED_HINT } },
        status: { lobby: GUEST },
        'no hint': { lobby: { code: 'SHW242', players: 1, status: 'offline' } },
        alone: { lobby: { code: 'SHW242', players: 1, hint: HOST_IDLE_HINT } },
        joined: { lobby: HOST_NAMES },
        ...Object.fromEntries(Object.entries(states).map(([name, rest]) => [name, { ...rest, lobby: name === 'running' ? HOST_NAMES : HOST }])),
        'finish guest': { ...states.finish, lobby: GUEST },
        'board names': { ...states.board, lobby: HOST_NAMES },
      };
      for (const [columns, rows] of GRIDS) {
        for (const [from, a] of Object.entries(screens)) {
          for (const [to, b] of Object.entries(screens)) {
            const make = (rest: Partial<HudValues>): HudValues => ({ speed: 5, topSpeed: 32, minimap: { minimap: minimapOf, car }, ...rest });
            const minimapOf = createMinimap(town.city);
            const grid = new TextGrid(columns, rows);
            const memo = { key: null as string | null };
            drawHudSettled(grid, make(a), memo);
            drawHudSettled(grid, make(b), memo);
            const freshMap = createMinimap(town.city);
            const fresh = new TextGrid(columns, rows);
            drawHudSettled(fresh, { ...make(b), minimap: { minimap: freshMap, car } }, { key: null });
            if (JSON.stringify(cells(grid)) !== JSON.stringify(cells(fresh))) failures.push(`${columns}x${rows} city ${town.blocks}: ${from} -> ${to}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('writes the same cells and places the same rectangles on a repeated call', () => {
    const town = TOWNS[1];
    const grid = new TextGrid(97, 26);
    const memo = { key: null as string | null };
    const values: HudValues = { speed: 5, topSpeed: 32, minimap: { minimap: createMinimap(town.city), car }, lobby: HOST };
    const first: Rect[] = [];
    drawHudSettled(grid, values, memo, first);
    grid.dirty = false;
    const second: Rect[] = [];
    drawHudSettled(grid, values, memo, second);
    expect(second).toEqual(first);
    expect(grid.dirty).toBe(false);
  });
});
