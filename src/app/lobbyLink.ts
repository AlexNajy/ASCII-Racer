import { hashLobbyState, type LobbyWorld } from '../game/lobbyWorld.ts';
import { LobbyGuest, LobbyHost, type GuestStatus, type NetMember } from '../game/lobbyNet.ts';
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
  stepped(world: LobbyWorld, slot: number): void; // `slot` the player's, -1 while it has none
  restored(world: LobbyWorld, slot: number): void;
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
    const common = {
      world: deps.world,
      self: deps.self,
      transport,
      now: deps.now,
      input: deps.input,
      stepped: (world: LobbyWorld) => {
        record(world);
        deps.stepped(world, this.ownSlot());
      },
      restored: (world: LobbyWorld) => {
        this.hashes.clear();
        record(world);
        deps.restored(world, this.ownSlot());
      },
    };
    this.net =
      deps.role === 'host'
        ? new LobbyHost({ ...common, members: () => this.netMembers() })
        : new LobbyGuest({ ...common, host: deps.host });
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

  fraction(): number {
    return this.net.fraction();
  }

  // The player's slot, -1 while it has none.
  ownSlot(): number {
    return this.net instanceof LobbyHost ? this.net.slotOf(this.deps.self) : this.net.ownSlot();
  }

  slots(): readonly (string | null)[] {
    return this.net.slots;
  }

  // A guest's link to its host; the host's own is always open.
  hostLink(): LinkState | null {
    if (this.deps.role === 'host') return 'open';
    return this.deps.mesh?.peers().get(this.deps.host)?.state ?? null;
  }

  guestStatus(): GuestStatus | null {
    return this.net instanceof LobbyGuest ? this.net.status() : null;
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
