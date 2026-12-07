import { describe, expect, it } from 'vitest';
import { fallbackStorage, type KeyValueStorage } from './fallbackStorage.ts';

// A storage like the browser's, which can be made to refuse writes (a full disk) or every access.
function fakeStorage(limit = Infinity) {
  const values = new Map<string, string>();
  const state = { full: false, broken: false };
  const check = () => {
    if (state.broken) throw new DOMException('denied', 'SecurityError');
  };
  const storage: KeyValueStorage = {
    getItem: (key) => (check(), values.get(key) ?? null),
    setItem: (key, value) => {
      check();
      if (state.full || value.length > limit) throw new DOMException('quota', 'QuotaExceededError');
      values.set(key, value);
    },
    removeItem: (key) => {
      check();
      values.delete(key);
    },
  };
  return { storage, values, state };
}

describe('fallback storage', () => {
  it('keeps values in the storage while it takes them', () => {
    const { storage, values } = fakeStorage();
    const kept = fallbackStorage(() => storage);
    kept.setItem('session', 'one');
    expect(values.get('session')).toBe('one');
    expect(kept.getItem('session')).toBe('one');
    expect(fallbackStorage(() => storage).getItem('session')).toBe('one'); // a reload finds it
    kept.removeItem('session');
    expect(values.has('session')).toBe(false);
    expect(kept.getItem('session')).toBeNull();
  });

  it('keeps a value the storage refuses in memory, and reads that one back, not an older stored one', () => {
    const { storage, values, state } = fakeStorage();
    const kept = fallbackStorage(() => storage);
    kept.setItem('session', 'old');
    state.full = true;
    kept.setItem('session', 'new');
    expect(kept.getItem('session')).toBe('new');
    expect(values.has('session')).toBe(false); // the older value is not left for a reload to bring back
    kept.setItem('other', 'x');
    expect(kept.getItem('other')).toBe('x');
    state.full = false;
    kept.setItem('session', 'newer');
    expect(values.get('session')).toBe('newer');
    expect(kept.getItem('session')).toBe('newer');
    kept.removeItem('other');
    expect(kept.getItem('other')).toBeNull();
  });

  it('reads the value just set, not an older one the storage still holds when it refuses the write and the removal', () => {
    const values = new Map<string, string>([['session', 'old']]);
    const stubborn: KeyValueStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: () => {
        throw new DOMException('quota', 'QuotaExceededError');
      },
      removeItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    };
    const kept = fallbackStorage(() => stubborn);
    expect(kept.getItem('session')).toBe('old');
    kept.setItem('session', 'new');
    expect(kept.getItem('session')).toBe('new');
    const ignoring: KeyValueStorage = { ...stubborn, removeItem: () => undefined };
    const other = fallbackStorage(() => ignoring);
    other.setItem('session', 'newer');
    expect(other.getItem('session')).toBe('newer');
  });

  it('takes a session too large for what is left of the storage', () => {
    const { storage, values } = fakeStorage(200);
    const kept = fallbackStorage(() => storage);
    const session = 's'.repeat(2000);
    kept.setItem('session', session);
    expect(kept.getItem('session')).toBe(session);
    kept.setItem('small', 'fits');
    expect(values.get('small')).toBe('fits');
  });

  it('removes a value from memory and storage alike', () => {
    const { storage, values, state } = fakeStorage();
    const kept = fallbackStorage(() => storage);
    state.full = true;
    kept.setItem('session', 'memory');
    state.full = false;
    values.set('session', 'stored by another tab');
    kept.removeItem('session');
    expect(kept.getItem('session')).toBeNull();
    expect(values.has('session')).toBe(false);
  });

  it('works in memory alone when the storage throws on every access or is missing', () => {
    const { storage, state } = fakeStorage();
    state.broken = true;
    for (const getter of [() => storage, () => null, () => undefined, (): KeyValueStorage => { throw new DOMException('denied', 'SecurityError'); }]) {
      const kept = fallbackStorage(getter);
      expect(kept.getItem('session')).toBeNull();
      kept.setItem('session', 'one');
      expect(kept.getItem('session')).toBe('one');
      kept.setItem('session', 'two');
      expect(kept.getItem('session')).toBe('two');
      kept.removeItem('session');
      expect(kept.getItem('session')).toBeNull();
    }
  });

  it('reads what the storage holds when nothing was refused, a read that throws giving null', () => {
    const { storage, values, state } = fakeStorage();
    values.set('session', 'kept from before');
    const kept = fallbackStorage(() => storage);
    expect(kept.getItem('session')).toBe('kept from before');
    state.broken = true;
    expect(kept.getItem('session')).toBeNull();
  });
});
