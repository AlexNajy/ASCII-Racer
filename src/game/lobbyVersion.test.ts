import { describe, expect, it } from 'vitest';
import {
  CAR_RESTITUTION,
  CONTACT_EASE,
  CONTACT_EASE_FROM,
  CONTACT_HOLD_FROM,
  CONTACT_PASSES,
  CONTACT_SLACK,
  CONTACT_SWEEPS,
  PIN_FREEDOM,
  SLIDE_HIT_SPEED,
  SWEEP_TOLERANCE,
} from './carContact.ts';
import {
  LOBBY_STATE_VERSION,
  MAX_LOBBY_HEADING,
  MAX_LOBBY_POSITION,
  MAX_LOBBY_SPEED,
  MAX_LOBBY_STATE_BYTES,
  MAX_LOBBY_TICK,
  SPAWN_DISTANCE,
  SPAWN_LANE_OFFSET,
} from './lobbyWorld.ts';
import { LOBBY_VERSION, LOBBY_VERSION_FACTOR, lobbyVersionKey } from './lobbyVersion.ts';
import {
  LOBBY_AVENUE_DENSITY,
  LOBBY_AVENUES,
  LOBBY_BLOCKS,
  LOBBY_DOWNTOWN_DENSITY,
  LOBBY_DOWNTOWNS,
  LOBBY_ROUTE_LENGTHS,
  LOBBY_SIZES,
  MAX_PLAYERS,
} from './lobbySettings.ts';
import { GRID_COLUMN_OFFSET, GRID_ROW_SPACING, LOBBY_RACE_GRACE, LOBBY_RACE_LIMIT, MAX_LOBBY_GATES } from './lobbyRace.ts';
import { COUNTDOWN_TICKS } from './race.ts';
import { ROUTE_LENGTHS } from './route.ts';
import { Hasher } from './referenceRun.ts';
import { LOBBY_CITY_DIGESTS, LOBBY_REFERENCE_HASH } from './referenceValues.ts';
import { SIMULATION_VERSION } from './version.ts';

// Everything that defines what a lobby's settings, roster and inputs produce beyond the single-player values (those
// are SIMULATION_VERSION's): the scripted lobby run (on the default city and both extremes), the extreme cities'
// digests, the tables lobby settings map onto city settings and route lengths, the binary form, its bounds, the slots and spawn spots,
// car-against-car contact's constants and lobby races' (the grace, the limit, the gates, the grid, the countdown).
export function lobbyFingerprint(): number {
  const hasher = new Hasher();
  hasher.number(LOBBY_REFERENCE_HASH);
  hasher.numbers(LOBBY_CITY_DIGESTS.flat());
  for (const size of LOBBY_SIZES) hasher.number(LOBBY_BLOCKS[size]);
  for (const downtown of LOBBY_DOWNTOWNS) {
    const { centreDensityChance, edgeDensityChance } = LOBBY_DOWNTOWN_DENSITY[downtown];
    hasher.numbers([centreDensityChance, edgeDensityChance]);
  }
  for (const avenues of LOBBY_AVENUES) hasher.number(LOBBY_AVENUE_DENSITY[avenues]);
  for (const routeLength of LOBBY_ROUTE_LENGTHS) hasher.number(ROUTE_LENGTHS[routeLength]);
  hasher.numbers([LOBBY_STATE_VERSION, MAX_LOBBY_STATE_BYTES, MAX_LOBBY_TICK, MAX_LOBBY_SPEED, MAX_LOBBY_POSITION, MAX_LOBBY_HEADING]);
  hasher.numbers([MAX_PLAYERS, SPAWN_DISTANCE, SPAWN_LANE_OFFSET]);
  hasher.numbers([CAR_RESTITUTION, CONTACT_PASSES, CONTACT_EASE]);
  hasher.numbers([CONTACT_SWEEPS, SWEEP_TOLERANCE, CONTACT_EASE_FROM, PIN_FREEDOM, SLIDE_HIT_SPEED, CONTACT_SLACK, CONTACT_HOLD_FROM]);
  hasher.numbers([LOBBY_RACE_GRACE, LOBBY_RACE_LIMIT, MAX_LOBBY_GATES, GRID_COLUMN_OFFSET, GRID_ROW_SPACING, COUNTDOWN_TICKS]);
  return hasher.value;
}

// One entry per version, kept as history. A fingerprint is never reused: a bump without a change is refused.
const LOBBY_FINGERPRINTS: Record<number, number> = {
  1: 2733033796,
  2: 389571738,
  3: 2547896472,
  4: 3298254671,
};

describe('lobby version', () => {
  const versions = Object.keys(LOBBY_FINGERPRINTS).map(Number);

  it('is a positive integer', () => {
    expect(Number.isInteger(LOBBY_VERSION)).toBe(true);
    expect(LOBBY_VERSION).toBeGreaterThanOrEqual(1);
  });

  it('has a fingerprint for every version from 1 to the current one and none beyond', () => {
    expect(
      versions,
      `LOBBY_FINGERPRINTS must hold exactly versions 1 to ${LOBBY_VERSION}, with no gaps. Add the fingerprint of the new version.`,
    ).toEqual(Array.from({ length: LOBBY_VERSION }, (_, i) => i + 1));
  });

  it('never uses a fingerprint twice', () => {
    const values = Object.values(LOBBY_FINGERPRINTS);
    expect(
      new Set(values).size,
      'Two lobby versions share a fingerprint: a version bump needs a change in the stored lobby values. Remove the bump or find what changed.',
    ).toBe(values.length);
  });

  it('matches the stored lobby values to the current version', () => {
    const fingerprint = lobbyFingerprint();
    const bumped = LOBBY_FINGERPRINTS[LOBBY_VERSION] === undefined;
    const next = bumped ? LOBBY_VERSION : LOBBY_VERSION + 1;
    expect(
      fingerprint,
      [
        `The stored lobby values give fingerprint ${fingerprint}, lobby version ${LOBBY_VERSION} has ${LOBBY_FINGERPRINTS[LOBBY_VERSION]}.`,
        bumped
          ? `Add ${next}: ${fingerprint} to LOBBY_FINGERPRINTS in src/game/lobbyVersion.test.ts.`
          : `The lobby simulation changed: bump LOBBY_VERSION to ${next} in src/game/lobbyVersion.ts and add ${next}: ${fingerprint} to LOBBY_FINGERPRINTS in src/game/lobbyVersion.test.ts.`,
      ].join('\n'),
    ).toBe(LOBBY_FINGERPRINTS[LOBBY_VERSION]);
  });

  it('gives lobby members one key per pair of versions', () => {
    expect(SIMULATION_VERSION).toBeLessThan(LOBBY_VERSION_FACTOR);
    expect(LOBBY_VERSION).toBeLessThan(LOBBY_VERSION_FACTOR);
    expect(lobbyVersionKey()).toBe(SIMULATION_VERSION * LOBBY_VERSION_FACTOR + LOBBY_VERSION);
    expect(lobbyVersionKey(SIMULATION_VERSION + 1)).not.toBe(lobbyVersionKey());
    expect(lobbyVersionKey(SIMULATION_VERSION, LOBBY_VERSION + 1)).not.toBe(lobbyVersionKey());
    expect(Number.isSafeInteger(lobbyVersionKey(LOBBY_VERSION_FACTOR - 1, LOBBY_VERSION_FACTOR - 1))).toBe(true);
  });
});
