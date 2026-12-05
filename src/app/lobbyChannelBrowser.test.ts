import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it } from 'vitest';
import { lobbyRealtimeOptions, lobbyTransport } from './lobbyChannelBrowser.ts';
import type { LobbyChannel } from './lobbySession.ts';

// The browser's channel over the real supabase-js client and its Realtime library, on a fake WebSocket: the test plays
// the server, sending presence frames as the Realtime server does (phoenix's JSON array form).
const sockets: FakeSocket[] = [];
class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  topic: string | null = null;
  binaryType = 'arraybuffer';
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor() {
    sockets.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
    }, 0);
  }
  send(data: unknown) {
    if (typeof data !== 'string') return;
    const [joinRef, ref, topic, event] = JSON.parse(data) as [string, string, string, string];
    if (event !== 'phx_join') return;
    this.topic = topic;
    setTimeout(() => this.frame([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }]), 0);
  }
  frame(message: unknown[]) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  presence(event: 'presence_state' | 'presence_diff', payload: unknown) {
    this.frame([null, null, this.topic, event, payload]);
  }
  close() {
    this.readyState = 3;
  }
}

const clients: SupabaseClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) void client.realtime.disconnect();
  sockets.splice(0);
});

function appClient(): SupabaseClient {
  const client: SupabaseClient = createClient('http://127.0.0.1:9', 'sb_publishable_test', {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: FakeSocket as never, ...lobbyRealtimeOptions(() => client) },
  });
  clients.push(client);
  return client;
}

async function until(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(condition()).toBe(true);
}

async function opened() {
  const first = sockets.length;
  const client = appClient();
  const seen: unknown[][] = [];
  let subscribed = false;
  const channel: LobbyChannel = lobbyTransport(async () => client, '0123456789abcdef').open('ABCDEF', {
    status: (status) => (subscribed ||= status === 'subscribed'),
    presence: (metas) => seen.push(metas),
    broadcast: () => undefined,
  });
  await until(() => subscribed && (sockets[first]?.topic ?? null) !== null);
  return { client, socket: sockets[first], seen, channel };
}

const meta = (ref: string, peer: string, extra: Record<string, unknown> = {}) => ({ phx_ref: ref, peer, role: 'guest', nickname: 'Alex', ...extra });
const keys = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, i]));

describe('lobby channel over supabase-js', () => {
  it("a member's oversized meta never reaches the library's presence state; honest members arrive as without it", async () => {
    const run = async (hostile: boolean) => {
      const { client, socket, seen } = await opened();
      const library = () => {
        const state = client.getChannels()[0].presenceState() as Record<string, unknown[]>;
        return Object.keys(state).sort().map((key) => `${key}:${state[key].length}`);
      };
      const state: Record<string, unknown> = { host: { metas: [meta('h1', 'host')] } };
      if (hostile) state.bad = { metas: [{ ...keys(50_000), phx_ref: 'b1' }] };
      socket.presence('presence_state', state);
      const joins: Record<string, unknown> = { guest: { metas: [meta('g1', 'guest')] } };
      if (hostile) joins.worse = { metas: [{ ...keys(50_000), phx_ref: 'w1' }, meta('w2', 'worse')] };
      socket.presence('presence_diff', { joins, leaves: {} });
      await until(() => seen.length >= 2);
      const during = library();
      socket.presence('presence_diff', { joins: {}, leaves: hostile ? { bad: { metas: [{ ...keys(50_000), phx_ref: 'b1' }] } } : {} });
      socket.presence('presence_diff', { joins: {}, leaves: { guest: { metas: [meta('g1', 'guest')] } } });
      await until(() => seen.length >= 4); // a sync per frame
      return { seen, during, after: library() };
    };
    const honest = await run(false);
    const attacked = await run(true);
    expect(honest.during).toEqual(['guest:1', 'host:1']);
    expect(attacked.during).toEqual(['guest:1', 'host:1', 'worse:1']); // the small meta of the same key stays
    expect(honest.after).toEqual(['host:1']);
    expect(attacked.after).toEqual(['host:1', 'worse:1']);
    const peers = (lists: unknown[][]) => lists.map((metas) => metas.map((m) => (m as { peer: string }).peer).filter((peer) => peer !== 'worse'));
    expect(peers(attacked.seen)).toEqual(peers(honest.seen));
    expect(peers(honest.seen)).toEqual([['host'], ['host', 'guest'], ['host', 'guest'], ['host']]);
    expect(attacked.seen.flat().every((m) => Object.keys(m as object).length < 10)).toBe(true);
  });

  it('broadcasts still arrive through the decoder', async () => {
    const client = appClient();
    const events: [string, unknown][] = [];
    let subscribed = false;
    lobbyTransport(async () => client, '0123456789abcdef').open('ABCDEF', {
      status: (status) => (subscribed ||= status === 'subscribed'),
      presence: () => undefined,
      broadcast: (event, payload) => events.push([event, payload]),
    });
    await until(() => subscribed);
    sockets[0].frame([null, null, sockets[0].topic, 'broadcast', { type: 'broadcast', event: 'beat', payload: { peer: 'p', seats: '' } }]);
    await until(() => events.length === 1);
    expect(events).toEqual([['beat', { peer: 'p', seats: '' }]]);
  });
});
