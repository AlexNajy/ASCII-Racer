import { MAX_PLAYERS } from '../game/lobbySettings.ts';
import { NICKNAME_MAX } from '../app/nickname.ts';
import { FRAME_COLOR } from './raceHud.ts';
import type { TextGrid } from './textGrid.ts';

// The lobby's small panel, top left: the code to tell others, how many are in (or the connection's state when it
// isn't open) and, once someone else is in, who: host and player marked. A fixed rectangle per kind (with names it
// always has room for MAX_PLAYERS of them, the rows under the frame see-through), every cell written once per call.
export interface LobbyHudName {
  nickname: string;
  host: boolean;
  you: boolean;
}

export interface LobbyHudValues {
  code: string;
  players: number;
  status?: string | null; // shown instead of the count, e.g. reconnecting
  names?: LobbyHudName[]; // in lobby order; shown when there are two or more
}

const CODE_COLOR = 0xffd070;
const PLAYERS_COLOR = 0x909090;
const STATUS_COLOR = 0xff9040;
const NAME_COLOR = 0xd0d0d0;
const YOU_COLOR = 0xffd070;
const PADDING = 1;
const CODE_LABEL = 'LOBBY ';
const HOST_TAG = 'host';
const YOU_TAG = 'you';
const NAME_WIDTH = NICKNAME_MAX + 1 + HOST_TAG.length + 1 + YOU_TAG.length;

export function lobbyLines({ code, players, status }: LobbyHudValues): [string, string] {
  return [`${CODE_LABEL}${code}`, status ?? `${Math.min(players, MAX_PLAYERS)}/${MAX_PLAYERS} players`];
}

export function namesShown(values: LobbyHudValues): boolean {
  return (values.names?.length ?? 0) >= 2;
}

export function nameLine({ nickname, host, you }: LobbyHudName): string {
  return [nickname.padEnd(NICKNAME_MAX, ' '), host ? HOST_TAG : ' '.repeat(HOST_TAG.length), you ? YOU_TAG : ''].join(' ').trimEnd();
}

// The panel without the names, for where the full one doesn't fit.
export function withoutNames(values: LobbyHudValues): LobbyHudValues {
  return { ...values, names: undefined };
}

export function lobbyPanelSize(values: LobbyHudValues): { width: number; height: number } {
  const lines = lobbyLines(values);
  const names = namesShown(values);
  const inner = Math.max(...lines.map((line) => line.length), names ? NAME_WIDTH : 0) + 2 * PADDING;
  return { width: inner + 2, height: 4 + (names ? MAX_PLAYERS : 0) };
}

export function drawLobbyPanel(grid: TextGrid, left: number, top: number, values: LobbyHudValues): void {
  const { width, height } = lobbyPanelSize(values);
  const inner = width - 2;
  const frame = `+${'-'.repeat(inner)}+`;
  const rows: { text: string; color: number }[] = lobbyLines(values).map((text, i) => ({
    text,
    color: i === 0 ? CODE_COLOR : values.status ? STATUS_COLOR : PLAYERS_COLOR,
  }));
  if (namesShown(values)) for (const name of values.names!.slice(0, MAX_PLAYERS)) rows.push({ text: nameLine(name), color: name.you ? YOU_COLOR : NAME_COLOR });
  grid.write(left, top, frame, { color: FRAME_COLOR, background: true });
  rows.forEach(({ text, color }, i) => {
    const row = top + 1 + i;
    grid.put(left, row, '|', FRAME_COLOR, true);
    grid.write(left + 1, row, ' '.repeat(PADDING) + text.padEnd(inner - PADDING, ' '), { color, background: true });
    grid.put(left + width - 1, row, '|', FRAME_COLOR, true);
  });
  const bottom = top + 1 + rows.length;
  grid.write(left, bottom, frame, { color: FRAME_COLOR, background: true });
  for (let row = bottom + 1; row < top + height; row++) grid.write(left, row, ' '.repeat(width));
}
