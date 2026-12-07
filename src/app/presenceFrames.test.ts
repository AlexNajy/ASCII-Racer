import { describe, expect, it } from 'vitest';
import { MAX_META_FIELDS, MAX_META_TEXT } from './lobbyMember.ts';
import { MAX_PRESENCE_KEY, withoutOversizedMetas } from './presenceFrames.ts';

const TOPIC = 'realtime:lobby:ABCDEF';
const good = (ref: string) => ({ phx_ref: ref, peer: '0123456789abcdef', role: 'guest', nickname: 'Alex', version: 1, joined: 5 });
const frame = (event: string, payload: unknown, topic = TOPIC) => ({ join_ref: null, ref: null, topic, event, payload });
const deep = (levels: number): unknown => (levels === 0 ? 1 : { a: deep(levels - 1) });

const HOSTILE: [string, unknown][] = [
  ['many keys', { ...Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`k${i}`, i])), phx_ref: 'x' }],
  ['one key past the limit', { ...Object.fromEntries(Array.from({ length: MAX_META_FIELDS }, (_, i) => [`k${i}`, i])), phx_ref: 'x' }],
  ['deep nesting', { phx_ref: 'x', a: deep(2_000) }],
  ['a huge string', { ...good('x'), nickname: 'x'.repeat(1_000_000) }],
  ['strings past the text limit together', { ...good('x'), a: 'x'.repeat(MAX_META_TEXT / 2), b: 'x'.repeat(MAX_META_TEXT / 2) }],
  ['an array field', { ...good('x'), seats: [1, 2] }],
  ['an array', [good('x')]],
  ['a string', 'meta'],
  ['a number', 7],
  ['null', null],
  ['no ref', { ...good('x'), phx_ref: undefined }],
  ['a ref that is no string', { ...good('x'), phx_ref: 5 }],
];

function metasOf(message: unknown, part?: 'joins' | 'leaves'): Record<string, unknown[]> {
  const payload = (message as { payload: Record<string, unknown> }).payload;
  const entries = (part ? payload[part] : payload) as Record<string, { metas: unknown[] }>;
  return Object.fromEntries(Object.keys(entries).map((key) => [key, entries[key].metas]));
}

describe('presence frames', () => {
  for (const [name, meta] of HOSTILE) {
    it(`a meta with ${name} is taken out of a state and of both sides of a diff; the good ones stay in order`, () => {
      const state = withoutOversizedMetas(frame('presence_state', { a: { metas: [good('1'), meta, good('2')] }, b: { metas: [meta] } }));
      expect(metasOf(state)).toEqual({ a: [good('1'), good('2')] });
      const diff = withoutOversizedMetas(frame('presence_diff', { joins: { a: { metas: [meta, good('3')] }, b: { metas: [meta] } }, leaves: { c: { metas: [good('4'), meta] }, d: { metas: [meta] } } }));
      expect(metasOf(diff, 'joins')).toEqual({ a: [good('3')] });
      expect(metasOf(diff, 'leaves')).toEqual({ c: [good('4')] });
    });
  }

  it('an honest frame passes with the same metas; other events and other topics pass unchanged', () => {
    const honest = frame('presence_diff', { joins: { k: { metas: [good('1'), good('2')] } }, leaves: { j: { metas: [good('0')] } } });
    expect(withoutOversizedMetas(honest)).toEqual(honest);
    for (const other of [frame('broadcast', { event: 'beat', payload: { a: 'x'.repeat(5_000) } }), frame('presence_state', { k: { metas: [[1]] } }, 'realtime:other'), frame('phx_reply', null)]) {
      expect(withoutOversizedMetas(other)).toBe(other);
    }
  });

  it('malformed frames never throw: entries without metas, odd payloads, long or prototype keys', () => {
    for (const payload of [null, 5, 'x', [], { k: null }, { k: 5 }, { k: { metas: 'x' } }, { k: {} }]) {
      expect(metasOf(withoutOversizedMetas(frame('presence_state', payload)))).toEqual({});
      expect(metasOf(withoutOversizedMetas(frame('presence_diff', payload)), 'joins')).toEqual({});
      expect(metasOf(withoutOversizedMetas(frame('presence_diff', { joins: payload, leaves: payload })), 'leaves')).toEqual({});
    }
    expect(metasOf(withoutOversizedMetas(frame('presence_state', { ['k'.repeat(MAX_PRESENCE_KEY + 1)]: { metas: [good('1')] } })))).toEqual({});
    const proto = JSON.parse(`{"__proto__":{"metas":[${JSON.stringify(good('1'))}]}}`) as unknown;
    const kept = withoutOversizedMetas(frame('presence_state', proto)) as { payload: Record<string, { metas: unknown[] }> };
    expect(Object.getOwnPropertyNames(kept.payload)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).metas).toBeUndefined();
    for (const odd of [null, 5, 'x', [], { topic: 5 }]) expect(withoutOversizedMetas(odd)).toBe(odd);
  });

  it('a 50 000-key meta is dropped without copying it', () => {
    const huge = { ...Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`k${i}`, i])), phx_ref: 'x' };
    const text = JSON.stringify([null, null, TOPIC, 'presence_diff', { joins: { k: { metas: [huge, good('1')] } }, leaves: {} }]);
    let best = Infinity; // the best of three, so one slow sample of a busy machine doesn't decide
    for (let sample = 0; sample < 3; sample++) {
      const started = performance.now();
      const [join_ref, ref, topic, event, payload] = JSON.parse(text) as unknown[];
      const kept = withoutOversizedMetas({ join_ref, ref, topic, event, payload });
      best = Math.min(best, performance.now() - started);
      expect(metasOf(kept, 'joins')).toEqual({ k: [good('1')] });
    }
    expect(best).toBeLessThan(200); // the parse the library does anyway and one look at the meta: about 10 ms here
  });
});
