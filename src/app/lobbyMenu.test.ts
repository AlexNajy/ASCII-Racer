import { describe, expect, it } from 'vitest';
import { defaultLobbySettings, serialiseLobbySettings } from '../game/lobbySettings.ts';
import { applyLobbyScreen, createLobbyKey, lobbyRowLabel, LOBBY_ROWS } from './createLobbyMenu.ts';
import { guestLobby, hostLobby, menuAt, type LobbyState } from './gameState.ts';
import {
  END_REFUSED_HINT,
  GUEST_HINT,
  HOST_IDLE_HINT,
  HOST_RACING_HINT,
  lobbyAfterRace,
  lobbyHint,
  offlineLobbyValues,
  lobbyKey,
  lobbySettingsChange,
  QUESTION_GUARD_MS,
  REFUSED_SHOWN_MS,
  START_REFUSED_HINT,
} from './lobbyMenu.ts';

const settings = defaultLobbySettings(77);
const host = hostLobby('ABC234', settings) as LobbyState;
const guest = guestLobby('ABC234', settings) as LobbyState;
const NOW = 50_000;
const idle = { racing: false, canAsk: true, onScreen: false, now: NOW };
const racing = { racing: true, canAsk: true, onScreen: false, now: NOW };

describe("the host's lobby keys", () => {
  it('Enter starts a race while none runs, and Esc closes the lobby', () => {
    expect(lobbyKey(host, 'enter', idle)).toEqual({ state: host, start: true, end: false });
    expect(lobbyKey(host, 'escape', idle)).toEqual({ state: menuAt('createLobby'), start: false, end: false });
  });

  it('while a race runs, Enter asks, Esc keeps racing, and Enter again ends it once the question was seen', () => {
    const asked = lobbyKey(host, 'enter', racing);
    expect(asked).toEqual({ state: { ...host, asking: true }, start: false, end: false });
    const asking = asked.state as LobbyState;
    expect(lobbyKey(asking, 'escape', racing)).toEqual({ state: { ...host, asking: false }, start: false, end: false });
    expect(lobbyKey(asking, 'enter', racing)).toEqual({ state: asking, start: false, end: false }); // not on screen yet
    expect(lobbyKey(asking, 'enter', { ...racing, onScreen: true })).toEqual({ state: { ...host, asking: false }, start: false, end: true });
  });

  it("doesn't ask where the question can't be shown", () => {
    expect(lobbyKey(host, 'enter', { ...racing, canAsk: false })).toEqual({ state: host, start: false, end: false });
  });

  it('a question left from a race that ended by itself goes, and records when', () => {
    const asking = { ...host, asking: true };
    expect(lobbyAfterRace(asking, false, NOW)).toEqual({ ...host, asking: false, droppedAt: NOW });
    expect(lobbyAfterRace(asking, true, NOW)).toBe(asking);
    expect(lobbyAfterRace(host, false, NOW)).toBe(host);
  });

  it("does nothing on Enter inside the guard after the race's end took the question, so a yes starts no race", () => {
    const dropped = lobbyAfterRace({ ...host, asking: true }, false, NOW);
    expect(lobbyKey(dropped, 'enter', { ...idle, now: NOW + QUESTION_GUARD_MS - 1 })).toEqual({ state: dropped, start: false, end: false });
    // The race ended and Enter came before a frame took the question away: the same.
    const asking = { ...host, asking: true };
    expect(lobbyKey(asking, 'enter', idle)).toEqual({ state: { ...host, asking: false, droppedAt: NOW }, start: false, end: false });
  });

  it('starts a race on Enter once the guard is over', () => {
    const dropped = lobbyAfterRace({ ...host, asking: true }, false, NOW);
    expect(lobbyKey(dropped, 'enter', { ...idle, now: NOW + QUESTION_GUARD_MS })).toEqual({ state: dropped, start: true, end: false });
  });

  it('starts at once on Enter with no question before it', () => {
    expect(lobbyKey(host, 'enter', idle)).toEqual({ state: host, start: true, end: false });
  });

  it('leaves no guard after a question dismissed with Esc', () => {
    const dismissed = lobbyKey({ ...host, asking: true }, 'escape', racing).state as LobbyState;
    expect(dismissed.droppedAt).toBeUndefined();
    const ended = lobbyAfterRace(dismissed, false, NOW);
    expect(lobbyKey(ended, 'enter', idle)).toEqual({ state: ended, start: true, end: false });
  });

  it('L opens the settings screen with the current settings and apply, not while asking', () => {
    const { state } = lobbyKey(host, 'settings', idle);
    expect((state as LobbyState).settingsScreen).toEqual(applyLobbyScreen(settings));
    expect((state as LobbyState).settingsScreen?.draft).toEqual(settings);
    const asking = { ...host, asking: true };
    expect(lobbyKey(asking, 'settings', racing).state).toBe(asking);
  });

  it('a guest only leaves', () => {
    for (const key of ['enter', 'settings'] as const) {
      for (const context of [idle, racing]) expect(lobbyKey(guest, key, context)).toEqual({ state: guest, start: false, end: false });
    }
    expect(lobbyKey(guest, 'escape', racing).state).toEqual(menuAt('joinLobby'));
  });

  it('leaves the keys to the settings screen while it is open', () => {
    const open = { ...host, settingsScreen: applyLobbyScreen(settings) };
    for (const key of ['enter', 'escape', 'settings'] as const) expect(lobbyKey(open, key, racing)).toEqual({ state: open, start: false, end: false });
  });
});

describe("the host's settings screen", () => {
  const open = { ...host, settingsScreen: applyLobbyScreen(settings, LOBBY_ROWS.indexOf('size')) };
  const seven = () => 7;

  it('shows apply in place of create', () => {
    expect(lobbyRowLabel('create', true)).toBe('apply');
    expect(lobbyRowLabel('create')).toBe('create');
    expect(lobbyRowLabel('size', true)).toBe('city size');
  });

  it('goes back to the lobby unchanged on Esc', () => {
    expect(lobbySettingsChange(open, createLobbyKey(open.settingsScreen, 'escape'), seven)).toEqual({ state: { ...host, settingsScreen: null }, announce: null });
  });

  it('keeps editing on other keys, still as apply', () => {
    const { state, announce } = lobbySettingsChange(open, createLobbyKey(open.settingsScreen, 'right'), seven);
    expect(announce).toBeNull();
    expect((state as LobbyState).settingsScreen).toMatchObject({ apply: true, draft: { ...settings, size: 'large' } });
  });

  it('closes without a new city when apply keeps the settings', () => {
    const atApply = { ...host, settingsScreen: applyLobbyScreen(settings, LOBBY_ROWS.indexOf('create')) };
    expect(lobbySettingsChange(atApply, createLobbyKey(atApply.settingsScreen, 'enter'), seven)).toEqual({ state: { ...host, settingsScreen: null }, announce: null });
  });

  it('announces other settings and loads them, keeping the code; a random seed is picked then', () => {
    const changed = { ...applyLobbyScreen(settings, LOBBY_ROWS.indexOf('create')), draft: { ...settings, size: 'small' as const, seed: null } };
    const { state, announce } = lobbySettingsChange({ ...host, settingsScreen: changed }, createLobbyKey(changed, 'enter'), seven);
    expect(announce).toEqual({ ...settings, size: 'small', seed: 7 });
    expect(state).toEqual({ kind: 'loading', mode: 'changedLobby', code: 'ABC234', settings: announce });
    expect(serialiseLobbySettings(announce!)).not.toBe(serialiseLobbySettings(settings));
  });
});

describe('the panel hint', () => {
  it('tells the host what Enter does, a guest who starts races, and a refused start or end for a moment', () => {
    expect(lobbyHint('host', false, null, 0)).toBe(HOST_IDLE_HINT);
    expect(lobbyHint('host', true, null, 0)).toBe(HOST_RACING_HINT);
    expect(lobbyHint('guest', true, null, 0)).toBe(GUEST_HINT);
    expect(lobbyHint('host', false, { end: false, at: 100 }, 100)).toBe(START_REFUSED_HINT);
    expect(lobbyHint('host', true, { end: true, at: 100 }, 100 + REFUSED_SHOWN_MS - 1)).toBe(END_REFUSED_HINT);
    expect(lobbyHint('host', true, { end: true, at: 100 }, 100 + REFUSED_SHOWN_MS)).toBe(HOST_RACING_HINT);
    expect(lobbyHint('guest', false, { end: false, at: 100 }, 100)).toBe(GUEST_HINT);
  });
});

describe('the offline lobby', () => {
  it('shows the host its hint row, as an open lobby does, and what Enter does in a race', () => {
    const state = { kind: 'lobby', role: 'host', code: 'ABC234' } as LobbyState;
    expect(offlineLobbyValues(state, false, null, 0)).toEqual({ code: 'ABC234', players: 1, status: 'offline', hint: HOST_IDLE_HINT });
    expect(offlineLobbyValues(state, true, null, 0).hint).toBe(HOST_RACING_HINT);
    expect(offlineLobbyValues({ ...state, role: 'guest' }, false, null, 0).hint).toBe(GUEST_HINT);
  });
});
