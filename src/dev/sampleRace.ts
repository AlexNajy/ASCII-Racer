import { NO_INPUT } from '../game/carInput.ts';
import { inputCode } from '../game/inputLog.ts';
import { createDriver, driverInput, type DriverState } from '../game/driver.ts';
import { LOBBY_RACE_LIMIT, NO_TICK, type LobbyRace } from '../game/lobbyRace.ts';
import { MAX_PLAYERS } from '../game/lobbySettings.ts';
import { addCar, endLobbyRace, lobbyInputs, lobbyRoute, removeCar, startLobbyRace, stepLobbyWorld, type LobbyWorld } from '../game/lobbyWorld.ts';
import { goTick, type RacePhase } from '../game/race.ts';

// A held lobby race for shots (lobbyrace=): the players' cars on their spawn spots, a race started at tick 0 on the
// first route seed from SAMPLE_ROUTE_SEED that has one, every racer driven by the test driver.
// countdown: held `ticks` into the countdown. racing: driven `ticks`. watching: the player (slot 0) arrives one tick
// after the start, so it is no racer, and stands. ended: driven until SAMPLE_FINISHERS racers finished, slot
// SAMPLE_LEAVER's car removed SAMPLE_LEAVE_TICKS after go (its racer a player this page never saw, SAMPLE_STRANGER)
// and slot SAMPLE_STANDER's never driven (two did not finish), then ended by the host and held `ticks` after the end.
export const SAMPLE_RACE_KINDS = ['countdown', 'racing', 'watching', 'ended'] as const;
export type SampleRaceKind = (typeof SAMPLE_RACE_KINDS)[number];

const SAMPLE_ROUTE_SEED = 1;
const SAMPLE_FINISHERS = 2;
const SAMPLE_LEAVER = 3;
const SAMPLE_STANDER = 2;
const SAMPLE_LEAVE_TICKS = 600;
export const SAMPLE_STRANGER = 'ffffffffffffffff';
const NO_INPUT_CODE = inputCode(NO_INPUT);

// Keyboard inputs from the test driver for a racer, steering tapped as driveRace does.
function racerCode(world: LobbyWorld, race: LobbyRace, slot: number, driver: DriverState, carry: number[]): number {
  const racer = race.racers[slot]!;
  const phase: RacePhase = race.phase === 'countdown' ? 'countdown' : race.phase === 'running' && racer.finishTick === NO_TICK ? 'running' : 'finished';
  const car = world.state.cars[slot]!;
  const input = driverInput({ car, race: { route: world.route!, phase, startTick: race.startTick, nextGate: racer.nextGate, finishTick: racer.finishTick } }, driver);
  carry[slot] += input.steer;
  const steer = carry[slot] >= 0.5 ? 1 : carry[slot] <= -0.5 ? -1 : 0;
  carry[slot] -= steer;
  return inputCode({ ...input, steer });
}

// Returns the race's peers per slot at its start (`peers` of the cars there then); `observe` sees the race after every
// step, as a page's confirmed state would.
export function sampleRace(
  world: LobbyWorld,
  kind: SampleRaceKind,
  players: number,
  ticks: number,
  peers: readonly (string | null)[],
  observe: (race: LobbyRace, racePeers: readonly (string | null)[]) => void = () => {},
): (string | null)[] {
  const count = Math.min(MAX_PLAYERS, Math.max(1, players));
  for (let slot = kind === 'watching' ? 1 : 0; slot < count; slot++) addCar(world, slot);
  if (!world.state.cars.some(Boolean)) addCar(world, 0);
  let seed = SAMPLE_ROUTE_SEED;
  while (!lobbyRoute(world, seed)) seed++;
  startLobbyRace(world, seed);
  const race = world.state.race!;
  const racePeers = race.racers.map((racer, slot) => (racer ? (peers[slot] ?? null) : null));
  if (kind === 'ended' && racePeers[SAMPLE_LEAVER]) racePeers[SAMPLE_LEAVER] = SAMPLE_STRANGER;
  const drivers = Array.from({ length: MAX_PLAYERS }, createDriver);
  const carry = new Array<number>(MAX_PLAYERS).fill(0);
  const inputs = lobbyInputs();
  const step = () => {
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      const driven = world.state.cars[slot] && race.racers[slot] && !race.racers[slot]!.left && !(kind === 'ended' && slot === SAMPLE_STANDER);
      inputs[slot] = driven ? racerCode(world, race, slot, drivers[slot], carry) : NO_INPUT_CODE;
    }
    stepLobbyWorld(world, inputs);
    observe(race, racePeers);
  };
  if (kind === 'watching') {
    step();
    addCar(world, 0);
  }
  if (kind !== 'ended') {
    while (world.state.tick < ticks) step();
    return racePeers;
  }
  const finished = () => race.racers.filter((racer) => racer && racer.finishTick !== NO_TICK).length;
  while (finished() < Math.min(SAMPLE_FINISHERS, count) && world.state.tick < goTick(race) + LOBBY_RACE_LIMIT && race.phase !== 'ended') {
    if (world.state.tick === goTick(race) + SAMPLE_LEAVE_TICKS && count > SAMPLE_LEAVER) removeCar(world, SAMPLE_LEAVER);
    step();
  }
  endLobbyRace(world);
  observe(race, racePeers);
  const end = world.state.tick;
  while (world.state.tick < end + ticks) step();
  return racePeers;
}
