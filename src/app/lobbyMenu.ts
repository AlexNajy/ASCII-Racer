import { serialiseLobbySettings, type LobbySettings } from '../game/lobbySettings.ts';
import { applyLobbyScreen, lobbySettingsOf, type CreateLobbyChange } from './createLobbyMenu.ts';
import { loadingChangedLobby, pressEscape, type GameState, type LobbyState } from './gameState.ts';

// What the lobby's own keys do. Pure: main.ts starts and ends races and announces settings when told to.
// The host starts a race with Enter while none counts down or runs; while one does, Enter asks whether to end it (the
// race goes on) and a second Enter ends it; Esc only dismisses the question. L opens the settings screen.

export type LobbyKey = 'enter' | 'escape' | 'settings';

export interface LobbyKeyContext {
  racing: boolean; // a race counts down or runs (raceActive of what is shown)
  canAsk: boolean; // the question can be shown now
  onScreen: boolean; // the question was on screen in the last frame drawn
  now: number; // ms, for the guard after a question the race's end took away
}

// After the race ended by itself under the host's question, an Enter meant as its yes must not start a new race.
export const QUESTION_GUARD_MS = 1000;

function guarded(state: LobbyState, now: number): boolean {
  return state.droppedAt !== undefined && now - state.droppedAt >= 0 && now - state.droppedAt < QUESTION_GUARD_MS;
}

export interface LobbyKeyChange {
  state: GameState;
  start: boolean; // startRace()
  end: boolean; // endRace()
}

export function lobbyKey(state: LobbyState, key: LobbyKey, { racing, canAsk, onScreen, now }: LobbyKeyContext): LobbyKeyChange {
  const change = (next: GameState, more: Partial<LobbyKeyChange> = {}): LobbyKeyChange => ({ state: next, start: false, end: false, ...more });
  if (state.settingsScreen) return change(state); // that screen's keys are createLobbyKey's
  if (key === 'escape') return change(pressEscape(state));
  if (state.role !== 'host') return change(state);
  if (key === 'settings') return change(state.asking ? state : { ...state, settingsScreen: applyLobbyScreen(state.settings) });
  if (!racing && state.asking) return change(lobbyAfterRace(state, racing, now)); // ended under the question: its Enter
  if (!racing) return change(state, { start: !guarded(state, now) });
  if (!state.asking) return change(canAsk ? { ...state, asking: true } : state);
  return onScreen ? change({ ...state, asking: false }, { end: true }) : change(state);
}

// A question about a race that has ended by itself goes, and the host's Enter does nothing for QUESTION_GUARD_MS.
export function lobbyAfterRace(state: LobbyState, racing: boolean, now: number): LobbyState {
  return state.asking && !racing ? { ...state, asking: false, droppedAt: now } : state;
}

export interface LobbySettingsChange {
  state: GameState;
  announce: LobbySettings | null; // the new settings to tell the lobby (lobbySession.setSettings) before loading them
}

// A key or click on the host's settings screen: Esc goes back to the lobby unchanged; apply with other settings
// announces them and builds the new city (the race, if any, ends with the old world); the same settings just close it.
export function lobbySettingsChange(state: LobbyState, { screen, leave, create }: CreateLobbyChange, randomSeed: () => number): LobbySettingsChange {
  if (leave) return { state: { ...state, settingsScreen: null }, announce: null };
  if (!create) return { state: { ...state, settingsScreen: { ...screen, apply: true } }, announce: null };
  const settings = lobbySettingsOf(screen.draft, screen.draft.seed ?? randomSeed());
  if (serialiseLobbySettings(settings) === serialiseLobbySettings(state.settings)) return { state: { ...state, settingsScreen: null }, announce: null };
  return { state: loadingChangedLobby(state.code, settings), announce: settings };
}

export const HOST_IDLE_HINT = 'enter: race   l: settings';
export const HOST_RACING_HINT = 'enter: end race';
export const GUEST_HINT = 'the host starts races';
export const START_REFUSED_HINT = "can't start yet";
export const END_REFUSED_HINT = "can't end yet";
export const REFUSED_SHOWN_MS = 2000;

// The panel's hint line: what Enter does for the host, who decides for a guest; a refused start or end for a moment.
export function lobbyHint(role: 'host' | 'guest', racing: boolean, refused: { end: boolean; at: number } | null, now: number): string {
  if (role !== 'host') return GUEST_HINT;
  if (refused && now - refused.at >= 0 && now - refused.at < REFUSED_SHOWN_MS) return refused.end ? END_REFUSED_HINT : START_REFUSED_HINT;
  return racing ? HOST_RACING_HINT : HOST_IDLE_HINT;
}

// The panel of a lobby with no session (a build without a backend): Enter and L work there as in an open host's lobby.
export function offlineLobbyValues(state: LobbyState, racing: boolean, refused: { end: boolean; at: number } | null, now: number) {
  return { code: state.code, players: 1, status: 'offline', hint: lobbyHint(state.role, racing, refused, now) };
}

export const BOARD_HOST_HINT = 'enter: next race';
export const BOARD_GUEST_HINT = 'the host starts the next race';
