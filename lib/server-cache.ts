import { CacheVersionChangedError } from "@/lib/cache-version-changed";

export type TimedCacheEntry<T> = {
  value: T;
  expiresAt: number;
};

export type TimedCacheStore<T> = {
  cache: Map<string, TimedCacheEntry<T>>;
  inFlight: Map<string, Promise<T>>;
  generation: number;
};

export type VersionedCacheEntry<T> = {
  value: T;
  version: string;
  nextVersionCheckAt: number;
  staleUntil: number;
};

export type VersionedCacheStore<T> = {
  cache: Map<string, VersionedCacheEntry<T>>;
  inFlight: Map<string, { promise: Promise<T>; version?: string }>;
  generation: number;
  maxEntries?: number;
};

export function createTimedCacheStore<T>(): TimedCacheStore<T> {
  return {
    cache: new Map<string, TimedCacheEntry<T>>(),
    inFlight: new Map<string, Promise<T>>(),
    generation: 0
  };
}

export function createVersionedCacheStore<T>(options?: { maxEntries?: number }): VersionedCacheStore<T> {
  const maxEntries =
    typeof options?.maxEntries === "number" && Number.isFinite(options.maxEntries) && options.maxEntries > 0
      ? Math.trunc(options.maxEntries)
      : undefined;
  return {
    cache: new Map<string, VersionedCacheEntry<T>>(),
    inFlight: new Map<string, { promise: Promise<T>; version?: string }>(),
    generation: 0,
    maxEntries
  };
}

function touchVersionedCacheEntry<T>(
  store: VersionedCacheStore<T>,
  key: string,
  entry: VersionedCacheEntry<T>
) {
  if (!store.maxEntries) return;
  store.cache.delete(key);
  store.cache.set(key, entry);
}

function setVersionedCacheEntry<T>(
  store: VersionedCacheStore<T>,
  key: string,
  entry: VersionedCacheEntry<T>
) {
  store.cache.delete(key);
  store.cache.set(key, entry);
  if (!store.maxEntries) return;
  while (store.cache.size > store.maxEntries) {
    const oldestKey = store.cache.keys().next().value;
    if (oldestKey === undefined) break;
    store.cache.delete(oldestKey);
  }
}

export function invalidateTimedCacheStore(store: TimedCacheStore<unknown>) {
  store.generation += 1;
  store.cache.clear();
  store.inFlight.clear();
}

export function invalidateVersionedCacheStore(store: VersionedCacheStore<unknown>) {
  store.generation += 1;
  store.cache.clear();
  store.inFlight.clear();
}

export async function withTimedCache<T>(
  store: TimedCacheStore<T>,
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  options?: { refresh?: boolean }
): Promise<T> {
  // A validating probe must start after its caller's data read, so it cannot
  // join an older query. Fence earlier writers, retaining good cached values
  // until this refresh succeeds (or their original TTL expires).
  if (options?.refresh) {
    store.generation += 1;
    store.inFlight.clear();
  }
  const now = Date.now();
  const cached = store.cache.get(key);

  if (!options?.refresh && cached && cached.expiresAt > now) {
    return cached.value;
  }

  const pending = store.inFlight.get(key);
  if (pending) {
    return pending;
  }

  const generation = store.generation;
  const promise = loader()
    .then((value) => {
      if (store.generation === generation) {
        store.cache.set(key, {
          value,
          expiresAt: Date.now() + ttlMs
        });
      }
      return value;
    })
    .finally(() => {
      if (store.inFlight.get(key) === promise) {
        store.inFlight.delete(key);
      }
    });

  store.inFlight.set(key, promise);
  return promise;
}

export async function withVersionedCache<T>(
  store: VersionedCacheStore<T>,
  key: string,
  options: {
    versionProbeTtlMs: number;
    staleIfErrorMs: number;
    getVersion: () => Promise<string>;
    loader: (version: string) => Promise<T>;
    forceVersion?: string;
  }
): Promise<T> {
  const now = Date.now();
  const cached = store.cache.get(key);

  if (cached && cached.nextVersionCheckAt > now) {
    if (options.forceVersion === undefined || cached.version === options.forceVersion) {
      touchVersionedCacheEntry(store, key, cached);
      return cached.value;
    }
  }

  const inFlightKey = options.forceVersion === undefined
    ? key
    : `${key}\0${options.forceVersion}`;
  const pending = store.inFlight.get(inFlightKey);
  if (pending) {
    return pending.promise;
  }

  const generation = store.generation;
  const promise = (async () => {
    try {
      const version = options.forceVersion ?? (await options.getVersion());
      const latestCached = store.cache.get(key);

      if (latestCached && latestCached.version === version) {
        const nextEntry = {
          ...latestCached,
          nextVersionCheckAt: Date.now() + options.versionProbeTtlMs,
          staleUntil: Date.now() + options.staleIfErrorMs
        };
        if (store.generation === generation) {
          setVersionedCacheEntry(store, key, nextEntry);
        }
        return latestCached.value;
      }

      const value = await options.loader(version);
      if (store.generation === generation) {
        setVersionedCacheEntry(store, key, {
          value,
          version,
          nextVersionCheckAt: Date.now() + options.versionProbeTtlMs,
          staleUntil: Date.now() + options.staleIfErrorMs
        });
      }
      return value;
    } catch (error) {
      if (error instanceof CacheVersionChangedError) {
        throw error;
      }
      const latestCached = store.cache.get(key);
      if (
        latestCached
        && latestCached.staleUntil > Date.now()
        && (options.forceVersion === undefined || latestCached.version === options.forceVersion)
      ) {
        touchVersionedCacheEntry(store, key, latestCached);
        return latestCached.value;
      }
      throw error;
    }
  })().finally(() => {
    if (store.inFlight.get(inFlightKey)?.promise === promise) {
      store.inFlight.delete(inFlightKey);
    }
  });

  store.inFlight.set(inFlightKey, { promise, version: options.forceVersion });
  return promise;
}
