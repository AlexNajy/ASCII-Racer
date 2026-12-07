import { describe, expect, it } from 'vitest';
import { DEFAULT_CITY_SETTINGS, generateCity } from '../game/city.ts';
import { createRace, goTick } from '../game/race.ts';
import { roadGraph } from '../game/roadGraph.ts';
import { generateRoute } from '../game/route.ts';
import {
  afterLobbyLeft,
  afterTick,
  dailyRacing,
  dailyEntryCount,
  dailyResults,
  picksShare,
  FIRST_OPTION,
  giveUp,
  loadingDaily,
  menuAt,
  opensDaily,
  raceFinished,
  GARAGE,
  loaded,
  loading,
  MENU,
  moveSelection,
  preRace,
  pressEnter,
  pressEscape,
  race,
  RESULTS_AFTER_TICKS,
  SETTINGS,
  CREATE_LOBBY,
  hostLobby,
  guestLobby,
  joinLobbyAt,
  loadingChangedLobby,
  loadingJoinedLobby,
  loadingLobby,
  RESULTS_OPTIONS,
  selectEntry,
  type GameState,
} from './gameState.ts';
import { entryEnabled, FIRST_ENTRY, MENU_ENTRIES, screenEntry } from './mainMenu.ts';
import { SETTINGS_ROWS } from './settingsMenu.ts';
import { createLobbyScreen, LOBBY_ROWS } from './createLobbyMenu.ts';
import { defaultLobbySettings } from '../game/lobbySettings.ts';
import { carSettingsFor, DAILY_CAR_SETTINGS } from './flow.ts';

const route = generateRoute(roadGraph(generateCity({ ...DEFAULT_CITY_SETTINGS })), 1);
const other = generateRoute(roadGraph(generateCity({ ...DEFAULT_CITY_SETTINGS, seed: 2 })), 2);
const DAY = 330;
const PRE_RACE = preRace(DAY, route);
const DAILY = dailyRacing(DAY, route);
const UNLIMITED_MENU = menuAt('unlimited');
const RACE = race('unlimited', route);
const results = (selected: number): GameState => ({ kind: 'results', mode: 'unlimited', route, ticks: 100, selected });
const RESULTS = results(FIRST_OPTION);
const option = (name: (typeof RESULTS_OPTIONS)[number]) => RESULTS_OPTIONS.indexOf(name);
const LOADING = loading('unlimited');

describe('game state', () => {
  it('goes from unlimited on the menu through loading to the race on the new route', () => {
    const next = pressEnter(UNLIMITED_MENU);
    expect(next).toEqual({ kind: 'loading', mode: 'unlimited' });
    expect(next).toEqual(loading('unlimited'));
    expect(loaded(next, route)).toEqual({ kind: 'race', mode: 'unlimited', route });
  });

  it("goes from the daily's pre-race screen to its race on the same day", () => {
    expect(pressEnter(PRE_RACE)).toEqual({ kind: 'race', mode: 'daily', day: DAY, route, givingUp: false, finished: null });
  });

  it('goes to the menu when no new route could be made, unlimited selected', () => {
    expect(loaded(LOADING, null)).toEqual(UNLIMITED_MENU);
  });

  it('ignores Enter while racing', () => {
    expect(pressEnter(RACE)).toBe(RACE);
  });

  it("loads a new city only for the menu's unlimited and for next", () => {
    for (const state of [PRE_RACE, RACE, results(option('again')), results(option('menu'))]) {
      expect(pressEnter(state).kind).not.toBe('loading');
    }
    expect(pressEnter(results(option('next')))).toEqual(LOADING);
  });

  it('ignores Enter, Escape, the selection and the ticks while loading, however often', () => {
    let state = LOADING;
    for (let i = 0; i < 5; i++) {
      state = pressEscape(pressEnter(state));
      state = selectEntry(moveSelection(state, 1), 0);
    }
    expect(state).toBe(LOADING);
    const current = createRace(route, 0);
    current.phase = 'finished';
    expect(afterTick(LOADING, current, current.finishTick + RESULTS_AFTER_TICKS)).toBe(LOADING);
  });

  it('starts a race only from the loading state', () => {
    for (const state of [MENU, PRE_RACE, RACE, RESULTS, SETTINGS, GARAGE]) expect(loaded(state, other)).toBe(state);
  });

  it('offers again, next and menu after the finish, again first', () => {
    expect(RESULTS_OPTIONS).toEqual(['again', 'next', 'menu']);
    expect(RESULTS_OPTIONS[FIRST_OPTION]).toBe('again');
  });

  it('races the same route again on again', () => {
    const next = pressEnter(results(option('again')));
    expect(next).toEqual(RACE);
    if (next.kind === 'race') expect(next.route).toBe(route);
  });

  it('races a new route on next, or goes to the menu when none could be made', () => {
    const next = pressEnter(results(option('next')));
    expect(loaded(next, other)).toEqual(race('unlimited', other));
    expect(loaded(next, null)).toEqual(UNLIMITED_MENU);
  });

  it('goes to the menu on menu, unlimited selected', () => {
    expect(pressEnter(results(option('menu')))).toEqual(UNLIMITED_MENU);
  });

  it('moves and points at the finish screen options, wrapping round', () => {
    expect(moveSelection(results(0), 1)).toEqual(results(1));
    expect(moveSelection(results(0), -1)).toEqual(results(2));
    expect(moveSelection(results(2), 1)).toEqual(results(0));
    expect(selectEntry(results(0), 2)).toEqual(results(2));
    expect(selectEntry(RESULTS, FIRST_OPTION)).toBe(RESULTS);
    for (const index of [-1, 3, 0.5]) expect(selectEntry(RESULTS, index)).toBe(RESULTS);
  });

  it('goes back to the menu on Escape from every other state', () => {
    for (const state of [RACE, RESULTS]) expect(pressEscape(state)).toEqual(UNLIMITED_MENU);
    for (const state of [PRE_RACE, dailyResults(DAY, null)]) expect(pressEscape(state)).toEqual(MENU);
    expect(pressEscape(MENU)).toBe(MENU);
    expect(pressEscape(LOADING)).toBe(LOADING);
  });

  it('shows the results RESULTS_AFTER_TICKS after the finish, with the race time', () => {
    const current = createRace(route, 50);
    expect(afterTick(RACE, current, goTick(current) + 10)).toBe(RACE);
    current.phase = 'finished';
    current.finishTick = goTick(current) + 1234;
    expect(afterTick(RACE, current, current.finishTick)).toBe(RACE);
    expect(afterTick(RACE, current, current.finishTick + RESULTS_AFTER_TICKS - 1)).toBe(RACE);
    expect(afterTick(RACE, current, current.finishTick + RESULTS_AFTER_TICKS)).toEqual({ kind: 'results', mode: 'unlimited', route, ticks: 1234, selected: FIRST_OPTION });
  });

  it('moves on by itself only from a finished race', () => {
    const current = createRace(route, 0);
    current.phase = 'finished';
    current.finishTick = goTick(current);
    const late = current.finishTick + RESULTS_AFTER_TICKS;
    for (const state of [MENU, PRE_RACE, RESULTS]) expect(afterTick(state, current, late)).toBe(state);
    expect(afterTick(RACE, null, late)).toBe(RACE);
  });

  it('starts the menu on daily, the first entry built', () => {
    expect(MENU_ENTRIES.map((entry) => entry.label)).toEqual(['daily', 'unlimited', 'join lobby', 'create lobby', 'garage', 'settings']);
    expect(FIRST_ENTRY).toBe(0);
    expect(MENU).toEqual({ kind: 'menu', selected: 0 });
    expect(UNLIMITED_MENU).toEqual({ kind: 'menu', selected: 1 });
    expect(MENU_ENTRIES.map((_, i) => entryEnabled(i))).toEqual([true, true, true, true, true, true]);
  });

  it('moves the selection up and down, wrapping round at both ends', () => {
    const at = (selected: number): GameState => ({ kind: 'menu', selected });
    expect(moveSelection(at(1), 1)).toEqual(at(2));
    expect(moveSelection(at(1), -1)).toEqual(at(0));
    expect(moveSelection(at(0), -1)).toEqual(at(5));
    expect(moveSelection(at(5), 1)).toEqual(at(0));
    for (const state of [PRE_RACE, RACE]) expect(moveSelection(state, 1)).toBe(state);
  });

  it('selects an entry under the pointer, the same state when nothing changes', () => {
    expect(selectEntry(MENU, 4)).toEqual({ kind: 'menu', selected: 4 });
    expect(selectEntry(MENU, FIRST_ENTRY)).toBe(MENU);
    for (const index of [-1, 6, 1.5]) expect(selectEntry(MENU, index)).toBe(MENU);
    expect(selectEntry(RACE, 0)).toBe(RACE);
  });

  it('does nothing on Enter over an entry not built yet', () => {
    for (let i = 0; i < MENU_ENTRIES.length; i++) {
      if (entryEnabled(i)) continue;
      const state: GameState = { kind: 'menu', selected: i };
      expect(pressEnter(state)).toBe(state);
    }
  });

  it('goes back to the menu with the entry it came from selected', () => {
    expect(pressEscape(RACE)).toEqual({ kind: 'menu', selected: screenEntry('unlimited') });
    expect(pressEscape(PRE_RACE)).toEqual({ kind: 'menu', selected: screenEntry('daily') });
    const elsewhere: GameState = { kind: 'menu', selected: 4 };
    expect(pressEscape(elsewhere)).toBe(elsewhere);
  });

  it('opens the settings from their entry without loading, and goes back to it on Escape', () => {
    const entry = MENU_ENTRIES.findIndex((e) => e.label === 'settings');
    expect(screenEntry('settings')).toBe(entry);
    const opened = pressEnter({ kind: 'menu', selected: entry });
    expect(opened).toEqual({ kind: 'settings', selected: 0, editing: null });
    expect(opened).toBe(SETTINGS);
    expect(pressEscape(opened)).toEqual({ kind: 'menu', selected: entry });
    expect(pressEnter(opened)).toBe(opened);
    expect(afterTick(opened, null, 1000)).toBe(opened);
  });

  it('drops a nickname being typed on Escape before leaving the settings', () => {
    const typing: GameState = { kind: 'settings', selected: 0, editing: { text: 'abc', ruleShown: false } };
    expect(pressEscape(typing)).toEqual({ kind: 'settings', selected: 0, editing: null });
  });

  it('moves and points at the settings rows, wrapping round, but not while typing', () => {
    const at = (selected: number): GameState => ({ kind: 'settings', selected, editing: null });
    const last = SETTINGS_ROWS.length - 1;
    expect(moveSelection(at(0), 1)).toEqual(at(1));
    expect(moveSelection(at(0), -1)).toEqual(at(last));
    expect(moveSelection(at(last), 1)).toEqual(at(0));
    expect(selectEntry(at(0), 3)).toEqual(at(3));
    const same = at(2);
    expect(selectEntry(same, 2)).toBe(same);
    expect(selectEntry(same, SETTINGS_ROWS.length)).toBe(same);
    const typing: GameState = { kind: 'settings', selected: 0, editing: { text: 'w', ruleShown: false } };
    expect(moveSelection(typing, 1)).toBe(typing);
    expect(selectEntry(typing, 2)).toBe(typing);
  });

  it('opens the garage from its entry without loading, and goes back to it on Escape', () => {
    const entry = MENU_ENTRIES.findIndex((e) => e.label === 'garage');
    expect(screenEntry('garage')).toBe(entry);
    const opened = pressEnter({ kind: 'menu', selected: entry });
    expect(opened).toEqual({ kind: 'garage', selected: 0 });
    expect(opened).toBe(GARAGE);
    expect(pressEscape(opened)).toEqual({ kind: 'menu', selected: entry });
    expect(pressEnter(opened)).toBe(opened);
    expect(afterTick(opened, null, 1000)).toBe(opened);
  });

  it('moves and points at the garage rows, wrapping round', () => {
    const at = (selected: number): GameState => ({ kind: 'garage', selected });
    expect(moveSelection(at(0), 1)).toEqual(at(1));
    expect(moveSelection(at(1), 1)).toEqual(at(0));
    expect(moveSelection(at(0), -1)).toEqual(at(1));
    expect(selectEntry(at(0), 1)).toEqual(at(1));
    const same = at(1);
    expect(selectEntry(same, 1)).toBe(same);
    expect(selectEntry(same, 2)).toBe(same);
    expect(selectEntry(same, -1)).toBe(same);
  });
});

describe('daily game state', () => {
  it('opens the daily from its menu entry, and from its results once the next day has begun', () => {
    expect(opensDaily({ kind: 'menu', selected: screenEntry('daily') }, DAY)).toBe(true);
    expect(opensDaily(UNLIMITED_MENU, DAY)).toBe(false);
    expect(opensDaily(dailyResults(DAY, 100), DAY)).toBe(false);
    expect(opensDaily(dailyResults(DAY, 100, 1), DAY + 1)).toBe(true);
    expect(opensDaily(dailyResults(DAY, 100), DAY + 1)).toBe(false); // share is selected
    expect(opensDaily(dailyResults(DAY, null), DAY + 1)).toBe(true);
    for (const state of [PRE_RACE, DAILY, RACE, RESULTS, LOADING, SETTINGS, GARAGE]) expect(opensDaily(state, DAY + 1)).toBe(false);
  });

  it("leaves the daily entry's Enter to dailyEntry", () => {
    const state: GameState = { kind: 'menu', selected: screenEntry('daily') };
    expect(pressEnter(state)).toBe(state);
  });

  it('builds the city of the day, then shows the pre-race screen of the same day', () => {
    expect(loaded(loadingDaily(DAY, route), route)).toEqual(PRE_RACE);
    expect(loaded(loadingDaily(DAY, route), null)).toEqual(MENU);
    const held = loadingDaily(DAY, route);
    expect(pressEnter(held)).toBe(held);
    expect(pressEscape(held)).toBe(held);
  });

  it('asks on Escape before giving up, a second Escape keeps driving, Enter gives up', () => {
    const asking = pressEscape(DAILY);
    expect(asking).toEqual({ ...DAILY, givingUp: true });
    expect(pressEscape(asking)).toEqual(DAILY);
    expect(pressEnter(DAILY)).toBe(DAILY);
    expect(pressEnter(asking)).toEqual(dailyResults(DAY, null));
  });

  it('never asks, nor gives up, where the question cannot be shown', () => {
    expect(pressEscape(DAILY, false)).toBe(DAILY);
    const asking = pressEscape(DAILY);
    expect(pressEnter(asking, false)).toBe(asking);
    expect(pressEscape(asking, false)).toEqual(DAILY);
    expect(pressEscape(RACE, false)).toEqual(pressEscape(RACE));
  });

  it('gives up only a daily race', () => {
    expect(giveUp(DAILY)).toEqual(dailyResults(DAY, null));
    for (const state of [RACE, PRE_RACE, MENU, RESULTS]) expect(giveUp(state)).toBe(state);
  });

  it('stops asking at the finish, and Escape then goes straight to the time', () => {
    const finished = raceFinished(pressEscape(DAILY), 4321);
    expect(finished).toEqual({ ...DAILY, finished: 4321 });
    expect(raceFinished(finished, 9999)).toBe(finished);
    expect(raceFinished(RACE, 9999)).toBe(RACE);
    expect(pressEscape(finished)).toEqual(dailyResults(DAY, 4321));
    expect(pressEnter(finished)).toBe(finished);
  });

  it('shows the daily results RESULTS_AFTER_TICKS after the finish, for the day the race belongs to', () => {
    const current = createRace(route, 0);
    current.phase = 'finished';
    current.finishTick = goTick(current) + 777;
    const finished = raceFinished(DAILY, 777);
    expect(afterTick(finished, current, current.finishTick + RESULTS_AFTER_TICKS - 1)).toBe(finished);
    expect(afterTick(finished, current, current.finishTick + RESULTS_AFTER_TICKS)).toEqual(dailyResults(DAY, 777));
  });

  it('selects share first for a finished try and menu for one that did not finish', () => {
    expect(dailyResults(DAY, 100)).toMatchObject({ selected: 0 });
    expect(picksShare(dailyResults(DAY, 100))).toBe(true);
    expect(picksShare(dailyResults(DAY, 100, 1))).toBe(false);
    expect(picksShare(dailyResults(DAY, null))).toBe(false);
    expect(dailyEntryCount(100)).toBe(2);
    expect(dailyEntryCount(null)).toBe(1);
  });

  it('moves the daily results selection with wrapping and the pointer, and stays on the screen for share', () => {
    const shown = dailyResults(DAY, 100);
    expect(moveSelection(shown, 1)).toEqual(dailyResults(DAY, 100, 1));
    expect(moveSelection(shown, -1)).toEqual(dailyResults(DAY, 100, 1));
    expect(moveSelection(moveSelection(shown, 1), 1)).toEqual(shown);
    expect(selectEntry(shown, 1)).toEqual(dailyResults(DAY, 100, 1));
    expect(selectEntry(shown, 0)).toBe(shown);
    expect(selectEntry(shown, 2)).toBe(shown);
    expect(pressEnter(shown)).toBe(shown);
  });

  it('goes from the daily results to the menu on Enter on menu and on Escape', () => {
    const shown = dailyResults(DAY, 100, 1);
    expect(pressEnter(shown)).toEqual(MENU);
    expect(pressEscape(shown)).toEqual(MENU);
    expect(pressEscape(dailyResults(DAY, 100))).toEqual(MENU);
    expect(afterTick(shown, null, 1000)).toBe(shown);
  });

  it('has only menu when the try did not finish', () => {
    const shown = dailyResults(DAY, null);
    expect(moveSelection(shown, 1)).toBe(shown);
    expect(moveSelection(shown, -1)).toBe(shown);
    expect(selectEntry(shown, 1)).toBe(shown);
    expect(pressEnter(shown)).toEqual(MENU);
  });
});

describe('lobby states', () => {
  const entry = MENU_ENTRIES.findIndex((e) => e.label === 'create lobby');
  const draft = { ...createLobbyScreen().draft, size: 'large' as const };
  const lobby = hostLobby('ABC234', defaultLobbySettings(77));

  it('opens the create lobby screen from its entry, and Escape goes back to it selected', () => {
    expect(entryEnabled(entry)).toBe(true);
    expect(screenEntry('createLobby')).toBe(entry);
    const opened = pressEnter({ kind: 'menu', selected: entry });
    expect(opened).toBe(CREATE_LOBBY);
    expect(opened).toEqual({ kind: 'createLobby', selected: 0, draft: createLobbyScreen().draft, editing: null });
    expect(pressEscape(opened)).toEqual({ kind: 'menu', selected: entry });
    expect(pressEnter(opened)).toBe(opened); // its keys are createLobbyKey's
    expect(afterTick(opened, null, 1000)).toBe(opened);
  });

  it('join lobby opens its screen; Esc there or as a guest goes back to it on the menu', () => {
    const join = MENU_ENTRIES.findIndex((e) => e.label === 'join lobby');
    expect(entryEnabled(join)).toBe(true);
    expect(pressEnter({ kind: 'menu', selected: join })).toEqual({ kind: 'joinLobby', code: '', status: null });
    const screen = joinLobbyAt('ABC234', 'joining');
    expect(pressEnter(screen)).toBe(screen);
    expect(moveSelection(screen, 1)).toBe(screen);
    expect(pressEscape(screen)).toEqual({ kind: 'menu', selected: join });
    const settings = defaultLobbySettings(5);
    expect(pressEscape(guestLobby('ABC234', settings))).toEqual({ kind: 'menu', selected: join });
    expect(pressEscape(hostLobby('ABC234', settings))).toEqual({ kind: 'menu', selected: MENU_ENTRIES.findIndex((e) => e.label === 'create lobby') });
  });

  it('a page restored after its lobby was left: the host on the menu, a guest on the join screen saying it closed', () => {
    const settings = defaultLobbySettings(5);
    const create = { kind: 'menu', selected: MENU_ENTRIES.findIndex((e) => e.label === 'create lobby') };
    expect(afterLobbyLeft(hostLobby('ABC234', settings))).toEqual(create);
    expect(afterLobbyLeft({ ...hostLobby('ABC234', settings), asking: true } as GameState)).toEqual(create);
    expect(afterLobbyLeft(loadingChangedLobby('ABC234', settings))).toEqual(create);
    expect(afterLobbyLeft(guestLobby('ABC234', settings))).toEqual(joinLobbyAt('ABC234', 'closed'));
    expect(afterLobbyLeft(loadingJoinedLobby('ABC234', settings))).toEqual(joinLobbyAt('ABC234', 'closed'));
    expect(afterLobbyLeft(joinLobbyAt('ABC234', 'joining'))).toEqual({ kind: 'menu', selected: MENU_ENTRIES.findIndex((e) => e.label === 'join lobby') });
    for (const state of [joinLobbyAt('ABC234', 'closed'), joinLobbyAt('', null), menuAt('unlimited'), loadingLobby(createLobbyScreen().draft)]) expect(afterLobbyLeft(state)).toBeNull();
  });

  it("a joined lobby's loading builds from the host's settings and drives with the fixed car", () => {
    const settings = defaultLobbySettings(5);
    const state = loadingJoinedLobby('ABC234', settings);
    expect(state).toEqual({ kind: 'loading', mode: 'joinedLobby', code: 'ABC234', settings });
    expect(loaded(state, null)).toEqual({ kind: 'menu', selected: MENU_ENTRIES.findIndex((e) => e.label === 'join lobby') });
    expect(pressEnter(state)).toBe(state);
    expect(pressEscape(state)).toBe(state);
    expect(carSettingsFor(state, { ...DAILY_CAR_SETTINGS, topSpeed: 1 })).toBe(DAILY_CAR_SETTINGS);
    expect(carSettingsFor(guestLobby('ABC234', settings), { ...DAILY_CAR_SETTINGS, topSpeed: 1 })).toBe(DAILY_CAR_SETTINGS);
  });

  it('drops a seed being typed on Escape before leaving', () => {
    const typing: GameState = { kind: 'createLobby', ...createLobbyScreen(), editing: { text: '12', invalid: false } };
    expect(pressEscape(typing)).toEqual({ kind: 'createLobby', ...createLobbyScreen(), editing: null });
  });

  it('moves and points at the rows, wrapping round, but not while typing', () => {
    const at = (selected: number): GameState => ({ kind: 'createLobby', ...createLobbyScreen(undefined, selected) });
    const last = LOBBY_ROWS.length - 1;
    expect(moveSelection(at(0), 1)).toEqual(at(1));
    expect(moveSelection(at(0), -1)).toEqual(at(last));
    expect(moveSelection(at(last), 1)).toEqual(at(0));
    expect(selectEntry(at(0), 3)).toEqual(at(3));
    const same = at(2);
    expect(selectEntry(same, 2)).toBe(same);
    expect(selectEntry(same, LOBBY_ROWS.length)).toBe(same);
    const typing: GameState = { kind: 'createLobby', ...createLobbyScreen(), editing: { text: '1', invalid: false } };
    expect(moveSelection(typing, 1)).toBe(typing);
    expect(selectEntry(typing, 2)).toBe(typing);
  });

  it('loads the lobby city and then hosts it; the loading line ignores Enter and Escape', () => {
    const building = loadingLobby(draft);
    expect(building).toEqual({ kind: 'loading', mode: 'lobby', draft });
    expect(pressEnter(building)).toBe(building);
    expect(pressEscape(building)).toBe(building);
    expect(loaded(building, null)).toEqual({ kind: 'menu', selected: screenEntry('createLobby') });
    expect(lobby).toEqual({ kind: 'lobby', role: 'host', code: 'ABC234', settings: defaultLobbySettings(77) });
  });

  it('closes the lobby on Escape, back to the create lobby entry, and never asks', () => {
    expect(pressEscape(lobby)).toEqual({ kind: 'menu', selected: entry });
    expect(pressEscape(lobby, false)).toEqual({ kind: 'menu', selected: entry });
    expect(pressEnter(lobby)).toBe(lobby);
    expect(afterTick(lobby, null, 100000)).toBe(lobby);
    expect(moveSelection(lobby, 1)).toBe(lobby);
    expect(selectEntry(lobby, 1)).toBe(lobby);
  });
});
