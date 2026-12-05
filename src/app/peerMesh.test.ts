import { describe, expect, it } from 'vitest';
import type { Timer } from './dailyBackend.ts';
import {
  ABSENT_GRACE_MS,
  ALL_PEERS,
  ANSWER_EVENT,
  ATTEMPT_MS,
  CONTROL_BUFFER_LIMIT,
  CONTROL_LABEL,
  DISCONNECT_GRACE_MS,
  FAILED_RETRY_MS,
  HEALTHY_MS,
  HELD_OFFER_MS,
  MAX_ATTEMPT,
  MAX_FAILED_RETRY_MS,
  PENDING_OFFER_MS,
  ICE_GATHER_MS,
  INPUTS_BUFFER_LIMIT,
  INPUTS_LABEL,
  MAX_CONTROL_BYTES,
  MAX_INPUTS_BYTES,
  MAX_SDP_LENGTH,
  MAX_TRIES,
  MIN_OFFER_GAP_MS,
  OFFER_EVENT,
  OFFER_RESEND_MS,
  OFFER_WAIT_MS,
  parseSignal,
  PeerMesh,
  PING_MS,
  RETRY_DELAYS_MS,
  RETRY_JITTER,
  SILENT_MS,
  type ChannelEvents,
  type ConnectionEvents,
  type MeshChannel,
  type MeshConnection,
  type MeshMember,
  type Topology,
} from './peerMesh.ts';

class Clock implements Timer {
  time = 0;
  private timers: { at: number; callback: () => void; id: number }[] = [];
  private next = 0;
  set(callback: () => void, ms: number) {
    const id = this.next++;
    this.timers.push({ at: this.time + ms, callback, id });
    return () => {
      this.timers = this.timers.filter((timer) => timer.id !== id);
    };
  }
  get pending() {
    return this.timers.length;
  }
  async advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      await flush();
      const due = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((timer) => timer !== due);
      this.time = due.at;
      due.callback();
    }
    this.time = end;
    await flush();
  }
}

// Every microtask chain settles before a macrotask runs.
async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const pairKey = (a: string, b: string) => [a, b].sort().join('|');

// Peer connections between the meshes of one test, and the lobby's broadcast between them. Connections need an
// offer and its answer; then (unless the pair is blocked) they connect and the offerer's channels appear on the
// answerer's side and open. Messages go after `latency` ms of the clock (0: at once).
class Net {
  clock = new Clock();
  conns: FakeConn[] = [];
  meshes = new Map<string, PeerMesh>();
  blocked = new Set<string>();
  gather: 'event' | 'instant' | 'never' = 'event';
  latency = 0;
  signals: { from: string; event: string; payload: Record<string, unknown>; at: number }[] = [];
  drop: ((event: string, payload: Record<string, unknown>) => boolean) | null = null;
  duplicate = false;
  hold: ((event: string, payload: Record<string, unknown>) => boolean) | null = null; // kept back until released
  held: { event: string; payload: Record<string, unknown>; deliver: () => void }[] = [];
  muted = new Set<string>(); // nothing it sends or is sent on a channel arrives
  offline = new Set<string>(); // broadcasts from it are not acknowledged, none reach it

  mesh(peer: string, epoch = 1, topology: Topology = 'full'): PeerMesh {
    const mesh = new PeerMesh({
      self: peer,
      topology,
      epoch,
      connect: (remote, events) => {
        const conn = new FakeConn(this, peer, remote, events);
        this.conns.push(conn);
        return conn;
      },
      send: async (event, payload) => {
        this.signals.push({ from: peer, event, payload, at: this.clock.time });
        if (this.offline.has(peer)) return false;
        const copies = this.duplicate ? 2 : 1;
        if (this.drop?.(event, payload)) return true;
        const deliver = () => {
          for (const [other, target] of this.meshes) if (other !== peer && !this.offline.has(other)) target.signal(event, structuredClone(payload));
        };
        if (this.hold?.(event, payload)) {
          this.held.push({ event, payload, deliver });
          return true;
        }
        for (let i = 0; i < copies; i++) this.later(deliver);
        return true;
      },
      timer: this.clock,
      now: () => this.clock.time,
      random: () => 0.5,
    });
    this.meshes.set(peer, mesh);
    return mesh;
  }
  later(act: () => void) {
    if (this.latency === 0) queueMicrotask(act);
    else this.clock.set(act, this.latency);
  }
  link(offerer: FakeConn, answerer: FakeConn) {
    this.later(() => {
      if (offerer.closed || answerer.closed || this.blocked.has(pairKey(offerer.owner, answerer.owner))) return;
      offerer.setState('connected');
      answerer.setState('connected');
      const twins = offerer.channels.map((channel) => {
        const twin = new FakeChan(this, channel.label);
        twin.owner = answerer.owner;
        channel.twin = twin;
        twin.twin = channel;
        answerer.channels.push(twin);
        answerer.events.channel(twin);
        return twin;
      });
      for (const channel of [...offerer.channels, ...twins]) channel.open();
    });
  }
  live(): FakeConn[] {
    return this.conns.filter((conn) => !conn.closed);
  }
  between(a: string, b: string): FakeConn[] {
    return this.live().filter((conn) => pairKey(conn.owner, conn.peer) === pairKey(a, b));
  }
  count(event: string): number {
    return this.signals.filter((signal) => signal.event === event).length;
  }
  // Offers made, each attempt once however often it was sent.
  offers(): number {
    const offers = this.signals.filter((signal) => signal.event === OFFER_EVENT).map(({ payload: p }) => `${p.from}>${p.to}/${p.epoch}/${p.attempt}`);
    return new Set(offers).size;
  }
}

class FakeConn implements MeshConnection {
  readonly id: number;
  connectionState = 'new';
  gatheringComplete = false;
  closed = false;
  sdp: string | null = null;
  remote: FakeConn | null = null;
  channels: FakeChan[] = [];
  readonly net: Net;
  readonly owner: string;
  readonly peer: string;
  readonly events: ConnectionEvents;
  constructor(net: Net, owner: string, peer: string, events: ConnectionEvents) {
    this.net = net;
    this.id = net.conns.length;
    this.owner = owner;
    this.peer = peer;
    this.events = events;
  }
  setState(state: string) {
    if (this.closed) return;
    this.connectionState = state;
    this.events.state(state);
  }
  channel(label: string): MeshChannel {
    const channel = new FakeChan(this.net, label);
    channel.owner = this.owner;
    this.channels.push(channel);
    return channel;
  }
  private gather() {
    if (this.net.gather === 'instant') this.gatheringComplete = true;
    else if (this.net.gather === 'event')
      queueMicrotask(() => {
        if (this.closed) return;
        this.gatheringComplete = true;
        this.events.gathered();
      });
  }
  async offer() {
    this.sdp = `offer ${this.id}`;
    this.gather();
  }
  async answer(sdp: string) {
    const offerer = this.net.conns[Number(/^offer (\d+)$/.exec(sdp)?.[1] ?? -1)];
    if (!offerer || offerer.peer !== this.owner) throw new Error('bad offer'); // a closed offerer's is answered, and never connects
    this.remote = offerer;
    this.sdp = `answer ${this.id}`;
    this.gather();
  }
  async accept(sdp: string) {
    const answerer = this.net.conns[Number(/^answer (\d+)$/.exec(sdp)?.[1] ?? -1)];
    if (!answerer || answerer.remote !== this) throw new Error('bad answer');
    this.remote = answerer;
    this.net.link(this, answerer);
  }
  localSdp() {
    return this.sdp;
  }
  close() {
    if (this.closed) return;
    for (const channel of this.channels) channel.close();
    this.closed = true;
    this.connectionState = 'closed';
  }
}

class FakeChan implements MeshChannel {
  isOpen = false;
  bufferedAmount = 0;
  closed = false;
  events: ChannelEvents | null = null;
  twin: FakeChan | null = null;
  sent: Uint8Array[] = [];
  cut = false; // messages from it are lost
  owner = '';
  readonly net: Net;
  readonly label: string;
  constructor(net: Net, label: string) {
    this.net = net;
    this.label = label;
  }
  listen(events: ChannelEvents) {
    this.events = events;
  }
  open() {
    if (this.closed) return;
    this.isOpen = true;
    this.events?.open();
  }
  send(bytes: Uint8Array) {
    if (!this.isOpen) throw new Error('not open');
    this.sent.push(bytes.slice());
    const data = bytes.slice().buffer;
    const twin = this.twin;
    if (this.cut || this.net.muted.has(this.owner) || (twin && this.net.muted.has(twin.owner))) return;
    this.net.later(() => {
      if (twin?.isOpen) twin.events?.message(data);
    });
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.isOpen = false;
    this.events = null;
    this.twin?.closedByOther();
  }
  closedByOther() {
    if (this.closed) return;
    this.closed = true;
    this.isOpen = false;
    this.events?.close();
  }
}

const peer = (i: number) => i.toString(16).padStart(16, '0');
const lobby = (count: number): MeshMember[] => Array.from({ length: count }, (_, i) => ({ peer: peer(i + 1), role: i === 0 ? 'host' : 'guest', joined: 100 + i }));

async function meshOf(count: number, net = new Net()) {
  const members = lobby(count);
  const meshes = members.map((member) => net.mesh(member.peer));
  for (const mesh of meshes) mesh.members(members);
  await net.clock.advance(0);
  return { net, members, meshes };
}

const allOpen = (meshes: PeerMesh[], count: number) =>
  meshes.every((mesh) => mesh.peers().size === count - 1 && [...mesh.peers().values()].every((link) => link.state === 'open'));

function received(mesh: PeerMesh) {
  const got = { inputs: [] as [string, number[]][], control: [] as [string, number[]][] };
  mesh.onInputs((from, bytes) => got.inputs.push([from, [...bytes]]));
  mesh.onControl((from, bytes) => got.control.push([from, [...bytes]]));
  return got;
}

function channelsOf(net: Net, owner: string, other: string) {
  const conn = net.live().find((c) => c.owner === owner && c.peer === other)!;
  return { inputs: conn.channels.find((c) => c.label === INPUTS_LABEL)!, control: conn.channels.find((c) => c.label === CONTROL_LABEL)! };
}

describe('parseSignal', () => {
  const good = { from: peer(1), to: peer(2), epoch: 5, attempt: 1, sdp: 'v=0' };
  it('takes a well-formed message and nothing else', () => {
    expect(parseSignal(good)).toEqual(good);
    for (const bad of [
      null,
      'x',
      [good],
      { ...good, from: 'nope' },
      { ...good, to: peer(1) },
      { ...good, epoch: -1 },
      { ...good, epoch: 1.5 },
      { ...good, attempt: 0 },
      { ...good, attempt: '1' },
      { ...good, sdp: '' },
      { ...good, sdp: 'x'.repeat(MAX_SDP_LENGTH + 1) },
      { ...good, sdp: 42 },
    ]) {
      expect(parseSignal(bad)).toBeNull();
    }
    expect(parseSignal({ ...good, sdp: 'x'.repeat(MAX_SDP_LENGTH) })).not.toBeNull();
  });
});

describe('PeerMesh', () => {
  it('connects every pair, the earlier member offering, with one offer and one answer per pair', async () => {
    const { net, meshes } = await meshOf(3);
    expect(allOpen(meshes, 3)).toBe(true);
    expect(net.count(OFFER_EVENT)).toBe(3);
    expect(net.count(ANSWER_EVENT)).toBe(3);
    const offers = net.signals.filter((s) => s.event === OFFER_EVENT).map((s) => `${s.payload.from}>${s.payload.to}`);
    expect(offers.sort()).toEqual([`${peer(1)}>${peer(2)}`, `${peer(1)}>${peer(3)}`, `${peer(2)}>${peer(3)}`]);
    expect(meshes.map((mesh) => mesh.signalsSent)).toEqual([2, 2, 2]);
    expect(net.live()).toHaveLength(6);
  });

  it('builds the full mesh of eight: 28 pairs, 56 broadcasts', async () => {
    const { net, meshes } = await meshOf(8);
    expect(allOpen(meshes, 8)).toBe(true);
    expect(net.signals).toHaveLength(56);
    expect(net.live()).toHaveLength(56);
  });

  it('as a star links only the host and each guest: 7 pairs and 14 broadcasts at eight, the host offering', async () => {
    const net = new Net();
    const members = lobby(8);
    const meshes = members.map((member) => net.mesh(member.peer, 1, 'star'));
    for (const mesh of meshes) mesh.members(members);
    await net.clock.advance(0);
    expect(meshes[0]!.peers().size).toBe(7);
    expect([...meshes[0]!.peers().values()].every((link) => link.state === 'open')).toBe(true);
    for (const mesh of meshes.slice(1)) expect([...mesh.peers().entries()]).toEqual([[peer(1), expect.objectContaining({ state: 'open' })]]);
    expect(net.signals).toHaveLength(14);
    expect(net.signals.filter((s) => s.event === OFFER_EVENT).every((s) => s.payload.from === peer(1))).toBe(true);
    expect(net.live()).toHaveLength(14);
    // A guest leaving or joining changes nothing for the other guests.
    const fewer = members.filter((member) => member.peer !== peer(5));
    for (const mesh of meshes) mesh.members(fewer);
    meshes[4]!.close();
    await net.clock.advance(1_000);
    expect(meshes[0]!.peers().size).toBe(6);
    expect(net.signals).toHaveLength(14);
    for (const mesh of [meshes[1]!, meshes[2]!]) expect(mesh.peers().size).toBe(1);
  });

  it('orders by lobby order whatever order the list comes in', async () => {
    const net = new Net();
    const members = lobby(3);
    const meshes = members.map((member) => net.mesh(member.peer));
    meshes.forEach((mesh, i) => mesh.members(i === 1 ? [...members].reverse() : members));
    await net.clock.advance(0);
    expect(allOpen(meshes, 3)).toBe(true);
    expect(net.count(OFFER_EVENT)).toBe(3);
  });

  it('carries bytes on both channels intact, to one peer or all', async () => {
    const { meshes } = await meshOf(3);
    const got = meshes.map(received);
    expect(meshes[0].sendInputs(peer(2), new Uint8Array([1, 2, 3]))).toBe(1);
    expect(meshes[2].sendInputs(ALL_PEERS, new Uint8Array([9]))).toBe(2);
    expect(meshes[1].sendControl(peer(3), new Uint8Array([7, 8]))).toBe(true);
    expect(meshes[0].sendControl(ALL_PEERS, new Uint8Array(MAX_CONTROL_BYTES).fill(5))).toBe(true);
    await flush();
    expect(got[1].inputs).toEqual([[peer(1), [1, 2, 3]], [peer(3), [9]]]);
    expect(got[0].inputs).toEqual([[peer(3), [9]]]);
    expect(got[2].control[0]).toEqual([peer(2), [7, 8]]);
    expect(got[2].control[1][1]).toHaveLength(MAX_CONTROL_BYTES);
    expect(got[1].control[0][1].every((b) => b === 5)).toBe(true);
  });

  it('refuses sizes past the limits, to peers not open and past the buffer limits', async () => {
    const { net, meshes } = await meshOf(2);
    const got = received(meshes[1]);
    expect(meshes[0].sendInputs(peer(2), new Uint8Array(MAX_INPUTS_BYTES + 1))).toBe(0);
    expect(meshes[0].sendInputs(peer(2), new Uint8Array(0))).toBe(0);
    expect(meshes[0].sendControl(peer(2), new Uint8Array(MAX_CONTROL_BYTES + 1))).toBe(false);
    expect(meshes[0].sendControl(peer(9), new Uint8Array(1))).toBe(false);
    expect(meshes[0].sendInputs(peer(9), new Uint8Array(1))).toBe(0);
    const { inputs, control } = channelsOf(net, peer(1), peer(2));
    inputs.bufferedAmount = INPUTS_BUFFER_LIMIT + 1;
    control.bufferedAmount = CONTROL_BUFFER_LIMIT + 1;
    expect(meshes[0].sendInputs(peer(2), new Uint8Array(1))).toBe(0);
    expect(meshes[0].sendControl(peer(2), new Uint8Array(1))).toBe(false);
    await flush();
    expect(got).toEqual({ inputs: [], control: [] });
    // a peer still connecting
    const third = net.mesh(peer(3));
    net.gather = 'never';
    const members = lobby(3);
    for (const mesh of [...meshes, third]) mesh.members(members);
    await flush();
    expect(meshes[0].peers().get(peer(3))?.state).toBe('connecting');
    expect(meshes[0].sendControl(peer(3), new Uint8Array(1))).toBe(false);
    expect(meshes[0].sendControl(ALL_PEERS, new Uint8Array(1))).toBe(false);
  });

  it('drops oversized, empty, text and unknown frames from a peer, and survives a throwing listener', async () => {
    const { net, meshes } = await meshOf(2);
    const got = received(meshes[1]);
    meshes[1].onInputs(() => {
      throw new Error('listener');
    });
    const { inputs, control } = channelsOf(net, peer(1), peer(2));
    const raw = (channel: FakeChan, data: unknown) => channel.twin!.events!.message(data);
    raw(inputs, new ArrayBuffer(MAX_INPUTS_BYTES + 1));
    raw(inputs, new ArrayBuffer(0));
    raw(inputs, 'text');
    raw(control, new ArrayBuffer(MAX_CONTROL_BYTES + 2));
    raw(control, new Uint8Array([0]).buffer);
    raw(control, new Uint8Array([9, 1, 2, 3, 4]).buffer);
    raw(control, new Uint8Array([2, 0, 0, 0, 99]).buffer); // a pong never asked for
    raw(inputs, new Uint8Array([4]).buffer);
    await flush();
    expect(got).toEqual({ inputs: [[peer(1), [4]]], control: [] });
    expect(meshes[1].peers().get(peer(1))?.state).toBe('open');
  });

  it('measures the round trip on the control channel', async () => {
    const net = new Net();
    net.latency = 20;
    const { meshes } = await meshOf(2, net);
    await net.clock.advance(200);
    expect(allOpen(meshes, 2)).toBe(true);
    await net.clock.advance(PING_MS * 10);
    const link = meshes[0].peers().get(peer(2))!;
    expect(link.rtt).toBe(40);
    expect(link.jitter).toBeLessThan(20);
    expect(meshes[1].peers().get(peer(1))?.rtt).toBe(40);
  });

  it('sends the offer after ICE_GATHER_MS when gathering never completes, at once when it already has', async () => {
    const net = new Net();
    net.gather = 'never';
    const { meshes } = await meshOf(2, net);
    expect(net.signals).toHaveLength(0);
    await net.clock.advance(ICE_GATHER_MS - 1);
    expect(net.signals).toHaveLength(0);
    await net.clock.advance(1);
    expect(net.count(OFFER_EVENT)).toBe(1);
    await net.clock.advance(ICE_GATHER_MS);
    expect(net.count(ANSWER_EVENT)).toBe(1);
    expect(allOpen(meshes, 2)).toBe(true);
    const instant = new Net();
    instant.gather = 'instant';
    const quick = await meshOf(2, instant);
    expect(allOpen(quick.meshes, 2)).toBe(true);
  });

  it('a lost offer is sent again within its attempt; a lost answer is offered again with a new attempt, the stale answer ignored', async () => {
    const net = new Net();
    let dropped = false;
    net.drop = (event) => event === OFFER_EVENT && !dropped && (dropped = true);
    const { meshes } = await meshOf(2, net);
    expect(allOpen(meshes, 2)).toBe(false);
    await net.clock.advance(OFFER_RESEND_MS - 1);
    expect(allOpen(meshes, 2)).toBe(false);
    await net.clock.advance(1);
    expect(allOpen(meshes, 2)).toBe(true);
    expect(net.count(OFFER_EVENT)).toBe(2);
    expect(net.offers()).toBe(1);
    expect(net.live()).toHaveLength(2);

    const lost = new Net();
    let gone = false;
    lost.drop = (event) => event === ANSWER_EVENT && !gone && (gone = true);
    const second = await meshOf(2, lost);
    expect(allOpen(second.meshes, 2)).toBe(false);
    await lost.clock.advance(ATTEMPT_MS - 1);
    expect(lost.offers()).toBe(1);
    expect(lost.count(ANSWER_EVENT)).toBe(1); // the offer sent again is the one already answered
    await lost.clock.advance(1 + RETRY_DELAYS_MS[0]);
    expect(lost.offers()).toBe(2);
    expect(allOpen(second.meshes, 2)).toBe(true);
    expect(lost.signals.at(-1)!.payload.attempt).toBe(2);
    expect(lost.live()).toHaveLength(2);
  });

  it('an offer or answer arriving twice makes one connection', async () => {
    const net = new Net();
    net.duplicate = true;
    const { meshes } = await meshOf(2, net);
    expect(allOpen(meshes, 2)).toBe(true);
    expect(net.conns).toHaveLength(2);
    expect(net.count(ANSWER_EVENT)).toBe(1);
  });

  it('ignores an offer older than the one taken, an answer to another attempt, and offers faster than MIN_OFFER_GAP_MS', async () => {
    const { net, meshes } = await meshOf(2);
    const [offer] = net.signals.filter((s) => s.event === OFFER_EVENT);
    const answer = net.signals.find((s) => s.event === ANSWER_EVENT)!;
    const conns = net.conns.length;
    await net.clock.advance(MIN_OFFER_GAP_MS);
    meshes[1].signal(OFFER_EVENT, offer.payload);
    meshes[1].signal(OFFER_EVENT, { ...offer.payload, epoch: 0, attempt: 9 });
    meshes[0].signal(ANSWER_EVENT, answer.payload);
    meshes[0].signal(ANSWER_EVENT, { ...answer.payload, attempt: 2 });
    await net.clock.advance(0);
    expect(net.conns.length).toBe(conns);
    expect(allOpen(meshes, 2)).toBe(true);
    // A newer one waits while the link is open and replaces it once it is lost (the offerer restarted while its old
    // connection still looked alive); a second within the gap is dropped.
    meshes[1].signal(OFFER_EVENT, { ...offer.payload, attempt: 5, sdp: `offer ${net.conns[0].id}` });
    await flush();
    expect(net.conns.length).toBe(conns);
    expect(allOpen(meshes, 2)).toBe(true);
    net.live().find((c) => c.owner === peer(2))!.setState('failed');
    meshes[1].signal(OFFER_EVENT, { ...offer.payload, attempt: 6 });
    await flush();
    expect(net.conns.length).toBe(conns + 1);
  });

  it('drops garbage, oversized, misaddressed signalling and signalling from non-members', async () => {
    const { net, meshes } = await meshOf(3);
    const before = net.conns.length;
    const offer = net.signals.find((s) => s.event === OFFER_EVENT && s.payload.to === peer(3))!.payload;
    const answer = net.signals.find((s) => s.event === ANSWER_EVENT && s.payload.to === peer(1))!.payload;
    for (const mesh of meshes) {
      for (const payload of [null, 1, 'x', [], {}, { ...offer, sdp: 'x'.repeat(MAX_SDP_LENGTH + 1) }, { ...offer, from: 'zz' }]) {
        mesh.signal(OFFER_EVENT, payload);
        mesh.signal(ANSWER_EVENT, payload);
      }
      mesh.signal(OFFER_EVENT, { ...offer, from: peer(77), attempt: 50 }); // not a member
      mesh.signal(ANSWER_EVENT, { ...answer, from: peer(77) });
      mesh.signal(OFFER_EVENT, { ...offer, to: peer(77), attempt: 50 }); // for someone else
      mesh.signal('beat', offer);
    }
    meshes[0].signal(OFFER_EVENT, { ...offer, from: peer(2), to: peer(1), attempt: 50 }); // from a member it offers to
    await net.clock.advance(0);
    expect(net.conns.length).toBe(before);
    expect(allOpen(meshes, 3)).toBe(true);
  });

  it('a member leaving mid-negotiation is closed at once and its late answer ignored', async () => {
    const net = new Net();
    net.gather = 'never';
    const members = lobby(2);
    const [a, b] = members.map((member) => net.mesh(member.peer));
    a.members(members);
    b.members(members);
    await net.clock.advance(ICE_GATHER_MS); // offer sent, b is gathering its answer
    a.members(members.slice(0, 1));
    expect(a.peers().size).toBe(0);
    expect(net.live().filter((c) => c.owner === peer(1))).toHaveLength(0);
    await net.clock.advance(ICE_GATHER_MS + ATTEMPT_MS + FAILED_RETRY_MS);
    expect(net.count(OFFER_EVENT)).toBe(1);
    expect(a.peers().size).toBe(0);
  });

  it('a member that left gets nothing re-offered; one who joins later is connected', async () => {
    const net = new Net();
    const members = lobby(3);
    const meshes = members.map((member) => net.mesh(member.peer));
    for (const mesh of meshes.slice(0, 2)) mesh.members(members.slice(0, 2));
    await net.clock.advance(0);
    for (const mesh of meshes) mesh.members(members);
    await net.clock.advance(0);
    expect(allOpen(meshes, 3)).toBe(true);
    meshes[2].close();
    for (const mesh of meshes.slice(0, 2)) mesh.members(members.slice(0, 2));
    const offers = net.count(OFFER_EVENT);
    await net.clock.advance(FAILED_RETRY_MS * 3);
    expect(net.count(OFFER_EVENT)).toBe(offers);
    expect(allOpen(meshes.slice(0, 2), 2)).toBe(true);
    expect(net.live()).toHaveLength(2);
  });

  it('either side restarting (a new mesh under the same peer id) connects again', async () => {
    const { net, members, meshes } = await meshOf(2);
    // The answerer restarts: its old connection closes, the offerer notices and offers again.
    meshes[1].close();
    const b = net.mesh(peer(2), 2);
    b.members(members);
    await net.clock.advance(RETRY_DELAYS_MS[0] * 2);
    expect(allOpen([meshes[0], b], 2)).toBe(true);
    // The offerer restarts with a later epoch: its offer at attempt 1 wins over the old epoch's attempts.
    meshes[0].close();
    const a = net.mesh(peer(1), 3);
    a.members(members);
    await net.clock.advance(RETRY_DELAYS_MS[0] * 2);
    expect(allOpen([a, b], 2)).toBe(true);
    expect(net.live()).toHaveLength(2);
  });

  it('a pair that cannot connect is marked failed after MAX_TRIES, the others unaffected, then tried again', async () => {
    const net = new Net();
    net.blocked.add(pairKey(peer(1), peer(2)));
    const { meshes } = await meshOf(3, net);
    const link = () => meshes[0].peers().get(peer(2))!.state;
    let elapsed = 0;
    while (link() !== 'failed' && elapsed < 10 * 60_000) {
      await net.clock.advance(1_000);
      elapsed += 1_000;
    }
    expect(link()).toBe('failed');
    const maxDelay = RETRY_DELAYS_MS.slice(0, MAX_TRIES - 1).reduce((sum, ms) => sum + ms * (1 + RETRY_JITTER / 2), 0);
    expect(elapsed).toBeLessThanOrEqual(MAX_TRIES * ATTEMPT_MS + maxDelay + 1_000);
    const offersToB = () => net.signals.filter((s) => s.event === OFFER_EVENT && s.payload.to === peer(2)).length;
    expect(offersToB()).toBe(MAX_TRIES);
    expect(meshes[0].peers().get(peer(3))!.state).toBe('open');
    expect(meshes[1].peers().get(peer(3))!.state).toBe('open');
    await net.clock.advance(OFFER_WAIT_MS);
    expect(meshes[1].peers().get(peer(1))!.state).toBe('failed');
    // Tried again after the long pause.
    await net.clock.advance(FAILED_RETRY_MS - OFFER_WAIT_MS);
    expect(offersToB()).toBe(MAX_TRIES + 1);
    expect(link()).toBe('connecting');
    expect(meshes[1].peers().get(peer(1))!.state).toBe('connecting');
    // Failed again, then unblocked and a member change: connected without waiting for the pause.
    for (let i = 0; i < 600 && link() !== 'failed'; i++) await net.clock.advance(1_000);
    expect(link()).toBe('failed');
    net.blocked.clear();
    const fourth = net.mesh(peer(4));
    for (const mesh of [...meshes, fourth]) mesh.members(lobby(4));
    await net.clock.advance(0);
    expect(allOpen([...meshes, fourth], 4)).toBe(true);
  });

  it('a signal the server did not take counts as a failed attempt and is tried again', async () => {
    const net = new Net();
    net.offline.add(peer(1));
    const { meshes } = await meshOf(2, net);
    expect(meshes[0].peers().get(peer(2))!.state).toBe('connecting');
    expect(net.live()).toHaveLength(0);
    net.offline.clear();
    await net.clock.advance(RETRY_DELAYS_MS[0] * 2);
    expect(allOpen(meshes, 2)).toBe(true);
  });

  // A guest's network gone: its channels silent, the host's offers taken by the server but never reaching it. Before,
  // the offer sent while it was away was never sent again, so the link waited for the next attempt (18 s in browsers).
  for (const away of [8_000, 25_000, 40_000]) {
    it(`a guest back after ${away / 1000} s away has its link within OFFER_RESEND_MS of its channel's return`, async () => {
      const net = new Net();
      const members = lobby(2);
      const host = net.mesh(members[0].peer, 1, 'star');
      const guest = net.mesh(members[1].peer, 2, 'star');
      for (const mesh of [host, guest]) mesh.members(members);
      await net.clock.advance(PING_MS * 2);
      expect(allOpen([host, guest], 2)).toBe(true);
      net.offline.add(peer(2));
      net.muted.add(peer(2));
      await net.clock.advance(away);
      expect(guest.peers().get(peer(1))!.state).not.toBe('open');
      net.offline.delete(peer(2));
      net.muted.delete(peer(2));
      let elapsed = 0;
      while (!allOpen([host, guest], 2) && elapsed < 60_000) {
        await net.clock.advance(100);
        elapsed += 100;
      }
      expect(allOpen([host, guest], 2)).toBe(true);
      expect(elapsed).toBeLessThanOrEqual(OFFER_RESEND_MS);
      expect(net.live()).toHaveLength(2);
    });
  }

  // As in browsers after 25 s offline: the stalled socket hands the guest the offers queued for it on its return, while
  // the server drops its old presence, so the host's link to it is removed and made again. The new link's offers used to
  // count their attempts from 1 again under the same epoch: older than the one the guest had just taken, so ignored
  // until that attempt ran out (18 s in browsers).
  it("a link made again for a member that left and came back offers newer than any attempt of the epoch before", async () => {
    const net = new Net();
    const members = lobby(2);
    const host = net.mesh(members[0].peer, 1, 'star');
    const guest = net.mesh(members[1].peer, 2, 'star');
    for (const mesh of [host, guest]) mesh.members(members);
    await net.clock.advance(PING_MS * 2);
    expect(allOpen([host, guest], 2)).toBe(true);
    net.muted.add(peer(2));
    net.hold = (event) => event === OFFER_EVENT;
    await net.clock.advance(25_000);
    expect(net.held.length).toBeGreaterThan(0);
    net.muted.delete(peer(2));
    net.hold = null;
    host.members(members.slice(0, 1));
    net.held.at(-1)!.deliver();
    net.held.length = 0;
    await flush();
    host.members(members);
    let elapsed = 0;
    while (!allOpen([host, guest], 2) && elapsed < 60_000) {
      await net.clock.advance(100);
      elapsed += 100;
    }
    expect(allOpen([host, guest], 2)).toBe(true);
    expect(elapsed).toBeLessThanOrEqual(OFFER_RESEND_MS);
  });

  it('an offer is sent again only while its attempt waits for an answer, at most once per OFFER_RESEND_MS', async () => {
    const net = new Net();
    net.offline.add(peer(2));
    const { meshes } = await meshOf(2, net);
    await net.clock.advance(ATTEMPT_MS - 1);
    const offers = net.signals.filter((s) => s.event === OFFER_EVENT);
    expect(offers).toHaveLength(Math.ceil(ATTEMPT_MS / OFFER_RESEND_MS));
    expect(new Set(offers.map((s) => `${s.payload.epoch}/${s.payload.attempt}/${s.payload.sdp}`)).size).toBe(1);
    net.offline.clear();
    await net.clock.advance(OFFER_RESEND_MS);
    expect(allOpen(meshes, 2)).toBe(true);
    const sent = net.count(OFFER_EVENT);
    await net.clock.advance(ATTEMPT_MS * 2);
    expect(net.count(OFFER_EVENT)).toBe(sent);
    expect(net.count(ANSWER_EVENT)).toBe(1);
  });

  it('a disconnect shorter than the grace keeps the link; a longer one tears it down and the offerer offers again', async () => {
    const { net, meshes } = await meshOf(2);
    const conns = () => net.between(peer(1), peer(2));
    for (const conn of conns()) conn.setState('disconnected');
    await net.clock.advance(DISCONNECT_GRACE_MS - 100);
    for (const conn of conns()) conn.setState('connected');
    await net.clock.advance(DISCONNECT_GRACE_MS);
    expect(allOpen(meshes, 2)).toBe(true);
    expect(net.count(OFFER_EVENT)).toBe(1);
    for (const conn of conns()) conn.setState('disconnected');
    await net.clock.advance(DISCONNECT_GRACE_MS);
    expect(meshes[0].peers().get(peer(2))!.state).toBe('connecting');
    await net.clock.advance(RETRY_DELAYS_MS[0] * 2);
    expect(allOpen(meshes, 2)).toBe(true);
    expect(net.count(OFFER_EVENT)).toBe(2);
    // failed at once
    for (const conn of conns()) conn.setState('failed');
    expect(meshes[0].peers().get(peer(2))!.state).toBe('connecting');
    await net.clock.advance(RETRY_DELAYS_MS[0] * 2);
    expect(allOpen(meshes, 2)).toBe(true);
  });

  it('a link that goes silent is torn down after SILENT_MS and connected again', async () => {
    const { net, meshes } = await meshOf(2);
    await net.clock.advance(PING_MS * 3);
    for (const conn of net.between(peer(1), peer(2))) for (const channel of conn.channels) channel.cut = true;
    await net.clock.advance(SILENT_MS + PING_MS);
    expect(meshes[0].peers().get(peer(2))!.state).not.toBe('open');
    await net.clock.advance(RETRY_DELAYS_MS[0] * 2);
    expect(allOpen(meshes, 2)).toBe(true);
  });

  it('the answerer takes only the two channels it expects', async () => {
    const { net, meshes } = await meshOf(2);
    const conn = net.live().find((c) => c.owner === peer(2))!;
    const extra = new FakeChan(net, 'evil');
    conn.events.channel(extra);
    const again = new FakeChan(net, INPUTS_LABEL);
    conn.events.channel(again);
    expect(extra.closed && again.closed).toBe(true);
    expect(allOpen(meshes, 2)).toBe(true);
  });

  it('close() leaves no connection, channel or timer, and nothing acts after it', async () => {
    const net = new Net();
    net.blocked.add(pairKey(peer(1), peer(3)));
    const { meshes } = await meshOf(4, net);
    await net.clock.advance(PING_MS * 2);
    for (const mesh of meshes) mesh.close();
    expect(net.live()).toHaveLength(0);
    expect(net.conns.every((conn) => conn.channels.every((channel) => channel.closed))).toBe(true);
    expect(net.clock.pending).toBe(0);
    const signals = net.signals.length;
    for (const mesh of meshes) {
      mesh.members(lobby(4));
      mesh.signal(OFFER_EVENT, net.signals[0].payload);
      expect(mesh.peers().size).toBe(0);
      expect(mesh.sendControl(ALL_PEERS, new Uint8Array(1))).toBe(false); // no peer took it
    }
    await net.clock.advance(FAILED_RETRY_MS * 2);
    expect(net.signals.length).toBe(signals);
    expect(net.clock.pending).toBe(0);
  });

  it('a list without the player closes every link', async () => {
    const { net, meshes } = await meshOf(3);
    meshes[0].members(lobby(3).slice(1));
    expect(meshes[0].peers().size).toBe(0);
    expect(net.live().filter((c) => c.owner === peer(1))).toHaveLength(0);
  });
  it('keeps open links to members missing from a partial list (a resync after a Realtime restart); nothing is negotiated again', async () => {
    const { net, members, meshes } = await meshOf(4);
    const signals = net.signals.length;
    const conns = net.conns.length;
    meshes.forEach((mesh, i) => mesh.members(i === 0 ? [members[0]] : [members[0], members[i]]));
    expect(allOpen(meshes, 4)).toBe(true);
    await net.clock.advance(ABSENT_GRACE_MS * 3);
    expect(allOpen(meshes, 4)).toBe(true);
    for (const mesh of meshes) mesh.members(members);
    await net.clock.advance(PING_MS * 3);
    expect(allOpen(meshes, 4)).toBe(true);
    expect(net.signals.length).toBe(signals);
    expect(net.conns.length).toBe(conns);
  });

  it('a member that really leaves is closed by its own connection, before or after presence says so, and not offered again', async () => {
    for (const presenceFirst of [false, true]) {
      const { net, members, meshes } = await meshOf(3);
      const rest = meshes.slice(0, 2);
      if (presenceFirst) for (const mesh of rest) mesh.members(members.slice(0, 2));
      meshes[2].close();
      if (presenceFirst) for (const mesh of rest) expect(mesh.peers().has(peer(3))).toBe(false);
      else for (const mesh of rest) expect(mesh.peers().get(peer(3))!.state).not.toBe('open');
      for (const mesh of rest) mesh.members(members.slice(0, 2));
      const offers = net.count(OFFER_EVENT);
      await net.clock.advance(MAX_FAILED_RETRY_MS);
      expect(net.count(OFFER_EVENT)).toBe(offers);
      expect(rest.every((mesh) => !mesh.peers().has(peer(3)))).toBe(true);
      expect(allOpen(rest, 2)).toBe(true);
    }
  });

  it('a link to a member gone from presence that goes silent is removed, not repaired', async () => {
    const { net, members, meshes } = await meshOf(2);
    meshes[0].members([members[0]]);
    net.muted.add(peer(2));
    const offers = net.count(OFFER_EVENT);
    await net.clock.advance(SILENT_MS + PING_MS);
    expect(meshes[0].peers().has(peer(2))).toBe(false);
    await net.clock.advance(ABSENT_GRACE_MS + MAX_FAILED_RETRY_MS);
    expect(net.count(OFFER_EVENT)).toBe(offers);
  });

  it('an offer from a peer not yet in the list (a guest still joining) is taken once it is', async () => {
    const net = new Net();
    const members = lobby(3);
    const meshes = members.map((member) => net.mesh(member.peer));
    for (const mesh of meshes.slice(0, 2)) mesh.members(members);
    meshes[2].members(members.slice(2));
    await net.clock.advance(PENDING_OFFER_MS - 1);
    meshes[2].members(members);
    await net.clock.advance(0);
    expect(allOpen(meshes, 3)).toBe(true);
    expect(net.offers()).toBe(3);
    expect(net.count(ANSWER_EVENT)).toBe(3);
    // Too late (and not sent again): dropped, and the offerer's retry connects.
    const later = new Net();
    const sent = new Set<string>();
    later.drop = (event, p) => event === OFFER_EVENT && sent.size === sent.add(`${p.from}>${p.to}/${p.attempt}`).size;
    const others = members.map((member) => later.mesh(member.peer));
    for (const mesh of others.slice(0, 2)) mesh.members(members);
    others[2].members(members.slice(2));
    await later.clock.advance(PENDING_OFFER_MS + 1);
    others[2].members(members);
    await later.clock.advance(0);
    expect(others[2].peers().get(peer(1))!.state).toBe('connecting');
    await later.clock.advance(ATTEMPT_MS + RETRY_DELAYS_MS[0] * 2);
    expect(allOpen(others, 3)).toBe(true);
  });

  it('a link that opens and goes silent again and again ends failed after MAX_TRIES, with growing delays; healed later', async () => {
    const net = new Net();
    net.muted.add(peer(2));
    const { meshes } = await meshOf(2, net);
    const link = () => meshes[0].peers().get(peer(2))!.state;
    let elapsed = 0;
    while (link() !== 'failed' && elapsed < 10 * 60_000) {
      await net.clock.advance(500);
      elapsed += 500;
    }
    expect(link()).toBe('failed');
    expect(net.count(OFFER_EVENT)).toBe(MAX_TRIES);
    const gaps = net.signals.filter((s) => s.event === OFFER_EVENT).map((s, i, all) => (i ? s.at - all[i - 1].at : 0));
    expect(gaps.slice(2)).toEqual([...gaps.slice(2)].sort((a, b) => a - b));
    await net.clock.advance(OFFER_WAIT_MS);
    expect(meshes[1].peers().get(peer(1))!.state).toBe('failed');
    net.muted.clear();
    await net.clock.advance(FAILED_RETRY_MS);
    expect(allOpen(meshes, 2)).toBe(true);
  });

  it('only a link open for HEALTHY_MS starts its tries afresh', async () => {
    const { net, meshes } = await meshOf(2);
    const link = () => meshes[0].peers().get(peer(2))!.state;
    const drop = async () => {
      for (const conn of net.between(peer(1), peer(2))) conn.setState('failed');
      for (let i = 0; i < 200 && link() !== 'open' && link() !== 'failed'; i++) await net.clock.advance(100);
    };
    for (let i = 0; i < MAX_TRIES - 1; i++) await drop();
    expect(link()).toBe('open');
    await net.clock.advance(HEALTHY_MS);
    for (let i = 0; i < MAX_TRIES - 1; i++) await drop();
    expect(link()).toBe('open');
    await drop();
    expect(link()).toBe('failed');
  });

  it('a pair that keeps failing waits twice as long after each round, up to MAX_FAILED_RETRY_MS', async () => {
    const net = new Net();
    net.blocked.add(pairKey(peer(1), peer(2)));
    await meshOf(2, net);
    await net.clock.advance(MAX_FAILED_RETRY_MS * 12);
    const offers = net.signals.filter((s) => s.event === OFFER_EVENT).map((s) => s.at);
    const pauses = offers.filter((_, i) => i % MAX_TRIES === 0 && i > 0).map((at, k) => at - offers[(k + 1) * MAX_TRIES - 1] - ATTEMPT_MS);
    expect(pauses.slice(0, 6)).toEqual([1, 2, 4, 8, 10, 10].map((n) => n * FAILED_RETRY_MS));
  });

  it('ignores the answer to an earlier attempt that arrives while a later one is on its way', async () => {
    const net = new Net();
    net.hold = (event) => event === ANSWER_EVENT;
    const { meshes } = await meshOf(2, net);
    expect(net.held).toHaveLength(1);
    await net.clock.advance(ATTEMPT_MS + RETRY_DELAYS_MS[0] * 2);
    expect(net.offers()).toBe(2);
    expect(net.held).toHaveLength(2);
    expect(net.held.map((h) => h.payload.attempt)).toEqual([1, 2]);
    net.held[0].deliver();
    await flush();
    net.held[1].deliver();
    await net.clock.advance(0);
    expect(allOpen(meshes, 2)).toBe(true);
    await net.clock.advance(ATTEMPT_MS * 2);
    expect(net.offers()).toBe(2);
  });

  describe('offers under the host\'s id from someone else', () => {
    const HOST_EPOCH = 1_800_000_000_000; // main.ts: the clock at the mesh's start
    const forgeries = [
      { name: 'a huge epoch', epoch: 2 ** 42, attempt: 1 },
      { name: "the host's real epoch and a huge attempt", epoch: HOST_EPOCH, attempt: MAX_ATTEMPT },
    ];
    const cases = forgeries.flatMap((forgery) => [false, true].map((hanging) => ({ ...forgery, hanging })));
    const label = (c: { name: string; hanging: boolean }) => `${c.name}, ${c.hanging ? 'a connection that never completes' : 'refused at once'}`;

    async function star(net = new Net()) {
      const members = lobby(2);
      const host = net.mesh(members[0].peer, HOST_EPOCH, 'star');
      const guest = net.mesh(members[1].peer, HOST_EPOCH + 1, 'star');
      for (const mesh of [host, guest]) mesh.members(members);
      await net.clock.advance(PING_MS * 2);
      expect(allOpen([host, guest], 2)).toBe(true);
      return { net, members, host, guest, link: () => guest.peers().get(peer(1))!.state };
    }

    // From anyone with the lobby code: an offer to the guest under the host's id. Hanging: its SDP is a connection's
    // that never completes, so the guest's attempt runs until ATTEMPT_MS; else one the guest refuses at once.
    function forge(net: Net, guest: PeerMesh, { epoch, attempt, hanging }: { epoch: number; attempt: number; hanging: boolean }) {
      let sdp = 'offer 999999';
      if (hanging) {
        const bogus = new FakeConn(net, peer(66), peer(2), { state() {}, gathered() {}, channel() {} });
        net.conns.push(bogus);
        sdp = `offer ${bogus.id}`;
      }
      guest.signal(OFFER_EVENT, { from: peer(1), to: peer(2), epoch, attempt, sdp });
    }

    const drop = (net: Net) => net.live().find((c) => c.owner === peer(2) && c.peer === peer(1))!.setState('failed');

    async function untilOpen(net: Net, link: () => string, limit: number): Promise<number> {
      let elapsed = 0;
      while (link() !== 'open' && elapsed < limit) {
        await net.clock.advance(100);
        elapsed += 100;
      }
      return elapsed;
    }

    for (const c of cases) {
      it(`never cut an open link, however often: ${label(c)}; a real drop after it reconnects as usual`, async () => {
        const { net, guest, link } = await star();
        const guestConns = () => net.conns.filter((conn) => conn.owner === peer(2)).length;
        const conns = guestConns();
        for (let t = 0; t < 60_000; t += 3_000) {
          forge(net, guest, c);
          await net.clock.advance(3_000);
          expect(link()).toBe('open');
        }
        expect(guestConns()).toBe(conns);
        await net.clock.advance(HELD_OFFER_MS);
        const offers = net.count(OFFER_EVENT);
        drop(net);
        await net.clock.advance(RETRY_DELAYS_MS[0] * 2);
        expect(link()).toBe('open');
        expect(net.count(OFFER_EVENT)).toBe(offers + 1);
      });

      it(`taken while the link is down, the host's next offer is still taken: ${label(c)}`, async () => {
        const { net, guest, link } = await star();
        drop(net);
        forge(net, guest, c);
        const elapsed = await untilOpen(net, link, 10 * 60_000);
        expect(link()).toBe('open');
        // The forged attempt runs out, the host's attempt that it shut out too, then its retry.
        expect(elapsed).toBeLessThanOrEqual(ATTEMPT_MS + RETRY_DELAYS_MS[1] * (1 + RETRY_JITTER / 2) + ATTEMPT_MS);
      });

      it(`repeated every few seconds while the link is down: back once it stops: ${label(c)}`, async () => {
        const { net, guest, link } = await star();
        drop(net);
        for (let t = 0, k = 0; t < 120_000; t += 3_000, k++) {
          forge(net, guest, c.attempt < MAX_ATTEMPT ? { ...c, attempt: c.attempt + k } : { ...c, epoch: c.epoch + k }); // newer every time
          await net.clock.advance(3_000);
        }
        // The host's pause after a failed round is the mesh's own retry time.
        const elapsed = await untilOpen(net, link, 10 * 60_000);
        expect(link()).toBe('open');
        expect(elapsed).toBeLessThanOrEqual(ATTEMPT_MS + FAILED_RETRY_MS + ATTEMPT_MS);
      });

      it(`an honest host that restarts after one (a new mesh, a smaller epoch than a forged one) connects: ${label(c)}`, async () => {
        const { net, members, host, guest, link } = await star();
        drop(net);
        forge(net, guest, c);
        await net.clock.advance(1_000);
        host.close();
        const again = net.mesh(peer(1), HOST_EPOCH + 10, 'star');
        again.members(members);
        const elapsed = await untilOpen(net, link, 10 * 60_000);
        expect(link()).toBe('open');
        expect(allOpen([again, guest], 2)).toBe(true);
        expect(elapsed).toBeLessThanOrEqual(2 * ATTEMPT_MS + RETRY_DELAYS_MS[0] * 2);
      });
    }

    it("an offerer whose side went down while the answerer's still looked open: its offer waits and is taken at once when the link is lost", async () => {
      const { net, host, link } = await star();
      const hostConn = net.live().find((c) => c.owner === peer(1))!;
      for (const channel of hostConn.channels) channel.twin = null; // its close and its pongs never arrive
      hostConn.setState('failed');
      expect(host.peers().get(peer(2))!.state).toBe('connecting');
      await net.clock.advance(RETRY_DELAYS_MS[0] * 2);
      expect(link()).toBe('open'); // the offer waits
      expect(net.offers()).toBe(2);
      await net.clock.advance(SILENT_MS + PING_MS);
      expect(allOpen([host], 2)).toBe(true);
      expect(link()).toBe('open');
      expect(net.offers()).toBe(2);
    });
  });
});
