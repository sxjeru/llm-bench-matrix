import { describe, expect, test, vi } from "vitest";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

const dbClientMock = vi.hoisted(() => ({ db: {} as unknown }));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return dbClientMock.db;
  }
}));




type Schema = typeof import("@/lib/db/schema");

type ExistingValueRow = {
  id: number;
  modelId: number;
  benchmarkId: number;
  benchTime: Date;
  valueRaw: string;
  valueNum: string | null;
  valueNum2: string | null;
  valueNote?: string | null;
  source: string | null;
};

type BenchmarkRow = {
  id: number;
  benchmarkName: string;
  benchmarkType: string;
  canonicalKey: string;
  unit: string;
  higherIsBetter: boolean;
  modalities: string[];
  mergedIntoBenchmarkId: number | null;
  sourceBenchmarkId: string | null;
};

type SourceMetaRow = {
  benchmarkId: number;
  source: string;
  benchmarkType: string;
  modalities: string[];
};

const PROVIDER_ROW = { id: 1, name: "OpenAI", slug: "openai" };
const MODEL_ROW = { id: 10, providerId: 1, modelName: "GPT 5.4", canonicalKey: "gpt5.4", mergedIntoModelId: null };

function makeBenchmarkRow(overrides: Partial<BenchmarkRow> = {}): BenchmarkRow {
  return {
    id: 20,
    benchmarkName: "MMLU-Pro",
    benchmarkType: "Knowledge",
    canonicalKey: "mmlu-pro::knowledge",
    unit: "%",
    higherIsBetter: true,
    modalities: ["Text"],
    mergedIntoBenchmarkId: null,
    sourceBenchmarkId: null,
    ...overrides
  };
}

/**
 * 手写 drizzle 链式 mock，风格对齐 lib/__tests__/model-pricing.test.ts。
 *
 * 按表对象「引用」分派，而不是按表名字符串 —— drizzle 把表名存在 Symbol 上，
 * 从外部读 `table._.name` 拿不到。表对象必须来自与被测模块同一次模块注册周期，
 * 所以由 `setup()` 动态 import 后传进来。
 */
function findChunkValue(node: unknown): string | null {
  if (!node || typeof node !== "object") return null;
  if ("value" in node && typeof (node as { value: unknown }).value === "string") {
    const val = (node as { value: string }).value;
    if (val.includes(":")) return val;
  }
  if ("queryChunks" in node && Array.isArray((node as { queryChunks: unknown[] }).queryChunks)) {
    for (const chunk of (node as { queryChunks: unknown[] }).queryChunks) {
      const res = findChunkValue(chunk);
      if (res) return res;
    }
  }
  return null;
}

function createDbMock(
  schema: Schema,
  options: {
    existingValues?: ExistingValueRow[];
    /** 传入表示该 benchmark 已存在，ensureBenchmark 会复用它 */
    existingBenchmark?: BenchmarkRow | null;
    existingBenchmarks?: BenchmarkRow[];
    existingSourceMeta?: SourceMetaRow[];
    findBenchmark?: (canonicalKey: string) => BenchmarkRow | null;
  }
) {
  const { benchmarkSourceMeta, benchmarkValues, benchmarks, models, providers, settings } = schema;
  const existingValues = options.existingValues ?? [];
  const existingBenchmark = options.existingBenchmark ?? null;
  const existingBenchmarks = options.existingBenchmarks ?? (existingBenchmark ? [existingBenchmark] : []);
  const existingSourceMeta = options.existingSourceMeta ?? [];

  const captured = {
    insertedValues: [] as Array<Record<string, unknown>>,
    touchedIds: [] as number[],
    rewrites: [] as Array<Record<string, unknown>>,
    benchmarkUpdates: [] as Array<Record<string, unknown>>,
    sourceMetaRows: [] as Array<Record<string, unknown>>,
    createdBenchmarkNames: [] as string[],
    distinctOnSqlFragments: [] as string[],
    distinctOrderBySqlFragments: [] as string[]
  };

  let nextId = 900;
  const dialect = new PgDialect();
  const SQL_COL_TO_FIELD: Record<string, keyof ExistingValueRow> = {
    id: "id",
    model_id: "modelId",
    benchmark_id: "benchmarkId",
    bench_time: "benchTime",
    value_raw: "valueRaw",
    value_num: "valueNum",
    value_num2: "valueNum2",
    value_note: "valueNote",
    source: "source"
  };

  const extractOrderSpec = (fragment: string): { field: keyof ExistingValueRow | null; desc: boolean } => {
    const match = fragment.match(/"([^"]+)"(?:\s+(asc|desc))?$/i);
    const colName = match?.[1] ?? "";
    return {
      field: SQL_COL_TO_FIELD[colName] ?? null,
      desc: (match?.[2] ?? "").toLowerCase() === "desc"
    };
  };

  const selectDistinctOn = vi.fn((distinctCols: unknown, selection?: Record<string, unknown>) => {
    const keys = selection ? Object.keys(selection) : [];
    const distinctList = Array.isArray(distinctCols) ? distinctCols : [distinctCols];
    const distinctFragments = distinctList.map((col) => dialect.sqlToQuery(sql`${col}`).sql);
    captured.distinctOnSqlFragments.push(...distinctFragments);

    return {
      from: vi.fn((table: unknown) => {
        if (table === benchmarkValues) {
          return {
            where: vi.fn(() => ({
              orderBy: vi.fn(async (...orderArgs: unknown[]) => {
                const orderFragments = orderArgs.map((arg) => dialect.sqlToQuery(sql`${arg}`).sql);
                captured.distinctOrderBySqlFragments.push(...orderFragments);

                const orderSpecs = orderFragments.map(extractOrderSpec);
                const sorted = [...existingValues].sort((left, right) => {
                  for (const spec of orderSpecs) {
                    if (!spec.field) continue;
                    const a = left[spec.field];
                    const b = right[spec.field];
                    const aVal = a instanceof Date ? a.getTime() : (a ?? "");
                    const bVal = b instanceof Date ? b.getTime() : (b ?? "");
                    if (aVal === bVal) continue;
                    const cmp = aVal < bVal ? -1 : 1;
                    return spec.desc ? -cmp : cmp;
                  }
                  return 0;
                });

                const distinctFields = distinctFragments
                  .map((fragment) => extractOrderSpec(fragment).field)
                  .filter((field): field is keyof ExistingValueRow => field !== null);

                const seen = new Set<string>();
                const deduped: ExistingValueRow[] = [];
                for (const row of sorted) {
                  const key = distinctFields.map((field) => String(row[field] ?? "")).join("::");
                  if (seen.has(key)) continue;
                  seen.add(key);
                  deduped.push(row);
                }
                return deduped;
              })
            }))
          };
        }
        return select(keys.length > 0 ? selection : undefined).from(table);
      })
    };
  });

  const select = vi.fn((selection?: Record<string, unknown>) => {
    const keys = selection ? Object.keys(selection) : [];

    return {
      from: vi.fn((table: unknown) => {
        // ① 事务开头拉全量 benchmark id，用来判断哪些是本次新建的
        if (table === benchmarks && keys.includes("canonicalKey")) {
          return Promise.resolve(existingBenchmarks);
        }

        if (table === providers && keys.includes("slug")) {
          return Promise.resolve([PROVIDER_ROW]);
        }

        if (table === benchmarkSourceMeta) {
          return { where: vi.fn().mockResolvedValue(existingSourceMeta) };
        }

        // ② 同源既有值
        if (table === benchmarkValues) {
          return { where: vi.fn().mockResolvedValue(existingValues) };
        }

        const resolveLimit = (clause?: unknown) => {
          if (table === providers) return Promise.resolve([PROVIDER_ROW]);
          if (table === models) return Promise.resolve([MODEL_ROW]);
          if (table === benchmarks) {
            if (options.findBenchmark) {
              const key = findChunkValue(clause);
              const found = key ? options.findBenchmark(key) : null;
              return Promise.resolve(found ? [found] : []);
            }
            return Promise.resolve(existingBenchmark ? [existingBenchmark] : []);
          }
          if (table === settings) return Promise.resolve([]);
          return Promise.resolve([]);
        };

        if (table === models && keys.length === 0) {
          return Object.assign(Promise.resolve([MODEL_ROW]), {
            where: vi.fn((clause?: unknown) => ({ limit: vi.fn(() => resolveLimit(clause)) })),
            limit: vi.fn(resolveLimit)
          });
        }

        return {
          where: vi.fn((clause?: unknown) => ({ limit: vi.fn(() => resolveLimit(clause)) })),
          limit: vi.fn(resolveLimit)
        };
      })
    };
  });

  const insert = vi.fn((table: unknown) => ({
    values: (rows: Record<string, unknown> | Record<string, unknown>[]) => {
      const list = Array.isArray(rows) ? rows : [rows];

      if (table === benchmarkValues) {
        captured.insertedValues.push(...list);
        return Promise.resolve(undefined);
      }

      if (table === benchmarkSourceMeta) {
        captured.sourceMetaRows.push(...list);
        return { onConflictDoUpdate: vi.fn().mockResolvedValue(undefined) };
      }

      if (table === benchmarks) {
        const created = list.map((row) => {
          nextId += 1;
          captured.createdBenchmarkNames.push(String(row.benchmarkName));
          return { ...makeBenchmarkRow(), ...row, id: nextId };
        });
        return { returning: vi.fn().mockResolvedValue(created) };
      }

      if (table === models) {
        return { returning: vi.fn().mockResolvedValue([{ ...MODEL_ROW, ...list[0] }]) };
      }

      // providers：ensureProvider 走 insert().values().onConflictDoUpdate().returning()
      return {
        onConflictDoUpdate: vi.fn(() => ({ returning: vi.fn().mockResolvedValue([PROVIDER_ROW]) })),
        returning: vi.fn().mockResolvedValue([PROVIDER_ROW])
      };
    }
  }));

  const update = vi.fn(() => ({
    set: (values: Record<string, unknown>) => ({
      where: vi.fn((condition: unknown) => {
        if (values.valueRaw !== undefined) {
          captured.rewrites.push(values);
          return Promise.resolve(undefined);
        }
        if (values.benchmarkType !== undefined || values.higherIsBetter !== undefined) {
          captured.benchmarkUpdates.push(values);
          const matchedIds = collectNumbers(condition);
          const baseRow = existingBenchmarks.find((item) => matchedIds.includes(item.id)) ?? existingBenchmark;
          return {
            returning: vi.fn().mockResolvedValue(baseRow ? [{ ...baseRow, ...values }] : [])
          };
        }
        captured.touchedIds.push(...collectNumbers(condition));
        return Promise.resolve(undefined);
      })
    })
  }));

  const client = { select, selectDistinctOn, insert, update, delete: vi.fn() };

  return {
    captured,
    db: {
      ...client,
      transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(client))
    }
  };
}

/** drizzle 的 inArray 把 id 埋在 SQL chunk 里，粗暴地把数字全捞出来即可 */
function collectNumbers(node: unknown, seen = new Set<unknown>()): number[] {
  if (typeof node === "number") return [node];
  if (!node || typeof node !== "object" || seen.has(node)) return [];
  seen.add(node);

  if (Array.isArray(node)) return node.flatMap((item) => collectNumbers(item, seen));
  return Object.values(node as Record<string, unknown>).flatMap((value) => collectNumbers(value, seen));
}

/**
 * 每个用例都从干净的模块注册表开始：先动态 import schema，用它建 mock，
 * 再 import 被测模块，保证三者拿到的是同一批表对象。
 */
async function setup(options: Parameters<typeof createDbMock>[1] = {}) {
  vi.resetModules();
  const schema = await import("@/lib/db/schema");
  const mock = createDbMock(schema, options);
  dbClientMock.db = mock.db;
  const { importExternalBenchmarkRows } = await import("@/lib/admin-service");
  const { bumpCacheVersions } = await import("@/lib/cache-versions");
  vi.mocked(bumpCacheVersions).mockClear();
  return { mock, importExternalBenchmarkRows, bumpCacheVersions: vi.mocked(bumpCacheVersions) };
}

const BASE_ROW = {
  providerName: "OpenAI",
  modelName: "GPT 5.4",
  benchmarkName: "MMLU-Pro",
  benchmarkType: "Knowledge",
  higherIsBetter: true,
  modalities: ["Text"],
  unit: "%",
  sourceModelId: "aa-1",
  sourceBenchmarkId: "mmlu_pro"
};

function existingValue(overrides: Partial<ExistingValueRow> = {}): ExistingValueRow {
  return {
    id: 501,
    modelId: MODEL_ROW.id,
    benchmarkId: 20,
    benchTime: new Date("2026-07-01T00:00:00.000Z"),
    valueRaw: "79.1",
    valueNum: "79.100000",
    valueNum2: null,
    source: "text:Artificial Analysis",
    ...overrides
  };
}

describe("importExternalBenchmarkRows", () => {
  test("外层 executor 内的规则查询不申请全局连接", async () => {
    const { mock, importExternalBenchmarkRows } = await setup();
    const tx = { ...mock.db };
    const globalSelect = vi.fn(() => {
      throw new Error("global pool must not be used inside this transaction");
    });
    mock.db.select = globalSelect;
    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis", executor: tx as never
    });
    expect(result.inserted).toBe(1);
    expect(globalSelect).not.toHaveBeenCalled();
  });

  test("executor + dryRun 纯只读预览，不开启保存点且不执行任何写入", async () => {
    const { mock, importExternalBenchmarkRows, bumpCacheVersions } = await setup();
    const savepointEvents: string[] = [];
    const tx = {
      ...mock.db,
      transaction: vi.fn(async <T,>(write: (nested: unknown) => Promise<T>): Promise<T> => {
        savepointEvents.push("savepoint");
        return write(tx);
      })
    };
    const onChanged = vi.fn();
    let outerCommitted = false;
    const result = await mock.db.transaction(async () => {
      const preview = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
        source: "Artificial Analysis", dryRun: true, executor: tx as never, onChanged
      });
      outerCommitted = true;
      return preview;
    });
    expect(result).toMatchObject({ dryRun: true, inserted: 1 });
    expect(outerCommitted).toBe(true);
    expect(savepointEvents).toEqual([]);
    expect(mock.db.insert).not.toHaveBeenCalled();
    expect(mock.db.update).not.toHaveBeenCalled();
    expect(mock.captured.insertedValues).toHaveLength(0);
    expect(mock.captured.createdBenchmarkNames).toHaveLength(0);
    expect(mock.captured.sourceMetaRows).toHaveLength(0);
    expect(onChanged).not.toHaveBeenCalled();
    expect(bumpCacheVersions).not.toHaveBeenCalled();
  });

  test("同源没有旧值时插入新行", async () => {
    const { mock, importExternalBenchmarkRows } = await setup();

    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis"
    });

    expect(result.inserted).toBe(1);
    expect(result.appended).toBe(0);
    expect(result.unchanged).toBe(0);
    expect(mock.captured.insertedValues).toHaveLength(1);
    expect(mock.captured.insertedValues[0]).toMatchObject({
      modelId: MODEL_ROW.id,
      valueRaw: "79.1",
      source: "text:Artificial Analysis"
    });
    expect(result.preview[0]).toMatchObject({ outcome: "inserted", previousValue: null });
  });

  test("同源已有相同值时不改写时间戳，也不失效公开缓存", async () => {
    const { mock, importExternalBenchmarkRows, bumpCacheVersions } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [existingValue({ valueRaw: "79.1", valueNum: "79.100000" })],
      existingSourceMeta: [{
        benchmarkId: 20,
        source: "text:Artificial Analysis",
        benchmarkType: "Knowledge",
        modalities: ["Text"]
      }]
    });

    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis"
    });

    expect(result.unchanged).toBe(1);
    expect(result.inserted).toBe(0);
    expect(result.appended).toBe(0);
    expect(result.publicChanged).toBe(false);
    expect(mock.captured.insertedValues).toHaveLength(0);
    expect(mock.captured.touchedIds).not.toContain(501);
    expect(mock.captured.sourceMetaRows).toHaveLength(0);
    expect(bumpCacheVersions).not.toHaveBeenCalled();
    expect(result.preview[0]).toMatchObject({ outcome: "unchanged", previousValue: "79.1" });
  });

  test("历史未加前缀的 source 在无变化同步时不误失效", async () => {
    const { mock, importExternalBenchmarkRows, bumpCacheVersions } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [existingValue({ source: "Artificial Analysis" })],
      existingSourceMeta: [{
        benchmarkId: 20,
        source: "Artificial Analysis",
        benchmarkType: "Knowledge",
        modalities: ["Text"]
      }]
    });

    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis"
    });

    expect(result.publicChanged).toBe(false);
    expect(mock.captured.sourceMetaRows).toHaveLength(0);
    expect(bumpCacheVersions).not.toHaveBeenCalled();
  });

  test("历史未加前缀的 source 元数据变化时更新原 source", async () => {
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [existingValue({ source: "Artificial Analysis" })],
      existingSourceMeta: [{
        benchmarkId: 20,
        source: "Artificial Analysis",
        benchmarkType: "Old Type",
        modalities: ["Text"]
      }]
    });

    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis"
    });

    expect(result.publicChanged).toBe(true);
    expect(mock.captured.sourceMetaRows[0]).toMatchObject({
      source: "Artificial Analysis",
      benchmarkType: "Knowledge"
    });
  });

  test("数值相同但展示文本变化时保留原测评时间", async () => {
    const { mock, importExternalBenchmarkRows, bumpCacheVersions } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [existingValue({ valueRaw: "79.100" })],
      existingSourceMeta: [{
        benchmarkId: 20,
        source: "text:Artificial Analysis",
        benchmarkType: "Knowledge",
        modalities: ["Text"]
      }]
    });

    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis",
      benchTime: new Date("2026-08-17T00:00:00.000Z")
    });

    expect(result.unchanged).toBe(1);
    expect(result.publicChanged).toBe(true);
    expect(mock.captured.rewrites).toEqual([{ valueRaw: "79.1", valueNote: null }]);
    expect(bumpCacheVersions).toHaveBeenCalled();
  });

  test("小到一个最小刻度的差异也算值变化", async () => {
    // numeric(14,6) 是精确十进制，79.099999 与 79.1 是两个真实不同的值，
    // 容差只用来吸收浮点表示误差，不能把相邻刻度也吞掉
    const { mock, importExternalBenchmarkRows, bumpCacheVersions } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [existingValue({ valueRaw: "79.099999", valueNum: "79.099999" })]
    });

    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis"
    });

    expect(result.appended).toBe(1);
    expect(result.unchanged).toBe(0);
    expect(result.publicChanged).toBe(true);
    expect(mock.captured.insertedValues).toHaveLength(1);
    expect(bumpCacheVersions).toHaveBeenCalled();
  });

  test("上游小数换算带来的浮点尾巴不算值变化", async () => {
    // 0.791 * 100 在 JS 里是 79.10000000000001，formatMetricValue 会先收敛成 "79.1"，
    // 与库里存的 79.100000 必须判为相同，否则每次同步都会凭空追加一行
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [existingValue({ valueRaw: "79.1", valueNum: "79.100000" })]
    });

    const { formatMetricValue } = await import("@/lib/external-providers/artificial-analysis");
    const rawValue = formatMetricValue(0.791, "fraction");
    expect(rawValue).toBe("79.1");

    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue }], {
      source: "Artificial Analysis"
    });

    expect(result.unchanged).toBe(1);
    expect(mock.captured.insertedValues).toHaveLength(0);
  });

  test("同源已有不同值时追加一行，旧行保留", async () => {
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [existingValue({ valueRaw: "75", valueNum: "75.000000" })]
    });

    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis"
    });

    expect(result.appended).toBe(1);
    expect(result.inserted).toBe(0);
    expect(result.unchanged).toBe(0);
    expect(mock.captured.insertedValues).toHaveLength(1);
    expect(mock.captured.touchedIds).not.toContain(501);
    expect(result.preview[0]).toMatchObject({ outcome: "appended", previousValue: "75" });
  });

  test("跨版本数值相同时追加新行，绝不把新版本标签回写到旧行", async () => {
    // 09-20（v4）Qwen-Plus 是 80.0；10-28（v5）重标定后恰好还是 80.0。
    // 这是两次评测，不是重复同步：必须留下 10-28 的新行。
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [
        existingValue({
          benchTime: new Date("2026-09-20T00:00:00.000Z"),
          valueRaw: "80.0",
          valueNum: "80.000000",
          valueNote: null
        })
      ]
    });

    const result = await importExternalBenchmarkRows(
      [{ ...BASE_ROW, rawValue: "80.0", valueNote: "v5", indexVersion: "v5" }],
      { source: "Artificial Analysis", benchTime: new Date("2026-10-28T00:00:00.000Z") }
    );

    expect(result.appended).toBe(1);
    expect(result.unchanged).toBe(0);
    expect(mock.captured.rewrites).toEqual([]);
    expect(mock.captured.insertedValues).toHaveLength(1);
    expect(mock.captured.insertedValues[0]).toMatchObject({
      valueRaw: "80.0",
      valueNote: "v5",
      benchTime: new Date("2026-10-28T00:00:00.000Z")
    });
  });

  test("旧行没有版本注释、但时间已在 v5 区间内时，只补写版本标记，不再追加新行", async () => {
    // 10-28 那批是「上游还没上报版本号」时导入的：数值已经是 v5，只是没标签。
    // 只看 value_note 会判成跨版本，于是每个模型都被重复追加一行（10-29 冒出 40 行）。
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow({
        benchmarkName: "AA Intelligence Index",
        benchmarkType: "Overall",
        canonicalKey: "aa-intelligence-index::overall"
      }),
      existingValues: [
        existingValue({
          benchTime: new Date("2026-10-28T00:00:00.000Z"),
          valueRaw: "80.0",
          valueNum: "80.000000",
          valueNote: null
        })
      ]
    });

    const result = await importExternalBenchmarkRows(
      [{
        ...BASE_ROW,
        benchmarkName: "AA Intelligence Index",
        benchmarkType: "Overall",
        rawValue: "80.0",
        valueNote: "v5",
        indexVersion: "v5"
      }],
      { source: "Artificial Analysis", benchTime: new Date("2026-10-29T00:00:00.000Z") }
    );

    expect(result.unchanged).toBe(1);
    expect(result.appended).toBe(0);
    expect(mock.captured.insertedValues).toHaveLength(0);
    // 只回填版本标记，历史行仍留在 10-28
    expect(mock.captured.rewrites).toEqual([{ valueRaw: "80.0", valueNote: "v5" }]);
  });

  test("旧行在 v5 区间之前且没有版本注释时，仍然追加新行", async () => {
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow({
        benchmarkName: "AA Intelligence Index",
        benchmarkType: "Overall",
        canonicalKey: "aa-intelligence-index::overall"
      }),
      existingValues: [
        existingValue({
          benchTime: new Date("2026-09-20T00:00:00.000Z"),
          valueRaw: "80.0",
          valueNum: "80.000000",
          valueNote: null
        })
      ]
    });

    const result = await importExternalBenchmarkRows(
      [{
        ...BASE_ROW,
        benchmarkName: "AA Intelligence Index",
        benchmarkType: "Overall",
        rawValue: "80.0",
        valueNote: "v5",
        indexVersion: "v5"
      }],
      { source: "Artificial Analysis", benchTime: new Date("2026-10-29T00:00:00.000Z") }
    );

    expect(result.appended).toBe(1);
    expect(mock.captured.insertedValues).toHaveLength(1);
    expect(mock.captured.rewrites).toEqual([]);
  });

  test("同一版本内重复同步相同值仍然原地覆盖，不堆历史行", async () => {
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [
        existingValue({
          benchTime: new Date("2026-10-28T00:00:00.000Z"),
          valueRaw: "80.0",
          valueNum: "80.000000",
          valueNote: "v5"
        })
      ],
      existingSourceMeta: [{
        benchmarkId: 20,
        source: "text:Artificial Analysis",
        benchmarkType: "Knowledge",
        modalities: ["Text"]
      }]
    });

    const result = await importExternalBenchmarkRows(
      [{ ...BASE_ROW, rawValue: "80.0", valueNote: "v5", indexVersion: "v5" }],
      { source: "Artificial Analysis", benchTime: new Date("2026-10-29T00:00:00.000Z") }
    );

    expect(result.unchanged).toBe(1);
    expect(result.appended).toBe(0);
    expect(mock.captured.insertedValues).toHaveLength(0);
    expect(mock.captured.rewrites).toEqual([]);
  });

  test("补导历史时不改写库里更新的那一行", async () => {
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [
        existingValue({
          benchTime: new Date("2026-10-28T00:00:00.000Z"),
          valueRaw: "79.100",
          valueNum: "79.100000"
        })
      ]
    });

    const result = await importExternalBenchmarkRows(
      [{ ...BASE_ROW, rawValue: "79.1" }],
      { source: "Artificial Analysis", benchTime: new Date("2026-09-20T00:00:00.000Z") }
    );

    expect(result.unchanged).toBe(1);
    expect(mock.captured.insertedValues).toHaveLength(0);
    // 用更早的数据去改写更晚的记录，等于用旧值覆盖新值
    expect(mock.captured.rewrites).toEqual([]);
  });

  test("仅展示文本变化时不抹掉已有备注", async () => {
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow(),
      existingValues: [
        existingValue({
          valueRaw: "79.100",
          valueNum: "79.100000",
          valueNote: "人工校正"
        })
      ]
    });

    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis",
      benchTime: new Date("2026-08-17T00:00:00.000Z")
    });

    expect(result.unchanged).toBe(1);
    expect(mock.captured.rewrites).toEqual([{ valueRaw: "79.1", valueNote: "人工校正" }]);
  });

  test("首次导入会写 benchmark_source_meta，source 带 text: 前缀", async () => {
    const { mock, importExternalBenchmarkRows } = await setup();

    await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis"
    });

    expect(mock.captured.sourceMetaRows).toHaveLength(1);
    expect(mock.captured.sourceMetaRows[0]).toMatchObject({
      source: "text:Artificial Analysis",
      benchmarkType: "Knowledge"
    });
  });

  test("新建的 benchmark 会被记进 createdBenchmarks，复用已有的则不记", async () => {
    const { importExternalBenchmarkRows: importFresh } = await setup();
    const created = await importFresh([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis"
    });
    expect(created.createdBenchmarks).toContain("MMLU-Pro");

    const { importExternalBenchmarkRows: importReused } = await setup({
      existingBenchmark: makeBenchmarkRow()
    });
    const result = await importReused([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis"
    });
    expect(result.createdBenchmarks).toEqual([]);
  });

  test("dryRun 返回统计且不把哨兵异常抛给调用方", async () => {
    const { importExternalBenchmarkRows } = await setup();

    const result = await importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "79.1" }], {
      source: "Artificial Analysis",
      dryRun: true
    });

    expect(result.dryRun).toBe(true);
    expect(result.inserted).toBe(1);
    expect(result.preview).toHaveLength(1);
  });

  test("同一批里落到同一槽位的第二行会跟第一行比，而不是跟库里的旧值比", async () => {
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow()
    });

    const result = await importExternalBenchmarkRows(
      [
        { ...BASE_ROW, rawValue: "79.1" },
        { ...BASE_ROW, rawValue: "79.1" }
      ],
      { source: "Artificial Analysis" }
    );

    expect(result.inserted).toBe(1);
    expect(result.unchanged).toBe(1);
    expect(mock.captured.insertedValues).toHaveLength(1);
  });

  test("空值行被跳过而不是写入", async () => {
    const { mock, importExternalBenchmarkRows } = await setup();

    const result = await importExternalBenchmarkRows(
      [
        { ...BASE_ROW, rawValue: "" },
        { ...BASE_ROW, rawValue: "-" }
      ],
      { source: "Artificial Analysis" }
    );

    expect(result.skipped).toBe(2);
    expect(mock.captured.insertedValues).toHaveLength(0);
    expect(result.preview.every((row) => row.outcome === "skipped")).toBe(true);
  });

  test("缺少 source 时直接报错", async () => {
    const { importExternalBenchmarkRows } = await setup();

    await expect(
      importExternalBenchmarkRows([{ ...BASE_ROW, rawValue: "1" }], { source: "   " })
    ).rejects.toThrow("必须指定 source");
  });

  test("预览结果中覆盖（值未变）排在后面，且即使未变行达到上限新增与追加行也绝不被截断", async () => {
    const existing = makeBenchmarkRow();
    const { importExternalBenchmarkRows } = await setup({
      existingBenchmark: existing,
      findBenchmark: (key) => (key.includes("mmlupro") ? existing : null),
      existingValues: [existingValue({ valueRaw: "79.1", valueNum: "79.100000" })]
    });

    // 构造 210 行 unchanged 行（超过 EXTERNAL_IMPORT_PREVIEW_LIMIT = 200）
    const unchangedRows = Array.from({ length: 210 }, () => ({
      ...BASE_ROW,
      rawValue: "79.1"
    }));

    // 在其后追加 1 个 appended 行（数值变化）和 1 个 inserted 行（新 benchmark）
    const appendedRow = {
      ...BASE_ROW,
      rawValue: "85.0"
    };
    const insertedRow = {
      ...BASE_ROW,
      benchmarkName: "New Bench",
      rawValue: "90.0"
    };

    const result = await importExternalBenchmarkRows(
      [...unchangedRows, appendedRow, insertedRow],
      { source: "Artificial Analysis", dryRun: true }
    );

    expect(result.inserted).toBe(1);
    expect(result.appended).toBe(1);
    expect(result.unchanged).toBe(210);

    // 新增与追加行必须出现在 preview 最前面，且绝不能因为 210 行 unchanged 而被截断
    expect(result.preview[0]).toMatchObject({
      benchmarkName: "New Bench",
      outcome: "inserted",
      rawValue: "90.0"
    });
    expect(result.preview[1]).toMatchObject({
      outcome: "appended",
      rawValue: "85.0"
    });

    // 覆盖（值未变）排在后面，上限截断为 200 条
    const unchangedInPreview = result.preview.filter((row) => row.outcome === "unchanged");
    expect(unchangedInPreview).toHaveLength(200);
    expect(result.preview).toHaveLength(202);
    expect(result.preview[2].outcome).toBe("unchanged");
  });

  test("库内已有同名 General benchmark 时，外部导入带非 General 分类会自动升级主表并复用", async () => {
    const { mock, importExternalBenchmarkRows, bumpCacheVersions } = await setup({
      existingBenchmark: makeBenchmarkRow({
        id: 20,
        benchmarkName: "MMLU-Pro",
        benchmarkType: "General",
        canonicalKey: "mmlupro:general",
        modalities: ["Text"]
      })
    });

    const result = await importExternalBenchmarkRows(
      [{ ...BASE_ROW, benchmarkType: "Knowledge", rawValue: "79.1" }],
      { source: "Artificial Analysis" }
    );

    expect(result.inserted).toBe(1);
    expect(result.createdBenchmarks).toEqual([]);
    expect(result.publicChanged).toBe(true);
    expect(mock.captured.createdBenchmarkNames).toEqual([]);
    expect(mock.captured.benchmarkUpdates).toEqual([
      {
        benchmarkType: "Knowledge",
        canonicalKey: "mmlupro:knowledge",
        modalities: ["Text"],
        higherIsBetter: true
      }
    ]);
    expect(mock.captured.sourceMetaRows[0]).toMatchObject({
      benchmarkId: 20,
      source: "text:Artificial Analysis",
      benchmarkType: "Knowledge"
    });
    expect(bumpCacheVersions).toHaveBeenCalled();
  });

  test("库内已有同名非 General benchmark 时，外部导入回落为 General 会复用原实体且保留既有分类", async () => {
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmark: makeBenchmarkRow({
        id: 20,
        benchmarkName: "MMLU-Pro",
        benchmarkType: "Reasoning",
        canonicalKey: "mmlupro:reasoning",
        modalities: ["Text"]
      }),
      existingSourceMeta: [{
        benchmarkId: 20,
        source: "text:Artificial Analysis",
        benchmarkType: "General",
        modalities: ["Text"]
      }]
    });

    const result = await importExternalBenchmarkRows(
      [{ ...BASE_ROW, benchmarkType: "General", rawValue: "79.1" }],
      { source: "Artificial Analysis" }
    );

    expect(result.inserted).toBe(1);
    expect(result.createdBenchmarks).toEqual([]);
    expect(mock.captured.createdBenchmarkNames).toEqual([]);
    expect(mock.captured.benchmarkUpdates).toEqual([]);
    expect(mock.captured.insertedValues[0]).toMatchObject({
      benchmarkId: 20,
      valueRaw: "79.1"
    });
    expect(mock.captured.sourceMetaRows[0]).toMatchObject({
      benchmarkId: 20,
      source: "text:Artificial Analysis",
      benchmarkType: "Reasoning"
    });
  });

  test("复用已有 higherIsBetter=true 的 benchmark 时，若导入行 higherIsBetter=false 仍会修正方向", async () => {
    const { mock, importExternalBenchmarkRows, bumpCacheVersions } = await setup({
      existingBenchmark: makeBenchmarkRow({
        id: 20,
        benchmarkName: "Latency Metric",
        benchmarkType: "Performance",
        canonicalKey: "latencymetric:performance",
        higherIsBetter: true
      })
    });

    const result = await importExternalBenchmarkRows(
      [{
        ...BASE_ROW,
        benchmarkName: "Latency Metric",
        benchmarkType: "Performance",
        higherIsBetter: false,
        rawValue: "0.42"
      }],
      { source: "Artificial Analysis" }
    );

    expect(result.inserted).toBe(1);
    expect(result.publicChanged).toBe(true);
    expect(mock.captured.benchmarkUpdates).toEqual([{ higherIsBetter: false }]);
    expect(bumpCacheVersions).toHaveBeenCalled();
  });

  test("原 General 记录已合并到其他实体时，即使存在同名非 General 记录，General 回落仍会写入合并目标", async () => {
    const mergedGeneral = makeBenchmarkRow({
      id: 10,
      benchmarkName: "FooBench",
      benchmarkType: "General",
      canonicalKey: "foobench:general",
      mergedIntoBenchmarkId: 99
    });
    const activeCoding = makeBenchmarkRow({
      id: 20,
      benchmarkName: "FooBench",
      benchmarkType: "Coding",
      canonicalKey: "foobench:coding",
      mergedIntoBenchmarkId: null
    });
    const mergeTarget = makeBenchmarkRow({
      id: 99,
      benchmarkName: "FooBench-Target",
      benchmarkType: "Reasoning",
      canonicalKey: "foobenchtarget:reasoning",
      mergedIntoBenchmarkId: null
    });

    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmarks: [mergedGeneral, activeCoding, mergeTarget]
    });

    const result = await importExternalBenchmarkRows(
      [{
        ...BASE_ROW,
        benchmarkName: "FooBench",
        benchmarkType: "General",
        rawValue: "88.5"
      }],
      { source: "Artificial Analysis" }
    );

    expect(result.inserted).toBe(1);
    expect(result.createdBenchmarks).toEqual([]);
    expect(mock.captured.insertedValues[0]).toMatchObject({
      benchmarkId: 99,
      valueRaw: "88.5"
    });
    expect(mock.captured.sourceMetaRows[0]).toMatchObject({
      benchmarkId: 99,
      source: "text:Artificial Analysis",
      benchmarkType: "Reasoning"
    });
  });

  test("同槽位有多条历史时通过 DISTINCT ON 只取最新一条用于比对", async () => {
    const existing = makeBenchmarkRow({ id: 20 });
    const otherBench = makeBenchmarkRow({
      id: 21,
      benchmarkName: "GSM8K",
      canonicalKey: "gsm8k::knowledge"
    });
    const { mock, importExternalBenchmarkRows } = await setup({
      existingBenchmarks: [existing, otherBench],
      existingValues: [
        existingValue({
          id: 500,
          benchmarkId: 20,
          benchTime: new Date("2026-10-01T00:00:00.000Z"),
          valueRaw: "70.0",
          valueNum: "70.000000"
        }),
        existingValue({
          id: 501,
          benchmarkId: 20,
          benchTime: new Date("2026-10-10T00:00:00.000Z"),
          valueRaw: "75.0",
          valueNum: "75.000000"
        }),
        // 同时间戳按 id DESC 打破平局（502 胜过 501）
        existingValue({
          id: 502,
          benchmarkId: 20,
          benchTime: new Date("2026-10-10T00:00:00.000Z"),
          valueRaw: "80.0",
          valueNum: "80.000000"
        }),
        // 另一 benchmark 的更新记录，验证 DISTINCT ON 包含 benchmark_id 不会跨指标误折叠
        existingValue({
          id: 503,
          benchmarkId: 21,
          benchTime: new Date("2026-10-15T00:00:00.000Z"),
          valueRaw: "99.0",
          valueNum: "99.000000"
        })
      ]
    });

    const result = await importExternalBenchmarkRows(
      [{ ...BASE_ROW, rawValue: "80.0" }],
      { source: "Artificial Analysis" }
    );

    expect(mock.db.selectDistinctOn).toHaveBeenCalledTimes(1);
    expect(mock.captured.distinctOnSqlFragments).toEqual([
      '"benchmark_values"."model_id"',
      '"benchmark_values"."benchmark_id"'
    ]);
    expect(mock.captured.distinctOrderBySqlFragments).toEqual([
      '"benchmark_values"."model_id"',
      '"benchmark_values"."benchmark_id"',
      '"benchmark_values"."bench_time" desc',
      '"benchmark_values"."id" desc'
    ]);
    expect(result.unchanged).toBe(1);
    expect(result.appended).toBe(0);
    expect(mock.captured.insertedValues).toHaveLength(0);
  });

  test("dryRun 创建新 benchmark、升级 General 分类与翻转方向时全部仅内存模拟，零数据库写入", async () => {
    const generalExisting = makeBenchmarkRow({
      id: 20,
      benchmarkName: "Latency Metric",
      benchmarkType: "General",
      canonicalKey: "latencymetric:general",
      higherIsBetter: true
    });
    const { mock, importExternalBenchmarkRows, bumpCacheVersions } = await setup({
      existingBenchmarks: [generalExisting]
    });

    const result = await importExternalBenchmarkRows(
      [
        {
          ...BASE_ROW,
          benchmarkName: "Latency Metric",
          benchmarkType: "Performance",
          higherIsBetter: false,
          rawValue: "1.23"
        },
        {
          ...BASE_ROW,
          benchmarkName: "Brand New Bench",
          benchmarkType: "Coding",
          rawValue: "91.5"
        }
      ],
      { source: "Artificial Analysis", dryRun: true }
    );

    expect(result.dryRun).toBe(true);
    expect(result.inserted).toBe(2);
    expect(result.createdBenchmarks).toEqual(["Brand New Bench"]);
    expect(mock.db.insert).not.toHaveBeenCalled();
    expect(mock.db.update).not.toHaveBeenCalled();
    expect(mock.captured.benchmarkUpdates).toHaveLength(0);
    expect(mock.captured.createdBenchmarkNames).toHaveLength(0);
    expect(mock.captured.insertedValues).toHaveLength(0);
    expect(mock.captured.sourceMetaRows).toHaveLength(0);
    expect(bumpCacheVersions).not.toHaveBeenCalled();
  });
});
