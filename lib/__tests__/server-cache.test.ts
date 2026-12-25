import { describe, expect, test, vi } from "vitest";
import { CacheVersionChangedError } from "@/lib/cache-version-changed";
import {
  createTimedCacheStore,
  createVersionedCacheStore,
  invalidateTimedCacheStore,
  invalidateVersionedCacheStore,
  withTimedCache,
  withVersionedCache
} from "@/lib/server-cache";


describe("server timed cache", () => {
  test("dedupes concurrent loads", async () => {
    const store = createTimedCacheStore<string>();
    const loader = vi.fn(async () => "value");

    await Promise.all([
      withTimedCache(store, "key", 60_000, loader),
      withTimedCache(store, "key", 60_000, loader)
    ]);

    expect(loader).toHaveBeenCalledTimes(1);
  });

  test("does not store stale in-flight result after invalidation", async () => {
    const store = createTimedCacheStore<string>();
    let resolveLoader: (value: string) => void = () => undefined;
    const loader = vi.fn(() => new Promise<string>((resolve) => {
      resolveLoader = resolve;
    }));

    const pending = withTimedCache(store, "key", 60_000, loader);
    invalidateTimedCacheStore(store);
    resolveLoader("stale");

    await expect(pending).resolves.toBe("stale");

    const freshLoader = vi.fn(async () => "fresh");
    await expect(withTimedCache(store, "key", 60_000, freshLoader)).resolves.toBe("fresh");

    expect(freshLoader).toHaveBeenCalledTimes(1);
  });

  test("versioned cache only reloads when probed version changes", async () => {
    const store = createVersionedCacheStore<string>();
    const getVersion = vi.fn()
      .mockResolvedValueOnce("v1")
      .mockResolvedValueOnce("v1")
      .mockResolvedValueOnce("v2");
    const loader = vi.fn()
      .mockResolvedValueOnce("first")
      .mockResolvedValueOnce("second");

    await expect(withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion,
      loader
    })).resolves.toBe("first");

    await expect(withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion,
      loader
    })).resolves.toBe("first");

    await expect(withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion,
      loader
    })).resolves.toBe("second");

    expect(getVersion).toHaveBeenCalledTimes(3);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  test("versioned cache serves stale value when reload fails within stale window", async () => {
    const store = createVersionedCacheStore<string>();
    const getVersion = vi.fn()
      .mockResolvedValueOnce("v1")
      .mockResolvedValueOnce("v2");
    const loader = vi.fn()
      .mockResolvedValueOnce("first")
      .mockRejectedValueOnce(new Error("db unavailable"));

    await withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion,
      loader
    });

    await expect(withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion,
      loader
    })).resolves.toBe("first");
  });

  test("versioned cache serves stale value when version probe fails within stale window", async () => {
    const store = createVersionedCacheStore<string>();
    const getVersion = vi.fn()
      .mockResolvedValueOnce("v1")
      .mockRejectedValueOnce(new Error("db unavailable"));
    const loader = vi.fn()
      .mockResolvedValueOnce("first");

    await withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion,
      loader
    });

    await expect(withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion,
      loader
    })).resolves.toBe("first");

    expect(loader).toHaveBeenCalledTimes(1);
  });

  test("versioned cache extends stale window when version probe succeeds", async () => {
    const store = createVersionedCacheStore<string>();
    const getVersion = vi.fn()
      .mockResolvedValueOnce("v1") // Initial load
      .mockResolvedValueOnce("v1") // First probe (succeeds, version unchanged)
      .mockRejectedValueOnce(new Error("db unavailable")); // Second probe (fails)
    const loader = vi.fn()
      .mockResolvedValueOnce("first");

    const startTime = Date.now();
    const dateNowSpy = vi.spyOn(Date, "now");
    dateNowSpy.mockReturnValue(startTime);

    // Initial load at t=0
    await withVersionedCache(store, "key", {
      versionProbeTtlMs: 10_000,
      staleIfErrorMs: 30_000,
      getVersion,
      loader
    });

    // Advance time by 15,000ms
    dateNowSpy.mockReturnValue(startTime + 15_000);

    // Probe succeeds, version is unchanged.
    // staleUntil should be extended to: (startTime + 15_000) + 30_000 = startTime + 45_000ms
    await expect(withVersionedCache(store, "key", {
      versionProbeTtlMs: 10_000,
      staleIfErrorMs: 30_000,
      getVersion,
      loader
    })).resolves.toBe("first");

    // Advance time to startTime + 35,000ms (past original stale window of 30,000ms, but within new 45,000ms window)
    dateNowSpy.mockReturnValue(startTime + 35_000);

    // Probe fails, but stale value should still be served
    await expect(withVersionedCache(store, "key", {
      versionProbeTtlMs: 10_000,
      staleIfErrorMs: 30_000,
      getVersion,
      loader
    })).resolves.toBe("first");

    dateNowSpy.mockRestore();
  });

  test("versioned cache does not serve stale value on loader failure if store is invalidated during execution", async () => {
    const store = createVersionedCacheStore<string>();
    
    // First, populate the cache with a valid versioned entry
    const getVersion1 = vi.fn().mockResolvedValue("v1");
    const loader1 = vi.fn().mockResolvedValue("first");
    await withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion: getVersion1,
      loader: loader1
    });

    // Verify it is cached
    expect(store.cache.get("key")?.value).toBe("first");

    // Second call: getVersion succeeds (with a new version), but loader fails.
    // During loader execution, we invalidate the store.
    const getVersion2 = vi.fn().mockResolvedValue("v2");
    let rejectLoaderPromise: (err: Error) => void = () => {};
    let signalLoaderStarted: () => void = () => {};
    const loaderStarted = new Promise<void>((resolve) => {
      signalLoaderStarted = resolve;
    });
    
    const loader2 = vi.fn(() => {
      signalLoaderStarted();
      return new Promise<string>((resolve, reject) => {
        rejectLoaderPromise = reject;
      });
    });

    const pending = withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion: getVersion2,
      loader: loader2
    });

    // Wait for loader to start
    await loaderStarted;

    // While loader2 is running, invalidate the store
    invalidateVersionedCacheStore(store);

    // Now fail loader2
    rejectLoaderPromise(new Error("loader error"));


    // We expect the pending call to throw the error, rather than fallback to "first" (which was invalidated)
    await expect(pending).rejects.toThrow("loader error");
  });

  test("versioned cache does not serve stale value on getVersion failure if store is invalidated during execution", async () => {
    const store = createVersionedCacheStore<string>();
    
    // First, populate the cache with a valid versioned entry
    const getVersion1 = vi.fn().mockResolvedValue("v1");
    const loader1 = vi.fn().mockResolvedValue("first");
    await withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion: getVersion1,
      loader: loader1
    });

    // Second call: getVersion fails.
    // During getVersion execution, we invalidate the store.
    let rejectVersionPromise: (err: Error) => void = () => {};
    
    const getVersion2 = vi.fn(() => new Promise<string>((resolve, reject) => {
      rejectVersionPromise = reject;
    }));

    const pending = withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion: getVersion2,
      loader: () => Promise.resolve("second")
    });

    // While getVersion2 is running, invalidate the store
    invalidateVersionedCacheStore(store);

    // Now fail getVersion2
    rejectVersionPromise(new Error("getVersion error"));

    // We expect the pending call to throw the error, rather than fallback to "first" (which was invalidated)
    await expect(pending).rejects.toThrow("getVersion error");
  });

  test("versioned cache does not reuse in-flight loads for a different forced version", async () => {
    const store = createVersionedCacheStore<string>();
    let resolveFirstLoader: (value: string) => void = () => undefined;
    const firstLoader = vi.fn(() => new Promise<string>((resolve) => {
      resolveFirstLoader = resolve;
    }));
    const secondLoader = vi.fn(async () => "second");

    const pendingFirst = withVersionedCache(store, "key", {
      versionProbeTtlMs: 60_000,
      staleIfErrorMs: 60_000,
      getVersion: vi.fn(),
      loader: firstLoader,
      forceVersion: "v1"
    });

    await expect(withVersionedCache(store, "key", {
      versionProbeTtlMs: 60_000,
      staleIfErrorMs: 60_000,
      getVersion: vi.fn(),
      loader: secondLoader,
      forceVersion: "v2"
    })).resolves.toBe("second");

    resolveFirstLoader("first");
    await expect(pendingFirst).resolves.toBe("first");
    expect(firstLoader).toHaveBeenCalledTimes(1);
    expect(secondLoader).toHaveBeenCalledTimes(1);
  });

  test("versioned cache does not serve stale value from a different forced version", async () => {
    const store = createVersionedCacheStore<string>();
    const getVersion = vi.fn().mockResolvedValue("v1");
    const loader = vi.fn().mockResolvedValue("first");

    await withVersionedCache(store, "key", {
      versionProbeTtlMs: 60_000,
      staleIfErrorMs: 60_000,
      getVersion,
      loader
    });

    await expect(withVersionedCache(store, "key", {
      versionProbeTtlMs: 60_000,
      staleIfErrorMs: 60_000,
      getVersion: vi.fn(),
      loader: vi.fn().mockRejectedValue(new Error("db unavailable")),
      forceVersion: "v2"
    })).rejects.toThrow("db unavailable");
  });

  test("versioned cache with maxEntries evicts least-recently-used entries", async () => {
    const store = createVersionedCacheStore<string>({ maxEntries: 2 });
    const getVersion = vi.fn().mockResolvedValue("v1");
    const loader = vi.fn(async (key: string) => `val:${key}`);

    await withVersionedCache(store, "a", {
      versionProbeTtlMs: 60_000,
      staleIfErrorMs: 60_000,
      getVersion,
      loader: () => loader("a")
    });
    await withVersionedCache(store, "b", {
      versionProbeTtlMs: 60_000,
      staleIfErrorMs: 60_000,
      getVersion,
      loader: () => loader("b")
    });
    // 访问 "a" 将其刷新为最近使用，"b" 成为最久未使用
    await withVersionedCache(store, "a", {
      versionProbeTtlMs: 60_000,
      staleIfErrorMs: 60_000,
      getVersion,
      loader: () => loader("a")
    });
    await withVersionedCache(store, "c", {
      versionProbeTtlMs: 60_000,
      staleIfErrorMs: 60_000,
      getVersion,
      loader: () => loader("c")
    });

    expect(Array.from(store.cache.keys())).toEqual(["a", "c"]);
    expect(loader).toHaveBeenCalledTimes(3);
  });

  test("versioned cache rethrows CacheVersionChangedError instead of returning stale value", async () => {
    const store = createVersionedCacheStore<string>();
    await withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion: vi.fn().mockResolvedValue("v1"),
      loader: vi.fn().mockResolvedValue("stale")
    });

    const driftError = new CacheVersionChangedError({
      dashboard: "v2",
      pricing: "p1",
      settings: "s1",
      admin_entities: "a1"
    });

    await expect(withVersionedCache(store, "key", {
      versionProbeTtlMs: 0,
      staleIfErrorMs: 60_000,
      getVersion: vi.fn().mockResolvedValue("v2"),
      loader: vi.fn().mockRejectedValue(driftError)
    })).rejects.toBe(driftError);
  });

  test("unforced caller does not join an in-flight forced version load", async () => {
    const store = createVersionedCacheStore<string>();
    let resolveForced!: (value: string) => void;
    const forcedLoader = vi.fn(() => new Promise<string>((resolve) => {
      resolveForced = resolve;
    }));
    const unforcedLoader = vi.fn(async () => "fresh-v2");

    const forcedPromise = withVersionedCache(store, "key", {
      versionProbeTtlMs: 60_000,
      staleIfErrorMs: 60_000,
      getVersion: vi.fn(),
      loader: forcedLoader,
      forceVersion: "v1"
    });

    const unforcedResult = await withVersionedCache(store, "key", {
      versionProbeTtlMs: 60_000,
      staleIfErrorMs: 60_000,
      getVersion: vi.fn().mockResolvedValue("v2"),
      loader: unforcedLoader
    });

    expect(unforcedResult).toBe("fresh-v2");
    resolveForced("old-v1");
    await expect(forcedPromise).resolves.toBe("old-v1");
    expect(forcedLoader).toHaveBeenCalledTimes(1);
    expect(unforcedLoader).toHaveBeenCalledTimes(1);
  });
});

