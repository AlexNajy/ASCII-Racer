import type { RealtimeChannel, RealtimeClientOptions, SupabaseClient } from '@supabase/supabase-js';
import { smallMeta } from './lobbyMember.ts';
import type { ChannelStatus, LobbyChannel, LobbyTransport } from './lobbySession.ts';
import { withoutOversizedMetas } from './presenceFrames.ts';

// A lobby's channel over supabase-js Realtime: a public channel `lobby:<CODE>` with presence keyed by the peer id and
// broadcast (not echoed to the sender, acknowledged by the server within ACK_TIMEOUT_MS). No sign-in: the publishable
// key is enough for a public channel. The client is the app's one supabase-js client, loaded when a lobby opens, with
// lobbyRealtimeOptions. Presence is kept here from the join and leave events (never the library's whole-state copy),
// only metas that pass smallMeta, in the order they arrived, so a session sees the newest meta of a peer last. A
// handler that throws is caught here, so the library's socket never sees it.

export const ACK_TIMEOUT_MS = 5_000;

export function lobbyChannelName(code: string): string {
  return `lobby:${code}`;
}

const STATUSES: Record<string, ChannelStatus> = {
  SUBSCRIBED: 'subscribed',
  CHANNEL_ERROR: 'error',
  TIMED_OUT: 'timeout',
  CLOSED: 'closed',
};

function guarded(act: () => void): void {
  try {
    act();
  } catch {
    // dropped: the session never throws on untrusted input, and the library must not see a throw if it did
  }
}

interface PresenceEvent {
  key?: unknown;
  newPresences?: unknown;
  leftPresences?: unknown;
}

function refOf(meta: unknown): string | null {
  const ref = typeof meta === 'object' && meta !== null ? (meta as { presence_ref?: unknown }).presence_ref : undefined;
  return typeof ref === 'string' ? ref : null;
}

// The Realtime options of every client a lobby uses: the library's own decoder, then oversized presence metas taken
// out before its presence code copies them (presenceFrames.ts).
export function lobbyRealtimeOptions(client: () => SupabaseClient): Pick<RealtimeClientOptions, 'decode'> {
  return {
    decode: (raw, done) => {
      const { serializer } = client().realtime;
      serializer.decode(raw, (message: unknown) => done(withoutOversizedMetas(message) as Parameters<typeof done>[0]));
    },
  };
}

export function lobbyTransport(client: () => Promise<SupabaseClient>, peer: string): LobbyTransport {
  return {
    open(code, handlers) {
      let closed = false;
      let supabase: SupabaseClient | null = null;
      let channel: RealtimeChannel | null = null;
      const metas = new Map<string, unknown>(); // by presence_ref, oldest first
      client().then(
        (loaded) => {
          if (closed) return;
          supabase = loaded;
          channel = loaded.channel(lobbyChannelName(code), { config: { presence: { key: peer }, broadcast: { self: false, ack: true } } });
          channel
            .on('presence', { event: 'join' }, (event: PresenceEvent) =>
              guarded(() => {
                if (!Array.isArray(event?.newPresences)) return;
                for (const meta of event.newPresences) {
                  const ref = refOf(meta);
                  if (ref === null || !smallMeta(meta)) continue;
                  metas.delete(ref);
                  metas.set(ref, meta);
                }
              }),
            )
            .on('presence', { event: 'leave' }, (event: PresenceEvent) =>
              guarded(() => {
                if (!Array.isArray(event?.leftPresences)) return;
                for (const meta of event.leftPresences) {
                  const ref = refOf(meta);
                  if (ref !== null) metas.delete(ref);
                }
              }),
            )
            .on('presence', { event: 'sync' }, () => guarded(() => handlers.presence([...metas.values()])))
            .on('broadcast', { event: '*' }, (message: { event?: unknown; payload?: unknown }) =>
              guarded(() => {
                if (typeof message?.event === 'string') handlers.broadcast(message.event, message.payload);
              }),
            )
            .subscribe((status) => {
              if (!closed) guarded(() => handlers.status(STATUSES[status] ?? 'error'));
            });
        },
        () => {
          if (!closed) guarded(() => handlers.status('error')); // the library didn't load (offline): tried again by the session
        },
      );
      const lobby: LobbyChannel = {
        async track(presence) {
          if (closed || !channel) return false;
          return (await channel.track({ ...presence })) === 'ok';
        },
        async send(event, payload) {
          if (closed || !channel) return false;
          return (await channel.send({ type: 'broadcast', event, payload }, { timeout: ACK_TIMEOUT_MS })) === 'ok';
        },
        close() {
          closed = true;
          if (!channel || !supabase) return;
          const leaving = channel;
          void leaving.untrack().catch(() => undefined);
          void supabase.removeChannel(leaving).catch(() => undefined);
        },
      };
      return lobby;
    },
  };
}
