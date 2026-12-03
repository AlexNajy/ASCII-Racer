import { CELL_WIDTH_MAX, CELL_WIDTH_MIN, RenderMode } from './menu.ts';
import { RESULTS_OPTIONS, type GameStateKind } from '../app/gameState.ts';
import { LOBBY_ROWS, SEED_DIGITS } from '../app/createLobbyMenu.ts';
import { GARAGE_ROWS } from '../app/garageMenu.ts';
import { codeCharacter, JOIN_STATUSES, type JoinStatus } from '../app/joinLobbyMenu.ts';
import { LOBBY_CODE_LENGTH } from '../game/lobbyCode.ts';
import { LOBBY_BLOCKS, MAX_PLAYERS } from '../game/lobbySettings.ts';
import { MENU_ENTRIES } from '../app/mainMenu.ts';
import { NICKNAME_MAX, nicknameCharacter } from '../app/settings.ts';
import { SETTINGS_ROWS } from '../app/settingsMenu.ts';
import type { Camera } from '../render/camera.ts';
import { SAMPLE_RACE_KINDS, type SampleRaceKind } from './sampleRace.ts';
import { CAR_SHAPES, type CarShape } from '../render/models/car.ts';
import { CAR_COLORS } from '../render/models/palettes.ts';

// Read once at startup, for repeatable pictures (`npm run shots`). With none of them present nothing changes.
export interface UrlParams {
  seed: number | null;
  blocks: number | null; // blocks per side of the city (BLOCKS_MIN to BLOCKS_MAX), the default without it
  day: number | null; // start in this day's daily city instead of today's; seed= wins
  renderMode: RenderMode | null;
  camera: Camera | null; // a fly camera pose, which switches to the fly camera
  tick: number | null; // the world is stepped to this tick with no input and then held
  shot: boolean; // mark the canvas when a frame has been drawn
  drive: boolean; // the held tick's stepping holds full throttle instead of no input
  replay: boolean; // at the finish, replay the recorded inputs headless and log both finish ticks (always in dev builds)
  hud: 'test' | null; // fill the text layer with a test card
  cellWidth: number | null; // CSS px, as the dev menu's cell width
  race: boolean; // race=0: the race state drives freely from the middle junction instead of on the city seed's route
  gate: number | null; // the race's next gate once it starts, to show a later gate lit; the gate count finishes it
  car: { x: number; z: number; quarterTurns: number } | null; // the car's place after the race starts, heading in quarter turns left of north
  state: UrlState; // the screen the game starts on, the menu without the parameter; loading is held, never built; the daily states only under shot
  dnf: boolean; // with state=dailyresults: the try did not finish (else gate=<gate count> finishes it)
  next: number | null; // with a daily state: seconds to the next daily on the pinned clock
  giveUp: boolean; // with state=dailyrace: Esc has asked whether to give up
  board: number | null; // with state=dailyresults: a made-up board of this many finished runs, the player's among them when finished
  entry: number | null; // the menu entry (with state=results the finish screen's option, state=settings or garage the row) selected at the start, 0 first
  edit: string | null; // with state=settings: the nickname being typed, as if typed so far; with state=createlobby: the seed's digits; with state=joinlobby: the code
  joinStatus: JoinStatus | null; // with state=joinlobby: the status line shown
  rule: boolean; // rule=1 with state=settings and edit=: the nickname's rule shown, as after a dropped character
  members: number | null; // with state=lobby under shot: a made-up lobby of this many players
  lobbyRace: SampleRaceKind | null; // with state=lobby and tick=: a held lobby race (dev/sampleRace.ts)
  guest: boolean; // with state=lobby under shot and members= of 2 or more: the player is a guest, the first made-up member hosts
  ask: boolean; // with lobbyrace=countdown or racing as host: Enter has asked whether to end the race
  lobbyEdit: boolean; // with state=lobby as host: the settings screen with apply is open (entry= its row)
  noCity: boolean; // nocity=1: the city's meshes aren't drawn (drawing only: headless tests on software WebGL)
  shape: CarShape | null; // the car's body shape instead of the stored one
  color: string | null; // the car's colour (a CAR_COLORS id) instead of the stored one
  lobbyDebug: boolean; // lobby=debug: window.lobbyDebug() gives the game state, the lobby session's view and the peer mesh's links and test counts, window.lobbyMeshDebug its test hooks, for headless checks
  audioDebug: boolean; // audio=debug: window.audioDebug.stats() reads the audio graph (state, master gain, nodes, level)
  dailyStorage: boolean; // whether this load may read and write the daily's try in storage (dailyStorageAllowed)
  perf: boolean; // perf=1: window.perfProbe times each frame's parts and GPU passes, for npm run perf
  autodrive: boolean; // autodrive=1: the test driver drives every race instead of the keys
}

// The game states, plus the daily's race (the race state of the daily mode).
export type UrlState = GameStateKind | 'dailyRace';
const URL_STATES: Record<string, UrlState> = {
  menu: 'menu',
  daily: 'preRace',
  dailyrace: 'dailyRace',
  dailyresults: 'dailyResults',
  race: 'race',
  results: 'results',
  settings: 'settings',
  garage: 'garage',
  loading: 'loading',
  createlobby: 'createLobby',
  joinlobby: 'joinLobby',
  lobby: 'lobby',
};
const DAILY_STATES: readonly UrlState[] = ['preRace', 'dailyRace', 'dailyResults'];

// Parameters that change what a race does or which clock it reads (shot and tick pin the clock), or that show a
// daily screen without its stored try. With any of them present the daily's try lives in memory only, so nothing
// practised or made up on such a load is ever kept.
export const DAILY_STORAGE_BLOCKERS = ['gate', 'car', 'tick', 'shot', 'drive', 'dnf', 'giveup', 'next', 'board', 'autodrive'] as const;
const DAILY_URL_STATES = Object.keys(URL_STATES).filter((name) => DAILY_STATES.includes(URL_STATES[name]));

export function dailyStorageAllowed(search: string): boolean {
  const query = new URLSearchParams(search);
  const state = query.get('state');
  return !DAILY_STORAGE_BLOCKERS.some((name) => query.has(name)) && !DAILY_URL_STATES.includes(state ?? '');
}
export const MAX_URL_NEXT = 2 * 86_400; // s; a day, or two when the clock is behind a stored try

export const MAX_URL_TICK = 216000; // one hour of ticks
export const BLOCKS_MIN = 3; // the dev menu's range
export const BLOCKS_MAX = 14;
export const MAX_URL_BOARD = 100_000;

function number(name: string, value: string): number {
  const parsed = Number(value);
  if (value.trim() === '' || !Number.isFinite(parsed)) throw new Error(`URL parameter ${name}: "${value}" is not a number`);
  return parsed;
}

// The page's parameters: a malformed one (a mistyped or edited link) starts the game as if there were none, with the
// reason given to `warn`, instead of a black page. A load whose parameters would have kept the daily's try out of
// storage still does.
export function readUrlParams(search: string, warn: (message: string) => void): UrlParams {
  try {
    return parseUrlParams(search);
  } catch (error) {
    warn(`${(error as Error).message}; starting without URL parameters`);
    return { ...parseUrlParams(''), dailyStorage: dailyStorageAllowed(search) };
  }
}

export function parseUrlParams(search: string): UrlParams {
  const query = new URLSearchParams(search);
  const seed = query.get('seed');
  const blocks = query.get('blocks');
  const day = query.get('day');
  const mode = query.get('mode');
  const camera = query.get('camera');
  const tick = query.get('tick');
  const hud = query.get('hud');
  const cell = query.get('cell');
  const race = query.get('race');
  const gate = query.get('gate');
  const car = query.get('car');
  const state = query.get('state');
  const entry = query.get('entry');
  const edit = query.get('edit');
  const shape = query.get('shape');
  const color = query.get('color');
  const dnf = query.get('dnf');
  const next = query.get('next');
  const giveUp = query.get('giveup');
  const board = query.get('board');
  const audio = query.get('audio');
  const lobby = query.get('lobby');
  const joinStatus = query.get('joinstatus');
  const rule = query.get('rule');
  const members = query.get('members');
  const lobbyRace = query.get('lobbyrace');
  const guest = query.get('guest');
  const ask = query.get('ask');
  const lobbyEdit = query.get('lobbyedit');
  const noCity = query.get('nocity');
  const perf = query.get('perf');
  const autodrive = query.get('autodrive');

  let renderMode: RenderMode | null = null;
  if (mode !== null) {
    const name = Object.keys(RenderMode).find((key) => key.toLowerCase() === mode.toLowerCase());
    if (!name) throw new Error(`URL parameter mode: "${mode}" is not one of ${Object.keys(RenderMode).join(', ')}`);
    renderMode = RenderMode[name as keyof typeof RenderMode];
  }

  let pose: Camera | null = null;
  if (camera !== null) {
    const parts = camera.split(',');
    if (parts.length !== 5) throw new Error('URL parameter camera: expected x,y,z,yaw,pitch (angles in degrees)');
    const [x, y, z, yaw, pitch] = parts.map((part) => number('camera', part));
    const radians = Math.PI / 180;
    pose = { position: [x, y, z], yaw: yaw * radians, pitch: pitch * radians };
  }

  const tickNumber = tick === null ? null : number('tick', tick);
  if (tickNumber !== null && (!Number.isInteger(tickNumber) || tickNumber < 0 || tickNumber > MAX_URL_TICK)) {
    throw new Error(`URL parameter tick: expected a whole number of ticks, 0 to ${MAX_URL_TICK}`);
  }
  const blocksNumber = blocks === null ? null : number('blocks', blocks);
  if (blocksNumber !== null && (!Number.isInteger(blocksNumber) || blocksNumber < BLOCKS_MIN || blocksNumber > BLOCKS_MAX)) {
    throw new Error(`URL parameter blocks: expected a whole number, ${BLOCKS_MIN} to ${BLOCKS_MAX}`);
  }
  const seedNumber = seed === null ? null : number('seed', seed);
  if (seedNumber !== null && (!Number.isInteger(seedNumber) || seedNumber < 0)) {
    throw new Error('URL parameter seed: expected a whole number, 0 or more');
  }

  const dayNumber = day === null ? null : number('day', day);
  if (dayNumber !== null && !Number.isInteger(dayNumber)) throw new Error('URL parameter day: expected a whole number');

  if (hud !== null && hud !== 'test') throw new Error(`URL parameter hud: "${hud}" is not test`);
  const cellWidth = cell === null ? null : number('cell', cell);
  if (cellWidth !== null && (!Number.isInteger(cellWidth) || cellWidth < CELL_WIDTH_MIN || cellWidth > CELL_WIDTH_MAX)) {
    throw new Error(`URL parameter cell: expected a whole number of CSS pixels, ${CELL_WIDTH_MIN} to ${CELL_WIDTH_MAX}`);
  }

  if (race !== null && race !== '0' && race !== '1') throw new Error(`URL parameter race: "${race}" is not 0 or 1`);
  const gateNumber = gate === null ? null : number('gate', gate);
  if (gateNumber !== null && (!Number.isInteger(gateNumber) || gateNumber < 0)) {
    throw new Error('URL parameter gate: expected a whole number, 0 or more');
  }

  let carPose: UrlParams['car'] = null;
  if (car !== null) {
    const parts = car.split(',');
    if (parts.length !== 3) throw new Error('URL parameter car: expected x,z,quarterTurns');
    const [x, z, quarterTurns] = parts.map((part) => number('car', part));
    if (!Number.isInteger(quarterTurns)) throw new Error('URL parameter car: quarterTurns must be a whole number');
    carPose = { x, z, quarterTurns };
  }

  if (state !== null && !Object.keys(URL_STATES).includes(state)) {
    throw new Error(`URL parameter state: "${state}" is not one of ${Object.keys(URL_STATES).join(', ')}`);
  }

  const entryNumber = entry === null ? null : number('entry', entry);
  const entries =
    state === 'results'
      ? RESULTS_OPTIONS.length
      : state === 'dailyresults'
        ? 2
        : state === 'settings'
          ? SETTINGS_ROWS.length
          : state === 'garage'
            ? GARAGE_ROWS.length
            : state === 'createlobby' || (state === 'lobby' && lobbyEdit === '1')
              ? LOBBY_ROWS.length
              : MENU_ENTRIES.length;
  if (entryNumber !== null && (!Number.isInteger(entryNumber) || entryNumber < 0 || entryNumber >= entries)) {
    throw new Error(`URL parameter entry: expected a whole number, 0 to ${entries - 1}`);
  }

  if (edit !== null && state === 'createlobby') {
    if (edit.length > SEED_DIGITS || !/^[0-9]*$/.test(edit)) throw new Error(`URL parameter edit: with state=createlobby up to ${SEED_DIGITS} digits`);
    if (entryNumber !== null && entryNumber !== 0) throw new Error('URL parameter edit: with state=createlobby the seed row is typed, so entry= must be 0 or absent');
  } else if (edit !== null && state === 'joinlobby') {
    if (edit.length > LOBBY_CODE_LENGTH || [...edit].some((char) => codeCharacter(char) !== char)) {
      throw new Error(`URL parameter edit: with state=joinlobby up to ${LOBBY_CODE_LENGTH} upper-case code characters`);
    }
  } else if (edit !== null && (state !== 'settings' || edit.length > NICKNAME_MAX || ![...edit].every(nicknameCharacter))) {
    throw new Error(`URL parameter edit: needs state=settings and up to ${NICKNAME_MAX} letters, digits or spaces, state=createlobby and digits, or state=joinlobby and a code`);
  }
  if (joinStatus !== null && (state !== 'joinlobby' || !JOIN_STATUSES.includes(joinStatus as JoinStatus))) {
    throw new Error(`URL parameter joinstatus: needs state=joinlobby and one of ${JOIN_STATUSES.join(', ')}`);
  }
  if (rule !== null && (rule !== '1' || state !== 'settings' || edit === null)) throw new Error('URL parameter rule: only rule=1, with state=settings and edit=');
  const membersNumber = members === null ? null : number('members', members);
  if (membersNumber !== null && (state !== 'lobby' || !Number.isInteger(membersNumber) || membersNumber < 1 || membersNumber > MAX_PLAYERS)) {
    throw new Error(`URL parameter members: needs state=lobby and a whole number, 1 to ${MAX_PLAYERS}`);
  }

  if (lobbyRace !== null && (state !== 'lobby' || tick === null || !SAMPLE_RACE_KINDS.includes(lobbyRace as SampleRaceKind))) {
    throw new Error(`URL parameter lobbyrace: needs state=lobby, tick= and one of ${SAMPLE_RACE_KINDS.join(', ')}`);
  }
  // A held lobby race needs a city that holds a lobby route: blocks= absent or one of the lobby sizes.
  if (lobbyRace !== null && blocksNumber !== null && !Object.values(LOBBY_BLOCKS).includes(blocksNumber)) {
    throw new Error(`URL parameter lobbyrace: blocks= must be absent or a lobby size (${Object.values(LOBBY_BLOCKS).join(', ')})`);
  }
  if (guest !== null && (guest !== '1' || state !== 'lobby' || membersNumber === null || membersNumber < 2)) throw new Error('URL parameter guest: only guest=1, with state=lobby and members= of 2 or more');
  if (ask !== null && (ask !== '1' || guest !== null || (lobbyRace !== 'countdown' && lobbyRace !== 'racing'))) throw new Error('URL parameter ask: only ask=1, with lobbyrace=countdown or racing and not guest');
  if (lobbyEdit !== null && (lobbyEdit !== '1' || state !== 'lobby' || guest !== null || ask !== null)) throw new Error('URL parameter lobbyedit: only lobbyedit=1, with state=lobby, not guest or ask');
  if (noCity !== null && noCity !== '1') throw new Error('URL parameter nocity: only nocity=1');
  if (perf !== null && perf !== '1') throw new Error('URL parameter perf: only perf=1');
  if (autodrive !== null && autodrive !== '1') throw new Error('URL parameter autodrive: only autodrive=1');

  const urlState = state === null ? 'menu' : URL_STATES[state];
  const daily = DAILY_STATES.includes(urlState);
  if (daily && blocksNumber !== null) throw new Error(`URL parameter state: ${state} uses the daily's city, not blocks=`);
  if (daily && (dayNumber === null || seedNumber !== null)) throw new Error(`URL parameter state: ${state} needs day= and no seed=`);
  if (dnf !== null && (dnf !== '1' || urlState !== 'dailyResults')) throw new Error('URL parameter dnf: only dnf=1, with state=dailyresults');
  const nextNumber = next === null ? null : number('next', next);
  if (nextNumber !== null && (!daily || !Number.isInteger(nextNumber) || nextNumber < 0 || nextNumber > MAX_URL_NEXT)) {
    throw new Error(`URL parameter next: needs a daily state and a whole number of seconds, 0 to ${MAX_URL_NEXT}`);
  }
  if (giveUp !== null && (giveUp !== '1' || urlState !== 'dailyRace')) throw new Error('URL parameter giveup: only giveup=1, with state=dailyrace');
  const boardNumber = board === null ? null : number('board', board);
  if (boardNumber !== null && (urlState !== 'dailyResults' || !Number.isInteger(boardNumber) || boardNumber < 0 || boardNumber > MAX_URL_BOARD)) {
    throw new Error(`URL parameter board: needs state=dailyresults and a whole number of runs, 0 to ${MAX_URL_BOARD}`);
  }
  if (boardNumber === 0 && dnf === null) throw new Error('URL parameter board: a finished run is on the board, so board=0 needs dnf=1');

  if (audio !== null && audio !== 'debug') throw new Error(`URL parameter audio: "${audio}" is not debug`);
  if (lobby !== null && lobby !== 'debug') throw new Error(`URL parameter lobby: "${lobby}" is not debug`);

  // The daily states are for pictures: on a normal load they would race a day's route or show a result without its
  // stored try, so they are ignored there and the game opens on the menu.
  const shot = query.has('shot') || tick !== null;
  const ignored = daily && !shot;

  const carShape = shape === null ? null : (CAR_SHAPES.find((name) => name === shape) ?? null);
  if (shape !== null && !carShape) throw new Error(`URL parameter shape: "${shape}" is not one of ${CAR_SHAPES.join(', ')}`);
  if (color !== null && !CAR_COLORS.some(({ id }) => id === color)) {
    throw new Error(`URL parameter color: "${color}" is not one of ${CAR_COLORS.map(({ id }) => id).join(', ')}`);
  }

  return {
    seed: seedNumber,
    blocks: blocksNumber,
    day: dayNumber,
    renderMode,
    camera: pose,
    tick: tickNumber,
    shot,
    drive: query.get('drive') === '1',
    replay: query.get('replay') === '1',
    hud,
    cellWidth,
    race: race !== '0',
    gate: gateNumber,
    car: carPose,
    state: ignored ? 'menu' : urlState,
    dnf: !ignored && dnf === '1',
    next: ignored ? null : nextNumber,
    giveUp: !ignored && giveUp === '1',
    board: ignored ? null : boardNumber,
    entry: entryNumber,
    edit,
    joinStatus: joinStatus as JoinStatus | null,
    rule: rule === '1',
    members: membersNumber,
    lobbyRace: lobbyRace as SampleRaceKind | null,
    guest: guest === '1',
    ask: ask === '1',
    lobbyEdit: lobbyEdit === '1',
    noCity: noCity === '1',
    shape: carShape,
    color,
    lobbyDebug: lobby === 'debug',
    audioDebug: audio === 'debug',
    dailyStorage: dailyStorageAllowed(search),
    perf: perf === '1',
    autodrive: autodrive === '1',
  };
}
