import { beforeEach, describe, expect, test, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const state = vi.hoisted(() => ({
  anchorRows: [] as Array<Record<string, unknown>>,
  historyRows: [] as Array<Record<string, unknown>>,
  capturedWhere: [] as unknown[],
  callIndex: 0
}));

vi.mock("@/lib/cache-versions", () => ({
  getCacheVersion: vi.fn(async () => "dash-v1"),
  getCacheVersions: vi.fn(async () => ({
    dashboard: "dash-v1",
    pricing: "price-v1",
    settings: "settings-v1",
    admin_entities: "admin-v1"
  }))
}));

vi.mock("@/lib/db/client", () => ({
  db: {
    select: () => {
      const idx = state.callIndex;
      state.callIndex += 1;
      const rows = idx === 0 ? state.anchorRows : state.historyRows;
      const chain = {
        from: () => chain,
        innerJoin: () => chain,
        where: (cond: unknown) => {
          state.capturedWhere.push(cond);
          return chain;
        },
        orderBy: () => chain,
        limit: async () => [...rows]
      };
      return chain;
    }
  }
}));

import { getCellHistoryByRecordId } from "@/lib/db/queries";

const dialect = new PgDialect();

describe("getCellHistoryByRecordId AA source unification", () => {
  beforeEach(() => {
    state.anchorRows = [];
    state.historyRows = [];
    state.capturedWhere = [];
    state.callIndex = 0;
  });

  test("anchors on unprefixed AA source still fetch both AA variants and normalize output source", async () => {
    const anchorBenchTime = new Date("2026-11-10T00:00:00.000Z");
    state.anchorRows = [{ modelId: 10, benchmarkId: 20, source: "Artificial Analysis", benchTime: anchorBenchTime }];
    // DESC order returned by DB; implementation reverses to ASC
    state.historyRows = [
      {
        recordId: 2,
        benchTime: new Date("2026-11-10T00:00:00.000Z"),
        valueRaw: "12.0",
        valueNum: "12.000000",
        valueNum2: null,
        valueNote: null,
        source: "text:Artificial Analysis"
      },
      {
        recordId: 1,
        benchTime: new Date("2026-11-01T00:00:00.000Z"),
        valueRaw: "10.0",
        valueNum: "10.000000",
        valueNum2: null,
        valueNote: null,
        source: "Artificial Analysis"
      }
    ];

    const entries = await getCellHistoryByRecordId(1, "dash-v1");
    expect(entries).toEqual([
      {
        recordId: 1,
        valueRaw: "10.0",
        valueNum: 10,
        valueNum2: null,
        valueNote: null,
        source: "text:Artificial Analysis",
        benchTime: "2026-11-01T00:00:00.000Z"
      },
      {
        recordId: 2,
        valueRaw: "12.0",
        valueNum: 12,
        valueNum2: null,
        valueNote: null,
        source: "text:Artificial Analysis",
        benchTime: "2026-11-10T00:00:00.000Z"
      }
    ]);

    const historyWhereQuery = dialect.sqlToQuery(state.capturedWhere[1] as never);
    expect(historyWhereQuery.sql).toContain('"value_num" is not null');
    expect(historyWhereQuery.sql).toContain('"bench_time" <=');
    expect(historyWhereQuery.params).toContain(anchorBenchTime.toISOString());
    expect(historyWhereQuery.params).toContain("text:Artificial Analysis");
    expect(historyWhereQuery.params).toContain("Artificial Analysis");
  });

  test("non-AA source preserves exact source filter and original source label", async () => {
    const anchorBenchTime = new Date("2026-11-05T00:00:00.000Z");
    state.anchorRows = [{ modelId: 11, benchmarkId: 21, source: "text:LMSYS", benchTime: anchorBenchTime }];
    state.historyRows = [
      {
        recordId: 5,
        benchTime: anchorBenchTime,
        valueRaw: "1300",
        valueNum: "1300.000000",
        valueNum2: null,
        valueNote: null,
        source: "text:LMSYS"
      }
    ];

    const entries = await getCellHistoryByRecordId(5, "dash-v1");
    expect(entries).toHaveLength(1);
    expect(entries![0]!.source).toBe("text:LMSYS");

    const historyWhereQuery = dialect.sqlToQuery(state.capturedWhere[1] as never);
    expect(historyWhereQuery.sql).toContain('"value_num" is not null');
    expect(historyWhereQuery.sql).toContain('"bench_time" <=');
    expect(historyWhereQuery.params).toEqual([11, 21, anchorBenchTime.toISOString(), "text:LMSYS"]);
  });
});
