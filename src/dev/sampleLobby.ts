import type { LobbyMember } from '../app/lobbyMember.ts';
import type { LobbyView } from '../app/lobbySession.ts';
import type { PeerLink } from '../app/peerMesh.ts';
import { serialiseLobbySettings, type LobbySettings } from '../game/lobbySettings.ts';
import { lobbyVersionKey } from '../game/lobbyVersion.ts';

// A made-up lobby for shots (members=): the player hosting, then made-up guests, all connected.
const NICKNAMES = ['nightowl', 'Kat', 'drift king', 'mira77', 'Bo', 'apexhunter', 'lowlights'];

export function sampleLobby(code: string, settings: LobbySettings, count: number, nickname: string): LobbyView {
  const settingsText = serialiseLobbySettings(settings);
  const members: LobbyMember[] = Array.from({ length: count }, (_, i) => ({
    peer: i.toString(16).padStart(16, '0'),
    role: i === 0 ? 'host' : 'guest',
    nickname: i === 0 ? nickname : NICKNAMES[i - 1],
    shape: 'coupe',
    color: 'ember',
    version: lobbyVersionKey(),
    joined: i,
    ...(i === 0 ? { settings: settingsText } : {}),
    parsedSettings: i === 0 ? settings : null,
  }));
  return { role: 'host', code, status: 'open', members, self: members[0].peer, settings, settingsText };
}

// Made-up links to the sample's other members: round-trip times, one still connecting, one that failed.
const SAMPLE_LINKS: PeerLink[] = [
  { state: 'open', rtt: 18, jitter: 2 },
  { state: 'open', rtt: 42, jitter: 5 },
  { state: 'connecting', rtt: null, jitter: null },
  { state: 'open', rtt: 67, jitter: 9 },
  { state: 'failed', rtt: null, jitter: null },
  { state: 'open', rtt: 35, jitter: 3 },
  { state: 'open', rtt: 120, jitter: 14 },
];

export function sampleLinks(view: LobbyView): Map<string, PeerLink> {
  return new Map(view.members.filter((member) => member.peer !== view.self).map((member, i) => [member.peer, SAMPLE_LINKS[i % SAMPLE_LINKS.length]]));
}
