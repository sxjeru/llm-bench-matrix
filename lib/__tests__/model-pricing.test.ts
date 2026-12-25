import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { bumpCacheVersions } from "@/lib/cache-versions";

const dbClientMock = vi.hoisted(() => ({ db: {} as unknown }));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return dbClientMock.db;
  }
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn()
}));

type ActiveModelRow = {
  id: number;
  modelName: string;
  createdAt?: Date;
  sourceModelId: string | null;
  providerName: string;
  providerSlug: string;
  providerConfig: Record<string, unknown>;
};

type ExistingPricingRow = {
  modelId: number;
  manualOverride: boolean;
  sourceProviderId?: string | null;
  sourceModelId?: string | null;
  releaseDate?: string | null;
  inputCost?: string | number | null;
  outputCost?: string | number | null;
  reasoningCost?: string | number | null;
  cacheReadCost?: string | number | null;
  cacheWriteCost?: string | number | null;
  inputAudioCost?: string | number | null;
  outputAudioCost?: string | number | null;
};

type PricingSelectRow = {
  modelId: number;
  modelName: string;
  modelCreatedAt: Date;
  providerName: string;
  source: string;
  sourceProviderId: string | null;
  sourceProviderName: string | null;
  sourceModelId: string | null;
  sourceModelName: string | null;
  releaseDate?: string | null;
  inputCost: string | number | null;
  outputCost: string | number | null;
  reasoningCost: string | number | null;
  cacheReadCost: string | number | null;
  cacheWriteCost: string | number | null;
  inputAudioCost: string | number | null;
  outputAudioCost: string | number | null;
  currency: string;
  unit: string;
  matchConfidence: number;
  matchStatus: string;
  manualOverride: boolean;
  note: string | null;
  lastSyncedAt: Date | null;
  updatedAt: Date;
};

const MODELS_DEV_MAX_BYTES = 8 * 1024 * 1024;

function createDbMock(activeModels: ActiveModelRow[], existingRows: ExistingPricingRow[], pricingRows: PricingSelectRow[] = []) {
  const select = vi.fn((selection?: unknown) => {
    if (selection) {
      return {
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn().mockResolvedValue([])
          })),
          innerJoin: vi.fn(() => ({
            innerJoin: vi.fn(() => ({
              where: vi.fn(() => ({
                orderBy: vi.fn().mockResolvedValue(pricingRows)
              }))
            })),
            where: vi.fn(() => ({
              orderBy: vi.fn().mockResolvedValue(activeModels)
            }))
          }))
        }))
      };
    }

    return {
      from: vi.fn().mockResolvedValue(existingRows)
    };
  });

  let lastBatch: unknown = [];
  const onConflictDoUpdate = vi.fn<
    (config: { set?: Record<string, unknown>; setWhere?: SQL }) =>
      Promise<undefined> & { returning: ReturnType<typeof vi.fn> }
  >(() => {
    const batch = (Array.isArray(lastBatch) ? lastBatch : lastBatch ? [lastBatch] : []) as Array<{ modelId: number }>;
    const returning = vi.fn().mockResolvedValue(batch.map((row) => ({ modelId: row.modelId })));
    return Object.assign(Promise.resolve(undefined), { returning });
  });
  const values = vi.fn((rows?: unknown) => {
    lastBatch = rows ?? [];
    return { onConflictDoUpdate };
  });
  const insert = vi.fn(() => ({ values }));
  // 价格写入统一走事务（批量保存复用同一条路径），事务客户端直接复用同一组 insert mock
  const transaction = vi.fn(async (callback: (tx: { insert: typeof insert }) => Promise<unknown>) =>
    callback({ insert })
  );

  return {
    db: { select, insert, transaction },
    insert,
    values,
    onConflictDoUpdate,
    transaction
  };
}

async function importPricingModule(dbMock: ReturnType<typeof createDbMock>["db"]) {
  dbClientMock.db = dbMock;
  return import("@/lib/model-pricing");
}

function mockModelsDevResponse(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) => (name.toLowerCase() === "content-length" ? JSON.stringify(body).length.toString() : null)
      },
      text: vi.fn().mockResolvedValue(JSON.stringify(body))
    })
  );
}

function mockModelsDevStreamResponse(chunks: Uint8Array[], cancel = vi.fn()) {
  const pendingChunks = [...chunks];

  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: vi.fn().mockReturnValue(null)
      },
      body: new ReadableStream<Uint8Array>({
        pull(controller) {
          const chunk = pendingChunks.shift();
          if (chunk) {
            controller.enqueue(chunk);
          } else {
            controller.close();
          }
        },
        cancel
      }),
      text: vi.fn()
    })
  );

  return { cancel };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("model pricing module", () => {
  test("exports public pricing helpers", async () => {
    const { db } = createDbMock([], []);
    const pricingModule = await importPricingModule(db);

    expect(typeof pricingModule.getModelPricingRows).toBe("function");
    expect(typeof pricingModule.syncModelsDevPricing).toBe("function");
    expect(typeof pricingModule.updateModelPricing).toBe("function");
  });

  test("价格不变但发布日期变化时也只在价格事务内更新一次 pricing 版本", async () => {
    const mock = createDbMock([{
      id: 1, modelName: "GPT-5", sourceModelId: "gpt-5", providerName: "OpenAI", providerSlug: "openai", providerConfig: {}
    }], [{
      modelId: 1, manualOverride: false, inputCost: "1", outputCost: "2",
      releaseDate: "2026-10-01", sourceProviderId: "openai", sourceModelId: "gpt-5"
    }]);
    mockModelsDevResponse({ openai: {
      id: "openai", name: "OpenAI", models: { "gpt-5": {
        id: "gpt-5", name: "GPT-5", release_date: "2026-11-20", cost: { input: 1, output: 2 }
      } }
    } });
    const pricing = await importPricingModule(mock.db);
    const result = await pricing.syncModelsDevPricing();
    expect(result.changedCount).toBe(0);
    expect(mock.values).toHaveBeenCalledWith([expect.objectContaining({ releaseDate: "2026-11-20" })]);
    expect(bumpCacheVersions).toHaveBeenCalledTimes(1);
    expect(bumpCacheVersions).toHaveBeenCalledWith(["pricing"], { insert: mock.insert });
    expect(mock.transaction).toHaveBeenCalledTimes(1);
  });

  test("价格和匹配状态不变时，同步时间变化也应刷新公开和后台价格缓存", async () => {
    const oldTime = "2026-05-01T00:00:00.000Z";
    const pricingRow: PricingSelectRow = {
      modelId: 1,
      modelName: "GPT-5",
      modelCreatedAt: new Date("2026-01-01T00:00:00.000Z"),
      providerName: "OpenAI",
      source: "models.dev",
      sourceProviderId: "openai",
      sourceProviderName: "OpenAI",
      sourceModelId: "gpt-5",
      sourceModelName: "GPT-5",
      releaseDate: "2026-04-01",
      inputCost: "1",
      outputCost: "2",
      reasoningCost: null,
      cacheReadCost: null,
      cacheWriteCost: null,
      inputAudioCost: null,
      outputAudioCost: null,
      currency: "USD",
      unit: "per_1m_tokens",
      matchConfidence: 100,
      matchStatus: "matched",
      manualOverride: false,
      note: "bound-source-model",
      lastSyncedAt: new Date(oldTime),
      updatedAt: new Date(oldTime)
    };
    const mock = createDbMock([{
      id: 1, modelName: "GPT-5", sourceModelId: "gpt-5", providerName: "OpenAI", providerSlug: "openai", providerConfig: {}
    }], [pricingRow], [pricingRow]);
    mockModelsDevResponse({ openai: {
      id: "openai", name: "OpenAI", models: { "gpt-5": {
        id: "gpt-5", name: "GPT-5", release_date: pricingRow.releaseDate, cost: { input: 1, output: 2 }
      } }
    } });
    const pricing = await importPricingModule(mock.db);
    const publicBefore = await pricing.getModelPricingRows();
    const adminBefore = await pricing.getAdminModelPricingRows();
    expect(publicBefore[0]?.lastSyncedAt).toBe(oldTime);
    expect(adminBefore[0]?.lastSyncedAt).toBe(oldTime);

    const result = await pricing.syncModelsDevPricing();
    expect(result.changedCount).toBe(0);
    expect(result.changedModels).toEqual([]);
    expect(mock.values).toHaveBeenCalledWith([expect.objectContaining({
      lastSyncedAt: new Date(result.syncedAt),
      updatedAt: new Date(result.syncedAt)
    })]);
    // 模拟后续查询读取到本次同步已提交的时间戳。
    pricingRow.lastSyncedAt = new Date(result.syncedAt);
    pricingRow.updatedAt = new Date(result.syncedAt);

    const publicAfter = await pricing.getModelPricingRows();
    const adminAfter = await pricing.getAdminModelPricingRows();
    expect(publicAfter).not.toBe(publicBefore);
    expect(adminAfter).not.toBe(adminBefore);
    expect(publicAfter[0]).toMatchObject({ lastSyncedAt: result.syncedAt, updatedAt: result.syncedAt });
    expect(adminAfter[0]).toMatchObject({ lastSyncedAt: result.syncedAt, updatedAt: result.syncedAt });
    expect(bumpCacheVersions).toHaveBeenCalledTimes(1);
    expect(bumpCacheVersions).toHaveBeenCalledWith(["pricing"], { insert: mock.insert });
    expect(mock.transaction).toHaveBeenCalledTimes(1);
  });

  test("没有待同步模型时不写入价格或更新缓存版本", async () => {
    const mock = createDbMock([], []);
    mockModelsDevResponse({});
    const pricing = await importPricingModule(mock.db);

    const result = await pricing.syncModelsDevPricing();

    expect(result.changedCount).toBe(0);
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.transaction).not.toHaveBeenCalled();
    expect(bumpCacheVersions).not.toHaveBeenCalled();
  });

  test("getModelPricingRows 使用进程内缓存并在手动失效后重新读取", async () => {
    const pricingRows: PricingSelectRow[] = [
      {
        modelId: 1,
        modelName: "GPT-4",
        modelCreatedAt: new Date("2026-01-01T00:00:00.000Z"),
        providerName: "OpenAI",
        source: "models.dev",
        sourceProviderId: "openai",
        sourceProviderName: "OpenAI",
        sourceModelId: "gpt-4",
        sourceModelName: "GPT-4",
        inputCost: "1.5",
        outputCost: "2.5",
        reasoningCost: null,
        cacheReadCost: null,
        cacheWriteCost: null,
        inputAudioCost: null,
        outputAudioCost: null,
        currency: "USD",
        unit: "per_1m_tokens",
        matchConfidence: 100,
        matchStatus: "matched",
        manualOverride: false,
        note: null,
        lastSyncedAt: null,
        updatedAt: new Date("2026-05-01T00:00:00.000Z")
      }
    ];
    const { db } = createDbMock([], [], pricingRows);
    const { getModelPricingRows, invalidateModelPricingCaches } = await importPricingModule(db);

    await expect(getModelPricingRows()).resolves.toEqual([
      expect.objectContaining({ modelId: 1, inputCost: 1.5, updatedAt: "2026-05-01T00:00:00.000Z" })
    ]);
    await getModelPricingRows();

    expect(db.select).toHaveBeenCalledTimes(1);

    invalidateModelPricingCaches();
    await getModelPricingRows();

    expect(db.select).toHaveBeenCalledTimes(2);
  });

  test("getAdminModelPricingRows 按模型添加时间（modelCreatedAt）倒序返回", async () => {
    const activeModels: ActiveModelRow[] = [
      // modelId=1: 较早添加的模型，但价格较旧
      { id: 1, modelName: "Older Model", createdAt: new Date("2026-05-01T00:00:00.000Z"), sourceModelId: null, providerName: "OpenAI", providerSlug: "openai", providerConfig: {} },
      // modelId=2: 较早添加，但价格最新（验证排序不受价格更新时间影响）
      { id: 2, modelName: "Newer Model", createdAt: new Date("2026-05-02T00:00:00.000Z"), sourceModelId: null, providerName: "OpenAI", providerSlug: "openai", providerConfig: {} },
      // modelId=3: 最新添加，但无价格记录
      { id: 3, modelName: "Missing Price", createdAt: new Date("2026-05-05T00:00:00.000Z"), sourceModelId: null, providerName: "OpenAI", providerSlug: "openai", providerConfig: {} }
    ];
    const pricingRows: PricingSelectRow[] = [
      {
        modelId: 1,
        modelName: "Older Model",
        modelCreatedAt: new Date("2026-05-01T00:00:00.000Z"),
        providerName: "OpenAI",
        source: "models.dev",
        sourceProviderId: "openai",
        sourceProviderName: "OpenAI",
        sourceModelId: "older-model",
        sourceModelName: "Older Model",
        inputCost: "1",
        outputCost: "2",
        reasoningCost: null,
        cacheReadCost: null,
        cacheWriteCost: null,
        inputAudioCost: null,
        outputAudioCost: null,
        currency: "USD",
        unit: "per_1m_tokens",
        matchConfidence: 100,
        matchStatus: "matched",
        manualOverride: false,
        note: null,
        lastSyncedAt: null,
        updatedAt: new Date("2026-05-10T00:00:00.000Z") // 价格最近更新，但模型是最早添加的
      },
      {
        modelId: 2,
        modelName: "Newer Model",
        modelCreatedAt: new Date("2026-05-02T00:00:00.000Z"),
        providerName: "OpenAI",
        source: "models.dev",
        sourceProviderId: "openai",
        sourceProviderName: "OpenAI",
        sourceModelId: "newer-model",
        sourceModelName: "Newer Model",
        inputCost: "1",
        outputCost: "2",
        reasoningCost: null,
        cacheReadCost: null,
        cacheWriteCost: null,
        inputAudioCost: null,
        outputAudioCost: null,
        currency: "USD",
        unit: "per_1m_tokens",
        matchConfidence: 100,
        matchStatus: "matched",
        manualOverride: false,
        note: null,
        lastSyncedAt: null,
        updatedAt: new Date("2026-05-03T00:00:00.000Z")
      }
    ];
    const { db } = createDbMock(activeModels, [], pricingRows);
    const { getAdminModelPricingRows } = await importPricingModule(db);

    // 期望按 modelCreatedAt 倒序：Missing Price(05-05) > Newer Model(05-02) > Older Model(05-01)
    // 注意：Older Model 的价格最近更新（05-10），但仍应排在最后，因为它是最早被添加的模型
    await expect(getAdminModelPricingRows()).resolves.toMatchObject([
      { modelId: 3, modelCreatedAt: "2026-05-05T00:00:00.000Z" },
      { modelId: 2, modelCreatedAt: "2026-05-02T00:00:00.000Z" },
      { modelId: 1, modelCreatedAt: "2026-05-01T00:00:00.000Z" }
    ]);
  });

  test("updateModelPricing persists validated payload with defaults", async () => {
    const { db, onConflictDoUpdate } = createDbMock([], []);
    const { updateModelPricing } = await importPricingModule(db);

    await updateModelPricing({
      modelId: 1,
      sourceModelId: "gpt-4",
      inputCost: 0.1,
      outputCost: 0.2,
      reasoningCost: null,
      releaseDate: "  2024-05-13  ",
    });

    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);

    const [onConflictArg] = onConflictDoUpdate.mock.calls[0];
    const set = onConflictArg.set;

    expect(set).toEqual(
      expect.objectContaining({
        sourceModelId: "gpt-4",
        inputCost: "0.1",
        outputCost: "0.2",
        reasoningCost: null,
        releaseDate: "2024-05-13",
        source: "manual",
        matchStatus: "manual",
        matchConfidence: 100,
        manualOverride: true,
      })
    );
  });

  test("updateModelPricing preserves omitted fields and clears explicit nulls", async () => {
    const { db, onConflictDoUpdate } = createDbMock([], []);
    const { updateModelPricing } = await importPricingModule(db);

    await updateModelPricing({
      modelId: 3,
      inputCost: undefined,
      outputCost: null,
      sourceProviderId: undefined,
      sourceModelId: "gpt-4.1",
      note: null,
      releaseDate: null,
      manualOverride: false,
    });

    const [onConflictArg] = onConflictDoUpdate.mock.calls[0];
    const set = onConflictArg.set;

    expect(set).toEqual(
      expect.objectContaining({
        outputCost: null,
        sourceModelId: "gpt-4.1",
        note: null,
        releaseDate: null,
        source: "models.dev",
        matchStatus: "matched",
        matchConfidence: 0,
        manualOverride: false,
      })
    );
    expect(set).not.toHaveProperty("inputCost");
    expect(set).not.toHaveProperty("sourceProviderId");
  });

  test("updateModelPricing rejects invalid inputs with zod errors", async () => {
    const { db } = createDbMock([], []);
    const { updateModelPricing } = await importPricingModule(db);
    const { ZodError } = await import("zod");

    await expect(
      updateModelPricing({
        modelId: 0,
        inputCost: 0.1,
      })
    ).rejects.toBeInstanceOf(ZodError);

    await expect(
      updateModelPricing({
        modelId: 1,
        inputCost: -0.1,
      })
    ).rejects.toBeInstanceOf(ZodError);

    await expect(
      updateModelPricing({
        modelId: 1,
        outputCost: -0.2,
      })
    ).rejects.toBeInstanceOf(ZodError);
  });

  test("updateModelPricingBatch upserts every entry inside one transaction", async () => {
    const { db, onConflictDoUpdate, transaction } = createDbMock([], []);
    const { updateModelPricingBatch } = await importPricingModule(db);

    const result = await updateModelPricingBatch([
      { modelId: 1, inputCost: 0.1 },
      { modelId: 2, outputCost: 0.2 }
    ]);

    expect(result).toEqual({ updatedCount: 2 });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(onConflictDoUpdate).toHaveBeenCalledTimes(2);

    const sets = onConflictDoUpdate.mock.calls.map(([arg]) => arg.set);
    expect(sets[0]).toEqual(expect.objectContaining({ inputCost: "0.1" }));
    expect(sets[1]).toEqual(expect.objectContaining({ outputCost: "0.2" }));
  });

  test("updateModelPricingBatch rejects the whole batch when one entry is invalid", async () => {
    const { db, onConflictDoUpdate, transaction } = createDbMock([], []);
    const { updateModelPricingBatch } = await importPricingModule(db);

    await expect(
      updateModelPricingBatch([
        { modelId: 1, inputCost: 0.1 },
        { modelId: 7, inputCost: -1 }
      ])
    ).rejects.toThrow(/模型 #7/);

    // 校验在写库之前完成，合法的那条也不应落库
    expect(transaction).not.toHaveBeenCalled();
    expect(onConflictDoUpdate).not.toHaveBeenCalled();
  });

  test("updateModelPricingBatch keeps the last entry when a modelId repeats", async () => {
    const { db, onConflictDoUpdate } = createDbMock([], []);
    const { updateModelPricingBatch } = await importPricingModule(db);

    const result = await updateModelPricingBatch([
      { modelId: 1, inputCost: 0.1 },
      { modelId: 1, inputCost: 0.9 }
    ]);

    expect(result).toEqual({ updatedCount: 1 });
    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
    expect(onConflictDoUpdate.mock.calls[0][0].set).toEqual(expect.objectContaining({ inputCost: "0.9" }));
  });

  test("updateModelPricingBatch skips the database entirely for an empty list", async () => {
    const { db, transaction } = createDbMock([], []);
    const { updateModelPricingBatch } = await importPricingModule(db);

    await expect(updateModelPricingBatch([])).resolves.toEqual({ updatedCount: 0 });
    expect(transaction).not.toHaveBeenCalled();
  });

  test("updateModelPricing respects explicit overrides for matchStatus and manualOverride", async () => {
    const { db, onConflictDoUpdate } = createDbMock([], []);
    const { updateModelPricing } = await importPricingModule(db);

    await updateModelPricing({
      modelId: 2,
      sourceModelId: "gpt-4-32k",
      inputCost: 0.3,
      outputCost: 0.4,
      matchStatus: "matched",
      manualOverride: false,
    });

    const [onConflictArg] = onConflictDoUpdate.mock.calls[0];
    const set = onConflictArg.set;

    expect(set).toEqual(
      expect.objectContaining({
        sourceModelId: "gpt-4-32k",
        inputCost: "0.3",
        outputCost: "0.4",
        source: "models.dev",
        matchStatus: "matched",
        matchConfidence: 0,
        manualOverride: false,
      })
    );
  });


  test("syncModelsDevPricing 应将禁用价格匹配的 provider 标记为 ignored 并清空旧匹配", async () => {
    const { db, values, onConflictDoUpdate } = createDbMock(
      [
        {
          id: 1,
          modelName: "GPT-4.1",
          sourceModelId: null,
          providerName: "OpenAI",
          providerSlug: "openai",
          providerConfig: { pricing: { disabled: true } }
        }
      ],
      [{ modelId: 1, manualOverride: false }]
    );
    mockModelsDevResponse({});

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        matchStatus: "ignored",
        sourceProviderId: null,
        sourceModelId: null,
        inputCost: null,
        outputCost: null,
        note: "provider-pricing-disabled"
      })
    ]);
    expect(result.matchedCount).toBe(0);
    expect(result.unmatchedCount).toBe(0);
    expect(result.skippedManualCount).toBe(0);
  });

  test("syncModelsDevPricing 在找不到匹配时应回写 unmatched 以清理陈旧价格", async () => {
    const { db, values, onConflictDoUpdate } = createDbMock(
      [
        {
          id: 2,
          modelName: "Unknown Model",
          sourceModelId: null,
          providerName: "OpenAI",
          providerSlug: "openai",
          providerConfig: {}
        }
      ],
      [{ modelId: 2, manualOverride: false }]
    );
    mockModelsDevResponse({});

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        matchStatus: "unmatched",
        matchConfidence: 0,
        sourceProviderId: null,
        sourceModelId: null,
        inputCost: null,
        outputCost: null,
        note: "no-match"
      })
    ]);
    expect(result.matchedCount).toBe(0);
    expect(result.unmatchedCount).toBe(1);
    expect(result.skippedManualCount).toBe(0);
  });

  test("syncModelsDevPricing 首次同步禁用价格匹配的 provider 时，即使没有 prior data 也应写入 ignored", async () => {
    const { db, values, onConflictDoUpdate } = createDbMock(
      [
        {
          id: 3,
          modelName: "GPT-4.2",
          sourceModelId: null,
          providerName: "OpenAI",
          providerSlug: "openai",
          providerConfig: { pricing: { disabled: true } }
        }
      ],
      [] // empty prior data
    );
    mockModelsDevResponse({});

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        matchStatus: "ignored",
        note: "provider-pricing-disabled"
      })
    ]);
    expect(result.matchedCount).toBe(0);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 首次同步找不到匹配时，即使没有 prior data 也应写入 unmatched", async () => {
    const { db, values, onConflictDoUpdate } = createDbMock(
      [
        {
          id: 4,
          modelName: "Unknown Model 2",
          sourceModelId: null,
          providerName: "OpenAI",
          providerSlug: "openai",
          providerConfig: {}
        }
      ],
      [] // empty prior data
    );
    mockModelsDevResponse({});

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        matchStatus: "unmatched",
        note: "no-match"
      })
    ]);
    expect(result.matchedCount).toBe(0);
    expect(result.unmatchedCount).toBe(1);
  });

  test("syncModelsDevPricing 批量 upsert 非手动覆盖的同步结果", async () => {
    const { db, values, onConflictDoUpdate } = createDbMock(
      [
        {
          id: 6,
          modelName: "GPT-4",
          sourceModelId: "gpt-4",
          providerName: "OpenAI",
          providerSlug: "openai",
          providerConfig: {}
        },
        {
          id: 7,
          modelName: "Unknown Model",
          sourceModelId: null,
          providerName: "OpenAI",
          providerSlug: "openai",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4": {
            id: "gpt-4",
            name: "GPT-4",
            release_date: "2023-03-14",
            cost: {
              input: 30,
              output: 60,
              cache_read: 3
            }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(db.insert).toHaveBeenCalledTimes(1);
    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 6,
        sourceProviderId: "openai",
        sourceModelId: "gpt-4",
        releaseDate: "2023-03-14",
        inputCost: "30",
        outputCost: "60",
        cacheReadCost: "3",
        matchStatus: "matched"
      }),
      expect.objectContaining({
        modelId: 7,
        sourceProviderId: null,
        sourceModelId: null,
        releaseDate: null,
        inputCost: null,
        outputCost: null,
        matchStatus: "unmatched",
        note: "no-match"
      })
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(1);
    expect(result.skippedManualCount).toBe(0);
    // 首次匹配到价格算作变动；首次 unmatched 且无旧价格不算变动
    expect(result.changedCount).toBe(1);
    expect(result.changedModels).toEqual(["GPT-4"]);
  });

  test("syncModelsDevPricing 应统计相对旧价格真正发生变化的模型", async () => {
    const { db } = createDbMock(
      [
        {
          id: 101,
          modelName: "Changed Model",
          sourceModelId: "changed-model",
          providerName: "OpenAI",
          providerSlug: "openai",
          providerConfig: {}
        },
        {
          id: 102,
          modelName: "Unchanged Model",
          sourceModelId: "unchanged-model",
          providerName: "OpenAI",
          providerSlug: "openai",
          providerConfig: {}
        },
        {
          id: 103,
          modelName: "Cleared Model",
          sourceModelId: null,
          providerName: "OpenAI",
          providerSlug: "openai",
          providerConfig: {}
        }
      ],
      [
        {
          modelId: 101,
          manualOverride: false,
          inputCost: "1",
          outputCost: "2",
          cacheReadCost: null
        },
        {
          modelId: 102,
          manualOverride: false,
          inputCost: "3",
          outputCost: "4",
          cacheReadCost: "0.5"
        },
        {
          modelId: 103,
          manualOverride: false,
          inputCost: "9",
          outputCost: "8",
          cacheReadCost: "1"
        }
      ]
    );

    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "changed-model": {
            id: "changed-model",
            name: "Changed Model",
            cost: { input: 1.5, output: 2, cache_read: 0.1 }
          },
          "unchanged-model": {
            id: "unchanged-model",
            name: "Unchanged Model",
            cost: { input: 3, output: 4, cache_read: 0.5 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(result.matchedCount).toBe(2);
    expect(result.unmatchedCount).toBe(1);
    expect(result.changedCount).toBe(2);
    expect(result.changedModels).toEqual(["Changed Model", "Cleared Model"]);
  });

  test("syncModelsDevPricing 支持分块读取 models.dev 响应", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 8,
          modelName: "GPT-4",
          sourceModelId: "gpt-4",
          providerName: "OpenAI",
          providerSlug: "openai",
          providerConfig: {}
        }
      ],
      []
    );
    const encoder = new TextEncoder();
    const bytes = encoder.encode(JSON.stringify({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4": {
            id: "gpt-4",
            name: "GPT-4",
            cost: {
              input: 30,
              output: 60
            }
          }
        }
      }
    }));
    mockModelsDevStreamResponse([
      bytes.slice(0, 12),
      bytes.slice(12, 48),
      bytes.slice(48)
    ]);

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 8,
        sourceProviderId: "openai",
        sourceModelId: "gpt-4",
        matchStatus: "matched"
      })
    ]);
    expect(result.matchedCount).toBe(1);
  });

  test("syncModelsDevPricing 在多个全局模型候选时使用 provider 信息消歧", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 9,
          modelName: "Claude Opus 4.6",
          sourceModelId: null,
          providerName: "Claude",
          providerSlug: "claude",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      openrouter: {
        id: "openrouter",
        name: "OpenRouter",
        models: {
          "anthropic/claude-opus-4.6": {
            id: "anthropic/claude-opus-4.6",
            name: "Claude Opus 4.6",
            cost: { input: 5.5, output: 27.5 }
          }
        }
      },
      anthropic: {
        id: "anthropic",
        name: "Anthropic",
        models: {
          "claude-opus-4-6": {
            id: "claude-opus-4-6",
            name: "Claude Opus 4.6",
            cost: { input: 5, output: 25, cache_read: 0.5 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 9,
        sourceProviderId: "anthropic",
        sourceModelId: "claude-opus-4-6",
        inputCost: "5",
        outputCost: "25",
        cacheReadCost: "0.5",
        matchStatus: "matched",
        note: "normalized-model-name-provider-disambiguated"
      })
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 匹配价格时忽略模型末尾变体标记和括号内容", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 10,
          modelName: "Foo Bar-think",
          sourceModelId: null,
          providerName: "Test",
          providerSlug: "test",
          providerConfig: {}
        },
        {
          id: 11,
          modelName: "Foo Bar-no-think",
          sourceModelId: null,
          providerName: "Test",
          providerSlug: "test",
          providerConfig: {}
        },
        {
          id: 12,
          modelName: "Foo Bar-non-think",
          sourceModelId: null,
          providerName: "Test",
          providerSlug: "test",
          providerConfig: {}
        },
        {
          id: 13,
          modelName: "Foo Bar-nothink",
          sourceModelId: null,
          providerName: "Test",
          providerSlug: "test",
          providerConfig: {}
        },
        {
          id: 14,
          modelName: "Foo Bar-nonthink",
          sourceModelId: null,
          providerName: "Test",
          providerSlug: "test",
          providerConfig: {}
        },
        {
          id: 15,
          modelName: "Foo Bar high",
          sourceModelId: null,
          providerName: "Test",
          providerSlug: "test",
          providerConfig: {}
        },
        {
          id: 16,
          modelName: "Foo Bar max (preview)",
          sourceModelId: null,
          providerName: "Test",
          providerSlug: "test",
          providerConfig: {}
        },
        {
          id: 17,
          modelName: "Foo Bar（fast）",
          sourceModelId: null,
          providerName: "Test",
          providerSlug: "test",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      test: {
        id: "test",
        name: "Test",
        models: {
          "foo-bar": {
            id: "foo-bar",
            name: "Foo Bar",
            cost: { input: 1, output: 2 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      10,
      11,
      12,
      13,
      14,
      15,
      16,
      17
    ].map((modelId) => expect.objectContaining({
      modelId,
      sourceProviderId: "test",
      sourceModelId: "foo-bar",
      inputCost: "1",
      outputCost: "2",
      matchStatus: "matched",
      note: "normalized-model-variant"
    })));
    expect(result.matchedCount).toBe(8);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 将 DeepSeek-V3.2-nothink 回退匹配到 DeepSeek-V3.2", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 18,
          modelName: "DeepSeek-V3.2-nothink",
          sourceModelId: null,
          providerName: "DeepSeek",
          providerSlug: "deepseek",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      deepseek: {
        id: "deepseek",
        name: "DeepSeek",
        models: {
          "deepseek-v3.2": {
            id: "deepseek-v3.2",
            name: "DeepSeek V3.2",
            cost: { input: 0.27, output: 0.42 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 18,
        sourceProviderId: "deepseek",
        sourceModelId: "deepseek-v3.2",
        inputCost: "0.27",
        outputCost: "0.42",
        matchStatus: "matched",
        note: "normalized-model-variant"
      })
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 规范化模型名时保留点号", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 20,
          modelName: "Foo-4.1",
          sourceModelId: null,
          providerName: "Test",
          providerSlug: "test",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      test: {
        id: "test",
        name: "Test",
        models: {
          "foo-4-1": {
            id: "foo-4-1",
            name: "Foo 4 1",
            cost: { input: 1, output: 2 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 20,
        sourceProviderId: null,
        sourceModelId: null,
        matchStatus: "unmatched",
        note: "no-match"
      })
    ]);
    expect(result.matchedCount).toBe(0);
    expect(result.unmatchedCount).toBe(1);
  });

  test("syncModelsDevPricing 匹配上游 model id 时忽略斜杠前缀", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 21,
          modelName: "Claude Opus 4.6",
          sourceModelId: null,
          providerName: "Anthropic",
          providerSlug: "anthropic",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      anthropic: {
        id: "anthropic",
        name: "Anthropic",
        models: {
          "anthropic/claude-opus-4.6": {
            id: "anthropic/claude-opus-4.6",
            cost: { input: 5, output: 25 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 21,
        sourceProviderId: "anthropic",
        sourceModelId: "anthropic/claude-opus-4.6",
        inputCost: "5",
        outputCost: "25",
        matchStatus: "matched",
        note: "normalized-model-name"
      })
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 匹配上游 name 时忽略冒号和斜杠前缀", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 22,
          modelName: "Llama 3.1 8B",
          sourceModelId: null,
          providerName: "Meta",
          providerSlug: "meta",
          providerConfig: {}
        },
        {
          id: 23,
          modelName: "Llama 3.2 8B",
          sourceModelId: null,
          providerName: "Meta",
          providerSlug: "meta",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      meta: {
        id: "meta",
        name: "Meta",
        models: {
          "meta-llama-31-8b": {
            id: "meta-llama-31-8b",
            name: "Meta: Llama 3.1 8B",
            cost: { input: 1, output: 2 }
          },
          "meta-llama-32-8b": {
            id: "meta-llama-32-8b",
            name: "Meta/Llama 3.2 8B",
            cost: { input: 3, output: 4 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 22,
        sourceProviderId: "meta",
        sourceModelId: "meta-llama-31-8b",
        inputCost: "1",
        outputCost: "2",
        matchStatus: "matched",
        note: "normalized-model-name"
      }),
      expect.objectContaining({
        modelId: 23,
        sourceProviderId: "meta",
        sourceModelId: "meta-llama-32-8b",
        inputCost: "3",
        outputCost: "4",
        matchStatus: "matched",
        note: "normalized-model-name"
      })
    ]);
    expect(result.matchedCount).toBe(2);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 完整匹配无结果时使用最大包含模糊匹配", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 24,
          modelName: "Qwen 3 Coder 480B A35B Instruct",
          sourceModelId: null,
          providerName: "Alibaba",
          providerSlug: "alibaba",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      alibaba: {
        id: "alibaba",
        name: "Alibaba",
        models: {
          qwen3: {
            id: "qwen3",
            name: "Qwen 3",
            cost: { input: 0.2, output: 0.8 }
          },
          "qwen3-coder": {
            id: "qwen3-coder",
            name: "Qwen 3 Coder",
            cost: { input: 0.3, output: 1.2 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 24,
        sourceProviderId: "alibaba",
        sourceModelId: "qwen3-coder",
        inputCost: "0.3",
        outputCost: "1.2",
        matchStatus: "matched",
        matchConfidence: 70,
        note: "fuzzy-model-name"
      })
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 模糊候选无法唯一消歧时使用所有模糊候选的众数价格", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 25,
          modelName: "Gemini-3-Pro",
          sourceModelId: null,
          providerName: "Unknown Proxy",
          providerSlug: "unknown-proxy",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      providerA: {
        id: "provider-a",
        name: "Provider A",
        models: {
          "google/gemini-3-pro-preview": {
            id: "google/gemini-3-pro-preview",
            name: "Gemini 3 Pro Preview",
            cost: { input: 2, output: 12, cache_read: 0.2 }
          }
        }
      },
      providerB: {
        id: "provider-b",
        name: "Provider B",
        models: {
          "google/gemini-3-pro-preview": {
            id: "google/gemini-3-pro-preview",
            name: "Gemini 3 Pro Preview",
            cost: { input: 3, output: 15, cache_read: 0.3 }
          }
        }
      },
      providerC: {
        id: "provider-c",
        name: "Provider C",
        models: {
          "google/gemini-3-pro-image-preview": {
            id: "google/gemini-3-pro-image-preview",
            name: "Gemini 3 Pro Image Preview",
            cost: { input: 2, output: 12, cache_read: 0.2 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 25,
        sourceProviderId: "provider-a",
        sourceModelId: "google/gemini-3-pro-preview",
        inputCost: "2",
        outputCost: "12",
        cacheReadCost: "0.2",
        matchStatus: "matched",
        matchConfidence: 70,
        note: "global-price-mode"
      })
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 精确候选无法消歧时仍使用模糊候选众数价格", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 26,
          modelName: "Gemini-3-Pro",
          sourceModelId: null,
          providerName: "Unknown Proxy",
          providerSlug: "unknown-proxy",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      providerA: {
        id: "provider-a",
        name: "Provider A",
        models: {
          "legacy/gemini-3-pro": {
            id: "legacy/gemini-3-pro",
            name: "Gemini 3 Pro Legacy",
            cost: { input: 7, output: 8 }
          }
        }
      },
      providerB: {
        id: "provider-b",
        name: "Provider B",
        models: {
          "alt/gemini-3-pro": {
            id: "alt/gemini-3-pro",
            name: "Gemini 3 Pro Alternate",
            cost: { input: 9, output: 10 }
          }
        }
      },
      providerC: {
        id: "provider-c",
        name: "Provider C",
        models: {
          "google/gemini-3-pro-preview": {
            id: "google/gemini-3-pro-preview",
            name: "Gemini 3 Pro Preview",
            cost: { input: 2, output: 12, cache_read: 0.2 }
          }
        }
      },
      providerD: {
        id: "provider-d",
        name: "Provider D",
        models: {
          "google/gemini-3-pro-preview-thinking": {
            id: "google/gemini-3-pro-preview-thinking",
            name: "Gemini 3 Pro Thinking",
            cost: { input: 2, output: 12, cache_read: 0.2 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 26,
        sourceProviderId: "provider-c",
        sourceModelId: "google/gemini-3-pro-preview",
        inputCost: "2",
        outputCost: "12",
        cacheReadCost: "0.2",
        matchStatus: "matched",
        matchConfidence: 70,
        note: "global-price-mode"
      })
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 在无匹配 provider 时使用其他 provider 的众数价格", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 10,
          modelName: "Shared Model",
          sourceModelId: "shared-model",
          providerName: "Unknown Proxy",
          providerSlug: "unknown-proxy",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      providerA: {
        id: "provider-a",
        name: "Provider A",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            cost: { input: 1, output: 2, cache_read: 0.1 }
          }
        }
      },
      providerB: {
        id: "provider-b",
        name: "Provider B",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            cost: { input: 1, output: 2, cache_read: 0.1 }
          }
        }
      },
      providerC: {
        id: "provider-c",
        name: "Provider C",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            cost: { input: 3, output: 6, cache_read: 0.3 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 10,
        sourceProviderId: "provider-a",
        sourceModelId: "shared-model",
        inputCost: "1",
        outputCost: "2",
        cacheReadCost: "0.1",
        matchStatus: "matched",
        note: "global-price-mode"
      })
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 对多个候选记录的发布日期取众数", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 27,
          modelName: "Shared Model",
          sourceModelId: null,
          providerName: "Unknown Proxy",
          providerSlug: "unknown-proxy",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      providerA: {
        id: "provider-a",
        name: "Provider A",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            release_date: "2025-01-15",
            cost: { input: 1, output: 2 }
          }
        }
      },
      providerB: {
        id: "provider-b",
        name: "Provider B",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            release_date: "2025-01-15",
            cost: { input: 1, output: 2 }
          }
        }
      },
      providerC: {
        id: "provider-c",
        name: "Provider C",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            release_date: "2025-02-20",
            cost: { input: 3, output: 6 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 27,
        sourceProviderId: "provider-a",
        sourceModelId: "shared-model",
        releaseDate: "2025-01-15"
      })
    ]);
  });

  test("syncModelsDevPricing 供方决定价格时，发布日期仍取全局候选众数", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 29,
          modelName: "Shared Model",
          sourceModelId: null,
          providerName: "Provider A",
          providerSlug: "provider-a",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      providerA: {
        id: "provider-a",
        name: "Provider A",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            release_date: "2025-01-15",
            cost: { input: 1, output: 2 }
          }
        }
      },
      providerB: {
        id: "provider-b",
        name: "Provider B",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            release_date: "2025-02-20",
            cost: { input: 3, output: 6 }
          }
        }
      },
      providerC: {
        id: "provider-c",
        name: "Provider C",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            release_date: "2025-02-20",
            cost: { input: 3, output: 6 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 29,
        sourceProviderId: "provider-a",
        sourceModelId: "shared-model",
        inputCost: "1",
        outputCost: "2",
        releaseDate: "2025-02-20"
      })
    ]);
  });

  test("syncModelsDevPricing 已有绑定时也用同模型候选日期众数", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 28,
          modelName: "Shared Model",
          sourceModelId: null,
          providerName: "Provider A",
          providerSlug: "provider-a",
          providerConfig: {}
        }
      ],
      [
        {
          modelId: 28,
          manualOverride: false,
          sourceProviderId: "provider-a",
          sourceModelId: "shared-model",
          releaseDate: "2024-12-31"
        }
      ]
    );

    mockModelsDevResponse({
      providerA: {
        id: "provider-a",
        name: "Provider A",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            release_date: "2025-01-15",
            cost: { input: 1, output: 2 }
          }
        }
      },
      providerB: {
        id: "provider-b",
        name: "Provider B",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            release_date: "2025-01-15",
            cost: { input: 1, output: 2 }
          }
        }
      },
      providerC: {
        id: "provider-c",
        name: "Provider C",
        models: {
          "shared-model": {
            id: "shared-model",
            name: "Shared Model",
            release_date: "2025-02-20",
            cost: { input: 3, output: 6 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 28,
        sourceProviderId: "provider-a",
        sourceModelId: "shared-model",
        releaseDate: "2025-01-15"
      })
    ]);
  });

  test("syncModelsDevPricing 在无合适 provider 时使用所有同名模型的众数价格", async () => {
    const { db, values } = createDbMock(
      [
        {
          id: 19,
          modelName: "GLM-4.7",
          sourceModelId: null,
          providerName: "GLM",
          providerSlug: "glm",
          providerConfig: {}
        }
      ],
      []
    );

    mockModelsDevResponse({
      zai: {
        id: "zai",
        name: "Z AI",
        models: {
          "glm-4.7": {
            id: "glm-4.7",
            name: "GLM-4.7",
            cost: { input: 0.6, output: 2.2, cache_read: 0.11, cache_write: 0 }
          },
          "z-ai/glm-4.7": {
            id: "z-ai/glm-4.7",
            name: "GLM-4.7",
            cost: { input: 0.6, output: 2.2, cache_read: 0.11, cache_write: 0 }
          }
        }
      },
      deepinfra: {
        id: "deepinfra",
        name: "DeepInfra",
        models: {
          "zai-org/GLM-4.7": {
            id: "zai-org/GLM-4.7",
            name: "GLM-4.7",
            cost: { input: 0.43, output: 1.75, cache_read: 0.08 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 19,
        sourceProviderId: "zai",
        sourceModelId: "glm-4.7",
        inputCost: "0.6",
        outputCost: "2.2",
        cacheReadCost: "0.11",
        cacheWriteCost: "0",
        matchStatus: "matched",
        note: "global-price-mode"
      })
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 在无 content-length 的流式响应超限时取消读取", async () => {
    const { db } = createDbMock([], []);
    const cancel = vi.fn();
    const releaseLock = vi.fn();
    const read = vi
      .fn()
      .mockResolvedValueOnce({ done: false, value: new Uint8Array(MODELS_DEV_MAX_BYTES) })
      .mockResolvedValueOnce({ done: false, value: new Uint8Array(1) });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: {
          get: vi.fn().mockReturnValue(null)
        },
        body: {
          getReader: vi.fn().mockReturnValue({ read, cancel, releaseLock })
        },
        text: vi.fn()
      })
    );

    const pricingModule = await importPricingModule(db);

    await expect(pricingModule.syncModelsDevPricing()).rejects.toThrow("models.dev 响应过大");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
    expect(db.insert).not.toHaveBeenCalled();
  });

  test("syncModelsDevPricing skips manualOverride rows and increments skippedManualCount", async () => {
    const activeModels = [
      {
        id: 5,
        modelName: "GPT-4",
        sourceModelId: "gpt-4",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      }
    ];
    const existingRows = [
      {
        modelId: 5,
        manualOverride: true
      }
    ];

    const { db } = createDbMock(activeModels, existingRows);

    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4": {
            id: "gpt-4",
            name: "GPT-4",
            cost: {
              input: 30,
              output: 60
            }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(db.insert).not.toHaveBeenCalled();
    expect(bumpCacheVersions).not.toHaveBeenCalled();
    expect(result.skippedManualCount).toBe(1);
    expect(result.matchedCount).toBe(0);
    expect(result.unmatchedCount).toBe(0);
  });

  test("syncModelsDevPricing 标为手动但价格与上游一致时，应取消手动并转为跟踪上游", async () => {
    const activeModels = [
      {
        id: 5,
        modelName: "GPT-4",
        sourceModelId: "gpt-4",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      }
    ];
    const existingRows = [
      {
        modelId: 5,
        manualOverride: true,
        inputCost: 30,
        outputCost: 60,
        reasoningCost: null,
        cacheReadCost: null,
        cacheWriteCost: null,
        inputAudioCost: null,
        outputAudioCost: null,
        releaseDate: "2023-03-14",
        sourceProviderId: "openai",
        sourceModelId: "gpt-4"
      }
    ];

    const { db, values, onConflictDoUpdate } = createDbMock(activeModels, existingRows);

    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4": {
            id: "gpt-4",
            name: "GPT-4",
            release_date: "2023-03-14",
            cost: {
              input: 30,
              output: 60
            }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 5,
        manualOverride: false,
        matchStatus: "matched",
        source: "models.dev",
        inputCost: "30",
        outputCost: "60",
        releaseDate: "2023-03-14"
      })
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.skippedManualCount).toBe(0);
  });

  test("syncModelsDevPricing 手动覆盖条目且价格与上游不一致时，若日期为空应抓取上游 release_date 填充且保持手动覆盖和手动价格", async () => {
    const activeModels = [
      {
        id: 5,
        modelName: "GPT-4",
        sourceModelId: "gpt-4",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      }
    ];
    const existingRows = [
      {
        modelId: 5,
        manualOverride: true,
        inputCost: "25",
        outputCost: "50",
        releaseDate: null,
        sourceProviderId: "openai",
        sourceModelId: "gpt-4"
      }
    ];

    const { db, values, onConflictDoUpdate } = createDbMock(activeModels, existingRows);

    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4": {
            id: "gpt-4",
            name: "GPT-4",
            release_date: "2023-03-14",
            cost: {
              input: 30,
              output: 60
            }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        modelId: 5,
        manualOverride: true,
        matchStatus: "manual",
        inputCost: "25",
        outputCost: "50",
        releaseDate: "2023-03-14"
      })
    ]);
    expect(result.skippedManualCount).toBe(1);
    expect(result.matchedCount).toBe(0);
  });

  test("syncModelsDevPricing 手动覆盖条目且价格与上游不一致时，若已有日期则保留不被上游覆盖", async () => {
    const activeModels = [
      {
        id: 5,
        modelName: "GPT-4",
        sourceModelId: "gpt-4",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      }
    ];
    const existingRows = [
      {
        modelId: 5,
        manualOverride: true,
        inputCost: "25",
        outputCost: "50",
        releaseDate: "2023-01-01",
        sourceProviderId: "openai",
        sourceModelId: "gpt-4"
      }
    ];

    const { db } = createDbMock(activeModels, existingRows);

    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4": {
            id: "gpt-4",
            name: "GPT-4",
            release_date: "2023-03-14",
            cost: {
              input: 30,
              output: 60
            }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(db.insert).not.toHaveBeenCalled();
    expect(result.skippedManualCount).toBe(1);
    expect(result.matchedCount).toBe(0);
  });

  test("syncModelsDevPricing 手动覆盖条目即使价格与上游一致，若已有不同于上游的自定义日期，绝不被上游覆盖且保持手动覆盖", async () => {
    const activeModels = [
      {
        id: 5,
        modelName: "GPT-4",
        sourceModelId: "gpt-4",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      }
    ];
    const existingRows = [
      {
        modelId: 5,
        manualOverride: true,
        inputCost: 30,
        outputCost: 60,
        releaseDate: "2023-01-01",
        sourceProviderId: "openai",
        sourceModelId: "gpt-4"
      }
    ];

    const { db } = createDbMock(activeModels, existingRows);

    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4": {
            id: "gpt-4",
            name: "GPT-4",
            release_date: "2023-03-14",
            cost: {
              input: 30,
              output: 60
            }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(db.insert).not.toHaveBeenCalled();
    expect(result.skippedManualCount).toBe(1);
    expect(result.matchedCount).toBe(0);
  });

  test("syncModelsDevPricing 手动覆盖条目在价格与上游一致且上游无日期时，保留本地自定义日期且保持手动覆盖", async () => {
    const activeModels = [
      {
        id: 5,
        modelName: "GPT-4",
        sourceModelId: "gpt-4",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      }
    ];
    const existingRows = [
      {
        modelId: 5,
        manualOverride: true,
        inputCost: 30,
        outputCost: 60,
        releaseDate: "2023-01-01",
        sourceProviderId: "openai",
        sourceModelId: "gpt-4"
      }
    ];

    const { db } = createDbMock(activeModels, existingRows);

    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4": {
            id: "gpt-4",
            name: "GPT-4",
            cost: {
              input: 30,
              output: 60
            }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(db.insert).not.toHaveBeenCalled();
    expect(result.skippedManualCount).toBe(1);
    expect(result.matchedCount).toBe(0);
  });

  test("syncModelsDevPricing 为自动覆盖与手动协调写入都附带 setWhere 并发守卫", async () => {
    const activeModels = [
      {
        id: 1,
        modelName: "Model Auto",
        sourceModelId: "model-auto",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      },
      {
        id: 2,
        modelName: "Model Manual",
        sourceModelId: "model-manual",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      }
    ];
    const existingRows = [
      { modelId: 1, manualOverride: false },
      {
        modelId: 2,
        manualOverride: true,
        inputCost: "25",
        outputCost: "50",
        releaseDate: null,
        sourceProviderId: "openai",
        sourceModelId: "model-manual"
      }
    ];

    const { db, onConflictDoUpdate } = createDbMock(activeModels, existingRows);
    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "model-auto": {
            id: "model-auto",
            name: "Model Auto",
            cost: { input: 1, output: 2 }
          },
          "model-manual": {
            id: "model-manual",
            name: "Model Manual",
            release_date: "2026-01-15",
            cost: { input: 30, output: 60 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    await pricingModule.syncModelsDevPricing();

    expect(onConflictDoUpdate).toHaveBeenCalledTimes(2);
    expect(onConflictDoUpdate.mock.calls[0][0].setWhere).toBeDefined();
    expect(onConflictDoUpdate.mock.calls[1][0].setWhere).toBeDefined();
  });

  test("syncModelsDevPricing release-to-auto 守卫对空字符串 releaseDate 做精确等值比较而非 IS NULL", async () => {
    const { PgDialect } = await import("drizzle-orm/pg-core");
    const activeModels = [
      {
        id: 11,
        modelName: "Empty Date Model",
        sourceModelId: "empty-date-model",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      }
    ];
    const existingRows = [
      {
        modelId: 11,
        manualOverride: true,
        inputCost: "1",
        outputCost: "2",
        releaseDate: "",
        sourceProviderId: "openai",
        sourceModelId: "empty-date-model"
      }
    ];

    const { db, onConflictDoUpdate } = createDbMock(activeModels, existingRows);
    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "empty-date-model": {
            id: "empty-date-model",
            name: "Empty Date Model",
            cost: { input: 1, output: 2 }
          }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    await pricingModule.syncModelsDevPricing();

    expect(onConflictDoUpdate).toHaveBeenCalledTimes(1);
    const query = new PgDialect().sqlToQuery(onConflictDoUpdate.mock.calls[0][0]!.setWhere!);
    expect(query.sql).not.toMatch(/release_date"?\s+is\s+null/i);
    expect(query.params).toContain("");
  });

  test("syncModelsDevPricing 按统一 modelId 升序写入自动与手动协调记录以避免死锁", async () => {
    const activeModels = [
      {
        id: 30,
        modelName: "Auto Late",
        sourceModelId: "auto-late",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      },
      {
        id: 10,
        modelName: "Auto Early",
        sourceModelId: "auto-early",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      },
      {
        id: 20,
        modelName: "Manual Middle",
        sourceModelId: "manual-middle",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      }
    ];
    const existingRows = [
      { modelId: 10, manualOverride: false },
      {
        modelId: 20,
        manualOverride: true,
        inputCost: "1",
        outputCost: "2",
        releaseDate: null,
        sourceProviderId: "openai",
        sourceModelId: "manual-middle"
      },
      { modelId: 30, manualOverride: false }
    ];

    const { db, values } = createDbMock(activeModels, existingRows);
    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "auto-early": { id: "auto-early", name: "Auto Early", cost: { input: 1, output: 2 } },
          "manual-middle": { id: "manual-middle", name: "Manual Middle", cost: { input: 1, output: 2 } },
          "auto-late": { id: "auto-late", name: "Auto Late", cost: { input: 1, output: 2 } }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    await pricingModule.syncModelsDevPricing();

    const writtenModelIds = values.mock.calls.map(([batch]) =>
      (batch as Array<{ modelId: number }>).map((row) => row.modelId)
    );
    expect(writtenModelIds).toEqual([[10], [20], [30]]);
  });

  test("syncModelsDevPricing 排除被并发守卫跳过未写入的模型变动统计", async () => {
    const activeModels = [
      {
        id: 1,
        modelName: "Skipped By Guard",
        sourceModelId: "skipped",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      },
      {
        id: 2,
        modelName: "Actually Updated",
        sourceModelId: "updated",
        providerName: "OpenAI",
        providerSlug: "openai",
        providerConfig: {}
      }
    ];
    const existingRows = [
      { modelId: 1, manualOverride: false, inputCost: "1", outputCost: "2" },
      { modelId: 2, manualOverride: false, inputCost: "1", outputCost: "2" }
    ];

    const { db, onConflictDoUpdate } = createDbMock(activeModels, existingRows);
    onConflictDoUpdate.mockImplementationOnce(() => {
      const returning = vi.fn().mockResolvedValue([{ modelId: 2 }]);
      return Object.assign(Promise.resolve(undefined), { returning });
    });

    mockModelsDevResponse({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          skipped: { id: "skipped", name: "Skipped By Guard", cost: { input: 9, output: 9 } },
          updated: { id: "updated", name: "Actually Updated", cost: { input: 5, output: 5 } }
        }
      }
    });

    const pricingModule = await importPricingModule(db);
    const result = await pricingModule.syncModelsDevPricing();

    expect(result.changedCount).toBe(1);
    expect(result.changedModels).toEqual(["Actually Updated"]);
  });
});

