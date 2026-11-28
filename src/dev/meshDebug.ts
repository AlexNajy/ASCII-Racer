import { ALL_PEERS, type PeerMesh } from '../app/peerMesh.ts';

// lobby=debug's hooks into the peer mesh for headless checks: test packets whose bytes can be checked on arrival,
// counts of what was sent and what arrived per peer and channel, a steady stream of input packets, peers this page
// can't connect to and silent links.
type Kind = 'inputs' | 'control';

interface Counts {
  inputs: number;
  control: number;
  bad: number; // arrived but not what was sent
  reordered: number; // an inputs packet older than one before it
  last: number;
}

// Bytes 0-3 the sequence number, the rest a pattern of it.
export function testPacket(seq: number, length: number): Uint8Array {
  const bytes = new Uint8Array(Math.max(4, length));
  new DataView(bytes.buffer).setUint32(0, seq >>> 0);
  for (let i = 4; i < bytes.length; i++) bytes[i] = (seq + i * 7) & 255;
  return bytes;
}

function packetSeq(bytes: Uint8Array): number | null {
  if (bytes.length < 4) return null;
  const seq = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  for (let i = 4; i < bytes.length; i++) if (bytes[i] !== ((seq + i * 7) & 255)) return null;
  return seq;
}

export function meshDebug() {
  let mesh: PeerMesh | null = null;
  let received: Record<string, Counts> = {};
  let sent: Record<string, { inputs: number; control: number }> = {};
  let receiveMs = 0;
  let sendMs = 0;
  let seq = 0;
  const blocked = new Set<string>();
  let mutedUntil = 0;
  const counts = (peer: string) => (received[peer] ??= { inputs: 0, control: 0, bad: 0, reordered: 0, last: -1 });
  const arrived = (kind: Kind) => (peer: string, bytes: Uint8Array) => {
    const start = performance.now();
    const at = counts(peer);
    const number = packetSeq(bytes);
    if (number === null) at.bad++;
    else {
      at[kind]++;
      if (kind === 'inputs') {
        if (number < at.last) at.reordered++;
        at.last = Math.max(at.last, number);
      }
    }
    receiveMs += performance.now() - start;
  };
  const send = (kind: Kind, to: string, length: number) => {
    if (!mesh) return 0;
    const packet = testPacket(seq++, length);
    const start = performance.now();
    const targets = to === ALL_PEERS ? [...mesh.peers().keys()] : [to];
    let ok = 0;
    for (const peer of targets) {
      const done = kind === 'inputs' ? mesh.sendInputs(peer, packet) > 0 : mesh.sendControl(peer, packet);
      if (!done) continue;
      ok++;
      (sent[peer] ??= { inputs: 0, control: 0 })[kind]++;
    }
    sendMs += performance.now() - start;
    return ok;
  };
  return {
    blocked,
    faults: { relayOnly: (peer: string) => blocked.has(peer), muted: () => performance.now() < mutedUntil },
    // Nothing sent or taken on any data channel for `ms` (the page's links go silent; signalling is untouched).
    mute(ms: number) {
      mutedUntil = performance.now() + ms;
    },
    attach(next: PeerMesh | null) {
      mesh = next;
      received = {};
      sent = {};
      receiveMs = sendMs = 0;
      next?.onInputs(arrived('inputs'));
      next?.onControl(arrived('control'));
    },
    state() {
      return { peers: mesh ? Object.fromEntries(mesh.peers()) : null, signals: mesh?.signalsSent ?? 0, received, sent, receiveMs, sendMs };
    },
    send,
    // `perSecond` input packets of `length` bytes to every peer for `ms`; resolves when done.
    stream(perSecond: number, length: number, ms: number): Promise<number> {
      const end = performance.now() + ms;
      let ticks = 0;
      return new Promise((resolve) => {
        const id = setInterval(() => {
          if (performance.now() >= end) {
            clearInterval(id);
            return resolve(ticks);
          }
          ticks++;
          send('inputs', ALL_PEERS, length);
        }, 1_000 / perSecond);
      });
    },
  };
}
