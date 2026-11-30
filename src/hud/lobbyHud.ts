import { MAX_PLAYERS } from '../game/lobbySettings.ts';
import { NICKNAME_MAX } from '../app/nickname.ts';
import { FRAME_COLOR } from './raceHud.ts';
import type { TextGrid } from './textGrid.ts';

// The lobby's small panel, top left: the code to tell others, how many are in (or the connection's state when it
// isn't open) and, once someone else is in, who: host and player marked. A fixed rectangle per kind (with names it
// always has room for MAX_PLAYERS of them, the rows under the frame see-through), every cell written once per call.
// Each other member's direct link is in the column where the player's own row says `you`.
export interface LobbyHudLink {
  state: 'connecting' | 'open' | 'failed';
  rtt: number | null; // ms
}

export interface LobbyHudName {
  nickname: string;
  host: boolean;
  you: boolean;
  link?: LobbyHudLink | null; // none without a mesh
  color?: number; // the player's car colour as its name tag shows it; the player's own row stays yellow
}

export interface LobbyHudValues {
  code: string;
  players: number;
  status?: string | null; // shown instead of the count, e.g. reconnecting
  names?: LobbyHudName[]; // in lobby order; shown when there are two or more
  hint?: string | null; // a line under the count: what Enter does (the host's) or who starts races; none without the lobby's simulation
}

const CODE_COLOR = 0xffd070;
const PLAYERS_COLOR = 0x909090;
const STATUS_COLOR = 0xff9040;
const NAME_COLOR = 0xd0d0d0;
const HINT_COLOR = 0xa08040;
const YOU_COLOR = 0xffd070;
const PADDING = 1;
const CODE_LABEL = 'LOBBY ';
const HOST_TAG = 'host';
const YOU_TAG = 'you';
const LINK_COLUMN = NICKNAME_MAX + 1 + HOST_TAG.length + 1;
const NO_LINK = 'no link';
const MAX_SHOWN_RTT = 999;
const NAME_WIDTH = LINK_COLUMN + Math.max(YOU_TAG.length, NO_LINK.length);
const LINK_COLORS: Record<LobbyHudLink['state'], number> = { connecting: 0x909090, open: 0x80e080, failed: STATUS_COLOR };

export function lobbyLines({ code, players, status }: LobbyHudValues): [string, string] {
  return [`${CODE_LABEL}${code}`, status ?? `${Math.min(players, MAX_PLAYERS)}/${MAX_PLAYERS} players`];
}

export function namesShown(values: LobbyHudValues): boolean {
  return (values.names?.length ?? 0) >= 2;
}

export function nameLine({ nickname, host, you }: LobbyHudName): string {
  return [nickname.padEnd(NICKNAME_MAX, ' '), host ? HOST_TAG : ' '.repeat(HOST_TAG.length), you ? YOU_TAG : ''].join(' ').trimEnd();
}

export function linkText(link: LobbyHudLink): string {
  if (link.state === 'failed') return NO_LINK;
  if (link.state === 'connecting') return '...';
  return link.rtt === null ? 'open' : `${Math.min(MAX_SHOWN_RTT, Math.round(link.rtt))}ms`;
}

// The panel without the names, for where the full one doesn't fit.
export function withoutNames(values: LobbyHudValues): LobbyHudValues {
  return { ...values, names: undefined };
}

function hintShown(values: LobbyHudValues): boolean {
  return values.hint !== undefined && values.hint !== null;
}

export function lobbyPanelSize(values: LobbyHudValues): { width: number; height: number } {
  const lines = lobbyLines(values);
  const names = namesShown(values);
  const hint = hintShown(values) ? values.hint!.length : 0;
  const inner = Math.max(...lines.map((line) => line.length), names ? NAME_WIDTH : 0, hint) + 2 * PADDING;
  return { width: inner + 2, height: 4 + (hintShown(values) ? 1 : 0) + (names ? MAX_PLAYERS : 0) };
}

export function drawLobbyPanel(grid: TextGrid, left: number, top: number, values: LobbyHudValues): void {
  const { width, height } = lobbyPanelSize(values);
  const inner = width - 2;
  const frame = `+${'-'.repeat(inner)}+`;
  const rows: { text: string; color: number; link?: LobbyHudLink | null }[] = lobbyLines(values).map((text, i) => ({
    text,
    color: i === 0 ? CODE_COLOR : values.status ? STATUS_COLOR : PLAYERS_COLOR,
  }));
  if (hintShown(values)) rows.push({ text: values.hint!, color: HINT_COLOR });
  if (namesShown(values)) {
    for (const name of values.names!.slice(0, MAX_PLAYERS)) rows.push({ text: nameLine(name), color: name.you ? YOU_COLOR : (name.color ?? NAME_COLOR), link: name.you ? null : name.link });
  }
  grid.write(left, top, frame, { color: FRAME_COLOR, background: true });
  rows.forEach(({ text, color, link }, i) => {
    const row = top + 1 + i;
    grid.put(left, row, '|', FRAME_COLOR, true);
    if (link) {
      grid.write(left + 1, row, ' '.repeat(PADDING) + text.padEnd(LINK_COLUMN, ' '), { color, background: true });
      grid.write(left + 1 + PADDING + LINK_COLUMN, row, linkText(link).padEnd(inner - PADDING - LINK_COLUMN, ' '), { color: LINK_COLORS[link.state], background: true });
    } else grid.write(left + 1, row, ' '.repeat(PADDING) + text.padEnd(inner - PADDING, ' '), { color, background: true });
    grid.put(left + width - 1, row, '|', FRAME_COLOR, true);
  });
  const bottom = top + 1 + rows.length;
  grid.write(left, bottom, frame, { color: FRAME_COLOR, background: true });
  for (let row = bottom + 1; row < top + height; row++) grid.write(left, row, ' '.repeat(width));
}
