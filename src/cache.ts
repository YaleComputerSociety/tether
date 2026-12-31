interface Payload {
  status: number;
  body: unknown;
  ttl: number;
}
interface Read {
  app: string;
  user?: string;
  name: string;
}
interface Entry extends Read {
  pending: Promise<Payload>;
  expires?: number;
  timer?: ReturnType<typeof setTimeout>;
}

// The entry itself is a generation marker. Invalidating an in-flight read
// detaches its promise so no later caller can reuse that response.
export function createCache(limit = 256) {
  const entries = new Map<string, Entry>();
  // Requests can outlive eviction or bypass the cache entirely.
  const pending = new Set<Read & { revoked: boolean }>();
  function remove(key: string) {
    clearTimeout(entries.get(key)?.timer);
    entries.delete(key);
  }
  return {
    watch(app: string, user: string, name: string) {
      const read = { app, user, name, revoked: false };
      pending.add(read);
      return { revoked: () => read.revoked, close: () => pending.delete(read) };
    },
    invalidate(app: string, user: string, removed: string[]) {
      const affected = (e: Read) =>
        e.app === app && e.user === user && removed.includes(e.name);
      for (const [key, e] of entries) if (affected(e)) remove(key);
      for (const read of pending) if (affected(read)) read.revoked = true;
    },
    async read(
      app: string,
      user: string | undefined,
      name: string,
      path: string,
      load: () => Promise<Payload>,
    ) {
      const key = JSON.stringify([app, user, name, path]);
      let entry = entries.get(key);
      if (entry?.expires !== undefined && entry.expires <= Date.now()) {
        remove(key);
        entry = undefined;
      }
      if (!entry) {
        if (entries.size >= limit) remove(entries.keys().next().value!);
        entry = { app, user, name, pending: load() };
        entries.set(key, entry);
        try {
          const result = await entry.pending;
          if (entries.get(key) === entry) {
            if (
              result.ttl > 0 &&
              result.status === 200 &&
              Buffer.byteLength(JSON.stringify(result.body)) <= 256 * 1024
            ) {
              entry.expires = Date.now() + result.ttl * 1000;
              entry.timer = setTimeout(
                () => remove(key),
                result.ttl * 1000,
              ).unref();
            } else remove(key);
          }
          return result;
        } catch (error) {
          if (entries.get(key) === entry) remove(key);
          throw error;
        }
      }
      return entry.pending;
    },
  };
}
export type Cache = ReturnType<typeof createCache>;
