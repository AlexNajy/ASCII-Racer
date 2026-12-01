// Stored results that pin what a city seed, route seed and input log mean. Replace them by hand, only on purpose,
// together with a new SIMULATION_VERSION and its fingerprint (version.test.ts).

export const REFERENCE_HASHES: Record<number, number> = {
  1: 3134563216,
  42: 2646956004,
};

export const DRIVEN_RACE_HASH = 3683511602;

export const PACKED_RACE_HASH = 3079937558;

// city seed, route seed, hash
export const REFERENCE_ROUTES: [number, number, number][] = [
  [1, 1, 1172941461],
  [42, 42, 473546309],
  [7, 12345, 469151771],
];

// day, daily seed
export const REFERENCE_SEEDS: [number, number][] = [
  [0, 746813],
  [1, 661912],
  [329, 424449],
  [1000, 14021],
];

// day, city and route seed, route digest
export const REFERENCE_RACES: [number, number, number][] = [
  [0, 746813, 2422616063],
  [329, 424449, 1818073889],
];

// Lobby values: not in the simulation fingerprint. Replace them together with a new LOBBY_VERSION and its
// fingerprint (lobbyVersion.test.ts).

// The scripted lobby run (lobbyWorld.test.ts): eight slots on seed 1, cars joining and leaving at fixed ticks, the
// contact run (a pile-up in the middle junction, a join onto a car standing on the spot, a head-on), part of the
// first on both cities of LOBBY_CITY_DIGESTS, then the scripted race (two races, a leave and a join mid-race).
export const LOBBY_REFERENCE_HASH = 108340353;

// seed, then LOBBY_SIZES, LOBBY_DOWNTOWNS and LOBBY_AVENUES indices, cityDigest of the city generated
export const LOBBY_CITY_DIGESTS: [number, number, number, number, number][] = [
  [3, 0, 0, 0, 2268073677],
  [4, 2, 2, 2, 2974443558],
];
