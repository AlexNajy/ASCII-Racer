import { smallMeta } from './lobbyMember.ts';

// A lobby channel's presence frames as the Realtime library decoded them, before its presence code sees them: a meta
// that fails smallMeta (or has no server ref) is taken out, so the library never copies a member's oversized payload
// (a 50 000-key meta cost a page a long task per frame). Honest metas pass untouched and in order. Never throws: a
// frame that can't be read is passed on unchanged.

export const LOBBY_TOPIC_PREFIX = 'realtime:lobby:';
export const MAX_PRESENCE_KEY = 64; // a presence key's length; ours are peer ids

type Entries = Record<string, { metas: unknown[] }>;

function cleanEntries(state: unknown): Entries {
  const clean = Object.create(null) as Entries;
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return clean;
  for (const key in state) {
    if (key.length > MAX_PRESENCE_KEY) continue;
    const metas = ((state as Record<string, unknown>)[key] as { metas?: unknown } | null)?.metas;
    if (!Array.isArray(metas)) continue;
    const kept = metas.filter((meta) => smallMeta(meta) && typeof (meta as { phx_ref?: unknown }).phx_ref === 'string');
    if (kept.length > 0) clean[key] = { metas: kept };
  }
  return clean;
}

export function withoutOversizedMetas(message: unknown): unknown {
  try {
    if (typeof message !== 'object' || message === null) return message;
    const { topic, event, payload } = message as { topic?: unknown; event?: unknown; payload?: unknown };
    if (typeof topic !== 'string' || !topic.startsWith(LOBBY_TOPIC_PREFIX)) return message;
    if (event === 'presence_state') return { ...message, payload: cleanEntries(payload) };
    if (event !== 'presence_diff') return message;
    const diff = typeof payload === 'object' && payload !== null ? (payload as { joins?: unknown; leaves?: unknown }) : {};
    return { ...message, payload: { joins: cleanEntries(diff.joins), leaves: cleanEntries(diff.leaves) } };
  } catch {
    return message;
  }
}
