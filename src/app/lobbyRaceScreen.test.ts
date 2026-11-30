import { describe, expect, it } from 'vitest';
import { lobbyRaceEvents, NO_TICK, type LobbyRace, type LobbyRacer } from '../game/lobbyRace.ts';
import { MAX_PLAYERS } from '../game/lobbySettings.ts';
import { COUNTDOWN_TICKS } from '../game/race.ts';
import type { Route } from '../game/route.ts';
import { FINISH_SHOWN_TICKS } from '../hud/raceHud.ts';
import {
  fallbackName,
  FALLBACK_NAME_COLOR,
  LobbyResults,
  NameMemory,
  ordinal,
  OwnRaceView,
  ownRaceEvent,
  raceActive,
  raceLine,
  RACE_RUNNING_TEXT,
  RaceStarts,
  resultRows,
  RESULTS_SHOWN_TICKS,
} from './lobbyRaceScreen.ts';

const START = 1000;
const GO = START + COUNTDOWN_TICKS;
const route = { seed: 7, gates: [{}, {}, {}] } as unknown as Route;

function racer(finish: number | null = null, left = false, nextGate = 0): LobbyRacer {
  return { nextGate: finish === null ? nextGate : 3, finishTick: finish === null ? NO_TICK : GO + finish, left };
}

function lobbyRace(racers: (LobbyRacer | null)[], phase: LobbyRace['phase'] = 'running', endTick = NO_TICK, seed = 7, startTick = START): LobbyRace {
  const all = [...racers];
  while (all.length < MAX_PLAYERS) all.push(null);
  return { seed, phase, startTick, endTick, racers: all };
}

const peers = ['p0', 'p1', 'p2', 'p3', 'p4', null, null, null];
function names(): NameMemory {
  const memory = new NameMemory();
  memory.remember([
    { peer: 'p0', nickname: 'me', color: 0x111111 },
    { peer: 'p1', nickname: 'Kat', color: 0x222222 },
    { peer: 'p2', nickname: 'Bo', color: 0x333333 },
    { peer: 'p3', nickname: 'mira77', color: 0x444444 },
  ]);
  return memory;
}

describe('the player as a single player race', () => {
  it('follows its own racer through countdown, running and finish, one object per race', () => {
    const views = new OwnRaceView();
    const countdown = views.of(lobbyRace([racer(), racer()], 'countdown'), route, 1, START)!;
    expect(countdown).toMatchObject({ route, phase: 'countdown', startTick: START, nextGate: 0, finishTick: NO_TICK });
    const running = views.of(lobbyRace([racer(), racer(null, false, 2)]), route, 1, GO + 10)!;
    expect(running).toBe(countdown);
    expect(running).toMatchObject({ phase: 'running', nextGate: 2 });
    expect(views.of(lobbyRace([racer(), racer(900)]), route, 1, GO + 950)).toMatchObject({ phase: 'finished', nextGate: 3, finishTick: GO + 900 });
    const next = views.of(lobbyRace([racer(), racer()], 'countdown', NO_TICK, 7, START + 5000), route, 1, START + 5000)!;
    expect(next).not.toBe(countdown);
    expect(next.startTick).toBe(START + 5000);
  });

  it("keeps a finished racer's view after the end while its finish banner is up", () => {
    const views = new OwnRaceView();
    const ended = lobbyRace([racer(900), racer()], 'ended', GO + 900);
    expect(views.of(ended, route, 0, GO + 900 + FINISH_SHOWN_TICKS - 1)).toMatchObject({ phase: 'finished', finishTick: GO + 900 });
    expect(views.of(ended, route, 0, GO + 900 + FINISH_SHOWN_TICKS)).toBeNull();
    expect(views.of(ended, route, 1, GO + 900)).toBeNull();
  });

  it('is nothing without a race, after its end, for a player who is not a racer or left, or with another route', () => {
    const views = new OwnRaceView();
    expect(views.of(null, route, 0, GO)).toBeNull();
    expect(views.of(lobbyRace([racer()]), null, 0, GO)).toBeNull();
    expect(views.of(lobbyRace([racer()], 'ended', START + 400), route, 0, START + 400)).toBeNull();
    expect(views.of(lobbyRace([racer(), null]), route, 1, GO)).toBeNull();
    expect(views.of(lobbyRace([racer(null, true)]), route, 0, GO)).toBeNull();
    expect(views.of(lobbyRace([racer()]), route, -1, GO)).toBeNull();
    expect(views.of(lobbyRace([racer()], 'running', NO_TICK, 8), route, 0, GO)).toBeNull();
  });

  it('tells a race counting down or running from none or one ended', () => {
    expect(raceActive(null)).toBe(false);
    expect(raceActive(lobbyRace([racer()], 'countdown'))).toBe(true);
    expect(raceActive(lobbyRace([racer()]))).toBe(true);
    expect(raceActive(lobbyRace([racer()], 'ended', GO))).toBe(false);
  });

  it('sees each race start once, and none for a race already ended', () => {
    const starts = new RaceStarts();
    expect(starts.seen(null)).toBe(false);
    expect(starts.seen(lobbyRace([racer()], 'countdown'))).toBe(true);
    expect(starts.seen(lobbyRace([racer()], 'countdown'))).toBe(false);
    expect(starts.seen(lobbyRace([racer()]))).toBe(false);
    expect(starts.seen(lobbyRace([racer()], 'ended', GO + 5, 9, START + 900))).toBe(false);
    expect(starts.seen(lobbyRace([racer()], 'running', NO_TICK, 9, START + 2000))).toBe(true);
  });

  it('tells a player with a car who is not racing that a race is on, and nobody else', () => {
    const views = new OwnRaceView();
    const race = lobbyRace([racer(), null]);
    expect(raceLine(race, views.of(race, route, 1, GO), 1)).toBe(RACE_RUNNING_TEXT);
    expect(raceLine(race, views.of(race, route, 0, GO), 0)).toBeNull();
    expect(raceLine(race, null, -1)).toBeNull(); // no car: the panel says why
    expect(raceLine(lobbyRace([racer()], 'ended', GO), null, 1)).toBeNull();
    expect(raceLine(null, null, 1)).toBeNull();
  });
});

describe('race sounds of a lobby race', () => {
  it("turns the player's report into go, a gate or the finish, and ignores the others' and the countdown's numbers", () => {
    const race = lobbyRace([racer(), racer(), racer()]);
    const events = lobbyRaceEvents();
    expect(ownRaceEvent(events, race, 1)).toBeNull();
    events.countdown = 2;
    expect(ownRaceEvent(events, race, 1)).toBeNull();
    events.countdown = 0;
    expect(ownRaceEvent(events, race, 1)).toEqual({ kind: 'go' });
    events.countdown = null;
    events.gates[2] = 1;
    expect(ownRaceEvent(events, race, 1)).toBeNull();
    events.gates[1] = 0;
    expect(ownRaceEvent(events, race, 1)).toEqual({ kind: 'gate', gate: 0 });
    events.gates[1] = 2;
    events.finished[1] = 1234;
    expect(ownRaceEvent(events, race, 1)).toEqual({ kind: 'finish', gate: 2, ticks: 1234 });
    expect(ownRaceEvent(events, race, -1)).toBeNull();
  });

  it('gives a player who is not racing (joined in the countdown, or left) no go', () => {
    const events = lobbyRaceEvents();
    events.countdown = 0;
    expect(ownRaceEvent(events, lobbyRace([racer(), null]), 1)).toBeNull();
    expect(ownRaceEvent(events, lobbyRace([racer(), racer(null, true)]), 1)).toBeNull();
    expect(ownRaceEvent(events, null, 0)).toBeNull();
  });
});

describe('names of who raced', () => {
  it('remembers nickname and colour per peer, the latest winning', () => {
    const memory = names();
    expect(memory.get('p1')).toEqual({ nickname: 'Kat', color: 0x222222 });
    memory.remember([{ peer: 'p1', nickname: 'Katja', color: 0x999999 }]);
    expect(memory.get('p1')).toEqual({ nickname: 'Katja', color: 0x999999 });
    expect(memory.get('p9')).toBeNull();
    expect(memory.get(null)).toBeNull();
  });

  it('keeps at most its limit, forgetting the longest unseen, and keeps ones seen again unchanged', () => {
    const memory = new NameMemory(3);
    memory.remember(['a', 'b', 'c'].map((peer) => ({ peer, nickname: peer, color: 0 })));
    memory.remember([{ peer: 'a', nickname: 'a', color: 0 }]);
    memory.remember([{ peer: 'd', nickname: 'd', color: 0 }]);
    expect(memory.size).toBe(3);
    expect(memory.get('b')).toBeNull();
    expect(memory.get('a')?.nickname).toBe('a');
    expect(memory.get('c')?.nickname).toBe('c');
    expect(memory.get('d')?.nickname).toBe('d');
    for (let i = 0; i < 1000; i++) memory.remember([{ peer: `x${i}`, nickname: 'x', color: 0 }]);
    expect(memory.size).toBe(3);
  });
});

describe('results', () => {
  it('orders by time, then those who did not finish in slot order; marks the player; names a stranger by slot', () => {
    const race = lobbyRace([racer(2000), racer(1500), racer(), racer(null, true), racer(1500), null], 'ended', GO + 3000);
    const rows = resultRows(race, peers, names(), 'p2');
    expect(rows.map(({ place, nickname, ticks, own }) => [place, nickname, ticks, own])).toEqual([
      [1, 'Kat', 1500, false],
      [1, fallbackName(4), 1500, false],
      [3, 'me', 2000, false],
      [null, 'Bo', null, true],
      [null, 'mira77', null, false],
    ]);
    expect(rows[1].color).toBe(FALLBACK_NAME_COLOR);
    expect(rows[0].color).toBe(0x222222);
    expect(fallbackName(4)).toBe('player 5');
  });

  it('counts a finish before leaving, and names a racer who left by what was seen of it', () => {
    const memory = names();
    const race = lobbyRace([racer(900, true), racer(), null], 'ended', GO + 2000);
    memory.remember([{ peer: 'p9', nickname: 'later', color: 0 }]); // someone else came after p0 left
    expect(resultRows(race, peers, memory, 'p1')).toEqual([
      { place: 1, nickname: 'me', color: 0x111111, ticks: 900, own: false },
      { place: null, nickname: 'Kat', color: 0x222222, ticks: null, own: true },
    ]);
  });

  it('shows the board of a race seen before its end for RESULTS_SHOWN_TICKS, copied out, until the next race', () => {
    const results = new LobbyResults();
    const memory = names();
    const race = lobbyRace([racer(1000), racer()]);
    results.observe(race, peers, memory, 'p1');
    expect(results.board(GO + 2000)).toBeNull();
    race.phase = 'ended';
    race.endTick = GO + 2000;
    results.observe(race, peers, memory, 'p1');
    const board = results.board(GO + 2000)!;
    expect(board.map((row) => row.ticks)).toEqual([1000, null]);
    race.racers[1]!.finishTick = GO + 1; // the race object is reused; the board keeps what it copied
    results.observe(race, peers, memory, 'p1');
    expect(results.board(GO + 2001)).toEqual(board);
    expect(results.board(GO + 2000 + RESULTS_SHOWN_TICKS - 1)).not.toBeNull();
    expect(results.board(GO + 2000 + RESULTS_SHOWN_TICKS)).toBeNull();
    expect(results.board(GO + 1999)).toBeNull();
    results.observe(lobbyRace([racer(), racer()], 'countdown', NO_TICK, 7, GO + 2400), peers, memory, 'p1');
    expect(results.board(GO + 2500)).toBeNull();
  });

  it("waits for the last finisher's own finish banner before the board", () => {
    const results = new LobbyResults();
    const race = lobbyRace([racer(800), racer()]);
    results.observe(race, peers, names(), 'p1');
    race.racers[1] = racer(1000);
    race.phase = 'ended';
    race.endTick = GO + 1000;
    results.observe(race, peers, names(), 'p1');
    expect(results.board(GO + 1000)).toBeNull();
    expect(results.board(GO + 1000 + FINISH_SHOWN_TICKS)).not.toBeNull();
    expect(results.board(GO + 1000 + FINISH_SHOWN_TICKS + RESULTS_SHOWN_TICKS)).toBeNull();
    const other = new LobbyResults(); // the first finisher's banner went long before
    const second = lobbyRace([racer(500), racer()]);
    other.observe(second, peers, names(), 'p0');
    second.racers[1] = racer(1000);
    second.phase = 'ended';
    second.endTick = GO + 1000;
    other.observe(second, peers, names(), 'p0');
    expect(other.board(GO + 1000)).not.toBeNull();
  });

  it('shows no board to a page that first saw the race ended, nor after a reset', () => {
    const results = new LobbyResults();
    results.observe(lobbyRace([racer(1000)], 'ended', GO + 1500), peers, names(), 'p1');
    expect(results.board(GO + 1500)).toBeNull();
    const race = lobbyRace([racer(1000)], 'running', NO_TICK, 7, START + 5000);
    results.observe(race, peers, names(), 'p1');
    race.phase = 'ended';
    race.endTick = GO + 6000;
    results.observe(race, peers, names(), 'p1');
    expect(results.board(GO + 6000)).not.toBeNull();
    results.reset();
    expect(results.board(GO + 6000)).toBeNull();
    results.observe(null, peers, names(), 'p1');
    expect(results.board(GO + 6000)).toBeNull();
  });

  it('writes places as ordinals', () => {
    expect([1, 2, 3, 4, 8, 11, 12, 13, 21, 22, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '8th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th']);
  });
});

