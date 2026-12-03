import { MAX_PLAYERS, parseLobbySettings, type LobbySettings } from '../game/lobbySettings.ts';
import { CAR_SHAPES, type CarShape } from '../render/models/car.ts';
import { CAR_COLORS } from '../render/models/palettes.ts';
import { NICKNAME_MAX, validNickname } from './nickname.ts';

// Who is in a lobby, as every member tracks it in the lobby channel's presence. Untrusted when read back: one
// parser checks every field, and a member that fails it is not shown or counted.

export type LobbyRole = 'host' | 'guest';

// What a member tracks. `joined` orders the members (lobbyOrder); `settings` is the host's serialiseLobbySettings
// text, absent for guests; `seating` (the host's, constant): its beats list the guests it seats (seatList), absent
// from hosts before it existed.
export interface LobbyPresence {
  peer: string;
  role: LobbyRole;
  nickname: string;
  shape: CarShape;
  color: string;
  version: number; // lobbyVersionKey(): the simulation and lobby versions in one number
  joined: number;
  settings?: string;
  seating?: true;
}

export interface LobbyMember extends LobbyPresence {
  parsedSettings: LobbySettings | null; // the host's, parsed; null for guests
}

export const PEER_ID_LENGTH = 16; // hex characters, one per page load
export const MAX_SETTINGS_TEXT = 200; // far above serialiseLobbySettings' longest
// The join order key is a millisecond clock time; anything past this (the year 2109) is not one.
export const MAX_JOINED = 2 ** 42;
// A joiner orders itself after the members it sees, but not after a `joined` further ahead of its own clock than this.
export const JOINED_AHEAD_MS = 60 * 60 * 1_000;
const PEER_ID = new RegExp(`^[0-9a-f]{${PEER_ID_LENGTH}}$`);

export function validPeerId(peer: unknown): peer is string {
  return typeof peer === 'string' && peer.length === PEER_ID_LENGTH && PEER_ID.test(peer);
}

// A page load's peer id from `random` (32-bit unsigned integers, crypto.getRandomValues in the browser).
export function peerIdFrom(random: () => number): string {
  let id = '';
  while (id.length < PEER_ID_LENGTH) id += (random() >>> 0).toString(16).padStart(8, '0');
  return id.slice(0, PEER_ID_LENGTH);
}

function wholeNumber(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

// A member from presence data, or null unless every field is right. Sizes and types are checked before any string
// work. Unknown fields (presence_ref) are ignored.
export function parseLobbyMember(json: unknown): LobbyMember | null {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const fields = json as Record<string, unknown>;
  const { peer, role, nickname, shape, color, version, joined, settings, seating } = fields;
  if (!validPeerId(peer) || (role !== 'host' && role !== 'guest')) return null;
  if (typeof nickname !== 'string' || nickname.length > NICKNAME_MAX || !validNickname(nickname)) return null;
  const carShape = CAR_SHAPES.find((name) => name === shape);
  if (!carShape || typeof color !== 'string' || !CAR_COLORS.some(({ id }) => id === color)) return null;
  if (!wholeNumber(version, 1, Number.MAX_SAFE_INTEGER) || !wholeNumber(joined, 0, MAX_JOINED)) return null;
  const member = { peer, role: role as LobbyRole, nickname, shape: carShape, color, version, joined };
  if (role === 'guest') return settings === undefined && seating === undefined ? { ...member, parsedSettings: null } : null;
  if (typeof settings !== 'string' || settings.length > MAX_SETTINGS_TEXT || (seating !== undefined && seating !== true)) return null;
  const parsedSettings = parseLobbySettings(settings);
  if (!parsedSettings) return null;
  return seating ? { ...member, settings, seating, parsedSettings } : { ...member, settings, parsedSettings };
}

// The seats in a host's beat: the peer ids of the guests it shows, one after another, at most MAX_PLAYERS - 1, none
// twice; or null.
export function seatList(seats: unknown): string[] | null {
  if (typeof seats !== 'string' || seats.length > (MAX_PLAYERS - 1) * PEER_ID_LENGTH || seats.length % PEER_ID_LENGTH !== 0) return null;
  const list: string[] = [];
  for (let at = 0; at < seats.length; at += PEER_ID_LENGTH) {
    const peer = seats.slice(at, at + PEER_ID_LENGTH);
    if (!validPeerId(peer) || list.includes(peer)) return null;
    list.push(peer);
  }
  return list;
}

// Presence payloads bigger than this are ignored before anything else reads them: our metas are flat and small.
export const MAX_META_FIELDS = 16;
export const MAX_META_TEXT = 1_024; // the lengths of a meta's strings together

export function smallMeta(json: unknown): boolean {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return false;
  let fields = 0;
  let text = 0;
  for (const key in json) {
    if (++fields > MAX_META_FIELDS) return false;
    const value = (json as Record<string, unknown>)[key];
    text += key.length;
    if (typeof value === 'string') text += value.length;
    else if (value !== null && typeof value === 'object') return false;
    if (text > MAX_META_TEXT) return false;
  }
  return true;
}

export function sameMember(a: LobbyPresence, b: LobbyPresence): boolean {
  return (
    a.peer === b.peer &&
    a.role === b.role &&
    a.nickname === b.nickname &&
    a.shape === b.shape &&
    a.color === b.color &&
    a.version === b.version &&
    a.joined === b.joined &&
    a.settings === b.settings &&
    a.seating === b.seating
  );
}

// Lobby order: host first, then by `joined`, then by `peer`.
export function lobbyOrder(a: Pick<LobbyPresence, 'role' | 'joined' | 'peer'>, b: Pick<LobbyPresence, 'role' | 'joined' | 'peer'>): number {
  if (a.role !== b.role) return a.role === 'host' ? -1 : 1;
  if (a.joined !== b.joined) return a.joined - b.joined;
  return a.peer < b.peer ? -1 : a.peer > b.peer ? 1 : 0;
}

// The members a client shows, at most MAX_PLAYERS in lobby order: the player and the host always, then the others
// in the order this client first saw them, so newcomers never push out members already shown.
export function shownMembers(self: LobbyMember, host: LobbyMember | null, othersBySight: readonly LobbyMember[]): LobbyMember[] {
  const shown = host && host.peer !== self.peer ? [self, host] : [self];
  for (const member of othersBySight) {
    if (shown.length >= MAX_PLAYERS) break;
    if (!shown.some((known) => known.peer === member.peer)) shown.push(member);
  }
  return shown.sort(lobbyOrder);
}
