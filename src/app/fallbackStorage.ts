// A key-value store that keeps what it can in `stored` (the browser's localStorage) and the rest in memory for the
// page's life: a full disk, a private mode or a storage that throws on reading must not lose a value just written.
// Used for the sign-in's session, so a page whose storage takes nothing still signs in once.

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

// `stored` is a getter because even reaching window.localStorage can throw.
export function fallbackStorage(stored: () => KeyValueStorage | null | undefined): KeyValueStorage {
  const memory = new Map<string, string>(); // values whose write to `stored` failed, newer than what it holds
  const attempt = <T>(use: (storage: KeyValueStorage) => T, fallback: T): T => {
    try {
      const storage = stored();
      return storage ? use(storage) : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    getItem(key) {
      return memory.get(key) ?? attempt((storage) => storage.getItem(key), null);
    },
    setItem(key, value) {
      const written = attempt((storage) => {
        storage.setItem(key, value);
        return true;
      }, false);
      if (written) {
        memory.delete(key);
        return;
      }
      memory.set(key, value);
      attempt((storage) => storage.removeItem(key), undefined); // an older value left there would come back on a reload
    },
    removeItem(key) {
      memory.delete(key);
      attempt((storage) => storage.removeItem(key), undefined);
    },
  };
}
