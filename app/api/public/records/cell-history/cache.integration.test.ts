import { beforeEach, describe, expect, test, vi } from "vitest";

vi.unmock("@/lib/cache-versions");
const state = vi.hoisted(() => ({
  version: "v1",
  versionReads: 0,
  historyLoads: 0,
  afterHistoryLoad: undefined as (() => void) | undefined
}));

vi.mock("@/lib/db/client", async () => {
  const { settings } = await import("@/lib/db/schema");
  return {
    db: {
      select: vi.fn(() => ({
        from: (table: unknown) => {
          if (table === settings) {
            return {
              where: async () => {
                state.versionReads++;
                return ["dashboard", "pricing", "admin_entities", "settings"].map((domain) => ({
                  key: `cache_version:${domain}`,
                  valueJson: { version: state.version }
                }));
              }
            };
          }

          let hasJoin = false;
          const query = {
            innerJoin: () => {
              hasJoin = true;
              return query;
            },
            where: () => query,
            orderBy: () => query,
            limit: async () => {
              if (hasJoin) {
                return [
                  {
                    modelId: 10,
                    benchmarkId: 20,
                    source: "text:Artificial Analysis",
                    benchTime: new Date("2026-05-01T00:00:00.000Z")
                  }
                ];
              }
              state.historyLoads++;
              state.afterHistoryLoad?.();
              return [
                {
                  recordId: 1,
                  benchTime: new Date("2026-05-01T00:00:00.000Z"),
                  valueRaw: "80",
                  valueNum: "80",
                  valueNum2: null,
                  valueNote: null,
                  source: "text:Artificial Analysis"
                }
              ];
            }
          };
          return query;
        }
      }))
    }
  };
});

import { GET } from "@/app/api/public/records/cell-history/route";
import { getCacheVersions, invalidateCacheVersions } from "@/lib/cache-versions";
import { invalidateLocalCaches } from "@/lib/cache-invalidation";

beforeEach(() => {
  invalidateLocalCaches();
  invalidateCacheVersions();
  state.version = "v1";
  state.versionReads = 0;
  state.historyLoads = 0;
  state.afterHistoryLoad = undefined;
});

const request = () => new Request("https://example.com/api/public/records/cell-history?recordId=1");

describe("cell-history cache with real version and row cache implementations", () => {
  test("subsequent 200 responses hit memory with no database round trips", async () => {
    await GET(request());
    expect(state.historyLoads).toBe(1);
    expect(state.versionReads).toBe(2);
    await GET(request());
    await GET(request());
    expect(state.historyLoads).toBe(1);
    expect(state.versionReads).toBe(2);
  });

  test("another instance's commit is discovered once, without repeated v1/v2 reloads", async () => {
    await getCacheVersions();
    state.version = "v2";
    for (let index = 0; index < 3; index++) {
      const response = await GET(request());
      expect(response.headers.get("X-Dashboard-Version")).toBe("v2");
    }
    expect(state.historyLoads).toBe(2);
    expect(state.versionReads).toBe(3);
    expect((await getCacheVersions()).dashboard).toBe("v2");
  });

  test("concurrent cold requests share a history load and its validation", async () => {
    const responses = await Promise.all([GET(request()), GET(request()), GET(request())]);
    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(state.historyLoads).toBe(1);
    expect(state.versionReads).toBe(2);
  });

  test("a commit during SQL loading retries before caching or returning the body", async () => {
    state.afterHistoryLoad = () => {
      state.version = "v2";
      state.afterHistoryLoad = undefined;
    };
    const response = await GET(request());
    expect(response.headers.get("X-Dashboard-Version")).toBe("v2");
    expect(state.historyLoads).toBe(2);
    await GET(request());
    expect(state.historyLoads).toBe(2);
    expect(state.versionReads).toBe(3);
  });

  test("an unchanged version probe after TTL expiration reuses already validated rows", async () => {
    vi.useFakeTimers();
    try {
      await GET(request());
      await vi.advanceTimersByTimeAsync(5_001);
      await GET(request());
      expect(state.historyLoads).toBe(1);
      expect(state.versionReads).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
