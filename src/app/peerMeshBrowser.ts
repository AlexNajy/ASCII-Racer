import type { ChannelEvents, ConnectionEvents, MeshChannel, MeshConnection } from './peerMesh.ts';

// The browser's pieces of the peer mesh: real RTCPeerConnections and data channels behind peerMesh.ts' small
// interfaces. Public STUN servers only, no TURN: a pair that can't reach each other directly stays unconnected.
// A connection reveals each side's IP addresses to the other, as WebRTC always does.
export const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];

export function webRtcAvailable(): boolean {
  return typeof RTCPeerConnection === 'function';
}

function guarded(act: () => void): void {
  try {
    act();
  } catch {
    // dropped: a throw must not reach the browser's event loop as an error of ours
  }
}

// lobby=debug's ways to break links: `relayOnly(peer)` lets that peer's connection use relay candidates only, which
// with no TURN server means it can't connect; while `muted()` nothing is sent or taken on any channel.
export interface ConnectionFaults {
  relayOnly(peer: string): boolean;
  muted(): boolean;
}

const NO_FAULTS: ConnectionFaults = { relayOnly: () => false, muted: () => false };

function wrapChannel(channel: RTCDataChannel, faults: ConnectionFaults): MeshChannel {
  channel.binaryType = 'arraybuffer';
  let closed = false;
  return {
    label: channel.label,
    get isOpen() {
      return !closed && channel.readyState === 'open';
    },
    get bufferedAmount() {
      return channel.bufferedAmount;
    },
    listen(events: ChannelEvents) {
      channel.onopen = () => guarded(() => !closed && events.open());
      channel.onclose = () => guarded(() => !closed && events.close());
      channel.onmessage = (event) => guarded(() => !closed && !faults.muted() && events.message(event.data));
    },
    send(bytes) {
      if (faults.muted()) return;
      channel.send(bytes as Uint8Array<ArrayBuffer>);
    },
    close() {
      closed = true;
      channel.onopen = channel.onclose = channel.onmessage = null;
      channel.close();
    },
  };
}

export function browserConnections(faults: ConnectionFaults = NO_FAULTS): (peer: string, events: ConnectionEvents) => MeshConnection {
  return (peer, events) => {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS, iceTransportPolicy: faults.relayOnly(peer) ? 'relay' : 'all' });
    let closed = false;
    pc.onconnectionstatechange = () => guarded(() => !closed && events.state(pc.connectionState));
    pc.onicegatheringstatechange = () => guarded(() => !closed && pc.iceGatheringState === 'complete' && events.gathered());
    pc.ondatachannel = (event) => {
      if (closed) return event.channel.close();
      guarded(() => events.channel(wrapChannel(event.channel, faults)));
    };
    return {
      get connectionState() {
        return pc.connectionState;
      },
      get gatheringComplete() {
        return pc.iceGatheringState === 'complete';
      },
      channel(label, reliable) {
        return wrapChannel(pc.createDataChannel(label, reliable ? { ordered: true } : { ordered: false, maxRetransmits: 0 }), faults);
      },
      async offer() {
        await pc.setLocalDescription(await pc.createOffer());
      },
      async answer(sdp) {
        await pc.setRemoteDescription({ type: 'offer', sdp });
        await pc.setLocalDescription(await pc.createAnswer());
      },
      async accept(sdp) {
        await pc.setRemoteDescription({ type: 'answer', sdp });
      },
      localSdp() {
        return pc.localDescription?.sdp ?? null;
      },
      close() {
        closed = true;
        pc.onconnectionstatechange = pc.onicegatheringstatechange = pc.ondatachannel = null;
        pc.close();
      },
    };
  };
}
