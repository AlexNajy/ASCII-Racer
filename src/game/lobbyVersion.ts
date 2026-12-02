import { SIMULATION_VERSION } from './version.ts';

// Bump on any change that can alter what a lobby's seed, roster and inputs produce beyond single player's values:
// the lobby world's step, spawn spots, roster rules, its binary form or hash, car-against-car contact and lobby
// races. Then add the new fingerprint to LOBBY_FINGERPRINTS in lobbyVersion.test.ts. The server never sees it.
// 2: cars collide with each other. 3: lobby races. 4: a car never ends inside a building (simulation version 2).
export const LOBBY_VERSION = 4;

// Both versions stay below this, so every pair gives its own key.
export const LOBBY_VERSION_FACTOR = 65536;

// What lobby members are matched by: changes when either version does.
export function lobbyVersionKey(simulation: number = SIMULATION_VERSION, lobby: number = LOBBY_VERSION): number {
  return simulation * LOBBY_VERSION_FACTOR + lobby;
}
