import { describe, expect, it } from 'vitest';
import {
  CAR_LENGTH,
  CAR_WIDTH,
  COLLISION_PASSES,
  COLLISION_RADIUS,
  COLLISION_REACH,
  DEFAULT_CAR_SETTINGS,
  FIT_TOLERANCE,
  MAX_COLLISION_STEP,
  NEARBY_MARGIN,
  SEAM_GAP,
} from './car.ts';
import { TICKS_PER_SECOND, TICK_SECONDS } from './clock.ts';
import { DAILY_ATTEMPTS, DAILY_EPOCH, DAILY_SALT, DAILY_SEEDS, MS_PER_DAY } from './daily.ts';
import { INPUT_LOG_VERSION, MAX_RUN_TICKS } from './inputLog.ts';
import { COUNTDOWN_TICKS, GATE_SPAN_MARGIN } from './race.ts';
import {
  FINISH_MARGIN,
  FORCED_DEPTH,
  GATE_CLEAR_FRACTION,
  GATE_SPACING,
  MAX_ATTEMPTS,
  MAX_RING_RUN,
  REPEAT_TURN_WEIGHT,
  RING_WEIGHT,
  ROUTE_LENGTH,
  ROUTE_LENGTHS,
  ROUTE_LENGTH_TOLERANCE,
  ROUTE_SEED_INDEX,
  SEARCH_STEPS,
  START_GRID_LENGTH,
  START_LINE_MARGIN,
  START_POSE_BEHIND,
  STRAIGHT_WEIGHT,
  TURN_WEIGHT,
} from './route.ts';
import { START_HEADING } from './world.ts';

// The constants that decide what a seed and an input log produce, pinned by name. NOTICED ones already fail a reference
// test when they change. UNNOTICED ones change no reference value (a gate crossed on the pavement, a seam gap, a route
// search's limits), so the fingerprint stays and a version bump would be refused until a reference case shows them.
// All but the daily's and INPUT_LOG_VERSION are also read by the lobby simulation.
const NOTICED = {
  TICKS_PER_SECOND: 60,
  TICK_SECONDS: 1 / 60,
  CAR_LENGTH: 4.5,
  CAR_WIDTH: 1.8,
  COLLISION_RADIUS: 0.9,
  COLLISION_REACH: 1.35,
  MAX_COLLISION_STEP: 0.1,
  COLLISION_PASSES: 4,
  FIT_TOLERANCE: 1e-3,
  NEARBY_MARGIN: 4.5,
  DEFAULT_CAR_SETTINGS: {
    acceleration: 10,
    topSpeed: 32,
    coastDecel: 4,
    turnSpeed: 0.6,
    driftTurnSpeed: 2,
    driftFollow: 2,
    gripFollow: 20,
    tractionTime: 0.3,
    regripSpeed: 1.5,
    slipDecel: 16,
    fullTurnSpeed: 5,
    wallBounce: 0.2,
  },
  START_HEADING: 0,
  COUNTDOWN_TICKS: 180,
  MAX_RUN_TICKS: 35_999,
  INPUT_LOG_VERSION: 1,
  ROUTE_LENGTHS: { short: 1250, medium: 1800, long: 2500 },
  ROUTE_LENGTH: 1800,
  START_GRID_LENGTH: 30,
  START_LINE_MARGIN: 20,
  FINISH_MARGIN: 20,
  START_POSE_BEHIND: 4.5,
  GATE_SPACING: 300,
  GATE_CLEAR_FRACTION: 0.5,
  STRAIGHT_WEIGHT: 8,
  TURN_WEIGHT: 1,
  FORCED_DEPTH: 4,
  MAX_RING_RUN: 3,
  ROUTE_SEED_INDEX: 1 << 25,
  DAILY_EPOCH: 1767225600000,
  MS_PER_DAY: 86_400_000,
  DAILY_SEEDS: 1_000_000,
  DAILY_SALT: 0x6461696c,
};

const UNNOTICED = {
  SEAM_GAP: 1e-3,
  GATE_SPAN_MARGIN: 3,
  ROUTE_LENGTH_TOLERANCE: 100,
  RING_WEIGHT: 0.3,
  REPEAT_TURN_WEIGHT: 0.02,
  SEARCH_STEPS: 20_000,
  MAX_ATTEMPTS: 8,
  DAILY_ATTEMPTS: 20,
};

const CURRENT_NOTICED = {
  TICKS_PER_SECOND,
  TICK_SECONDS,
  CAR_LENGTH,
  CAR_WIDTH,
  COLLISION_RADIUS,
  COLLISION_REACH,
  MAX_COLLISION_STEP,
  COLLISION_PASSES,
  FIT_TOLERANCE,
  NEARBY_MARGIN,
  DEFAULT_CAR_SETTINGS: { ...DEFAULT_CAR_SETTINGS },
  START_HEADING,
  COUNTDOWN_TICKS,
  MAX_RUN_TICKS,
  INPUT_LOG_VERSION,
  ROUTE_LENGTHS: { ...ROUTE_LENGTHS },
  ROUTE_LENGTH,
  START_GRID_LENGTH,
  START_LINE_MARGIN,
  FINISH_MARGIN,
  START_POSE_BEHIND,
  GATE_SPACING,
  GATE_CLEAR_FRACTION,
  STRAIGHT_WEIGHT,
  TURN_WEIGHT,
  FORCED_DEPTH,
  MAX_RING_RUN,
  ROUTE_SEED_INDEX,
  DAILY_EPOCH,
  MS_PER_DAY,
  DAILY_SEEDS,
  DAILY_SALT,
};

const CURRENT_UNNOTICED = {
  SEAM_GAP,
  GATE_SPAN_MARGIN,
  ROUTE_LENGTH_TOLERANCE,
  RING_WEIGHT,
  REPEAT_TURN_WEIGHT,
  SEARCH_STEPS,
  MAX_ATTEMPTS,
  DAILY_ATTEMPTS,
};

const MESSAGE =
  ' changed: a rule of the simulation (docs/simulation.md, the version procedure): new reference values, a SIMULATION_VERSION bump deployed with the server, then the pinned value here. ' +
  "The lobby simulation reads it too (all but the daily's and INPUT_LOG_VERSION): LOBBY_VERSION follows docs/lobbies.md.";
const MESSAGE_UNNOTICED =
  ' changed: a rule of the simulation, but no reference value shows it. First add a reference case that does (a driven run over a gate on the pavement, a route or daily needing the search limit, a wall seam inside the gap) so the reference values and the fingerprint move; then the SIMULATION_VERSION bump deployed with the server (docs/simulation.md), then the pinned value here. LOBBY_VERSION follows docs/lobbies.md where the lobby reads it.';

describe("the simulation's rule constants", () => {
  for (const name of Object.keys(NOTICED) as (keyof typeof NOTICED)[]) {
    it(`${name} is as pinned`, () => {
      expect(CURRENT_NOTICED[name], name + MESSAGE).toEqual(NOTICED[name]);
    });
  }

  for (const name of Object.keys(UNNOTICED) as (keyof typeof UNNOTICED)[]) {
    it(`${name} is as pinned, though no reference value notices a change`, () => {
      expect(CURRENT_UNNOTICED[name], name + MESSAGE_UNNOTICED).toEqual(UNNOTICED[name]);
    });
  }

  it('pins every constant it reads, and nothing is read that is not pinned', () => {
    expect(Object.keys(CURRENT_NOTICED).sort()).toEqual(Object.keys(NOTICED).sort());
    expect(Object.keys(CURRENT_UNNOTICED).sort()).toEqual(Object.keys(UNNOTICED).sort());
  });
});
