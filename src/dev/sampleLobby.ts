import type { LobbyMember } from '../app/lobbyMember.ts';
import type { LobbyView } from '../app/lobbySession.ts';
import { serialiseLobbySettings, type LobbySettings } from '../game/lobbySettings.ts';
import { SIMULATION_VERSION } from '../game/version.ts';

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
    version: SIMULATION_VERSION,
    joined: i,
    ...(i === 0 ? { settings: settingsText } : {}),
    parsedSettings: i === 0 ? settings : null,
  }));
  return { role: 'host', code, status: 'open', members, self: members[0].peer, settings, settingsText };
}
