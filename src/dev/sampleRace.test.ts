import { describe, expect, it } from 'vitest';
import { LobbyResults, NameMemory } from '../app/lobbyRaceScreen.ts';
import { COUNTDOWN_TICKS } from '../game/race.ts';
import { NO_TICK } from '../game/lobbyRace.ts';
import { defaultLobbySettings } from '../game/lobbySettings.ts';
import { createLobbyWorld } from '../game/lobbyWorld.ts';
import { SAMPLE_STRANGER, sampleRace } from './sampleRace.ts';

const peers = ['p0', 'p1', 'p2', 'p3', 'p4', null, null, null];

describe('the shots’ sample lobby race', () => {
  it('holds a countdown and a race with every player a racer', () => {
    const countdown = createLobbyWorld(defaultLobbySettings(1), false);
    sampleRace(countdown, 'countdown', 5, 100, peers);
    expect(countdown.state.tick).toBe(100);
    expect(countdown.state.race?.phase).toBe('countdown');
    expect(countdown.state.race?.racers.filter(Boolean)).toHaveLength(5);
    const racing = createLobbyWorld(defaultLobbySettings(1), false);
    const raced = sampleRace(racing, 'racing', 5, COUNTDOWN_TICKS + 600, peers);
    expect(racing.state.race?.phase).toBe('running');
    expect(raced).toEqual(peers);
    expect(racing.state.race!.racers.some((racer) => racer && racer.nextGate > 0)).toBe(true);
  });

  it('has the player arrive after the start when watching', () => {
    const world = createLobbyWorld(defaultLobbySettings(1), false);
    sampleRace(world, 'watching', 5, 300, peers);
    expect(world.state.race!.racers[0]).toBeNull();
    expect(world.state.cars[0]).not.toBeNull();
  });

  it('ends with two finishers, one who stood and a stranger who left, and a board this page saw coming', () => {
    const world = createLobbyWorld(defaultLobbySettings(1), false);
    const names = new NameMemory();
    names.remember(peers.slice(0, 5).map((peer, i) => ({ peer: peer!, nickname: `n${i}`, color: i })));
    const results = new LobbyResults();
    const raced = sampleRace(world, 'ended', 5, 400, peers, (race, racePeers) => results.observe(race, racePeers, names, 'p0'));
    const race = world.state.race!;
    expect(race.phase).toBe('ended');
    expect(world.state.tick).toBe(race.endTick + 400);
    expect(raced[3]).toBe(SAMPLE_STRANGER);
    expect(race.racers.filter((racer) => racer && racer.finishTick !== NO_TICK)).toHaveLength(2);
    expect(race.racers[3]!.left).toBe(true);
    const board = results.board(race.endTick + 400)!;
    expect(board.map((row) => row.ticks === null)).toEqual([false, false, true, true, true]);
    expect(board.map((row) => row.nickname)).toContain('player 4');
  });
});
