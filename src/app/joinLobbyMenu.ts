import { LOBBY_CODE_ALPHABET, LOBBY_CODE_LENGTH } from '../game/lobbyCode.ts';
import { typePasted, type SettingsKey } from './settingsMenu.ts';

// The join lobby screen: a code typed straight in and a status line. Pure: main.ts starts the join when told to.

export type JoinStatus = 'short' | 'joining' | 'notFound' | 'full' | 'versionMismatch' | 'unavailable' | 'closed' | 'lost';
export const JOIN_STATUSES: readonly JoinStatus[] = ['short', 'joining', 'notFound', 'full', 'versionMismatch', 'unavailable', 'closed', 'lost'];

export const JOIN_STATUS_TEXT: Record<JoinStatus, string> = {
  short: `a code has ${LOBBY_CODE_LENGTH} characters`,
  joining: 'joining...',
  notFound: 'no lobby with that code',
  full: 'lobby full',
  versionMismatch: 'game updated: reload',
  unavailable: 'lobbies unavailable',
  closed: 'lobby closed',
  lost: 'connection lost',
};

export interface JoinLobbyScreen {
  code: string; // the code typed so far: upper case, only LOBBY_CODE_ALPHABET
  status: JoinStatus | null;
}

export interface JoinLobbyChange {
  screen: JoinLobbyScreen;
  leave: boolean; // back to the main menu, cancelling a join on its way
  join: string | null; // the complete code to join
}

export function joinLobbyScreen(code = '', status: JoinStatus | null = null): JoinLobbyScreen {
  return { code, status };
}

// A typed character as it goes into the code: ASCII letters upper-cased (so no `ß` turns into `SS`), only those the
// codes use; null for anything else.
export function codeCharacter(char: string): string | null {
  if (!/^[A-Za-z0-9]$/.test(char)) return null;
  const upper = char.toUpperCase();
  return LOBBY_CODE_ALPHABET.includes(upper) ? upper : null;
}

// Codes are read in two groups of three.
export function shownCode(code: string): string {
  const half = LOBBY_CODE_LENGTH / 2;
  const padded = code.padEnd(LOBBY_CODE_LENGTH, '_');
  return `${padded.slice(0, half)} ${padded.slice(half)}`;
}

function change(screen: JoinLobbyScreen, more: Partial<JoinLobbyChange> = {}): JoinLobbyChange {
  return { screen, leave: false, join: null, ...more };
}

// Every key goes to the field. While joining only Esc does anything; a key that changes the code clears a status.
export function joinLobbyKey(screen: JoinLobbyScreen, key: SettingsKey): JoinLobbyChange {
  if (key === 'escape') return change(screen, { leave: true });
  if (screen.status === 'joining') return change(screen);
  if (typeof key === 'object') {
    const char = codeCharacter(key.char);
    if (!char || screen.code.length >= LOBBY_CODE_LENGTH) return change(screen);
    return change({ code: screen.code + char, status: null });
  }
  if (key === 'backspace') return screen.code === '' ? change(screen) : change({ code: screen.code.slice(0, -1), status: null });
  if (key === 'enter') return screen.code.length === LOBBY_CODE_LENGTH ? change({ ...screen, status: 'joining' }, { join: screen.code }) : change({ ...screen, status: 'short' });
  return change(screen);
}

// A paste: its characters as if typed, so `abc-def` and `ABC DEF` give the code; of a longer text the first code
// characters (up to the code's length) in order. Never joins.
export function joinLobbyPaste(screen: JoinLobbyScreen, text: unknown): JoinLobbyScreen {
  return typePasted(screen, text, (typed, key) => joinLobbyKey(typed, key).screen);
}
