import type { LobbyMember } from '../app/lobbyMember.ts';
import type { LobbyView } from '../app/lobbySession.ts';
import type { PeerLink } from '../app/peerMesh.ts';
import { createCar, type Car } from '../game/car.ts';
import { serialiseLobbySettings, type LobbySettings } from '../game/lobbySettings.ts';
import { lobbyVersionKey } from '../game/lobbyVersion.ts';
import type { CarShape } from '../render/models/car.ts';

// A made-up lobby for shots (members=): the player hosting, then made-up guests, all connected, each in slot i.
const NICKNAMES = ['nightowl', 'Kat', 'drift king', 'mira77', 'Bo', 'apexhunter', 'lowlights'];

// The guests' cars, placed from the player's car at the held tick: metres ahead and to the right of it, quarter turns
// left of its heading. Picked for seed 1's shots (the player 89 m up the avenue north of the middle junction): ahead
// in its lane, beside it, on the cross street west of the next junction behind the corner buildings, far up the
// avenue past the names' distance, oncoming, and a close pair on the far side.
const SAMPLE_CARS: readonly { forward: number; right: number; quarterTurns: number; shape: CarShape; color: string }[] = [
  { forward: 24, right: 0, quarterTurns: 0, shape: 'hatchback', color: 'sky' },
  { forward: 3, right: -5, quarterTurns: 0, shape: 'wedge', color: 'magenta' },
  { forward: 58.6, right: -37, quarterTurns: -1, shape: 'coupe', color: 'teal' },
  { forward: 150, right: -5, quarterTurns: 0, shape: 'van', color: 'gold' },
  { forward: 38, right: -9, quarterTurns: 2, shape: 'pickup', color: 'lime' },
  { forward: 15, right: -9, quarterTurns: 0, shape: 'van', color: 'violet' },
  { forward: 18, right: -11.5, quarterTurns: 0, shape: 'pickup', color: 'rose' },
];

// Guest i's car (slot i, 1 to count - 1), standing at its sample spot round `own`.
export function sampleCars(own: Car, count: number): { slot: number; car: Car }[] {
  const forwardX = -Math.sin(own.heading);
  const forwardZ = -Math.cos(own.heading);
  return SAMPLE_CARS.slice(0, Math.max(0, count - 1)).map(({ forward, right, quarterTurns }, i) => ({
    slot: i + 1,
    car: createCar(own.x + forwardX * forward - forwardZ * right, own.z + forwardZ * forward + forwardX * right, own.heading + (quarterTurns * Math.PI) / 2),
  }));
}

// Member i's peer id; member i drives slot i.
export function samplePeer(index: number): string {
  return index.toString(16).padStart(16, '0');
}

// `guest`: the player (still member and slot 0) is a guest and the first made-up member hosts (at least 2 players).
export function sampleLobby(code: string, settings: LobbySettings, count: number, nickname: string, guest = false): LobbyView {
  const settingsText = serialiseLobbySettings(settings);
  const hostIndex = guest && count > 1 ? 1 : 0;
  const members: LobbyMember[] = Array.from({ length: count }, (_, i) => ({
    peer: samplePeer(i),
    role: i === hostIndex ? 'host' : 'guest',
    nickname: i === 0 ? nickname : NICKNAMES[i - 1],
    shape: i === 0 ? 'coupe' : SAMPLE_CARS[i - 1].shape,
    color: i === 0 ? 'ember' : SAMPLE_CARS[i - 1].color,
    version: lobbyVersionKey(),
    joined: i,
    ...(i === hostIndex ? { settings: settingsText } : {}),
    parsedSettings: i === hostIndex ? settings : null,
  }));
  const self = members[0].peer;
  const ordered = hostIndex === 0 ? members : [members[hostIndex], ...members.filter((_, i) => i !== hostIndex)];
  return { role: hostIndex === 0 ? 'host' : 'guest', code, status: hostIndex === 0 ? 'open' : 'joined', members: ordered, self, host: members[hostIndex].peer, settings, settingsText };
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
