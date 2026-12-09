/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

let getBenchmarkPreviewValueOverlapStats: any;
let db: any;

function mockDbQuery(resolveValue: any) {
  const query: any = {
    from: vi.fn().mockImplementation(() => query),
    innerJoin: vi.fn().mockImplementation(() => query),
    where: vi.fn().mockImplementation(() => query),
    groupBy: vi.fn().mockImplementation(() => query),
    limit: vi.fn().mockImplementation(() => query),
    then: vi.fn().mockImplementation((onfulfilled: any, onrejected?: any) => {
      return Promise.resolve(resolveValue).then(onfulfilled, onrejected);
    }),
    catch: vi.fn().mockImplementation(function (this: any, onrejected: any) {
      return this.then(undefined, onrejected);
    })
  };
  return query;
}

beforeAll(async () => {
  process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:5432/test";

  const adminServiceModule = await import("@/lib/admin-service");
  getBenchmarkPreviewValueOverlapStats = adminServiceModule.getBenchmarkPreviewValueOverlapStats;

  const dbClientModule = await import("@/lib/db/client");
  db = dbClientModule.db;
});

describe("getBenchmarkPreviewValueOverlapStats 明细返回", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("返回冲突优先的匹配/冲突明细，包含库内模型名、来源与注释", async () => {
    vi.spyOn(db, "select")
      // 1. getModelDedupeRule
      .mockReturnValueOnce(mockDbQuery([]))
      // 2. matchedModels
      .mockReturnValueOnce(
        mockDbQuery([
          { id: 1, modelName: "Model A", canonicalKey: "modela" },
          { id: 2, modelName: "Model-B (DB)", canonicalKey: "modelb" }
        ])
      )
      // 3. candidateBenchmarks
      .mockReturnValueOnce(
        mockDbQuery([
          { id: 11, benchmarkName: "MMLU" },
          { id: 12, benchmarkName: "GSM8K" }
        ])
      )
      // 4. existingValues
      .mockReturnValueOnce(
        mockDbQuery([
          {
            benchmarkId: 11,
            modelId: 1,
            valueRaw: "70.1",
            valueNum: 70.1,
            valueNum2: null,
            valueNote: null,
            source: "paper:2025"
          },
          {
            benchmarkId: 11,
            modelId: 2,
            valueRaw: "80.0*",
            valueNum: 80,
            valueNum2: null,
            valueNote: "5-shot",
            source: "blog:2025"
          }
        ])
      );

    const result = await getBenchmarkPreviewValueOverlapStats({
      items: [
        {
          previewBenchmarkKey: "MMLU@@General",
          candidateBenchmarkIds: [11, 12],
          cells: [
            { modelName: "Model A", rawValue: "70.1" },
            { modelName: "Model B", rawValue: "85.5" },
            { modelName: "Model New", rawValue: "90.0" }
          ]
        }
      ]
    });

    const mmluStats = result.stats.find((s: any) => s.candidateBenchmarkId === 11);
    expect(mmluStats).toEqual({
      previewBenchmarkKey: "MMLU@@General",
      candidateBenchmarkId: 11,
      previewTotal: 3,
      modelOverlapCount: 2,
      exactDuplicateCount: 1,
      conflictCount: 1,
      duplicateRate: 1 / 3,
      details: [
        {
          modelName: "Model B",
          dbModelName: "Model-B (DB)",
          previewRawValue: "85.5",
          status: "conflict",
          existingValues: [
            {
              valueRaw: "80.0*",
              source: "blog:2025",
              valueNote: "5-shot"
            }
          ]
        },
        {
          modelName: "Model A",
          dbModelName: "Model A",
          previewRawValue: "70.1",
          status: "match",
          existingValues: [
            {
              valueRaw: "70.1",
              source: "paper:2025",
              valueNote: null
            }
          ]
        }
      ]
    });

    const gsmStats = result.stats.find((s: any) => s.candidateBenchmarkId === 12);
    expect(gsmStats).toEqual({
      previewBenchmarkKey: "MMLU@@General",
      candidateBenchmarkId: 12,
      previewTotal: 3,
      modelOverlapCount: 0,
      exactDuplicateCount: 0,
      conflictCount: 0,
      duplicateRate: 0
    });
  });

  test("重叠明细超过 30 条时截断并标记 detailsTruncated，且优先保留冲突项", async () => {
    const matchedModels = Array.from({ length: 35 }, (_, idx) => ({
      id: idx + 1,
      modelName: `Model ${idx + 1}`,
      canonicalKey: `model${idx + 1}`
    }));

    const existingValues = matchedModels.map((model, idx) => ({
      benchmarkId: 11,
      modelId: model.id,
      // 前 32 个相同，后 3 个冲突
      valueRaw: idx < 32 ? "50" : "99",
      valueNum: idx < 32 ? 50 : 99,
      valueNum2: null,
      valueNote: null,
      source: "src"
    }));

    vi.spyOn(db, "select")
      .mockReturnValueOnce(mockDbQuery([]))
      .mockReturnValueOnce(mockDbQuery(matchedModels))
      .mockReturnValueOnce(mockDbQuery([{ id: 11, benchmarkName: "MMLU" }]))
      .mockReturnValueOnce(mockDbQuery(existingValues));

    const result = await getBenchmarkPreviewValueOverlapStats({
      items: [
        {
          previewBenchmarkKey: "MMLU@@General",
          candidateBenchmarkIds: [11],
          cells: matchedModels.map((m) => ({
            modelName: m.modelName,
            rawValue: "50"
          }))
        }
      ]
    });

    const stat = result.stats[0];
    expect(stat.modelOverlapCount).toBe(35);
    expect(stat.exactDuplicateCount).toBe(32);
    expect(stat.conflictCount).toBe(3);
    expect(stat.details).toHaveLength(30);
    expect(stat.detailsTruncated).toBe(true);
    expect(stat.details.slice(0, 3).every((d: any) => d.status === "conflict")).toBe(true);
    expect(stat.details.slice(3).every((d: any) => d.status === "match")).toBe(true);
  });
});
