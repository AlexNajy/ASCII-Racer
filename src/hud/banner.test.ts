import { describe, expect, it } from 'vitest';
import type { BoardRow } from '../app/lobbyRaceScreen.ts';
import { DEFAULT_CITY_SETTINGS, generateCity } from '../game/city.ts';
import { COUNTDOWN_STEP_TICKS, COUNTDOWN_TICKS, createRace, type Race } from '../game/race.ts';
import { roadGraph } from '../game/roadGraph.ts';
import { generateRoute, type Route } from '../game/route.ts';
import { blockRows } from './blockFont.ts';
import type { Guidance } from './guidance.ts';
import { drawHud, END_RACE_QUESTION, type HudValues, type Rect } from './hud.ts';
import type { LobbyHudValues } from './lobbyHud.ts';
import { boardLine, boardSize } from './lobbyRaceHud.ts';
import { createMinimap, type Minimap } from './minimap.ts';
import { FINISH_SHOWN_TICKS, markedWord, spacedWord, TIMER_HEIGHT, TIMER_WIDTH } from './raceHud.ts';
import { TextGrid } from './textGrid.ts';

// The banner (3, 2, 1, GO, FINISH) on every grid the timer is drawn on: shown in some form, clear of everything else,
// and never moving anything else.

const MARGIN = 1;
const BANNER_TOP = MARGIN + TIMER_HEIGHT + MARGIN;
const CELL_ASPECT = 1.75; // main.ts
// The grid main.ts makes of a window at a glyph size: whole cells of that width and 1.75 times that height.
const gridOf = (width: number, height: number, glyph: number): [number, number] => [Math.floor(width / glyph), Math.floor(height / Math.round(glyph * CELL_ASPECT))];
const WINDOWS: [number, number][] = [[640, 400], [800, 500], [800, 600], [1024, 640], [1280, 720], [1366, 768], [1440, 900], [1920, 1080], [2560, 1440]];
const GLYPHS = Array.from({ length: 13 }, (_, i) => 4 + i);
// The dense sweep: every grid from the smallest that has a timer (pinned below) up to these.
const SWEEP_COLUMNS = 130;
const SWEEP_ROWS = 66;

interface Town {
  blocks: number;
  route: Route;
  minimap: Minimap;
  fresh: Minimap; // for grids drawn afresh beside one drawn frame after frame, as a minimap remembers what it drew
}
const TOWNS: Town[] = [6, 8, 10].map((blocks) => {
  const city = generateCity({ ...DEFAULT_CITY_SETTINGS, blocksPerSide: blocks });
  return { blocks, route: generateRoute(roadGraph(city), 1), minimap: createMinimap(city), fresh: createMinimap(city) };
});
const DEFAULT_TOWN = TOWNS[1];

type Word = '3' | '2' | '1' | 'GO' | 'FINISH';
const WORDS: Word[] = ['3', '2', '1', 'GO', 'FINISH'];
const GUIDANCES: (Guidance | null)[] = [{ kind: 'turn', turn: 'left', distance: 40 }, { kind: 'gate', distance: 150 }, { kind: 'bearing', bearing: 'back', distance: 300 }, null];

// The race and tick at which `word` is due; null: a running race, no banner.
function raceFor(route: Route, word: Word | null): { race: Race; tick: number } {
  const race = createRace(route, 0);
  if (word === null) return { race: { ...race, phase: 'running' }, tick: COUNTDOWN_TICKS + 200 };
  if (word === 'FINISH') return { race: { ...race, phase: 'finished', finishTick: COUNTDOWN_TICKS + 600, nextGate: route.gates.length }, tick: COUNTDOWN_TICKS + 600 + FINISH_SHOWN_TICKS - 1 };
  if (word === 'GO') return { race, tick: COUNTDOWN_TICKS + 1 };
  return { race, tick: (3 - Number(word)) * COUNTDOWN_STEP_TICKS + 1 };
}

const names = (count: number) => Array.from({ length: count }, (_, i) => ({ nickname: `racer ${i}`, host: i === 0, you: i === 1 }));
const lobbyOf = (count: number): LobbyHudValues => ({ code: 'ABC234', players: count, names: names(count), hint: 'the host starts races' });
const boardRows: BoardRow[] = Array.from({ length: 8 }, (_, i) => ({ place: i < 6 ? i + 1 : null, nickname: `racer ${i}`, color: 0xffffff, ticks: i < 6 ? 3000 + 90 * i : null, own: i === 1 }));

// What else is on the screen; `giveUp` is the daily's question, `question` the lobby host's.
interface Variant {
  name: string;
  giveUp?: boolean;
  values?: Partial<HudValues>;
}
const VARIANTS: Variant[] = [
  { name: 'plain' },
  { name: 'give-up idle', giveUp: false },
  { name: 'give-up asked', giveUp: true },
  { name: 'panel and race-on line', values: { lobby: lobbyOf(8), raceLine: 'race on: you join the next one' } },
  { name: 'panel and results', values: { lobby: lobbyOf(8), board: { rows: boardRows, hint: 'enter: next race' } } },
  { name: 'results of two', values: { lobby: lobbyOf(3), board: { rows: boardRows.slice(0, 2), hint: null } } },
  { name: 'end-race idle', values: { lobby: lobbyOf(8), question: { asked: false, texts: END_RACE_QUESTION } } },
  { name: 'end-race asked', values: { lobby: lobbyOf(8), question: { asked: true, texts: END_RACE_QUESTION } } },
];

function values(town: Town | null, word: Word | null, variant: Variant, guidance: Guidance | null, fresh = false): HudValues {
  const route = (town ?? DEFAULT_TOWN).route;
  return {
    speed: 10,
    topSpeed: 32,
    ...(town ? { minimap: { minimap: fresh ? town.fresh : town.minimap, car: { ...route.pose } } } : {}),
    race: { ...raceFor(route, word), guidance, ...(variant.giveUp === undefined ? {} : { giveUp: variant.giveUp }) },
    ...variant.values,
  };
}

function draw(columns: number, rows: number, hud: HudValues): { grid: TextGrid; placed: Rect[] } {
  const grid = new TextGrid(columns, rows);
  const placed: Rect[] = [];
  drawHud(grid, hud, placed);
  return { grid, placed };
}

const key = (rect: Rect) => `${rect.left},${rect.top},${rect.width},${rect.height}`;
const overlap = (a: Rect, b: Rect) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
const isTimer = (rect: Rect) => rect.width === TIMER_WIDTH && rect.height === TIMER_HEIGHT && rect.top === MARGIN;
const hasQuestion = (hud: HudValues) => hud.question !== undefined || hud.race?.giveUp !== undefined;
const asked = (hud: HudValues) => hud.question?.asked === true || hud.race?.giveUp === true;

function lines(grid: TextGrid, rect: Rect): string[] {
  return Array.from({ length: rect.height }, (_, y) => Array.from({ length: rect.width }, (_, x) => String.fromCharCode(grid.get(rect.left + x, rect.top + y)?.code || 32)).join(''));
}

// Whether `word` shows in the banner's rectangle (block letters at either size, one of the lines),
// or, without one, in the timer's top frame line.
function shows(grid: TextGrid, banner: Rect | null, timer: Rect, word: Word): boolean {
  if (!banner) return lines(grid, { ...timer, height: 1 })[0].includes(` ${spacedWord(word)} `);
  const text = lines(grid, banner);
  if (banner.height === 3) return [spacedWord(word), markedWord(word)].includes(text[1].trim());
  return [1, 2].some((scale) => {
    const block = blockRows(word, scale);
    return text.some((line, y) => {
      for (let x = line.indexOf(block[0]); x >= 0; x = line.indexOf(block[0], x + 1)) if (block.every((part, dy) => text[y + dy]?.startsWith(part, x))) return true;
      return false;
    });
  });
}

// The minimap's rectangle in free driving (no race), which a race doesn't change either.
const freeMaps = new Map<string, string>();
function freeMap(columns: number, rows: number, town: Town): string {
  const id = `${columns} ${rows} ${town.blocks}`;
  let map = freeMaps.get(id);
  if (map === undefined) {
    const { placed } = draw(columns, rows, { speed: 10, topSpeed: 32, minimap: { minimap: town.minimap, car: { ...town.route.pose } } });
    map = mapOf(placed, rows, town);
    freeMaps.set(id, map);
  }
  return map;
}
// Placed right after the speedometer, in the bottom left corner, the size of the scale the last draw chose.
function mapOf(placed: Rect[], rows: number, town: Town): string {
  const map = placed[1];
  const { width, height } = town.minimap.layout;
  return map && map.left === MARGIN && map.top + map.height === rows - MARGIN && map.width === width && map.height === height ? key(map) : 'none';
}

// The problems of one grid and state, as text: the banner is shown wherever the timer is drawn, inside the grid, clear
// of every other element and of an asked question, and everything else is placed exactly as with no banner due (the
// minimap as in free driving).
function problems(columns: number, rows: number, town: Town | null, word: Word, variant: Variant, guidance: Guidance | null): string[] {
  const label = `${columns} x ${rows} city ${town?.blocks ?? 'none'} ${word} ${variant.name} ${guidance?.kind ?? 'no guidance'}`;
  const found: string[] = [];
  const due = values(town, word, variant, guidance);
  const { grid, placed } = draw(columns, rows, due);
  const idle = draw(columns, rows, values(town, null, variant, guidance)).placed;
  const question = hasQuestion(due) ? placed[placed.length - 1] : null;
  const elements = question ? placed.slice(0, -1) : placed;
  const idleElements = hasQuestion(due) ? idle.slice(0, -1) : idle;
  if (question && key(question) !== key(idle[idle.length - 1])) found.push(`question moved to ${key(question)}`);
  const extra = elements.length === idleElements.length + 1 ? elements[idleElements.length] : null;
  if (elements.length - (extra ? 1 : 0) !== idleElements.length || idleElements.some((rect, i) => key(rect) !== key(elements[i]))) {
    found.push(`placed ${elements.map(key).join(' ')} instead of ${idleElements.map(key).join(' ')}`);
  }
  if (town && mapOf(elements, rows, town) !== freeMap(columns, rows, town)) found.push('minimap not as in free driving');
  for (const rect of placed) if (rect.left < 0 || rect.top < 0 || rect.left + rect.width > columns || rect.top + rect.height > rows) found.push(`${key(rect)} outside`);
  const timer = elements.find(isTimer);
  const timerDrawn = timer !== undefined && grid.get(timer.left, timer.top)?.code === '+'.charCodeAt(0);
  if (extra) {
    if (extra.top !== BANNER_TOP || Math.abs(2 * extra.left + extra.width - columns) > 1) found.push(`banner at ${key(extra)}, not under the timer`);
    if (elements.some((rect) => rect !== extra && overlap(rect, extra))) found.push(`banner ${key(extra)} over an element`);
    if (question && asked(due) && overlap(question, extra)) found.push(`banner ${key(extra)} under the asked question`);
  }
  const large = idleElements.find((rect) => rect.top === BANNER_TOP && rect.height > TIMER_HEIGHT && !isTimer(rect) && rect.width === 66);
  const questionOverLarge = large && question && asked(due) && overlap(question, large);
  if (timerDrawn && !questionOverLarge && !shows(grid, extra ?? large ?? null, timer, word)) found.push(`${word} not shown`);
  elements.forEach((rect, i) => elements.slice(i + 1).forEach((other) => overlap(rect, other) && found.push(`${key(rect)} and ${key(other)} overlap`)));
  return found.map((problem) => `${label}: ${problem}`);
}

describe('race banner', () => {
  it('needs the room the timer needs and no more: the smallest grids with a timer', () => {
    const timerAt = (columns: number, rows: number) => draw(columns, rows, values(null, '3', VARIANTS[0], null)).placed.some(isTimer);
    // From 19 rows the timer clears the speedometer above it, under that only beside it.
    const sizes: [number, number][] = [[37, 19], [36, 60], [37, 18], [67, 18], [68, 10], [67, 10], [200, 9]];
    expect(sizes.map(([columns, rows]) => timerAt(columns, rows))).toEqual([true, false, false, false, true, false, false]);
  });

  it('is shown on the grids of the common windows, clear of everything, and moves nothing', () => {
    const found: string[] = [];
    for (const [width, height] of WINDOWS) {
      for (const glyph of GLYPHS) {
        const [columns, rows] = gridOf(width, height, glyph);
        for (const town of [null, ...TOWNS]) {
          // 2 and 1 are as wide as 3 (the dense sweep below takes them too).
          for (const variant of VARIANTS) {
            (['3', 'GO', 'FINISH'] as const).forEach((word, i) => found.push(...problems(columns, rows, town, word, variant, GUIDANCES[(i + glyph) % GUIDANCES.length])));
          }
        }
      }
    }
    expect(found).toEqual([]);
  });

  it('is shown on every grid from the smallest with a timer, clear of everything, and moves nothing', () => {
    const found: string[] = [];
    let count = 0;
    for (let columns = 37; columns <= SWEEP_COLUMNS; columns++) {
      for (let rows = 10; rows <= SWEEP_ROWS; rows++) {
        // Every grid with and without a map of each city size; the rest taken in turn, so every combination recurs.
        [null, ...TOWNS].forEach((town, t) => {
          const variant = VARIANTS[(columns * 3 + rows * 5 + t) % VARIANTS.length];
          const word = WORDS[(columns + rows * 2 + t) % WORDS.length];
          found.push(...problems(columns, rows, town, word, variant, GUIDANCES[(columns + rows + t) % GUIDANCES.length]));
          count++;
        });
      }
    }
    expect(count).toBeGreaterThan(20_000);
    expect(found).toEqual([]);
  });

  it('leaves the daily give-up question under the timer and the map drawn at 800 × 500 with glyph size 6', () => {
    const [columns, rows] = gridOf(800, 500, 6);
    expect([columns, rows]).toEqual([133, 45]);
    for (const word of [null, '3', 'GO', 'FINISH'] as const) {
      const { grid, placed } = draw(columns, rows, values(DEFAULT_TOWN, word, VARIANTS[2], null));
      const question = placed[placed.length - 1];
      const map = placed[1];
      expect(question.top, `${word}`).toBe(BANNER_TOP);
      expect(lines(grid, question)[1], `${word}`).toContain('give up? this is your one try');
      expect(placed.slice(0, -1).some((rect) => overlap(rect, question)), `${word}`).toBe(false);
      expect([map.left, map.width, map.height]).toEqual([MARGIN, DEFAULT_TOWN.minimap.layout.width, DEFAULT_TOWN.minimap.layout.height]);
      expect(lines(grid, map).join('')).toContain('+');
      expect(lines(grid, map).join('')).toContain('S');
      if (word) expect(shows(grid, null, placed.find(isTimer)!, word), `${word}`).toBe(true);
    }
  });

  it('leaves a lobby\'s results line its place under the timer while FINISH is up at 800 × 500 with glyph size 6', () => {
    const [columns, rows] = gridOf(800, 500, 6);
    const variant = VARIANTS[4];
    const line = boardLine(boardRows)!;
    for (const word of [null, 'FINISH'] as const) {
      const { grid, placed } = draw(columns, rows, values(DEFAULT_TOWN, word, variant, null));
      const at = placed.find((rect) => rect.top === BANNER_TOP && rect.height === 1);
      expect(at, `${word}`).toBeDefined();
      expect(lines(grid, at!)[0], `${word}`).toContain(line);
    }
    const { grid, placed } = draw(columns, rows, values(DEFAULT_TOWN, 'FINISH', variant, null));
    expect(shows(grid, null, placed.find(isTimer)!, 'FINISH')).toBe(true);
  });

  it('is the block letters at twice the size where there is room for them, as before', () => {
    const { grid } = draw(266, 81, values(DEFAULT_TOWN, '3', VARIANTS[0], null));
    const block = blockRows('3', 2);
    expect(lines(grid, { left: 0, top: 0, width: 266, height: 81 }).some((line) => line.includes(block[0]))).toBe(true);
  });

  it('shrinks step by step and ends in the timer frame, never dropped', () => {
    const form = (rows: number, word: Word = 'FINISH') => {
      const { grid, placed } = draw(80, rows, values(null, word, VARIANTS[0], null));
      return placed.find((rect) => rect.top === BANNER_TOP && !isTimer(rect))?.height ?? (shows(grid, null, placed.find(isTimer)!, word) ? 'frame' : 'none');
    };
    // The large form (23 rows), the word at its size (12), the timer's size with the time (13), the word alone (7, 5),
    // the spaced line (3), the timer's frame.
    expect([60, 34, 24, 18, 16, 14, 12, 11, 10].map((rows) => form(rows))).toEqual([23, 12, 13, 7, 5, 3, 'frame', 'frame', 'frame']);
    expect([60, 34, 24, 18, 16, 14, 12].map((rows) => form(rows, '3'))).toEqual([23, 12, 12, 7, 5, 3, 'frame']);
  });
});

describe('race banner from frame to frame', () => {
  const same = (a: TextGrid, b: TextGrid) => a.data.every((byte, i) => byte === b.data[i]);
  const GRIDS: [number, number][] = [];
  for (const [width, height] of WINDOWS) for (const glyph of [6, 8, 10, 12, 14, 16]) GRIDS.push(gridOf(width, height, glyph));
  for (let columns = 37; columns <= 121; columns += 12) for (let rows = 10; rows <= 58; rows += 4) GRIDS.push([columns, rows]);

  // A sequence of states drawn on one grid: after each the grid equals a fresh grid drawn with that state alone, and
  // drawing it again changes nothing. An element other than the banner that shrinks or goes has the grid cleared
  // first, as main.ts does in a lobby. Returns how many grids saw the banner's form change within the sequence.
  function leftovers(steps: { word: Word | null; variant: Variant }[], found: string[]): number {
    const contains = (outer: Rect, inner: Rect) => inner.left >= outer.left && inner.top >= outer.top && inner.left + inner.width <= outer.left + outer.width && inner.top + inner.height <= outer.top + outer.height;
    const others = (hud: HudValues, placed: Rect[], columns: number) =>
      (hasQuestion(hud) ? placed.slice(0, -1) : placed).filter((rect) => !(rect.top === BANNER_TOP && rect.height >= 3 && Math.abs(2 * rect.left + rect.width - columns) <= 1));
    let changed = 0;
    for (const [columns, rows] of GRIDS) {
      for (const town of [null, ...TOWNS]) {
        const grid = new TextGrid(columns, rows);
        const forms = new Set<string>();
        let before: Rect[] = [];
        for (const { word, variant } of steps) {
          const hud = values(town, word, variant, null);
          const fresh = draw(columns, rows, values(town, word, variant, null, true));
          const now = others(hud, fresh.placed, columns);
          if (!before.every((rect) => now.some((other) => contains(other, rect)))) grid.clear();
          before = now;
          const placed: Rect[] = [];
          drawHud(grid, hud, placed);
          if (word) forms.add(placed.filter((rect) => rect.top === BANNER_TOP).map(key).join(' ') + lines(grid, { left: 0, top: 1, width: columns, height: 1 })[0]);
          const label = `${columns} x ${rows} city ${town?.blocks ?? 'none'} ${word} ${variant.name}`;
          if (!same(grid, fresh.grid)) found.push(`${label}: not as drawn afresh`);
          grid.dirty = false;
          drawHud(grid, hud);
          if (grid.dirty) found.push(`${label}: dirty when drawn again`);
        }
        if (forms.size > 1) changed++;
      }
    }
    return changed;
  }

  it('leaves nothing behind when a question opens and closes', () => {
    const found: string[] = [];
    const [idle, askedGiveUp, endIdle, endAsked] = [VARIANTS[1], VARIANTS[2], VARIANTS[6], VARIANTS[7]];
    const steps = (words: (Word | null)[], variants: Variant[]) => words.map((word, i) => ({ word, variant: variants[i] }));
    const changed =
      leftovers(steps(['3', '3', '2', '2', 'GO', null], [idle, askedGiveUp, askedGiveUp, idle, idle, idle]), found) +
      leftovers(steps(['FINISH', 'FINISH', null, null], [idle, askedGiveUp, askedGiveUp, idle]), found) +
      leftovers(steps(['GO', 'GO', 'GO', null], [endIdle, endAsked, endIdle, endIdle]), found);
    expect(changed).toBeGreaterThan(50);
    expect(found).toEqual([]);
  });

  // The panel growing and the results coming; what shrinks or goes otherwise (the panel, the board) has the text
  // layer cleared by main.ts.
  it('leaves nothing behind when the lobby panel grows and the results come', () => {
    const found: string[] = [];
    const panel = (count: number): Variant => ({ name: `panel of ${count}`, values: { lobby: lobbyOf(count) } });
    const changed =
      leftovers(
        [
          { word: 'FINISH', variant: panel(2) },
          { word: 'FINISH', variant: panel(8) },
          { word: 'FINISH', variant: VARIANTS[4] },
          { word: null, variant: VARIANTS[4] },
        ],
        found,
      ) +
      leftovers(
        [
          { word: '1', variant: panel(2) },
          { word: '1', variant: panel(8) },
          { word: null, variant: panel(8) },
        ],
        found,
      );
    expect(changed).toBeGreaterThan(10);
    expect(found).toEqual([]);
  });
});

describe('race banner places the questions and lines as before', () => {
  const SCENARIOS: [string, Variant][] = [
    ['give-up idle', VARIANTS[1]],
    ['give-up asked', VARIANTS[2]],
    ['end-race idle', VARIANTS[6]],
    ['end-race asked', VARIANTS[7]],
    ['race-on line', VARIANTS[3]],
    ['results line', VARIANTS[4]],
  ];
  const PIN_GRIDS: [number, number][] = [[133, 45], [128, 44], [160, 57], [128, 41], [120, 42], [102, 35], [213, 65]];
  const PHASES = [['running', null], ['countdown', '3'], ['no race', 'none']] as const;
  // The question's rectangle and whether it covers another element; for a line, its rectangle; 'none' when not placed.
  function pinOf(name: string, variant: Variant, columns: number, rows: number, word: Word | 'none' | null): string {
    const hud = values(DEFAULT_TOWN, word === 'none' ? null : word, variant, null);
    const { placed } = draw(columns, rows, word === 'none' ? { ...hud, race: undefined } : hud);
    const isQuestion = name.startsWith('give-up') || name.startsWith('end-race');
    if (name.startsWith('give-up') && word === 'none') return 'none';
    if (isQuestion) {
      const question = placed[placed.length - 1];
      return `${key(question)} ${placed.slice(0, -1).some((rect) => overlap(rect, question)) ? 'over' : 'free'}`;
    }
    const line = placed.find((rect) => rect.height === 1);
    const board = name === 'results line' ? placed.find((rect) => rect.top === MARGIN && [false, true].some((compact) => rect.width === boardSize(variant.values!.board!, compact).width)) : undefined;
    return line ? key(line) : board ? `board ${key(board)}` : 'none';
  }

  // left,top,width,height of the question (and whether it covers another element, the banner included) or of the line
  // (the results board's when shown whole, which since 2026-12-03 also tries the places right of the top centre),
  // per grid in a running race, in the countdown and with no race (a lobby's spectator), with the default city's map; literals taken from the code as it was.
  const PINS: Record<string, Record<string, [string, string, string]>> = {
    'give-up idle': {
      '133x45': ['31,9,70,3 free', '31,9,70,3 over', 'none'],
      '128x44': ['29,9,70,3 free', '29,9,70,3 over', 'none'],
      '160x57': ['45,33,70,3 free', '45,33,70,3 free', 'none'],
      '128x41': ['29,33,70,3 over', '29,33,70,3 over', 'none'],
      '120x42': ['25,33,70,3 over', '25,33,70,3 over', 'none'],
      '102x35': ['16,9,70,3 free', '16,9,70,3 over', 'none'],
      '213x65': ['71,33,70,3 free', '71,33,70,3 free', 'none'],
    },
    'give-up asked': {
      '133x45': ['31,9,70,3 free', '31,9,70,3 free', 'none'],
      '128x44': ['29,9,70,3 free', '29,9,70,3 free', 'none'],
      '160x57': ['45,33,70,3 free', '45,33,70,3 free', 'none'],
      '128x41': ['29,33,70,3 over', '29,33,70,3 over', 'none'],
      '120x42': ['25,33,70,3 over', '25,33,70,3 over', 'none'],
      '102x35': ['16,9,70,3 free', '16,9,70,3 free', 'none'],
      '213x65': ['71,33,70,3 free', '71,33,70,3 free', 'none'],
    },
    'end-race idle': {
      '133x45': ['45,9,43,3 free', '45,9,43,3 over', '45,9,43,3 free'],
      '128x44': ['42,9,43,3 free', '42,9,43,3 over', '42,9,43,3 free'],
      '160x57': ['58,33,43,3 free', '58,33,43,3 free', '58,33,43,3 free'],
      '128x41': ['42,33,43,3 over', '42,33,43,3 over', '42,1,43,3 free'],
      '120x42': ['38,33,43,3 over', '38,33,43,3 over', '38,1,43,3 free'],
      '102x35': ['29,9,43,3 free', '29,9,43,3 over', '29,9,43,3 free'],
      '213x65': ['85,33,43,3 free', '85,33,43,3 free', '85,33,43,3 free'],
    },
    'end-race asked': {
      '133x45': ['45,9,43,3 free', '45,9,43,3 free', '45,9,43,3 free'],
      '128x44': ['42,9,43,3 free', '42,9,43,3 free', '42,9,43,3 free'],
      '160x57': ['58,33,43,3 free', '58,33,43,3 free', '58,33,43,3 free'],
      '128x41': ['42,33,43,3 over', '42,33,43,3 over', '42,1,43,3 free'],
      '120x42': ['38,33,43,3 over', '38,33,43,3 over', '38,1,43,3 free'],
      '102x35': ['29,9,43,3 free', '29,9,43,3 free', '29,9,43,3 free'],
      '213x65': ['85,33,43,3 free', '85,33,43,3 free', '85,33,43,3 free'],
    },
    'race-on line': {
      '133x45': ['49,9,34,1', '49,9,34,1', '49,1,34,1'],
      '128x44': ['47,9,34,1', '47,9,34,1', '47,1,34,1'],
      '160x57': ['63,33,34,1', '63,33,34,1', '63,1,34,1'],
      '128x41': ['47,9,34,1', '47,9,34,1', '47,1,34,1'],
      '120x42': ['43,9,34,1', '43,9,34,1', '43,1,34,1'],
      '102x35': ['34,9,34,1', '34,9,34,1', '34,1,34,1'],
      '213x65': ['89,33,34,1', '89,33,34,1', '89,1,34,1'],
    },
    'results line': {
      '133x45': ['56,9,21,1', '56,9,21,1', 'board 57,1,38,15'],
      '128x44': ['53,9,21,1', '53,9,21,1', 'board 57,1,38,15'],
      '160x57': ['board 121,1,38,15', 'board 121,1,38,15', 'board 61,1,38,15'],
      '128x41': ['53,9,21,1', '53,9,21,1', 'board 57,1,38,15'],
      '120x42': ['49,9,21,1', '49,9,21,1', 'board 57,1,38,15'],
      '102x35': ['40,9,21,1', '40,9,21,1', 'board 41,1,38,15'],
      '213x65': ['board 148,1,38,15', 'board 148,1,38,15', 'board 87,1,38,15'],
    },
  };

  it('keeps the give-up question, the end-race question and the lines where they were', () => {
    const found: string[] = [];
    for (const [name, variant] of SCENARIOS) {
      for (const [columns, rows] of PIN_GRIDS) {
        const expected = PINS[name][`${columns}x${rows}`];
        PHASES.forEach(([phase, word], i) => {
          const got = pinOf(name, variant, columns, rows, word);
          if (got !== expected[i]) found.push(`${name} at ${columns} x ${rows} ${phase}: ${got} instead of ${expected[i]}`);
        });
      }
    }
    expect(found).toEqual([]);
  });
});
