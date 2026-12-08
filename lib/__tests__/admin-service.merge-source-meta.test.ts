import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

type ImportBenchmarkCsvFn = (inputText: string, sourceInput?: string | null, htmlInput?: string | null) => Promise<{
  format: string;
  parseSource?: string;
  total: number;
  skipped: number;
  warningCount: number;
  warnings: unknown[];
  inserted: number;
}>;

type MergeEntityFn = (input: {
  entityType: "model" | "benchmark";
  sourceId: number;
  targetId: number;
  targetBenchmarkName?: string;
}) => Promise<void>;
type RebuildBenchmarkCanonicalKeysByRuleFn = (rawRule: unknown) => Promise<{
  ok: true;
  totalBenchmarks: number;
  canonicalGroups: number;
  mergedCount: number;
}>;

type HasBenchmarkSymbolSemanticMismatchFn = (left: string, right: string) => boolean;
type GetDashboardRowsFn = (limit?: number | null, sourceFilter?: string | null) => Promise<Array<{
  benchmarkName: string;
  benchmarkType: string;
  sourceBenchmarkType: string | null;
  modalities: string[];
  sourceModalities: string[] | null;
  source: string | null;
}>>;

type TransactionCallback = (tx: unknown) => Promise<unknown>;

type UpdateMergedEntityRecordFn = (input: {
  entityType: "model" | "benchmark";
  sourceId: number;
  targetId: number;
}) => Promise<{ ok: true }>;

let mergeEntityForTest: MergeEntityFn;
let updateMergedEntityRecordForTest: UpdateMergedEntityRecordFn;
let rebuildBenchmarkCanonicalKeysByRuleForTest: RebuildBenchmarkCanonicalKeysByRuleFn;
let importBenchmarkCsvForTest: ImportBenchmarkCsvFn;
let hasBenchmarkSymbolSemanticMismatchForTest: HasBenchmarkSymbolSemanticMismatchFn;
let getDashboardRowsForTest: GetDashboardRowsFn;
let dbForTest: {
  select: (...args: unknown[]) => unknown;
  transaction: (callback: TransactionCallback) => Promise<unknown>;
};


/** Settings reads are independent of the entity-query queues in these fixtures. */
function withDefaultRuleRead(client: unknown) {
  const tx = client as { select?: (...args: unknown[]) => unknown };
  const select = tx.select;
  if (!select) return client;
  return {
    ...tx,
    select: (selection?: Record<string, unknown>, ...args: unknown[]) => {
      if (selection && "valueJson" in selection) {
        return { from: () => ({ where: () => ({ limit: async () => [] }) }) };
      }
      return select(selection, ...args);
    }
  };
}

beforeAll(async () => {
  process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:5432/test";

  const adminServiceModule = await import("@/lib/admin-service");
  mergeEntityForTest = adminServiceModule.mergeEntity as MergeEntityFn;
  updateMergedEntityRecordForTest = adminServiceModule.updateMergedEntityRecord as UpdateMergedEntityRecordFn;
  rebuildBenchmarkCanonicalKeysByRuleForTest = adminServiceModule.rebuildBenchmarkCanonicalKeysByRule as RebuildBenchmarkCanonicalKeysByRuleFn;
  importBenchmarkCsvForTest = adminServiceModule.importBenchmarkCsv as ImportBenchmarkCsvFn;
  hasBenchmarkSymbolSemanticMismatchForTest = adminServiceModule.__hasBenchmarkSymbolSemanticMismatchForTest as HasBenchmarkSymbolSemanticMismatchFn;

  const queryModule = await import("@/lib/db/queries");
  getDashboardRowsForTest = queryModule.getDashboardRows as GetDashboardRowsFn;

  const dbClientModule = await import("@/lib/db/client");
  dbForTest = dbClientModule.db as typeof dbForTest;
});

beforeEach(() => {
  vi.restoreAllMocks();
});

function createSelectFromMock<T>(result: T) {
  const promise = Promise.resolve(result);
  return vi.fn().mockReturnValue(
    Object.assign(promise, {
      where: vi.fn().mockResolvedValue(result)
    })
  );
}

describe("mergeEntity benchmark source meta migration", () => {
  test("benchmark 重复检测会识别 @ 和 ^ 的关键语义差异", () => {
    expect(
      hasBenchmarkSymbolSemanticMismatchForTest(
        "Claw-Eval (Pass@3) [Agentic]",
        "Claw-Eval (Pass^3) [Coding Agent]"
      )
    ).toBe(true);

    expect(
      hasBenchmarkSymbolSemanticMismatchForTest(
        "Claw-Eval (Pass@3)",
        "Claw-Eval (Pass@3)"
      )
    ).toBe(false);
  });

  test("source 视图会优先展示 benchmark_source_meta 中保留的原类别", async () => {
    const baseRows = [
      {
        id: 1,
        providerId: 1,
        providerName: "Anthropic",
        providerConfig: null,
        modelName: "Claude 4",
        benchmarkName: "Claw-Eval",
        benchmarkType: "Coding Agent",
        higherIsBetter: true,
        benchmarkTypeOverride: "Agentic",
        benchmarkCanonicalKey: "claweval:codingagent",
        modalities: ["Text"],
        modalitiesOverride: ["Agentic"],
        benchTime: new Date("2026-05-06T00:00:00.000Z"),
        valueRaw: "75",
        valueNum: 75,
        valueNum2: null,
        valueNote: null,
        source: "text:claw-source",
        updatedAt: new Date("2026-05-06T00:00:00.000Z")
      }
    ];

    const providerRows: unknown[] = [];
    const dashboardLimit = vi.fn().mockResolvedValue(baseRows);
    const dashboardOrderBy = vi.fn(() => ({ limit: dashboardLimit }));
    const dashboardWhere = vi.fn(() => ({ orderBy: dashboardOrderBy }));
    const dashboardLeftJoin = vi.fn(() => ({ where: dashboardWhere }));
    const dashboardInnerJoin3 = vi.fn(() => ({ leftJoin: dashboardLeftJoin }));
    const dashboardInnerJoin2 = vi.fn(() => ({ innerJoin: dashboardInnerJoin3 }));
    const dashboardInnerJoin1 = vi.fn(() => ({ innerJoin: dashboardInnerJoin2 }));
    const dashboardFrom = vi.fn(() => ({ innerJoin: dashboardInnerJoin1 }));

    const providerSelect = {
      from: vi.fn(() => ({
        where: vi.fn().mockResolvedValue(providerRows)
      }))
    };

    const selectMock = vi.fn().mockImplementation((selection?: unknown) => {
      if (selection && typeof selection === "object") {
        if ("valueJson" in selection) {
          return {
            from: vi.fn(() => ({
              where: vi.fn(() => ({
                limit: vi.fn().mockResolvedValue([])
              }))
            }))
          };
        }
        return { from: dashboardFrom };
      }
      return providerSelect;
    });

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(selectMock);

    try {
      const sourceRows = await getDashboardRowsForTest(null, "text:claw-source");
      const allRows = await getDashboardRowsForTest(null, null);

      expect(sourceRows[0]?.benchmarkType).toBe("Coding Agent");
      expect(sourceRows[0]?.sourceBenchmarkType).toBe("Agentic");
      expect(sourceRows[0]?.modalities).toEqual(["Text"]);
      expect(sourceRows[0]?.sourceModalities).toEqual(["Agentic"]);
      expect(allRows[0]?.benchmarkType).toBe("Coding Agent");
    } finally {
      dbSelectSpy.mockRestore();
    }
  });

  function createSelectWhereMock(results: unknown[]) {
    const queue = [...results];

    return vi.fn().mockImplementation(() => {
      const nextResult = queue.shift() ?? [];
      const queryPromise = Promise.resolve(nextResult) as Promise<unknown> & {
        limit: (value: number) => Promise<unknown>;
      };

      queryPromise.limit = vi.fn().mockResolvedValue(nextResult);
      return queryPromise;
    });
  }

  test("benchmark 合并时会迁移 benchmark_source_meta 到 target benchmark", async () => {
    const sourceMetaRows = [
      {
        source: "text:legacy-source",
        benchmarkType: "STEM",
        modalities: ["Vision"]
      }
    ];

    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn<(payload: Record<string, unknown>) => { where: typeof updateWhere }>(
      () => ({ where: updateWhere })
    );
    const update = vi.fn(() => ({ set: updateSet }));

    const selectWhere = createSelectWhereMock([
      [{ benchmarkType: "STEM", modalities: ["Vision"] }],
      [{ source: "text:legacy-source" }],
      sourceMetaRows
    ]);
    const selectFrom = vi.fn(() => ({ where: selectWhere }));
    const select = vi.fn(() => ({ from: selectFrom }));

    const onConflictDoNothing = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn(() => ({ onConflictDoNothing }));
    const insert = vi.fn(() => ({ values }));

    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const deleteFn = vi.fn(() => ({ where: deleteWhere }));

    const tx = {
      update,
      select,
      insert,
      delete: deleteFn
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    await mergeEntityForTest({
      entityType: "benchmark",
      sourceId: 101,
      targetId: 202
    });

    expect(values).toHaveBeenCalledWith([
      {
        benchmarkId: 202,
        source: "text:legacy-source",
        benchmarkType: "STEM",
        modalities: ["Vision"]
      }
    ]);
    expect(onConflictDoNothing).toHaveBeenCalledTimes(1);
    expect(deleteFn).toHaveBeenCalledTimes(1);

    transactionSpy.mockRestore();
  });

  test("当 source benchmark 没有 source meta 但有 source value 时，会按 source benchmark 回填 meta", async () => {
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn<(payload: Record<string, unknown>) => { where: typeof updateWhere }>(
      () => ({ where: updateWhere })
    );
    const update = vi.fn(() => ({ set: updateSet }));

    const selectWhere = createSelectWhereMock([
      [{ benchmarkType: "Document & Chart Understanding", modalities: ["Vision"] }],
      [{ source: "text:Seed2.0" }],
      []
    ]);
    const selectFrom = vi.fn(() => ({ where: selectWhere }));
    const select = vi.fn(() => ({ from: selectFrom }));

    const onConflictDoNothing = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn(() => ({ onConflictDoNothing }));
    const insert = vi.fn(() => ({ values }));

    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const deleteFn = vi.fn(() => ({ where: deleteWhere }));

    const tx = {
      update,
      select,
      insert,
      delete: deleteFn
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    await mergeEntityForTest({
      entityType: "benchmark",
      sourceId: 301,
      targetId: 302
    });

    expect(values).toHaveBeenCalledWith([
      {
        benchmarkId: 302,
        source: "text:Seed2.0",
        benchmarkType: "Document & Chart Understanding",
        modalities: ["Vision"]
      }
    ]);
    expect(onConflictDoNothing).toHaveBeenCalledTimes(1);
    expect(deleteFn).not.toHaveBeenCalled();

    transactionSpy.mockRestore();
  });

  test("当 source benchmark 没有 source value 且没有 source meta 时，不会执行 meta 迁移写入", async () => {
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn<(payload: Record<string, unknown>) => { where: typeof updateWhere }>(
      () => ({ where: updateWhere })
    );
    const update = vi.fn(() => ({ set: updateSet }));

    const selectWhere = createSelectWhereMock([
      [{ benchmarkType: "General", modalities: ["Text"] }],
      [],
      []
    ]);
    const selectFrom = vi.fn(() => ({ where: selectWhere }));
    const select = vi.fn(() => ({ from: selectFrom }));

    const onConflictDoNothing = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn(() => ({ onConflictDoNothing }));
    const insert = vi.fn(() => ({ values }));

    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const deleteFn = vi.fn(() => ({ where: deleteWhere }));

    const tx = {
      update,
      select,
      insert,
      delete: deleteFn
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    await mergeEntityForTest({
      entityType: "benchmark",
      sourceId: 401,
      targetId: 402
    });

    expect(values).not.toHaveBeenCalled();
    expect(onConflictDoNothing).not.toHaveBeenCalled();
    expect(deleteFn).not.toHaveBeenCalled();

    transactionSpy.mockRestore();
  });

  test("批量 canonical 重建合并 benchmark 时会迁移 source meta 到 keeper", async () => {
    const allBenchmarks = [
      {
        id: 101,
        benchmarkName: "Bench A",
        benchmarkType: "General",
        modalities: ["Text"],
        mergedIntoBenchmarkId: null
      },
      {
        id: 202,
        benchmarkName: "Bench-A",
        benchmarkType: "General",
        modalities: ["Vision"],
        mergedIntoBenchmarkId: null
      }
    ];

    const dbSelectOrderBy = vi.fn().mockResolvedValue(allBenchmarks);
    const dbSelectFrom = vi.fn(() => ({ orderBy: dbSelectOrderBy }));
    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => ({ from: dbSelectFrom }));

    const execute = vi.fn().mockResolvedValue(undefined);

    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn<(payload: Record<string, unknown>) => { where: typeof updateWhere }>(
      () => ({ where: updateWhere })
    );
    const update = vi.fn(() => ({ set: updateSet }));

    const selectWhere = createSelectWhereMock([
      [{ benchmarkId: 202, source: "text:A" }],
      [{ benchmarkId: 202, source: "text:A", benchmarkType: "Imported Vision", modalities: ["Vision"] }]
    ]);
    const selectFrom = vi.fn(() => ({ where: selectWhere, orderBy: dbSelectOrderBy }));
    const select = vi.fn(() => ({ from: selectFrom }));

    const onConflictDoNothing = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn(() => ({ onConflictDoNothing }));
    const insert = vi.fn(() => ({ values }));

    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const deleteFn = vi.fn(() => ({ where: deleteWhere }));

    const tx = {
      execute,
      update,
      select,
      insert,
      delete: deleteFn
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    const result = await rebuildBenchmarkCanonicalKeysByRuleForTest({
      lowercase: true,
      removeHyphen: true,
      removeSpace: true,
      removeDot: false
    });

    expect(result.mergedCount).toBe(1);
    expect(values).toHaveBeenCalledWith([
      {
        benchmarkId: 101,
        source: "text:A",
        benchmarkType: "Imported Vision",
        modalities: ["Vision"]
      }
    ]);
    expect(onConflictDoNothing).toHaveBeenCalledTimes(1);
    expect(deleteFn).toHaveBeenCalledTimes(1);

    dbSelectSpy.mockRestore();
    transactionSpy.mockRestore();
  });

  test("benchmark 改名命中 source canonical 冲突时，会先给 source 临时避让再更新 target", async () => {
    const dbSelectWhere = createSelectWhereMock([[]]);
    const dbSelectFrom = vi.fn(() => ({ where: dbSelectWhere }));
    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => ({ from: dbSelectFrom }));

    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn<(payload: Record<string, unknown>) => { where: typeof updateWhere }>(
      () => ({ where: updateWhere })
    );
    const update = vi.fn(() => ({ set: updateSet }));

    const selectWhere = createSelectWhereMock([
      [{ benchmarkName: "Tau²-Bench", benchmarkType: "GeneralAgent" }],
      [{ id: 101 }],
      [],
      [{ benchmarkName: "TAU2-Bench", canonicalKey: "tau2bench:generalagent" }],
      [{ benchmarkType: "GeneralAgent", modalities: ["Text"] }],
      [],
      []
    ]);
    const selectFrom = vi.fn(() => ({ where: selectWhere }));
    const select = vi.fn(() => ({ from: selectFrom }));

    const onConflictDoNothing = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn(() => ({ onConflictDoNothing }));
    const insert = vi.fn(() => ({ values }));

    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const deleteFn = vi.fn(() => ({ where: deleteWhere }));

    const tx = {
      update,
      select,
      insert,
      delete: deleteFn
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    await mergeEntityForTest({
      entityType: "benchmark",
      sourceId: 101,
      targetId: 202,
      targetBenchmarkName: "TAU2-Bench"
    });

    const benchmarkRenameCalls = updateSet.mock.calls
      .map((call) => call[0])
      .filter((payload): payload is Record<string, unknown> =>
        Boolean(payload) && typeof payload === "object" && "benchmarkName" in payload
      );

    expect(
      benchmarkRenameCalls.some((payload) =>
        typeof payload.benchmarkName === "string"
        && payload.benchmarkName === "TAU2-Bench"
        && payload.canonicalKey === "tau2bench:generalagent"
      )
    ).toBe(true);

    expect(
      benchmarkRenameCalls.some((payload) =>
        typeof payload.benchmarkName === "string"
        && payload.benchmarkName.includes("#merged-101-")
        && typeof payload.canonicalKey === "string"
        && payload.canonicalKey.includes("#merged-101-")
      )
    ).toBe(true);

    dbSelectSpy.mockRestore();
    transactionSpy.mockRestore();
  });

  test("导入带非 General 分类时会自动把同名 General benchmark 主表升级为该分类，并用 source meta 保留导入分类", async () => {
    const inputText = [
      "Category\tBenchmark\tGPT-5.4",
      "Professional\tOfficeQA Pro\t68.1"
    ].join("\n");

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    const activeBenchmarks = [
      {
        id: 11,
        benchmarkName: "OfficeQA Pro",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "officeqapro:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      }
    ];

    const createdProvider = { id: 1, name: "OpenAI", slug: "openai", createdAt: new Date("2026-04-01T00:00:00.000Z") };
    const createdModel = {
      id: 2,
      providerId: 1,
      modelName: "GPT-5.4",
      modelAlias: null,
      canonicalKey: "gpt54",
      sourceModelId: null,
      mergedIntoModelId: null,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };

    const providerSelectLimit = vi.fn().mockResolvedValue([createdProvider]);
    const providerSelectWhere = vi.fn().mockReturnValue({ limit: providerSelectLimit });
    const providerSelectFrom = vi.fn().mockReturnValue({ where: providerSelectWhere });

    const modelSelectLimit = vi.fn().mockResolvedValue([]);
    const modelSelectWhere = vi.fn().mockReturnValue({ limit: modelSelectLimit });
    const modelSelectFrom = vi.fn().mockReturnValue({ where: modelSelectWhere });

    const txSelect = vi.fn()
      .mockReturnValueOnce({ from: createSelectFromMock(activeBenchmarks) })
      .mockReturnValueOnce({ from: createSelectFromMock([]) })
      .mockReturnValueOnce({ from: providerSelectFrom })
      .mockReturnValueOnce({ from: modelSelectFrom });

    const insertCalls: Array<{ target: string; payload: unknown }> = [];
    const updateCalls: Array<Record<string, unknown>> = [];

    const providerReturning = vi.fn().mockResolvedValue([createdProvider]);
    const providerValues = vi.fn((payload: unknown) => {
      insertCalls.push({ target: "providers", payload });
      return {
        onConflictDoUpdate: vi.fn(() => ({ returning: providerReturning }))
      };
    });

    const modelReturning = vi.fn().mockResolvedValue([createdModel]);
    const modelValues = vi.fn((payload: unknown) => {
      insertCalls.push({ target: "models", payload });
      return { returning: modelReturning };
    });

    const valueRowsInsert = vi.fn((payload: unknown) => {
      insertCalls.push({ target: "benchmark_values", payload });
      return Promise.resolve(undefined);
    });

    const sourceMetaOnConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const sourceMetaValues = vi.fn((payload: unknown) => {
      insertCalls.push({ target: "benchmark_source_meta", payload });
      return { onConflictDoUpdate: sourceMetaOnConflictDoUpdate };
    });

    const txInsert = vi.fn()
      .mockReturnValueOnce({ values: providerValues })
      .mockReturnValueOnce({ values: modelValues })
      .mockReturnValueOnce({ values: valueRowsInsert })
      .mockReturnValueOnce({ values: sourceMetaValues });

    const txUpdate = vi.fn(() => ({
      set: vi.fn((payload: Record<string, unknown>) => {
        updateCalls.push(payload);
        return {
          where: vi.fn(() => ({
            returning: vi.fn().mockResolvedValue([{ ...activeBenchmarks[0], ...payload }])
          }))
        };
      })
    }));

    const tx = {
      select: txSelect,
      insert: txInsert,
      update: txUpdate,
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await importBenchmarkCsvForTest(inputText, "text:unit-test");

      expect(result.inserted).toBe(1);
      expect(insertCalls.some((call) => call.target === "benchmarks")).toBe(false);
      expect(updateCalls).toEqual([
        {
          benchmarkType: "Professional",
          canonicalKey: "officeqapro:professional",
          modalities: ["Text"],
          higherIsBetter: true
        }
      ]);
      expect(valueRowsInsert).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 11
        })
      ]);
      expect(sourceMetaValues).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 11,
          source: "text:unit-test",
          benchmarkType: "Professional"
        })
      ]);
    } finally {
      transactionSpy.mockRestore();
      dbSelectSpy.mockRestore();
    }
  });

  test("导入同名但类别不同的 benchmark 时会复用已有更多记录的同名 benchmark，并保留新 source 类别", async () => {
    const inputText = [
      "Category\tBenchmark\tQwen3.6",
      "STEM\tMMMU-Pro\t72.4"
    ].join("\n");

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    const activeBenchmarks = [
      {
        id: 58,
        benchmarkName: "MMMU-Pro",
        benchmarkType: "STEM and Puzzle",
        unit: "score",
        higherIsBetter: true,
        modalities: ["STEM", "Puzzle"],
        canonicalKey: "mmmupro:stemandpuzzle",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      }
    ];

    const createdProvider = { id: 1, name: "Qwen", slug: "qwen", createdAt: new Date("2026-04-01T00:00:00.000Z") };
    const createdModel = {
      id: 2,
      providerId: 1,
      modelName: "Qwen3.6",
      modelAlias: null,
      canonicalKey: "qwen36",
      sourceModelId: null,
      mergedIntoModelId: null,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };

    const txSelect = vi.fn()
      .mockReturnValueOnce({ from: createSelectFromMock(activeBenchmarks) })
      .mockReturnValueOnce({ from: createSelectFromMock([]) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([createdProvider]) }) }) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([]) }) }) });

    const providerReturning = vi.fn().mockResolvedValue([createdProvider]);
    const modelReturning = vi.fn().mockResolvedValue([createdModel]);
    const valueRowsInsert = vi.fn().mockResolvedValue(undefined);
    const sourceMetaOnConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const sourceMetaValues = vi.fn(() => ({ onConflictDoUpdate: sourceMetaOnConflictDoUpdate }));

    const txInsert = vi.fn()
      .mockReturnValueOnce({ values: vi.fn(() => ({ onConflictDoUpdate: vi.fn(() => ({ returning: providerReturning })) })) })
      .mockReturnValueOnce({ values: vi.fn(() => ({ returning: modelReturning })) })
      .mockReturnValueOnce({ values: valueRowsInsert })
      .mockReturnValueOnce({ values: sourceMetaValues });

    const tx = {
      select: txSelect,
      insert: txInsert,
      update: vi.fn(() => ({ set: vi.fn() })),
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await importBenchmarkCsvForTest(inputText, "text:Qwen3.6");

      expect(result.inserted).toBe(1);
      expect(txInsert).toHaveBeenCalledTimes(4);
      expect(valueRowsInsert).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 58,
          source: "text:Qwen3.6"
        })
      ]);
      expect(sourceMetaValues).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 58,
          source: "text:Qwen3.6",
          benchmarkType: "STEM"
        })
      ]);
    } finally {
      transactionSpy.mockRestore();
      dbSelectSpy.mockRestore();
    }
  });

  test("导入命中已合并 benchmark canonical 时会复用合并目标", async () => {
    const inputText = [
      "Category\tBenchmark\tClaude Opus 4.6",
      "Coding Agent\tSWE-Verified\t80.8"
    ].join("\n");

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    const existingBenchmarks = [
      {
        id: 591,
        benchmarkName: "SWE-bench Verified",
        benchmarkType: "Agentic",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Agentic"],
        canonicalKey: "swebenchverified:agentic",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      },
      {
        id: 674,
        benchmarkName: "SWE Verified",
        benchmarkType: "Coding Agent",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "sweverified:codingagent",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: 591,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      }
    ];

    const createdProvider = { id: 1, name: "Anthropic", slug: "anthropic", createdAt: new Date("2026-04-01T00:00:00.000Z") };
    const createdModel = {
      id: 2,
      providerId: 1,
      modelName: "Claude Opus 4.6",
      modelAlias: null,
      canonicalKey: "claudeopus46",
      sourceModelId: null,
      mergedIntoModelId: null,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };

    const txSelect = vi.fn()
      .mockReturnValueOnce({ from: createSelectFromMock(existingBenchmarks) })
      .mockReturnValueOnce({ from: createSelectFromMock([]) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([createdProvider]) }) }) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([]) }) }) });

    const providerReturning = vi.fn().mockResolvedValue([createdProvider]);
    const modelReturning = vi.fn().mockResolvedValue([createdModel]);
    const valueRowsInsert = vi.fn().mockResolvedValue(undefined);
    const sourceMetaOnConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const sourceMetaValues = vi.fn(() => ({ onConflictDoUpdate: sourceMetaOnConflictDoUpdate }));

    const txInsert = vi.fn()
      .mockReturnValueOnce({ values: vi.fn(() => ({ onConflictDoUpdate: vi.fn(() => ({ returning: providerReturning })) })) })
      .mockReturnValueOnce({ values: vi.fn(() => ({ returning: modelReturning })) })
      .mockReturnValueOnce({ values: valueRowsInsert })
      .mockReturnValueOnce({ values: sourceMetaValues });

    const tx = {
      select: txSelect,
      insert: txInsert,
      update: vi.fn(() => ({ set: vi.fn() })),
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await importBenchmarkCsvForTest(inputText, "text:claude-opus-4.6");

      expect(result.inserted).toBe(1);
      expect(txInsert).toHaveBeenCalledTimes(4);
      expect(valueRowsInsert).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 591,
          source: "text:claude-opus-4.6"
        })
      ]);
      expect(sourceMetaValues).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 591,
          source: "text:claude-opus-4.6",
          benchmarkType: "Coding Agent"
        })
      ]);
    } finally {
      transactionSpy.mockRestore();
      dbSelectSpy.mockRestore();
    }
  });

  test("导入 >100 数值时会自动复用已存在的同名 Elo benchmark", async () => {
    const inputText = [
      "Category\tBenchmark\tGPT-5.4",
      "Professional\tGDPval-AA\t1215"
    ].join("\n");

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    const activeBenchmarks = [
      {
        id: 41,
        benchmarkName: "GDPval-AA",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "gdpvalaa:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      },
      {
        id: 42,
        benchmarkName: "GDPval-AA (Elo)",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "gdpvalaaelo:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      }
    ];

    const createdProvider = { id: 1, name: "OpenAI", slug: "openai", createdAt: new Date("2026-04-01T00:00:00.000Z") };
    const createdModel = {
      id: 2,
      providerId: 1,
      modelName: "GPT-5.4",
      modelAlias: null,
      canonicalKey: "gpt54",
      sourceModelId: null,
      mergedIntoModelId: null,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };

    const txSelect = vi.fn()
      .mockReturnValueOnce({ from: createSelectFromMock(activeBenchmarks) })
      .mockReturnValueOnce({ from: createSelectFromMock([]) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([createdProvider]) }) }) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([]) }) }) });

    const providerReturning = vi.fn().mockResolvedValue([createdProvider]);
    const modelReturning = vi.fn().mockResolvedValue([createdModel]);
    const valueRowsInsert = vi.fn().mockResolvedValue(undefined);
    const sourceMetaOnConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const sourceMetaValues = vi.fn(() => ({ onConflictDoUpdate: sourceMetaOnConflictDoUpdate }));

    const txInsert = vi.fn()
      .mockReturnValueOnce({ values: vi.fn(() => ({ onConflictDoUpdate: vi.fn(() => ({ returning: providerReturning })) })) })
      .mockReturnValueOnce({ values: vi.fn(() => ({ returning: modelReturning })) })
      .mockReturnValueOnce({ values: valueRowsInsert })
      .mockReturnValueOnce({ values: sourceMetaValues });

    const tx = {
      select: txSelect,
      insert: txInsert,
      update: vi.fn(() => ({
        set: vi.fn((payload: Record<string, unknown>) => ({
          where: vi.fn(() => ({
            returning: vi.fn().mockResolvedValue([{ ...activeBenchmarks[1], ...payload }])
          }))
        }))
      })),
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await importBenchmarkCsvForTest(inputText, "text:gdpval-aa");

      expect(result.inserted).toBe(1);
      expect(txInsert).toHaveBeenCalledTimes(4);
      expect(valueRowsInsert).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 42,
          valueRaw: "1215",
          valueNum: "1215",
          source: "text:gdpval-aa"
        })
      ]);
      expect(sourceMetaValues).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 42,
          source: "text:gdpval-aa",
          benchmarkType: "Professional"
        })
      ]);
    } finally {
      transactionSpy.mockRestore();
      dbSelectSpy.mockRestore();
    }
  });

  test("导入 >100 数值时只复用未 merge 的同名 Elo benchmark", async () => {
    const inputText = [
      "Category\tBenchmark\tGPT-5.4",
      "Professional\tGDPval-AA\t1215"
    ].join("\n");

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    const activeBenchmarks = [
      {
        id: 41,
        benchmarkName: "GDPval-AA",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "gdpvalaa:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      },
      {
        id: 40,
        benchmarkName: "GDPval-AA (Elo)",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "gdpvalaaelo:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: 42,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      },
      {
        id: 42,
        benchmarkName: "GDPval-AA (Elo)",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "gdpvalaaelo:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      }
    ];

    const createdProvider = { id: 1, name: "OpenAI", slug: "openai", createdAt: new Date("2026-04-01T00:00:00.000Z") };
    const createdModel = {
      id: 2,
      providerId: 1,
      modelName: "GPT-5.4",
      modelAlias: null,
      canonicalKey: "gpt54",
      sourceModelId: null,
      mergedIntoModelId: null,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };

    const txSelect = vi.fn()
      .mockReturnValueOnce({ from: createSelectFromMock(activeBenchmarks) })
      .mockReturnValueOnce({ from: createSelectFromMock([]) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([createdProvider]) }) }) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([]) }) }) });

    const providerReturning = vi.fn().mockResolvedValue([createdProvider]);
    const modelReturning = vi.fn().mockResolvedValue([createdModel]);
    const valueRowsInsert = vi.fn().mockResolvedValue(undefined);
    const sourceMetaOnConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const sourceMetaValues = vi.fn(() => ({ onConflictDoUpdate: sourceMetaOnConflictDoUpdate }));

    const txInsert = vi.fn()
      .mockReturnValueOnce({ values: vi.fn(() => ({ onConflictDoUpdate: vi.fn(() => ({ returning: providerReturning })) })) })
      .mockReturnValueOnce({ values: vi.fn(() => ({ returning: modelReturning })) })
      .mockReturnValueOnce({ values: valueRowsInsert })
      .mockReturnValueOnce({ values: sourceMetaValues });

    const tx = {
      select: txSelect,
      insert: txInsert,
      update: vi.fn(() => ({
        set: vi.fn((payload: Record<string, unknown>) => ({
          where: vi.fn(() => ({
            returning: vi.fn().mockResolvedValue([{ ...activeBenchmarks[2], ...payload }])
          }))
        }))
      })),
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await importBenchmarkCsvForTest(inputText, "text:gdpval-aa");

      expect(result.inserted).toBe(1);
      expect(txInsert).toHaveBeenCalledTimes(4);
      expect(valueRowsInsert).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 42,
          valueRaw: "1215",
          valueNum: "1215",
          source: "text:gdpval-aa"
        })
      ]);
      expect(sourceMetaValues).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 42,
          source: "text:gdpval-aa",
          benchmarkType: "Professional"
        })
      ]);
    } finally {
      transactionSpy.mockRestore();
      dbSelectSpy.mockRestore();
    }
  });

  test("导入带量级后缀的数值（$1.2M）时不会误路由到同名 Elo benchmark", async () => {
    const inputText = [
      "Category\tBenchmark\tGPT-5.4",
      "Professional\tGDPval-AA\t$1.2M"
    ].join("\n");

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    const activeBenchmarks = [
      {
        id: 41,
        benchmarkName: "GDPval-AA",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "gdpvalaa:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      },
      {
        id: 42,
        benchmarkName: "GDPval-AA (Elo)",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "gdpvalaaelo:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      }
    ];

    const createdProvider = { id: 1, name: "OpenAI", slug: "openai", createdAt: new Date("2026-04-01T00:00:00.000Z") };
    const createdModel = {
      id: 2,
      providerId: 1,
      modelName: "GPT-5.4",
      modelAlias: null,
      canonicalKey: "gpt54",
      sourceModelId: null,
      mergedIntoModelId: null,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };

    const txSelect = vi.fn()
      .mockReturnValueOnce({ from: createSelectFromMock(activeBenchmarks) })
      .mockReturnValueOnce({ from: createSelectFromMock([]) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([createdProvider]) }) }) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([]) }) }) });

    const providerReturning = vi.fn().mockResolvedValue([createdProvider]);
    const modelReturning = vi.fn().mockResolvedValue([createdModel]);
    const valueRowsInsert = vi.fn().mockResolvedValue(undefined);
    const sourceMetaOnConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const sourceMetaValues = vi.fn(() => ({ onConflictDoUpdate: sourceMetaOnConflictDoUpdate }));

    const txInsert = vi.fn()
      .mockReturnValueOnce({ values: vi.fn(() => ({ onConflictDoUpdate: vi.fn(() => ({ returning: providerReturning })) })) })
      .mockReturnValueOnce({ values: vi.fn(() => ({ returning: modelReturning })) })
      .mockReturnValueOnce({ values: valueRowsInsert })
      .mockReturnValueOnce({ values: sourceMetaValues });

    const tx = {
      select: txSelect,
      insert: txInsert,
      update: vi.fn(() => ({
        set: vi.fn((payload: Record<string, unknown>) => ({
          where: vi.fn(() => ({
            returning: vi.fn().mockResolvedValue([{ ...activeBenchmarks[0], ...payload }])
          }))
        }))
      })),
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await importBenchmarkCsvForTest(inputText, "text:gdpval-aa");

      expect(result.inserted).toBe(1);
      expect(valueRowsInsert).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 41,
          valueRaw: "$1.2M",
          valueNum: "1200000",
          source: "text:gdpval-aa"
        })
      ]);
      expect(sourceMetaValues).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 41,
          source: "text:gdpval-aa",
          benchmarkType: "Professional"
        })
      ]);
    } finally {
      transactionSpy.mockRestore();
      dbSelectSpy.mockRestore();
    }
  });

  test("事务内 settings 查询失败会中止导入，不使用默认规则继续写入", async () => {
    const inputText = ["Category\tBenchmark\tGPT-5.4", "Professional\tOfficeQA Pro\t68.1"].join("\n");
    const error = new Error("connect ECONNREFUSED 127.0.0.1:5432");
    const insert = vi.fn();
    const { bumpCacheVersions } = await import("@/lib/cache-versions");
    vi.mocked(bumpCacheVersions).mockClear();
    const transactionSpy = vi.spyOn(dbForTest, "transaction").mockImplementation(async (callback) => callback({
      select: () => ({ from: () => ({ where: () => ({ limit: async () => { throw error; } }) }) }),
      insert
    }));
    await expect(importBenchmarkCsvForTest(inputText, "text:unit-test")).rejects.toBe(error);
    expect(insert).not.toHaveBeenCalled();
    expect(bumpCacheVersions).not.toHaveBeenCalled();
    transactionSpy.mockRestore();
  });

  test("合并 model 时会同步迁移 benchmark_values 的 modelId 并展平下游已合并 model", async () => {
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn(() => ({ where: updateWhere }));
    const update = vi.fn(() => ({ set: updateSet }));

    const tx = {
      update,
      select: vi.fn(() => ({
        from: vi.fn(() => ({ where: vi.fn().mockResolvedValue([]) }))
      })),
      insert: vi.fn(),
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      await mergeEntityForTest({
        entityType: "model",
        sourceId: 10,
        targetId: 20
      });

      expect(updateSet).toHaveBeenCalledWith({ modelId: 20 });
      expect(updateSet).toHaveBeenCalledWith({ mergedIntoModelId: 20 });
      expect(update).toHaveBeenCalledTimes(3);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  test("更新已合并 model 记录时会同步迁移 benchmark_values 并展平下游已合并 model", async () => {
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn(() => ({ where: updateWhere }));
    const update = vi.fn(() => ({ set: updateSet }));

    const tx = {
      update,
      select: vi.fn(() => ({
        from: vi.fn(() => ({ where: vi.fn().mockResolvedValue([]) }))
      })),
      insert: vi.fn(),
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await updateMergedEntityRecordForTest({
        entityType: "model",
        sourceId: 10,
        targetId: 30
      });

      expect(result.ok).toBe(true);
      expect(updateSet).toHaveBeenCalledWith({ modelId: 30 });
      expect(updateSet).toHaveBeenCalledWith({ mergedIntoModelId: 30 });
      expect(update).toHaveBeenCalledTimes(3);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  test("更新已合并 benchmark 记录时会同步迁移 benchmark_values 并展平下游已合并 benchmark", async () => {
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn(() => ({ where: updateWhere }));
    const update = vi.fn(() => ({ set: updateSet }));

    const tx = {
      update,
      select: vi.fn(() => ({
        from: vi.fn(() => ({ where: vi.fn().mockResolvedValue([]) }))
      })),
      insert: vi.fn(),
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await updateMergedEntityRecordForTest({
        entityType: "benchmark",
        sourceId: 10,
        targetId: 30
      });

      expect(result.ok).toBe(true);
      expect(updateSet).toHaveBeenCalledWith({ benchmarkId: 30 });
      expect(updateSet).toHaveBeenCalledWith({ mergedIntoBenchmarkId: 30 });
      expect(update).toHaveBeenCalledTimes(3);
    } finally {
      transactionSpy.mockRestore();
    }
  });

  test("导入已合并 model 时会自动写入合并目标 modelId", async () => {
    const inputText = [
      "Category\tBenchmark\tGPT-Legacy",
      "General\tMMLU\t80.5"
    ].join("\n");

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    const activeBenchmarks = [
      {
        id: 10,
        benchmarkName: "MMLU",
        benchmarkType: "General",
        unit: "%",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "mmlu:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      }
    ];

    const createdProvider = { id: 1, name: "OpenAI", slug: "openai", createdAt: new Date("2026-04-01T00:00:00.000Z") };
    const mergedModel = {
      id: 100,
      providerId: 1,
      modelName: "GPT-Legacy",
      modelAlias: null,
      canonicalKey: "gptlegacy",
      sourceModelId: null,
      mergedIntoModelId: 200,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };
    const targetModel = {
      id: 200,
      providerId: 1,
      modelName: "GPT-Target",
      modelAlias: null,
      canonicalKey: "gpttarget",
      sourceModelId: null,
      mergedIntoModelId: null,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };

    const txSelect = vi.fn()
      .mockReturnValueOnce({ from: createSelectFromMock(activeBenchmarks) })
      .mockReturnValueOnce({ from: createSelectFromMock([mergedModel, targetModel]) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([createdProvider]) }) }) });

    const providerReturning = vi.fn().mockResolvedValue([createdProvider]);
    const valueRowsInsert = vi.fn().mockResolvedValue(undefined);
    const sourceMetaOnConflictDoUpdate = vi.fn().mockResolvedValue(undefined);

    const txInsert = vi.fn()
      .mockReturnValueOnce({ values: vi.fn(() => ({ onConflictDoUpdate: vi.fn(() => ({ returning: providerReturning })) })) })
      .mockReturnValueOnce({ values: valueRowsInsert })
      .mockReturnValueOnce({ values: vi.fn(() => ({ onConflictDoUpdate: sourceMetaOnConflictDoUpdate })) });

    const tx = {
      select: txSelect,
      insert: txInsert,
      update: vi.fn(() => ({ set: vi.fn() })),
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await importBenchmarkCsvForTest(inputText, "text:merged-model-test");

      expect(result.inserted).toBe(1);
      expect(valueRowsInsert).toHaveBeenCalledWith([
        expect.objectContaining({
          modelId: 200,
          benchmarkId: 10,
          valueRaw: "80.5",
          source: "text:merged-model-test"
        })
      ]);
    } finally {
      transactionSpy.mockRestore();
      dbSelectSpy.mockRestore();
    }
  });

  test("无分类导入 General benchmark 时保持 General，且 source_meta 走 onConflictDoNothing 不覆盖既有来源分类", async () => {
    const inputText = [
      "Benchmark\tGPT-5.4",
      "OfficeQA Pro\t68.1"
    ].join("\n");

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    const activeBenchmarks = [
      {
        id: 11,
        benchmarkName: "OfficeQA Pro",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "officeqapro:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      }
    ];

    const createdProvider = { id: 1, name: "OpenAI", slug: "openai", createdAt: new Date("2026-04-01T00:00:00.000Z") };
    const createdModel = {
      id: 2,
      providerId: 1,
      modelName: "GPT-5.4",
      modelAlias: null,
      canonicalKey: "gpt54",
      sourceModelId: null,
      mergedIntoModelId: null,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };

    const txSelect = vi.fn()
      .mockReturnValueOnce({ from: createSelectFromMock(activeBenchmarks) })
      .mockReturnValueOnce({ from: createSelectFromMock([]) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([createdProvider]) }) }) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([]) }) }) });

    const onConflictDoNothing = vi.fn().mockResolvedValue(undefined);
    const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const sourceMetaValues = vi.fn(() => ({ onConflictDoUpdate, onConflictDoNothing }));

    const txInsert = vi.fn()
      .mockReturnValueOnce({ values: vi.fn(() => ({ onConflictDoUpdate: vi.fn(() => ({ returning: vi.fn().mockResolvedValue([createdProvider]) })) })) })
      .mockReturnValueOnce({ values: vi.fn(() => ({ returning: vi.fn().mockResolvedValue([createdModel]) })) })
      .mockReturnValueOnce({ values: vi.fn().mockResolvedValue(undefined) })
      .mockReturnValueOnce({ values: sourceMetaValues });

    const txUpdate = vi.fn();
    const tx = {
      select: txSelect,
      insert: txInsert,
      update: txUpdate,
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await importBenchmarkCsvForTest(inputText, "text:no-category");

      expect(result.inserted).toBe(1);
      expect(txUpdate).not.toHaveBeenCalled();
      expect(sourceMetaValues).toHaveBeenCalledWith([
        {
          benchmarkId: 11,
          source: "text:no-category",
          benchmarkType: "General",
          modalities: ["Text"]
        }
      ]);
      expect(onConflictDoNothing).toHaveBeenCalledTimes(1);
      expect(onConflictDoUpdate).not.toHaveBeenCalled();
    } finally {
      transactionSpy.mockRestore();
      dbSelectSpy.mockRestore();
    }
  });

  test("同批先无分类再带非 General 分类导入时，主表升级并同步更新同批未指定分类来源与模态", async () => {
    const { importStructuredRows } = await import("@/lib/admin-service");

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    const activeBenchmarks = [
      {
        id: 11,
        benchmarkName: "MMMU-Vision",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "mmmuvision:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      }
    ];

    const createdProvider = { id: 1, name: "OpenAI", slug: "openai", createdAt: new Date("2026-04-01T00:00:00.000Z") };
    const createdModel = {
      id: 2,
      providerId: 1,
      modelName: "GPT-5.4",
      modelAlias: null,
      canonicalKey: "gpt54",
      sourceModelId: null,
      mergedIntoModelId: null,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };

    const txSelect = vi.fn()
      .mockReturnValueOnce({ from: createSelectFromMock(activeBenchmarks) })
      .mockReturnValueOnce({ from: createSelectFromMock([]) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([createdProvider]) }) }) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([]) }) }) });

    const sourceMetaPayloads: Array<{ type: "explicit" | "fallback"; rows: unknown }> = [];
    const sourceMetaValues = vi.fn((rows: unknown) => ({
      onConflictDoUpdate: vi.fn(() => {
        sourceMetaPayloads.push({ type: "explicit", rows });
        return Promise.resolve(undefined);
      }),
      onConflictDoNothing: vi.fn(() => {
        sourceMetaPayloads.push({ type: "fallback", rows });
        return Promise.resolve(undefined);
      })
    }));

    const txInsert = vi.fn()
      .mockReturnValueOnce({ values: vi.fn(() => ({ onConflictDoUpdate: vi.fn(() => ({ returning: vi.fn().mockResolvedValue([createdProvider]) })) })) })
      .mockReturnValueOnce({ values: vi.fn(() => ({ returning: vi.fn().mockResolvedValue([createdModel]) })) })
      .mockReturnValueOnce({ values: vi.fn().mockResolvedValue(undefined) })
      .mockReturnValueOnce({ values: sourceMetaValues })
      .mockReturnValueOnce({ values: sourceMetaValues });

    const updateCalls: Array<Record<string, unknown>> = [];
    const txUpdate = vi.fn(() => ({
      set: vi.fn((payload: Record<string, unknown>) => {
        updateCalls.push(payload);
        return {
          where: vi.fn(() => ({
            returning: vi.fn().mockResolvedValue([{ ...activeBenchmarks[0], ...payload }])
          }))
        };
      })
    }));

    const tx = {
      select: txSelect,
      insert: txInsert,
      update: txUpdate,
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await importStructuredRows([
        {
          providerName: "OpenAI",
          modelName: "GPT-5.4",
          benchmarkName: "MMMU-Vision",
          benchmarkType: "General",
          benchmarkTypeProvided: false,
          rawValue: "70.1",
          source: "text:batch-no-cat"
        },
        {
          providerName: "OpenAI",
          modelName: "GPT-5.4",
          benchmarkName: "MMMU-Vision",
          benchmarkType: "Vision",
          benchmarkTypeProvided: true,
          modalities: ["Vision"],
          rawValue: "71.2",
          source: "text:batch-with-cat"
        },
        {
          providerName: "OpenAI",
          modelName: "GPT-5.4",
          benchmarkName: "MMMU-Vision",
          benchmarkType: "General",
          benchmarkTypeProvided: false,
          rawValue: "72.3",
          source: "text:batch-after-upgrade"
        }
      ]);

      expect(result.inserted).toBe(3);
      expect(updateCalls).toEqual([
        {
          benchmarkType: "Vision",
          canonicalKey: "mmmuvision:vision",
          modalities: ["Vision"],
          higherIsBetter: true
        }
      ]);
      expect(sourceMetaPayloads).toEqual([
        {
          type: "explicit",
          rows: [
            {
              benchmarkId: 11,
              source: "text:batch-with-cat",
              benchmarkType: "Vision",
              modalities: ["Vision"]
            }
          ]
        },
        {
          type: "fallback",
          rows: [
            {
              benchmarkId: 11,
              source: "text:batch-no-cat",
              benchmarkType: "Vision",
              modalities: ["Vision"]
            },
            {
              benchmarkId: 11,
              source: "text:batch-after-upgrade",
              benchmarkType: "Vision",
              modalities: ["Vision"]
            }
          ]
        }
      ]);
    } finally {
      transactionSpy.mockRestore();
      dbSelectSpy.mockRestore();
    }
  });

  test("目标 (name, A) 已被已合并记录占用时跳过主表升级，仅通过 source_meta 保留分类 A", async () => {
    const inputText = [
      "Category\tBenchmark\tGPT-5.4",
      "Professional\tOfficeQA Pro\t68.1"
    ].join("\n");

    const dbSelectSpy = vi.spyOn(dbForTest, "select").mockImplementation(() => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    const existingBenchmarks = [
      {
        id: 11,
        benchmarkName: "OfficeQA Pro",
        benchmarkType: "General",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "officeqapro:general",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: null,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      },
      {
        id: 12,
        benchmarkName: "OfficeQA Pro",
        benchmarkType: "Professional",
        unit: "score",
        higherIsBetter: true,
        modalities: ["Text"],
        canonicalKey: "officeqapro:professional",
        sourceBenchmarkId: null,
        mergedIntoBenchmarkId: 11,
        createdAt: new Date("2026-04-01T00:00:00.000Z")
      }
    ];

    const createdProvider = { id: 1, name: "OpenAI", slug: "openai", createdAt: new Date("2026-04-01T00:00:00.000Z") };
    const createdModel = {
      id: 2,
      providerId: 1,
      modelName: "GPT-5.4",
      modelAlias: null,
      canonicalKey: "gpt54",
      sourceModelId: null,
      mergedIntoModelId: null,
      createdAt: new Date("2026-04-01T00:00:00.000Z")
    };

    const txSelect = vi.fn()
      .mockReturnValueOnce({ from: createSelectFromMock(existingBenchmarks) })
      .mockReturnValueOnce({ from: createSelectFromMock([]) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([createdProvider]) }) }) })
      .mockReturnValueOnce({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([]) }) }) });

    const sourceMetaOnConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const sourceMetaValues = vi.fn(() => ({ onConflictDoUpdate: sourceMetaOnConflictDoUpdate }));

    const txInsert = vi.fn()
      .mockReturnValueOnce({ values: vi.fn(() => ({ onConflictDoUpdate: vi.fn(() => ({ returning: vi.fn().mockResolvedValue([createdProvider]) })) })) })
      .mockReturnValueOnce({ values: vi.fn(() => ({ returning: vi.fn().mockResolvedValue([createdModel]) })) })
      .mockReturnValueOnce({ values: vi.fn().mockResolvedValue(undefined) })
      .mockReturnValueOnce({ values: sourceMetaValues });

    const txUpdate = vi.fn();
    const tx = {
      select: txSelect,
      insert: txInsert,
      update: txUpdate,
      delete: vi.fn()
    };

    const transactionSpy = vi
      .spyOn(dbForTest, "transaction")
      .mockImplementation(async (callback: TransactionCallback) => callback(withDefaultRuleRead(tx)));

    try {
      const result = await importBenchmarkCsvForTest(inputText, "text:conflict-guard");

      expect(result.inserted).toBe(1);
      expect(txUpdate).not.toHaveBeenCalled();
      expect(sourceMetaValues).toHaveBeenCalledWith([
        expect.objectContaining({
          benchmarkId: 11,
          source: "text:conflict-guard",
          benchmarkType: "Professional"
        })
      ]);
    } finally {
      transactionSpy.mockRestore();
      dbSelectSpy.mockRestore();
    }
  });
});
