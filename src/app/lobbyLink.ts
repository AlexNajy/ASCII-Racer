import type { LobbyRace, LobbyRaceEvents } from '../game/lobbyRace.ts';
import { hashLobbyState, type LobbyWorld } from '../game/lobbyWorld.ts';
import { hasRaceEvents, LobbyGuest, LobbyHost, type GuestStatus, type NetMember } from '../game/lobbyNet.ts';
import type { Route } from '../game/route.ts';
import type { LinkState, PeerLink } from './peerMesh.ts';

// The lobby simulation (game/lobbyNet.ts) on the peer mesh: the host's or guest's state machine gets the mesh's
// messages (only the host's, for a guest), sends through it, and is pumped from the frame loop, from a timer and
// from every message, because a hidden tab stops the frame loop and throttles its timers but still takes messages:
// the host must keep building frames whatever its tab does. App flow: the world it runs is the lobby's.

export interface LinkMesh {
  peers(): Map<string, PeerLink>;
  sendInputs(peer: string, bytes: Uint8Array): number;
  sendControl(peer: string, bytes: Uint8Array): boolean;
  onInputs(listener: (peer: string, bytes: Uint8Array) => void): () => void;
  onControl(listener: (peer: string, bytes: Uint8Array) => void): () => void;
}

export interface LobbyLinkDeps {
  role: 'host' | 'guest';
  world: LobbyWorld;
  self: string;
  host: string; // the host's peer id (the player's own as host)
  mesh: LinkMesh | null; // none offline
  members(): readonly { peer: string; role: string }[]; // the lobby's, the player among them
  now(): number; // ms, monotonic
  input(): number; // the player's input code now
  random(): number; // 0 to 1: the host's route seeds
  // What the screen shows was stepped to a tick for the first time (the host's step, a guest's first prediction of
  // it): its pose and drift sparks; `slot` the player's, -1 while it has none.
  stepped(world: LobbyWorld, slot: number): void;
  restored(world: LobbyWorld, slot: number): void; // changed otherwise: a replayed step, a swap or a rebase
  // A confirmed step (the host's own): its impacts (`world.impacts`) to throw where its cars are, each tick once.
  impacts(world: LobbyWorld, slot: number): void;
  // The confirmed race (`world.state.race`) may have changed: after a confirmed step that did something to it
  // (`world.raceEvents`: countdown, gates, finishes, `ended` also for the host's end; each confirmed tick once) and
  // after every snapshot restored (its events empty: a finish or end it jumped over is only in the state).
  raceConfirmed?(world: LobbyWorld, slot: number): void;
  // What a step of the shown state did to the race, each countdown number, gate and finish once per race however often
  // a guest replays it (for sounds and the HUD); `ended` always false.
  raceShown?(events: LobbyRaceEvents, world: LobbyWorld, slot: number): void;
  corrected?(slot: number, dx: number, dz: number, heading: number): void; // a guest's other car moved by a replay
  rosterChanged?(slot: number): void; // a guest's confirmed frame added or removed the slot's car
  every(callback: () => void, ms: number): () => void; // a repeating timer; returns its cancel
  debug?: boolean; // keep recent hashes and count pumps, for lobby=debug
  drop?(): boolean; // debug: whether to lose this outgoing inputs packet
}

export const PUMP_MS = 10; // the timer's period; a hidden tab runs it far less often
const HASHES_KEPT = 3_600;

export type PumpSource = 'frame' | 'timer' | 'message';

export class LobbyLink {
  readonly net: LobbyHost | LobbyGuest;
  readonly pumps: Record<PumpSource, number> = { frame: 0, timer: 0, message: 0 };
  readonly hashes = new Map<number, number>(); // debug: tick to the state's hash at it
  private readonly deps: LobbyLinkDeps;
  private readonly cancels: (() => void)[] = [];
  private closed = false;

  constructor(deps: LobbyLinkDeps) {
    this.deps = deps;
    const record = (world: LobbyWorld) => {
      if (!deps.debug) return;
      this.hashes.set(world.state.tick, hashLobbyState(world.state));
      if (this.hashes.size > HASHES_KEPT) this.hashes.delete(this.hashes.keys().next().value!);
    };
    const transport = {
      sendInputs: (peer: string, bytes: Uint8Array) => {
        if (!deps.drop?.()) deps.mesh?.sendInputs(peer, bytes);
      },
      sendControl: (peer: string, bytes: Uint8Array) => deps.mesh?.sendControl(peer, bytes) ?? false,
    };
    const host = deps.role === 'host';
    const common = {
      world: deps.world,
      self: deps.self,
      transport,
      now: deps.now,
      input: deps.input,
      raceShown: deps.raceShown,
      stepped: (world: LobbyWorld) => {
        record(world);
        const own = this.net.slots.indexOf(deps.self);
        deps.impacts(world, own);
        if (deps.raceConfirmed && hasRaceEvents(world.raceEvents)) deps.raceConfirmed(world, own);
        if (host) deps.stepped(world, own);
      },
      restored: (world: LobbyWorld) => {
        this.hashes.clear();
        record(world);
        if (host) deps.restored(world, this.ownSlot());
        deps.raceConfirmed?.(world, this.net.slots.indexOf(deps.self));
      },
    };
    this.net = host
      ? new LobbyHost({ ...common, members: () => this.netMembers(), random: deps.random })
      : new LobbyGuest({
          ...common,
          host: deps.host,
          shown: (world, slot, fresh) => (fresh ? deps.stepped(world, slot) : deps.restored(world, slot)),
          corrected: deps.corrected,
          rosterChanged: deps.rosterChanged,
        });
    record(deps.world);
    if (deps.mesh) {
      const receive = (channel: 'inputs' | 'control') => (peer: string, bytes: Uint8Array) => {
        if (this.closed) return;
        this.net.receive(peer, channel, bytes);
        this.pump('message');
      };
      this.cancels.push(deps.mesh.onInputs(receive('inputs')), deps.mesh.onControl(receive('control')));
    }
    this.cancels.push(deps.every(() => this.pump('timer'), PUMP_MS));
    this.pump('timer');
  }

  pump(source: PumpSource): void {
    if (this.closed) return;
    if (this.deps.debug) this.pumps[source]++;
    this.net.advance();
  }

  // What is shown: the host's world, a guest's prediction. Hashes and resyncs are the confirmed state's (`net.world`).
  world(): LobbyWorld {
    return this.net instanceof LobbyHost ? this.net.world : this.net.shownWorld();
  }

  fraction(): number {
    return this.net.fraction();
  }

  // The player's slot in what is shown, -1 while it has none.
  ownSlot(): number {
    return this.net instanceof LobbyHost ? this.net.slotOf(this.deps.self) : this.net.shownSlot();
  }

  slots(): readonly (string | null)[] {
    return this.net instanceof LobbyHost ? this.net.slots : this.net.shownSlots();
  }

  // The host's: a race on a random route, or the end of the one counting down or running, a few ticks ahead; false
  // when it can't (lobbyNet.ts) and always for a guest.
  startRace(): boolean {
    return !this.closed && this.net instanceof LobbyHost && this.net.startRace();
  }

  endRace(): boolean {
    return !this.closed && this.net instanceof LobbyHost && this.net.endRace();
  }

  // The race and its route as shown (a guest's prediction): phase, countdown, each racer's next gate.
  race(): LobbyRace | null {
    return this.world().state.race;
  }

  route(): Route | null {
    return this.world().route;
  }

  // The confirmed race (the host's state): finish times, results and the end come from this one only.
  confirmedRace(): LobbyRace | null {
    return this.net.world.state.race;
  }

  // Who drove each racer slot of the confirmed race at its start (slots are reused once a racer leaves).
  racePeers(): readonly (string | null)[] {
    return this.net.racePeers;
  }

  // A guest's link to its host; the host's own is always open.
  hostLink(): LinkState | null {
    if (this.deps.role === 'host') return 'open';
    return this.deps.mesh?.peers().get(this.deps.host)?.state ?? null;
  }

  guestStatus(): GuestStatus | null {
    return this.net instanceof LobbyGuest ? this.net.status() : null;
  }

  // A guest behind and waiting for its host's answer (LobbyGuest.held); the host never is.
  guestHeld(): boolean {
    return this.net instanceof LobbyGuest && this.net.held();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.net.close();
    for (const cancel of this.cancels) cancel();
    this.cancels.length = 0;
  }

  // The guests, and anyone the mesh still has an open link to: a member missing from a partial presence sync keeps
  // its link (peerMesh.ts) and so its car; one that leaves closes its link.
  private netMembers(): NetMember[] {
    const links = this.deps.mesh?.peers();
    if (!links) return [];
    const members = new Map<string, NetMember>();
    for (const { peer, role } of this.deps.members()) {
      if (peer !== this.deps.self && role === 'guest') members.set(peer, { peer, open: links.get(peer)?.state === 'open' });
    }
    for (const [peer, link] of links) if (link.state === 'open') members.set(peer, { peer, open: true });
    return [...members.values()];
  }
}
