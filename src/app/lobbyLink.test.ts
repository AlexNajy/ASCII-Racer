import { describe, expect, it } from 'vitest';
import { defaultLobbySettings } from '../game/lobbySettings.ts';
import { createLobbyWorld, type LobbyWorld } from '../game/lobbyWorld.ts';
import { hasRaceEvents, LobbyGuest, LobbyHost, TICK_MS } from '../game/lobbyNet.ts';
import type { LobbyRaceEvents } from '../game/lobbyRace.ts';
import { LobbyLink, PUMP_MS, type LinkMesh } from './lobbyLink.ts';
import type { LinkState, PeerLink } from './peerMesh.ts';

type Listener = (peer: string, bytes: Uint8Array) => void;

// Meshes of a few pages that deliver to each other at once; a link state per pair.
class FakeMeshes {
  readonly meshes = new Map<string, FakeMesh>();
  state: LinkState = 'open';
  mesh(self: string): FakeMesh {
    const mesh = new FakeMesh(this, self);
    this.meshes.set(self, mesh);
    return mesh;
  }
}

class FakeMesh implements LinkMesh {
  inputs = new Set<Listener>();
  control = new Set<Listener>();
  links = new Map<string, LinkState>();
  readonly all: FakeMeshes;
  readonly self: string;
  constructor(all: FakeMeshes, self: string) {
    this.all = all;
    this.self = self;
  }
  peers() {
    return new Map<string, PeerLink>([...this.links].map(([peer, state]) => [peer, { state, rtt: null, jitter: null }]));
  }
  private deliver(peer: string, kind: 'inputs' | 'control', bytes: Uint8Array) {
    const target = this.all.meshes.get(peer);
    if (!target || this.links.get(peer) !== 'open') return false;
    for (const listener of target[kind]) listener(this.self, bytes.slice());
    return true;
  }
  sendInputs(peer: string, bytes: Uint8Array) {
    return this.deliver(peer, 'inputs', bytes) ? 1 : 0;
  }
  sendControl(peer: string, bytes: Uint8Array) {
    return this.deliver(peer, 'control', bytes);
  }
  onInputs(listener: Listener) {
    this.inputs.add(listener);
    return () => this.inputs.delete(listener);
  }
  onControl(listener: Listener) {
    this.control.add(listener);
    return () => this.control.delete(listener);
  }
}

const HOST = '00000000000000a1';
const GUEST = '00000000000000b2';
const OTHER = '00000000000000c3';
const settings = defaultLobbySettings(1);
let city: LobbyWorld['city'] | null = null;
const world = () => {
  const made = createLobbyWorld(settings, false, city ?? undefined);
  city = made.city;
  return made;
};

function setup() {
  let time = 0;
  const timers = new Set<() => void>();
  const meshes = new FakeMeshes();
  const hostMesh = meshes.mesh(HOST);
  const guestMesh = meshes.mesh(GUEST);
  hostMesh.links.set(GUEST, 'open');
  guestMesh.links.set(HOST, 'open');
  let members = [
    { peer: HOST, role: 'host' },
    { peer: GUEST, role: 'guest' },
  ];
  const steps = { host: 0, guest: 0 };
  const reports = { host: [] as string[], guest: [] as string[] };
  const confirmed = { host: [] as string[], guest: [] as string[] };
  const text = (events: LobbyRaceEvents) => JSON.stringify(events);
  const link = (role: 'host' | 'guest', self: string, mesh: FakeMesh) =>
    new LobbyLink({
      role,
      world: world(),
      self,
      host: HOST,
      mesh,
      members: () => members,
      now: () => time,
      input: () => 1,
      random: () => 0.5,
      stepped: () => steps[role]++,
      restored: () => {},
      impacts: () => {},
      raceShown: (events, shown) => reports[role].push(`${shown.state.tick} ${text(events)}`),
      // After a step that reported something, or (no events) after a snapshot.
      raceConfirmed: (confirmedWorld) => confirmed[role].push(hasRaceEvents(confirmedWorld.raceEvents) ? `${confirmedWorld.state.tick} ${text(confirmedWorld.raceEvents)}` : 'restored'),
      every: (callback) => {
        timers.add(callback);
        return () => timers.delete(callback);
      },
      debug: true,
    });
  const host = link('host', HOST, hostMesh);
  const guest = link('guest', GUEST, guestMesh);
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += PUMP_MS) {
      time += PUMP_MS;
      for (const timer of [...timers]) timer();
    }
  };
  return { host, guest, run, timers, hostMesh, guestMesh, meshes, steps, reports, confirmed, setMembers: (list: typeof members) => (members = list) };
}

describe('LobbyLink', () => {
  it('runs the host and a guest over the mesh, pumped by its timer and by messages', () => {
    const { host, guest, run, steps } = setup();
    run(3_000);
    expect(host.net).toBeInstanceOf(LobbyHost);
    expect(guest.net).toBeInstanceOf(LobbyGuest);
    expect(host.ownSlot()).toBe(0);
    expect(guest.ownSlot()).toBe(1);
    expect(guest.slots()).toEqual(host.slots());
    expect(steps.host).toBeGreaterThan(3_000 / TICK_MS - 2);
    expect(guest.pumps.message).toBeGreaterThan(100);
    const tick = guest.net.world.state.tick - 1;
    expect(guest.hashes.get(tick)).toBe(host.hashes.get(tick));
    expect(guest.hostLink()).toBe('open');
    expect(guest.guestStatus()).toBe('running');
  });

  it("a guest reads only its host; a member missing from presence keeps its car while its link is open", () => {
    const { host, guest, run, guestMesh, setMembers } = setup();
    run(1_000);
    guestMesh.inputs.forEach((listener) => listener(OTHER, new Uint8Array([1, 1, 0, 0, 0, 0, 1, 0, 0, 0])));
    expect((guest.net as LobbyGuest).stats.badPackets).toBe(0);
    setMembers([{ peer: HOST, role: 'host' }]);
    run(1_000);
    expect(host.slots()[1]).toBe(GUEST);
  });

  it('a guest gone from presence and the mesh loses its car; close() leaves no timer or listener', () => {
    const { host, guest, run, timers, hostMesh, guestMesh, setMembers } = setup();
    run(1_000);
    setMembers([{ peer: HOST, role: 'host' }]);
    hostMesh.links.delete(GUEST);
    run(200);
    expect(host.slots()[1]).toBe(null);
    host.close();
    guest.close();
    expect(timers.size).toBe(0);
    expect(hostMesh.inputs.size + hostMesh.control.size + guestMesh.inputs.size + guestMesh.control.size).toBe(0);
  });

  it("the host starts and ends a race; both sides read it, its reports and who raced", () => {
    const { host, guest, run, reports, confirmed } = setup();
    run(1_000);
    expect(guest.startRace()).toBe(false);
    expect(host.startRace()).toBe(true);
    run(4_000);
    for (const link of [host, guest]) {
      expect(link.race()?.phase).toBe('running');
      expect(link.route()?.gates.length).toBeGreaterThan(0);
      expect(link.confirmedRace()?.racers.map(Boolean).slice(0, 2)).toEqual([true, true]);
      expect(link.racePeers().slice(0, 2)).toEqual([HOST, GUEST]);
    }
    expect(host.endRace()).toBe(true);
    expect(guest.endRace()).toBe(false);
    run(500);
    expect(guest.confirmedRace()).toEqual(host.confirmedRace());
    expect(host.confirmedRace()!.phase).toBe('ended');
    for (const role of ['host', 'guest'] as const) {
      const countdown = reports[role].map((line) => JSON.parse(line.slice(line.indexOf(' ') + 1)).countdown).filter((value) => value !== null);
      expect(countdown, role).toEqual([3, 2, 1, 0]);
      expect(confirmed[role].filter((line) => line.includes('"ended":true')).length, role).toBe(1);
    }
    expect(confirmed.guest).toEqual(['restored', ...confirmed.host]); // its join's snapshot, then every step
  });
});
