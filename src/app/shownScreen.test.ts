import { describe, expect, it } from 'vitest';
import { dailyRace } from '../game/daily.ts';
import { defaultLobbySettings } from '../game/lobbySettings.ts';
import { applyLobbyScreen, createLobbyKey, createLobbyScreen, lobbySettingsOf, LOBBY_ROWS } from './createLobbyMenu.ts';
import { dailyEntry, startDaily } from './dailyFlow.ts';
import { CREATE_LOBBY, dailyRacing, dailyResults, hostLobby, loaded, loading, loadingChangedLobby, loadingLobby, MENU, pressEnter, pressEscape, race, type GameState, type LobbyState } from './gameState.ts';
import { lobbyKey } from './lobbyMenu.ts';
import { settingsKeyFromEvent } from './settingsMenu.ts';
import { asksQuestion, drawnScreen, ENTER_CODES, isEnterCode, screenDrawn, screenOf } from './shownScreen.ts';

const DAY = 329;
const today = dailyRace(DAY);
const tomorrow = dailyRace(DAY + 1);
const settings = defaultLobbySettings(7);

// A page as main.ts wires it: frames record the screen drawn, Enter acts only on a drawn screen.
function page(start: GameState) {
  let state = start;
  let drawn: string | null = null;
  return {
    get state() {
      return state;
    },
    frame(questionShown = true) {
      drawn = drawnScreen(state, questionShown);
    },
    set(next: GameState) {
      state = next;
    },
    enter(act: (state: GameState, onScreen: boolean) => GameState) {
      if (screenDrawn(state, drawn)) state = act(state, true);
    },
    onScreen: () => screenDrawn(state, drawn),
  };
}
const startToday = (state: GameState) => (state.kind === 'preRace' ? startDaily(state, null, DAY, () => true) : state);

describe('Enter on a screen no frame has drawn', () => {
  it('is dropped on a pre-race screen reached through the loading line, and starts the countdown once a frame drew it', () => {
    const p = page(MENU);
    p.frame();
    p.enter(() => dailyEntry(DAY, null, () => false));
    expect(p.state).toEqual({ kind: 'loading', mode: 'daily', day: DAY, route: today.route });
    p.frame();
    p.enter(startToday); // during the build: the loading state ignores it anyway
    p.set(loaded(p.state, today.route));
    p.enter(startToday); // queued behind the build
    expect(p.state).toEqual({ kind: 'preRace', day: DAY, route: today.route });
    p.frame();
    p.enter(startToday);
    expect(p.state).toEqual(dailyRacing(DAY, today.route));
  });

  it('is dropped on a pre-race screen reached without a build until a frame drew it', () => {
    const p = page(MENU);
    p.frame();
    p.enter(() => dailyEntry(DAY, null, () => true));
    p.enter(startToday);
    expect(p.state.kind).toBe('preRace');
    p.frame();
    p.enter(startToday);
    expect(p.state).toEqual(dailyRacing(DAY, today.route));
  });

  it("is dropped on the next day's pre-race screen after the results' play", () => {
    const p = page(dailyResults(DAY, null));
    p.frame();
    const startTomorrow = (state: GameState) => (state.kind === 'preRace' ? startDaily(state, null, DAY + 1, () => true) : state);
    p.enter(() => dailyEntry(DAY + 1, null, () => false));
    p.frame();
    p.set(loaded(p.state, tomorrow.route));
    p.enter(startTomorrow);
    expect(p.state).toEqual({ kind: 'preRace', day: DAY + 1, route: tomorrow.route });
    p.frame();
    p.enter(startTomorrow);
    expect(p.state).toEqual(dailyRacing(DAY + 1, tomorrow.route));
  });

  it("is dropped in the host's lobby just created, and starts a race once a frame drew it", () => {
    const create = { ...CREATE_LOBBY, selected: LOBBY_ROWS.indexOf('create') } as Extract<GameState, { kind: 'createLobby' }>;
    expect(createLobbyKey(create, 'enter').create).toBe(true);
    const p = page(create);
    p.frame();
    p.enter(() => loadingLobby(create.draft));
    p.frame();
    p.set(hostLobby('ABCDEF', lobbySettingsOf(create.draft, 7)));
    let started = false;
    const hostEnter = (state: GameState, onScreen: boolean) => {
      if (state.kind !== 'lobby') return state;
      const change = lobbyKey(state, 'enter', { racing: false, canAsk: true, onScreen, now: 0 });
      started ||= change.start;
      return change.state;
    };
    p.enter(hostEnter);
    expect(started).toBe(false);
    p.frame();
    p.enter(hostEnter);
    expect(started).toBe(true);
  });

  it("is dropped in the lobby after the host's apply rebuilt the city, and on its settings screen just opened", () => {
    const host = hostLobby('ABCDEF', settings) as LobbyState;
    const p = page({ ...host, settingsScreen: applyLobbyScreen(settings) });
    expect(p.onScreen()).toBe(false);
    p.frame();
    expect(p.onScreen()).toBe(true);
    p.set(loadingChangedLobby('ABCDEF', settings));
    p.frame();
    p.set(host);
    expect(p.onScreen()).toBe(false);
    p.frame();
    expect(p.onScreen()).toBe(true);
  });

  it("does not count a selection or typing as another screen", () => {
    const p = page(MENU);
    p.frame();
    p.set({ kind: 'menu', selected: 3 });
    expect(p.onScreen()).toBe(true);
    const results: GameState = { kind: 'results', mode: 'unlimited', route: today.route, ticks: 600, selected: 0 };
    expect(screenOf({ ...results, selected: 2 } as GameState)).toBe(screenOf(results));
    expect(screenOf({ kind: 'createLobby', ...createLobbyScreen(undefined, 2) })).toBe(screenOf(CREATE_LOBBY));
  });

  it('counts the loading line as its own screen, and every day and time of the daily as another', () => {
    expect(screenOf(loading('unlimited'))).not.toBe(screenOf(race('unlimited', today.route)));
    expect(screenOf({ kind: 'preRace', day: DAY, route: today.route })).not.toBe(screenOf({ kind: 'preRace', day: DAY + 1, route: tomorrow.route }));
    expect(screenOf(dailyResults(DAY, null))).not.toBe(screenOf(dailyResults(DAY, 600)));
    expect(screenOf(hostLobby('ABCDEF', settings))).not.toBe(screenOf(hostLobby('ABCDEG', settings)));
  });

  it("keeps the unlimited results' entries acting after a drawn frame", () => {
    const results: GameState = { kind: 'results', mode: 'unlimited', route: today.route, ticks: 600, selected: 0 };
    const p = page(results);
    p.enter((state) => pressEnter(state));
    expect(p.state).toBe(results);
    p.frame();
    p.enter((state) => pressEnter(state));
    expect(p.state).toEqual(race('unlimited', today.route));
  });
});

describe('the questions', () => {
  it('gives up only once a frame showed the question, as before', () => {
    const p = page(dailyRacing(DAY, today.route));
    p.frame();
    p.set(pressEscape(p.state));
    expect(asksQuestion(p.state)).toBe(true);
    p.enter((state, onScreen) => pressEnter(state, onScreen));
    expect(p.state).toEqual({ ...dailyRacing(DAY, today.route), givingUp: true });
    p.frame(false); // the question could not be drawn
    p.enter((state, onScreen) => pressEnter(state, onScreen));
    expect(p.state).toEqual({ ...dailyRacing(DAY, today.route), givingUp: true });
    p.frame();
    p.enter((state, onScreen) => pressEnter(state, onScreen));
    expect(p.state).toEqual(dailyResults(DAY, null));
  });

  it("ends the lobby race only once a frame showed the host's question", () => {
    let ended = false;
    const hostEnter = (state: GameState, onScreen: boolean) => {
      if (state.kind !== 'lobby') return state;
      const change = lobbyKey(state, 'enter', { racing: true, canAsk: true, onScreen, now: 0 });
      ended ||= change.end;
      return change.state;
    };
    const p = page(hostLobby('ABCDEF', settings));
    p.frame();
    p.enter(hostEnter);
    expect(p.state).toEqual({ ...hostLobby('ABCDEF', settings), asking: true });
    p.enter(hostEnter);
    expect(ended).toBe(false);
    p.frame(false);
    p.enter(hostEnter);
    expect(ended).toBe(false);
    p.frame();
    p.enter(hostEnter);
    expect(ended).toBe(true);
    expect(p.state).toEqual({ ...hostLobby('ABCDEF', settings), asking: false });
  });

  it('draws a screen without a question whatever the question flag says', () => {
    expect(drawnScreen(MENU, false)).toBe('menu');
    expect(drawnScreen({ ...dailyRacing(DAY, today.route), givingUp: true }, false)).toBeNull();
    expect(screenDrawn(MENU, null)).toBe(false);
  });
});

describe('the codes that mean Enter', () => {
  it('are Enter and the keypad Enter, on every screen', () => {
    expect(ENTER_CODES).toEqual(['Enter', 'NumpadEnter']);
    expect(isEnterCode('NumpadEnter')).toBe(true);
    expect(isEnterCode('Space')).toBe(false);
    for (const code of ENTER_CODES) expect(settingsKeyFromEvent(code, 'Enter', false)).toBe('enter');
  });
});
