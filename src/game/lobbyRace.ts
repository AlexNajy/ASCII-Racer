import type { Car } from './car.ts';
import { TICKS_PER_SECOND } from './clock.ts';
import { MAX_RUN_TICKS } from './inputLog.ts';
import { MAX_PLAYERS } from './lobbySettings.ts';
import { COUNTDOWN_TICKS, countdownShown, crossesGate, goTick } from './race.ts';
import type { Route } from './route.ts';

// A race inside a lobby: every car present at the start races the same route from a start grid, each with its own
// next gate and finish. Plain data in the LobbyState; the route is derived from the seed and kept outside it.

export const LOBBY_RACE_GRACE = 30 * TICKS_PER_SECOND; // after the first finish, the race ends this long after
export const LOBBY_RACE_LIMIT = MAX_RUN_TICKS; // ticks from go, the timer's 9:59.983
export const MAX_LOBBY_GATES = 255; // a route with more can't be raced (the binary form holds the index as a byte)
export const NO_TICK = -1;

// Two columns, the first in the right-hand lane, rows behind the start line inside its 30 m of clear road.
export const GRID_COLUMN_OFFSET = 3; // m from the centre line, the middle of a street's lane
export const GRID_ROW_SPACING = 7; // m between rows; the fourth row's tail is 27.75 m behind the line

export type LobbyRacePhase = 'countdown' | 'running' | 'ended';
export const LOBBY_RACE_PHASES: readonly LobbyRacePhase[] = ['countdown', 'running', 'ended'];

export interface LobbyRacer {
  nextGate: number; // index into the route's gates; their count once finished
  finishTick: number; // world tick after the step that crossed the finish, NO_TICK before
  left: boolean; // the racer's car was removed (or replaced by a joiner's): out, a DNF unless it had finished
}

export interface LobbyRace {
  seed: number; // the route's, uint32
  phase: LobbyRacePhase;
  startTick: number; // world tick of the start; go is COUNTDOWN_TICKS later
  endTick: number; // world tick it ended on, NO_TICK before
  racers: (LobbyRacer | null)[]; // per slot, null for a slot that wasn't a car at the start
}

// What one step did to the race, for sounds and the HUD; overwritten by the next step, not part of the state.
export interface LobbyRaceEvents {
  countdown: number | null; // 3, 2, 1, then 0 for go, on the step it first shows
  gates: number[]; // per slot, the gate index crossed (the finish included), -1 for none
  finished: number[]; // per slot, the race ticks when this step crossed the finish, -1 for none
  ended: boolean;
}

export interface GridSpot {
  x: number;
  z: number;
  quarterTurns: number;
  heading: number;
}

export function lobbyRaceEvents(): LobbyRaceEvents {
  return { countdown: null, gates: new Array<number>(MAX_PLAYERS).fill(-1), finished: new Array<number>(MAX_PLAYERS).fill(-1), ended: false };
}

export function clearRaceEvents(events: LobbyRaceEvents): void {
  events.countdown = null;
  events.gates.fill(-1);
  events.finished.fill(-1);
  events.ended = false;
}

// Grid place `index` (0 the front right): the route's start pose is on the centre line one car length behind the line.
export function gridSpot(route: Route, index: number): GridSpot {
  const { x, z, quarterTurns, heading } = route.pose;
  const { direction } = route.start;
  const row = Math.floor(index / 2);
  const side = index % 2 === 0 ? 1 : -1;
  const rightX = -direction.z;
  const rightZ = direction.x;
  return {
    x: x - direction.x * row * GRID_ROW_SPACING + rightX * side * GRID_COLUMN_OFFSET,
    z: z - direction.z * row * GRID_ROW_SPACING + rightZ * side * GRID_COLUMN_OFFSET,
    quarterTurns,
    heading,
  };
}

export function createLobbyRacer(): LobbyRacer {
  return { nextGate: 0, finishTick: NO_TICK, left: false };
}

// Makes `into` equal to `from`, reusing its objects.
export function copyLobbyRace(into: LobbyRace | null, from: LobbyRace | null): LobbyRace | null {
  if (!from) return null;
  const race = into ?? { seed: 0, phase: 'countdown', startTick: 0, endTick: NO_TICK, racers: new Array<LobbyRacer | null>(MAX_PLAYERS).fill(null) };
  race.seed = from.seed;
  race.phase = from.phase;
  race.startTick = from.startTick;
  race.endTick = from.endTick;
  for (let slot = 0; slot < MAX_PLAYERS; slot++) {
    const racer = from.racers[slot];
    if (!racer) {
      race.racers[slot] = null;
      continue;
    }
    const copy = (race.racers[slot] ??= createLobbyRacer());
    copy.nextGate = racer.nextGate;
    copy.finishTick = racer.finishTick;
    copy.left = racer.left;
  }
  return race;
}

// Whether the slot's car is a racer held on the grid by the countdown.
export function holdsCar(race: LobbyRace | null, slot: number): boolean {
  const racer = race?.racers[slot];
  return race?.phase === 'countdown' && !!racer && !racer.left;
}

// Whole ticks from go to the racer's finish, or null for one that hasn't finished (after the end: did not finish).
export function racerTicks(race: LobbyRace, slot: number): number | null {
  const racer = race.racers[slot];
  return racer && racer.finishTick !== NO_TICK ? racer.finishTick - goTick(race) : null;
}

// The race clock at world tick `tick`: 0 in the countdown, frozen at the end.
export function lobbyRaceTicks(race: LobbyRace, tick: number): number {
  if (race.phase === 'countdown') return 0;
  return Math.max(0, (race.phase === 'ended' ? race.endTick : tick) - goTick(race));
}

export function endRace(race: LobbyRace, tick: number): void {
  race.phase = 'ended';
  race.endTick = tick;
}

// The race's part of a step, after every car moved: `tick` is the world tick after the step.
export function advanceLobbyRace(
  race: LobbyRace,
  route: Route,
  cars: readonly (Car | null)[],
  previous: readonly (Car | null)[],
  tick: number,
  events: LobbyRaceEvents,
): void {
  if (race.phase === 'ended') return;
  const go = goTick(race);
  if (race.phase === 'countdown') {
    const shown = countdownShown(race, tick);
    if (shown !== null && (tick - 1 === race.startTick || shown !== countdownShown(race, tick - 1))) events.countdown = shown;
    if (tick - race.startTick >= COUNTDOWN_TICKS) race.phase = 'running';
  } else {
    const { gates } = route;
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      const racer = race.racers[slot];
      const car = cars[slot];
      const from = previous[slot];
      if (!racer || racer.left || racer.finishTick !== NO_TICK || !car || !from) continue;
      if (!crossesGate(gates[racer.nextGate]!, from, car)) continue;
      events.gates[slot] = racer.nextGate++;
      if (racer.nextGate < gates.length) continue;
      racer.finishTick = tick;
      events.finished[slot] = tick - go;
    }
  }
  let unfinished = 0;
  let first = Infinity;
  for (const racer of race.racers) {
    if (!racer) continue;
    if (racer.finishTick !== NO_TICK) first = Math.min(first, racer.finishTick);
    else if (!racer.left) unfinished++;
  }
  const running = race.phase === 'running';
  if (unfinished === 0 || (running && (tick >= first + LOBBY_RACE_GRACE || tick - go >= LOBBY_RACE_LIMIT))) {
    endRace(race, tick);
    events.ended = true;
  }
}
