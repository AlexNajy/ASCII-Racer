import { describe, expect, it } from 'vitest';
import { defaultLobbySettings, MAX_PLAYERS, serialiseLobbySettings } from '../game/lobbySettings.ts';
import { lobbyOrder, MAX_JOINED, MAX_META_FIELDS, MAX_META_TEXT, parseLobbyMember, peerIdFrom, PEER_ID_LENGTH, seatList, shownMembers, smallMeta, type LobbyMember } from './lobbyMember.ts';

const GUEST = { peer: '0123456789abcdef', role: 'guest', nickname: 'Alex', shape: 'van', color: 'ember', version: 1, joined: 5 };
const HOST = { ...GUEST, peer: 'ffffffffffffffff', role: 'host', joined: 9, settings: serialiseLobbySettings(defaultLobbySettings(3)) };

describe('lobby members', () => {
  it('parses a valid guest and host, ignoring unknown fields', () => {
    expect(parseLobbyMember({ ...GUEST, presence_ref: 'abc' })).toEqual({ ...GUEST, parsedSettings: null });
    expect(parseLobbyMember(HOST)?.parsedSettings).toEqual(defaultLobbySettings(3));
  });

  it('refuses any wrong field', () => {
    const wrong: Record<string, unknown>[] = [
      { peer: 'ABCDEF0123456789' },
      { peer: '0123' },
      { role: 'admin' },
      { nickname: 'x' },
      { nickname: ' Alex' },
      { nickname: 'Ålex' },
      { shape: 'tank' },
      { color: 'plaid' },
      { version: 0 },
      { version: 1.5 },
      { joined: -1 },
      { joined: '5' },
      { joined: MAX_JOINED + 1 },
      { joined: Number.MAX_SAFE_INTEGER },
      { nickname: 'x'.repeat(1_000_000) },
      { nickname: ' '.repeat(100_000) + 'Alex' },
      { peer: 'a'.repeat(1_000_000) },
      { settings: HOST.settings },
    ];
    for (const change of wrong) expect(parseLobbyMember({ ...GUEST, ...change }), JSON.stringify(change)).toBeNull();
    for (const settings of [undefined, '{}', 'not json', { seed: 3 }, `${HOST.settings}${' '.repeat(300)}`]) {
      expect(parseLobbyMember({ ...HOST, settings })).toBeNull();
    }
    for (const value of [null, 3, 'text', [GUEST]]) expect(parseLobbyMember(value)).toBeNull();
  });

  it("a host's seating mark is true or absent, never a guest's; the seats in its beats: up to MAX_PLAYERS - 1 peer ids, none twice", () => {
    expect(parseLobbyMember({ ...HOST, seating: true })?.seating).toBe(true);
    expect(parseLobbyMember(HOST)?.seating).toBeUndefined();
    for (const seating of [false, 1, 'true', null]) expect(parseLobbyMember({ ...HOST, seating })).toBeNull();
    expect(parseLobbyMember({ ...GUEST, seating: true })).toBeNull();
    const seats = Array.from({ length: MAX_PLAYERS - 1 }, (_, i) => i.toString(16).padStart(PEER_ID_LENGTH, 'a')).join('');
    expect(seatList(seats)).toHaveLength(MAX_PLAYERS - 1);
    expect(seatList('')).toEqual([]);
    expect(seatList(GUEST.peer + HOST.peer)).toEqual([GUEST.peer, HOST.peer]);
    for (const wrong of [3, null, undefined, `${seats}${GUEST.peer}`, GUEST.peer.repeat(2), GUEST.peer.slice(1), 'G'.repeat(PEER_ID_LENGTH), 'a'.repeat(1_000_000)]) {
      expect(seatList(wrong), String(wrong).slice(0, 40)).toBeNull();
    }
  });

  it('accepts the largest join key', () => {
    expect(parseLobbyMember({ ...GUEST, joined: MAX_JOINED })?.joined).toBe(MAX_JOINED);
  });

  it('orders host first, then by join key and peer', () => {
    const later = { ...GUEST, peer: '1111111111111111', joined: 2 };
    const tie = { ...GUEST, peer: '0000000000000000', joined: 5 };
    const ordered = [GUEST, later, HOST, tie].map((json) => parseLobbyMember(json)!).sort(lobbyOrder);
    expect(ordered.map((m) => m.peer)).toEqual([HOST.peer, later.peer, tie.peer, GUEST.peer]);
  });

  it('shows the player and the host always, then the others first seen, at most MAX_PLAYERS, in lobby order', () => {
    const member = (i: number, joined: number) => parseLobbyMember({ ...GUEST, peer: i.toString(16).padStart(16, '0'), joined })!;
    const host = parseLobbyMember(HOST)!;
    const self = member(99, 1_000);
    const bySight: LobbyMember[] = Array.from({ length: 12 }, (_, i) => member(i, 100 - i));
    const shown = shownMembers(self, host, bySight);
    expect(shown).toHaveLength(MAX_PLAYERS);
    expect(shown[0]).toBe(host);
    expect(shown).toContain(self);
    expect(shown.slice(1, -1).map((m) => m.peer)).toEqual(bySight.slice(0, MAX_PLAYERS - 2).reverse().map((m) => m.peer));
    expect(shownMembers(self, null, [])).toEqual([self]);
  });

  it('only small flat metas pass, checked without reading big strings', () => {
    expect(smallMeta({ ...HOST, presence_ref: 'abc' })).toBe(true);
    const many = Object.fromEntries(Array.from({ length: MAX_META_FIELDS + 1 }, (_, i) => [`f${i}`, 1]));
    for (const value of [null, 'x', [GUEST], many, { n: 'x'.repeat(MAX_META_TEXT + 1) }, { ['k'.repeat(MAX_META_TEXT + 1)]: 1 }, { n: { a: 1 } }]) {
      expect(smallMeta(value)).toBe(false);
    }
    const huge = { ...GUEST, nickname: 'x'.repeat(1_000_000) };
    let best = Infinity; // the best of three: reading the million characters would cost seconds, one slow sample is noise
    for (let sample = 0; sample < 3; sample++) {
      const started = performance.now();
      for (let i = 0; i < 10_000; i++) smallMeta(huge);
      best = Math.min(best, performance.now() - started);
    }
    expect(best).toBeLessThan(100);
  });

  it('peer ids are hex of the fixed length', () => {
    let n = 0;
    const id = peerIdFrom(() => [0xdeadbeef, 7, 0xffffffff][n++ % 3]);
    expect(id).toBe('deadbeef00000007');
    expect(id).toHaveLength(PEER_ID_LENGTH);
  });
});
