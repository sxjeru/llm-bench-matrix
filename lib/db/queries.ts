import { and, count, countDistinct, desc, eq, inArray, isNotNull, isNull, lte, not, or, sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import { isUnsafeSettingKey } from "@/lib/admin-constants";
import { db } from "@/lib/db/client";
import { benchmarkSourceMeta, benchmarkValues, benchmarks, models, providers, settings } from "@/lib/db/schema";
import { normalizeProviderConfig } from "@/lib/provider-config";
import { getCacheVersion, getCacheVersions } from "@/lib/cache-versions";
import { CacheVersionChangedError } from "@/lib/cache-version-changed";
import { createVersionedCacheStore, invalidateVersionedCacheStore, withVersionedCache } from "@/lib/server-cache";
import { ALL_CACHE_DOMAINS, registerCacheInvalidator } from "@/lib/cache-invalidation";
import { withCacheMutation } from "@/lib/cache-mutation";
export { invalidateLocalCaches, registerCacheInvalidator } from "@/lib/cache-invalidation";

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export type DashboardRow = {
  id: number;
  providerName: string;
  providerDisplayName: string;
  providerBrandColor: string | null;
  providerEntityId: number;
  modelName: string;
  benchmarkName: string;
  benchmarkType: string;
  sourceBenchmarkType: string | null;
  higherIsBetter: boolean;
  benchmarkCanonicalKey: string;
  modalities: string[];
  sourceModalities: string[] | null;
  benchTime: string;
  valueRaw: string;
  valueNum: number | null;
  valueNum2: number | null;
  valueNote: string | null;
  source: string | null;
  updatedAt: string;
  /** 同槽位同源在库里的有效数值记录总数；仅在快照收敛时下发（> 1 时有意义） */
  historyCount?: number;
};

export type CellHistoryEntry = {
  recordId: number;
  valueRaw: string;
  valueNum: number | null;
  valueNum2: number | null;
  valueNote: string | null;
  source: string | null;
  benchTime: string;
};

const AA_CANONICAL_SOURCE = "text:Artificial Analysis";
const AA_SOURCE_VALUES = [AA_CANONICAL_SOURCE, "Artificial Analysis"] as const;
const MAX_CELL_HISTORY_ENTRIES = 500;

const SOURCE_EMPTY_KEY = "__EMPTY__";
const CACHE_VERSION_PROBE_TTL_MS = 5_000;
const CACHE_STALE_IF_ERROR_MS = 30 * 60_000;
const DEFAULT_MAX_DASHBOARD_ROWS = 100_000;

const CELL_HISTORY_CACHE_MAX_ENTRIES = 1_000;

const dashboardRowsStore = createVersionedCacheStore<DashboardRow[]>();
const publicSnapshotRowsStore = createVersionedCacheStore<DashboardRow[]>();
const cellHistoryStore = createVersionedCacheStore<CellHistoryEntry[] | null>({
  maxEntries: CELL_HISTORY_CACHE_MAX_ENTRIES
});
const dashboardStatsStore = createVersionedCacheStore<DashboardStats>();
const sourceOptionsStore = createVersionedCacheStore<string[]>();
const modelParamsStore = createVersionedCacheStore<ModelParamsInfo[]>();

registerCacheInvalidator(() => {
  invalidateVersionedCacheStore(dashboardRowsStore);
  invalidateVersionedCacheStore(publicSnapshotRowsStore);
  invalidateVersionedCacheStore(cellHistoryStore);
  invalidateVersionedCacheStore(dashboardStatsStore);
  invalidateVersionedCacheStore(sourceOptionsStore);
  invalidateVersionedCacheStore(modelParamsStore);
}, ["dashboard"]);

/** Explicit manual refresh; business writers use withCacheMutation instead. */
export async function invalidateAllCaches() {
  await withCacheMutation(ALL_CACHE_DOMAINS, async () => undefined);
}

function normalizeSourceFilterKey(sourceFilter?: string | null): string {
  const normalized = sourceFilter?.trim();
  return normalized && normalized.length > 0 ? normalized : "__ALL__";
}

function getDashboardCacheVersion() {
  return getCacheVersion("dashboard");
}

function resolveDashboardWhereClause(sourceFilter?: string | null) {
  const normalizedSourceFilter = sourceFilter?.trim();
  const baseFilter = and(isNull(models.mergedIntoModelId), isNull(benchmarks.mergedIntoBenchmarkId));

  if (!normalizedSourceFilter) {
    return baseFilter;
  }

  if (normalizedSourceFilter === SOURCE_EMPTY_KEY) {
    return and(
      baseFilter,
      or(isNull(benchmarkValues.source), eq(benchmarkValues.source, ""))
    );
  }

  return and(baseFilter, eq(benchmarkValues.source, normalizedSourceFilter));
}

type RawDashboardQueryRow = {
  id: number;
  providerId: number;
  providerName: string;
  providerConfig: unknown;
  modelName: string;
  benchmarkName: string;
  benchmarkType: string;
  higherIsBetter: boolean;
  benchmarkTypeOverride: string | null;
  benchmarkCanonicalKey: string;
  modalities: string[] | null;
  modalitiesOverride: string[] | null;
  benchTime: Date | string;
  valueRaw: string;
  valueNum: unknown;
  valueNum2: unknown;
  valueNote: string | null;
  source: string | null;
  updatedAt: Date | string;
  historyCount?: number | null;
};

async function enrichDashboardRows(rows: RawDashboardQueryRow[]): Promise<DashboardRow[]> {
  const providerIds = Array.from(new Set(rows.map((row) => {
    const config = normalizeProviderConfig(row.providerConfig);
    return typeof config.displayTargetProviderId === "number" ? config.displayTargetProviderId : -1;
  }).filter((id) => id > 0)));

  const displayTargetProviders = providerIds.length > 0
    ? await db.select().from(providers).where(inArray(providers.id, providerIds))
    : [];
  const displayTargetProviderById = new Map(displayTargetProviders.map((provider) => [provider.id, provider]));

  return rows.map((row) => {
    const providerConfig = normalizeProviderConfig(row.providerConfig);
    const displayTargetProvider = typeof providerConfig.displayTargetProviderId === "number"
      ? displayTargetProviderById.get(providerConfig.displayTargetProviderId) ?? null
      : null;
    const displayTargetConfig = displayTargetProvider ? normalizeProviderConfig(displayTargetProvider.config) : null;
    const resolvedProviderName = displayTargetProvider?.name ?? row.providerName;
    const resolvedProviderDisplayName = displayTargetConfig?.displayName?.trim()
      || providerConfig.displayName?.trim()
      || displayTargetProvider?.name
      || row.providerName;
    const resolvedProviderBrandColor = displayTargetConfig?.branding?.color
      ?? providerConfig.branding?.color
      ?? null;
    const benchTimeIso = row.benchTime instanceof Date
      ? row.benchTime.toISOString()
      : new Date(row.benchTime).toISOString();
    const updatedAtIso = row.updatedAt instanceof Date
      ? row.updatedAt.toISOString()
      : new Date(row.updatedAt).toISOString();
    const historyCount = typeof row.historyCount === "number" && row.historyCount > 1
      ? row.historyCount
      : undefined;

    return {
      id: row.id,
      providerName: resolvedProviderName,
      providerDisplayName: resolvedProviderDisplayName,
      providerBrandColor: resolvedProviderBrandColor,
      providerEntityId: displayTargetProvider?.id ?? row.providerId,
      modelName: row.modelName,
      benchmarkName: row.benchmarkName,
      benchmarkType: row.benchmarkType,
      sourceBenchmarkType: row.benchmarkTypeOverride,
      higherIsBetter: row.higherIsBetter,
      benchmarkCanonicalKey: row.benchmarkCanonicalKey,
      modalities: row.modalities ?? [],
      sourceModalities: row.modalitiesOverride,
      benchTime: benchTimeIso,
      valueRaw: row.valueRaw,
      valueNum: toNullableNumber(row.valueNum),
      valueNum2: toNullableNumber(row.valueNum2),
      valueNote: row.valueNote,
      source: row.source,
      updatedAt: updatedAtIso,
      ...(historyCount !== undefined ? { historyCount } : {})
    };
  });
}

async function loadDashboardRows(limit: number, sourceFilter: string | null): Promise<DashboardRow[]> {
  const whereClause = resolveDashboardWhereClause(sourceFilter);

  const baseQuery = db
    .select({
      id: benchmarkValues.id,
      providerId: providers.id,
      providerName: providers.name,
      providerConfig: providers.config,
      modelName: models.modelName,
      benchmarkName: benchmarks.benchmarkName,
      benchmarkType: benchmarks.benchmarkType,
      higherIsBetter: benchmarks.higherIsBetter,
      benchmarkTypeOverride: benchmarkSourceMeta.benchmarkType,
      benchmarkCanonicalKey: benchmarks.canonicalKey,
      modalities: benchmarks.modalities,
      modalitiesOverride: benchmarkSourceMeta.modalities,
      benchTime: benchmarkValues.benchTime,
      valueRaw: benchmarkValues.valueRaw,
      valueNum: benchmarkValues.valueNum,
      valueNum2: benchmarkValues.valueNum2,
      valueNote: benchmarkValues.valueNote,
      source: benchmarkValues.source,
      updatedAt: benchmarkValues.createdAt
    })
    .from(benchmarkValues)
    .innerJoin(models, eq(benchmarkValues.modelId, models.id))
    .innerJoin(providers, eq(models.providerId, providers.id))
    .innerJoin(benchmarks, eq(benchmarkValues.benchmarkId, benchmarks.id))
    .leftJoin(
      benchmarkSourceMeta,
      and(
        eq(benchmarkSourceMeta.benchmarkId, benchmarks.id),
        eq(benchmarkSourceMeta.source, benchmarkValues.source)
      )
    )
    .where(whereClause)
    .orderBy(desc(benchmarkValues.benchTime), desc(benchmarkValues.id))
    .limit(limit);

  const rows = await baseQuery;
  return enrichDashboardRows(rows);
}

/**
 * 公开快照专用的行查询：
 * - 非 AA 来源（需中位数聚合）与 AA 复合指数（需版本断代与散点快照）保留完整历史；
 * - AA 非复合指数（Performance、Cost 及单项评测）在数据库侧按 (model, benchmark, source) 收敛为最新 1 条，
 *   并附带有效历史条数 `historyCount`，避免首屏搬运数万条动态测速/成本历史。
 */
async function loadPublicSnapshotRows(): Promise<DashboardRow[]> {
  const activeEntityFilter = and(isNull(models.mergedIntoModelId), isNull(benchmarks.mergedIntoBenchmarkId));
  const isAaSource = inArray(benchmarkValues.source, [...AA_SOURCE_VALUES]);
  // 与 lib/aa-index-revisions.ts 的 isAaMajorIndexBenchmark 保持同源规则
  const isAaMajorIndexSql = sql<boolean>`(
    btrim(${benchmarks.benchmarkName}) IN ('AA Intelligence Index', 'AA Coding Index', 'AA Agentic Index', 'AA Math Index')
    OR (
      btrim(${benchmarks.benchmarkName}) ~* '^AA[[:space:]].+ Index$'
      AND btrim(${benchmarks.benchmarkName}) !~* 'omniscience'
    )
  )`;

  const sharedSnapshotColumns = {
    id: benchmarkValues.id,
    providerId: sql<number>`${providers.id}`.as("provider_id"),
    providerName: providers.name,
    providerConfig: providers.config,
    modelName: models.modelName,
    benchmarkName: benchmarks.benchmarkName,
    benchmarkType: sql<string>`${benchmarks.benchmarkType}`.as("snapshot_benchmark_type"),
    higherIsBetter: benchmarks.higherIsBetter,
    benchmarkTypeOverride: sql<string | null>`${benchmarkSourceMeta.benchmarkType}`.as("benchmark_type_override"),
    benchmarkCanonicalKey: benchmarks.canonicalKey,
    modalities: sql<string[]>`${benchmarks.modalities}`.as("snapshot_modalities"),
    modalitiesOverride: sql<string[] | null>`${benchmarkSourceMeta.modalities}`.as("modalities_override"),
    benchTime: benchmarkValues.benchTime,
    valueRaw: benchmarkValues.valueRaw,
    valueNum: benchmarkValues.valueNum,
    valueNum2: benchmarkValues.valueNum2,
    valueNote: benchmarkValues.valueNote,
    source: sql<string | null>`CASE WHEN btrim(${benchmarkValues.source}) IN ('text:Artificial Analysis', 'Artificial Analysis') THEN 'text:Artificial Analysis' ELSE ${benchmarkValues.source} END`.as("snapshot_source"),
    updatedAt: sql<Date>`${benchmarkValues.createdAt}`.as("snapshot_updated_at")
  };

  const fullHistoryBranch = db
    .select({
      ...sharedSnapshotColumns,
      historyCount: sql<number>`1`.as("history_count")
    })
    .from(benchmarkValues)
    .innerJoin(models, eq(benchmarkValues.modelId, models.id))
    .innerJoin(providers, eq(models.providerId, providers.id))
    .innerJoin(benchmarks, eq(benchmarkValues.benchmarkId, benchmarks.id))
    .leftJoin(
      benchmarkSourceMeta,
      and(
        eq(benchmarkSourceMeta.benchmarkId, benchmarks.id),
        eq(benchmarkSourceMeta.source, benchmarkValues.source)
      )
    )
    .where(
      and(
        activeEntityFilter,
        or(isNull(benchmarkValues.source), not(isAaSource), isAaMajorIndexSql)
      )
    );

  // 已限定在 isAaSource 分支内，按 (model_id, benchmark_id) 分区，统一合并两种 AA source 历史写法
  const aaCollapsedSubquery = db
    .select({
      ...sharedSnapshotColumns,
      rn: sql<number>`row_number() over (partition by ${benchmarkValues.modelId}, ${benchmarkValues.benchmarkId} order by ${benchmarkValues.benchTime} desc, ${benchmarkValues.id} desc)`.as("rn"),
      historyCount: sql<number>`count(${benchmarkValues.valueNum}) over (partition by ${benchmarkValues.modelId}, ${benchmarkValues.benchmarkId})::int`.as("history_count")
    })
    .from(benchmarkValues)
    .innerJoin(models, eq(benchmarkValues.modelId, models.id))
    .innerJoin(providers, eq(models.providerId, providers.id))
    .innerJoin(benchmarks, eq(benchmarkValues.benchmarkId, benchmarks.id))
    .leftJoin(
      benchmarkSourceMeta,
      and(
        eq(benchmarkSourceMeta.benchmarkId, benchmarks.id),
        eq(benchmarkSourceMeta.source, benchmarkValues.source)
      )
    )
    .where(and(activeEntityFilter, isAaSource, not(isAaMajorIndexSql)))
    .as("aa_non_major_ranked");

  const collapsedAaBranch = db
    .select({
      id: aaCollapsedSubquery.id,
      providerId: aaCollapsedSubquery.providerId,
      providerName: aaCollapsedSubquery.providerName,
      providerConfig: aaCollapsedSubquery.providerConfig,
      modelName: aaCollapsedSubquery.modelName,
      benchmarkName: aaCollapsedSubquery.benchmarkName,
      benchmarkType: aaCollapsedSubquery.benchmarkType,
      higherIsBetter: aaCollapsedSubquery.higherIsBetter,
      benchmarkTypeOverride: aaCollapsedSubquery.benchmarkTypeOverride,
      benchmarkCanonicalKey: aaCollapsedSubquery.benchmarkCanonicalKey,
      modalities: aaCollapsedSubquery.modalities,
      modalitiesOverride: aaCollapsedSubquery.modalitiesOverride,
      benchTime: aaCollapsedSubquery.benchTime,
      valueRaw: aaCollapsedSubquery.valueRaw,
      valueNum: aaCollapsedSubquery.valueNum,
      valueNum2: aaCollapsedSubquery.valueNum2,
      valueNote: aaCollapsedSubquery.valueNote,
      source: aaCollapsedSubquery.source,
      updatedAt: aaCollapsedSubquery.updatedAt,
      historyCount: aaCollapsedSubquery.historyCount
    })
    .from(aaCollapsedSubquery)
    .where(eq(aaCollapsedSubquery.rn, 1));

  const rows = await unionAll(fullHistoryBranch, collapsedAaBranch)
    .orderBy(desc(sql`bench_time`), desc(sql`id`))
    .limit(DEFAULT_MAX_DASHBOARD_ROWS);

  return enrichDashboardRows(rows);
}

export async function getPublicSnapshotRows(forceVersion?: string): Promise<DashboardRow[]> {
  return withVersionedCache(
    publicSnapshotRowsStore,
    "all",
    {
      versionProbeTtlMs: CACHE_VERSION_PROBE_TTL_MS,
      staleIfErrorMs: CACHE_STALE_IF_ERROR_MS,
      getVersion: getDashboardCacheVersion,
      loader: async (version) => {
        const rows = await loadPublicSnapshotRows();
        const current = await getCacheVersions({ fresh: true });
        if (current.dashboard !== version) throw new CacheVersionChangedError(current);
        return rows;
      },
      forceVersion
    }
  );
}

async function loadCellHistoryByRecordId(recordId: number): Promise<CellHistoryEntry[] | null> {
  const [anchor] = await db
    .select({
      modelId: benchmarkValues.modelId,
      benchmarkId: benchmarkValues.benchmarkId,
      source: benchmarkValues.source,
      benchTime: benchmarkValues.benchTime
    })
    .from(benchmarkValues)
    .innerJoin(models, eq(benchmarkValues.modelId, models.id))
    .innerJoin(benchmarks, eq(benchmarkValues.benchmarkId, benchmarks.id))
    .where(
      and(
        eq(benchmarkValues.id, recordId),
        isNull(models.mergedIntoModelId),
        isNull(benchmarks.mergedIntoBenchmarkId)
      )
    )
    .limit(1);

  if (!anchor) return null;

  const trimmedSource = anchor.source?.trim() ?? "";
  const isAaAnchor = (AA_SOURCE_VALUES as readonly string[]).includes(trimmedSource);
  const sourceCondition = isAaAnchor
    ? inArray(benchmarkValues.source, [...AA_SOURCE_VALUES])
    : trimmedSource.length > 0
      ? eq(benchmarkValues.source, anchor.source!)
      : or(isNull(benchmarkValues.source), eq(benchmarkValues.source, ""));

  const rows = await db
    .select({
      recordId: benchmarkValues.id,
      benchTime: benchmarkValues.benchTime,
      valueRaw: benchmarkValues.valueRaw,
      valueNum: benchmarkValues.valueNum,
      valueNum2: benchmarkValues.valueNum2,
      valueNote: benchmarkValues.valueNote,
      source: benchmarkValues.source
    })
    .from(benchmarkValues)
    .where(
      and(
        eq(benchmarkValues.modelId, anchor.modelId),
        eq(benchmarkValues.benchmarkId, anchor.benchmarkId),
        isNotNull(benchmarkValues.valueNum),
        ...(anchor.benchTime instanceof Date ? [lte(benchmarkValues.benchTime, anchor.benchTime)] : []),
        sourceCondition
      )
    )
    .orderBy(desc(benchmarkValues.benchTime), desc(benchmarkValues.id))
    .limit(MAX_CELL_HISTORY_ENTRIES);

  rows.reverse();

  return rows.map((row) => ({
    recordId: row.recordId,
    valueRaw: row.valueRaw,
    valueNum: toNullableNumber(row.valueNum),
    valueNum2: toNullableNumber(row.valueNum2),
    valueNote: row.valueNote,
    source: isAaAnchor ? AA_CANONICAL_SOURCE : row.source,
    benchTime: row.benchTime.toISOString()
  }));
}

export async function getCellHistoryByRecordId(
  recordId: number,
  forceVersion?: string
): Promise<CellHistoryEntry[] | null> {
  return withVersionedCache(
    cellHistoryStore,
    String(recordId),
    {
      versionProbeTtlMs: CACHE_VERSION_PROBE_TTL_MS,
      staleIfErrorMs: CACHE_STALE_IF_ERROR_MS,
      getVersion: getDashboardCacheVersion,
      loader: async (version) => {
        const entries = await loadCellHistoryByRecordId(recordId);
        const current = await getCacheVersions({ fresh: true });
        if (current.dashboard !== version) throw new CacheVersionChangedError(current);
        return entries;
      },
      forceVersion
    }
  );
}

export async function getDashboardRows(
  limit: number | null = null,
  sourceFilter?: string | null,
  forceVersion?: string
): Promise<DashboardRow[]> {
  const rawLimit =
    typeof limit === "number" && Number.isFinite(limit) && limit > 0
      ? Math.trunc(limit)
      : DEFAULT_MAX_DASHBOARD_ROWS;
  const normalizedLimit = Math.min(rawLimit, DEFAULT_MAX_DASHBOARD_ROWS);
  const normalizedSourceFilter = sourceFilter?.trim() || null;
  const cacheKey = `${normalizedLimit ?? "all"}::${normalizeSourceFilterKey(normalizedSourceFilter)}`;

  return withVersionedCache(
    dashboardRowsStore,
    cacheKey,
    {
      versionProbeTtlMs: CACHE_VERSION_PROBE_TTL_MS,
      staleIfErrorMs: CACHE_STALE_IF_ERROR_MS,
      getVersion: getDashboardCacheVersion,
      loader: async (version) => {
        const rows = await loadDashboardRows(normalizedLimit, normalizedSourceFilter);
        const current = await getCacheVersions({ fresh: true });
        if (current.dashboard !== version) throw new CacheVersionChangedError(current);
        return rows;
      },
      forceVersion
    }
  );
}

export type DashboardStats = {
  providerCount: number;
  modelCount: number;
  benchmarkCount: number;
  totalRecords: number;
};

async function loadDashboardStats(sourceFilter: string | null): Promise<DashboardStats> {
  const whereClause = resolveDashboardWhereClause(sourceFilter);

  const [result] = await db
    .select({
      providerCount: countDistinct(providers.id),
      modelCount: countDistinct(models.id),
      benchmarkCount: countDistinct(benchmarks.id),
      totalRecords: count()
    })
    .from(benchmarkValues)
    .innerJoin(models, eq(benchmarkValues.modelId, models.id))
    .innerJoin(providers, eq(models.providerId, providers.id))
    .innerJoin(benchmarks, eq(benchmarkValues.benchmarkId, benchmarks.id))
    .where(whereClause);

  return {
    providerCount: Number(result?.providerCount ?? 0),
    modelCount: Number(result?.modelCount ?? 0),
    benchmarkCount: Number(result?.benchmarkCount ?? 0),
    totalRecords: Number(result?.totalRecords ?? 0)
  };
}

export async function getDashboardStats(
  sourceFilter?: string | null,
  forceVersion?: string
): Promise<DashboardStats> {
  const normalizedSourceFilter = sourceFilter?.trim() || null;
  const cacheKey = normalizeSourceFilterKey(normalizedSourceFilter);

  return withVersionedCache(
    dashboardStatsStore,
    cacheKey,
    {
      versionProbeTtlMs: CACHE_VERSION_PROBE_TTL_MS,
      staleIfErrorMs: CACHE_STALE_IF_ERROR_MS,
      getVersion: getDashboardCacheVersion,
      loader: async (version) => {
        const stats = await loadDashboardStats(normalizedSourceFilter);
        const current = await getCacheVersions({ fresh: true });
        if (current.dashboard !== version) throw new CacheVersionChangedError(current);
        return stats;
      },
      forceVersion
    }
  );
}

export async function getActiveEntities() {
  const [providerRows, modelRows, benchmarkRows, benchmarkValueStats] = await Promise.all([
    db.select().from(providers).orderBy(providers.name),
    db
      .select()
      .from(models)
      .where(isNull(models.mergedIntoModelId))
      .orderBy(models.modelName),
    db
      .select()
      .from(benchmarks)
      .where(isNull(benchmarks.mergedIntoBenchmarkId))
      .orderBy(benchmarks.benchmarkName),
    db
      .select({
        benchmarkId: benchmarkValues.benchmarkId,
        valueCount: sql<number>`count(*)`,
        overHundredValueCount: sql<number>`count(*) filter (where ${benchmarkValues.valueNum} > 100 or ${benchmarkValues.valueNum2} > 100)`
      })
      .from(benchmarkValues)
      .groupBy(benchmarkValues.benchmarkId)
  ]);

  const statsByBenchmarkId = new Map(
    benchmarkValueStats.map((item) => [
      item.benchmarkId,
      {
        valueCount: toNullableNumber(item.valueCount) ?? 0,
        overHundredValueCount: toNullableNumber(item.overHundredValueCount) ?? 0
      }
    ])
  );

  return {
    providers: providerRows,
    models: modelRows,
    benchmarks: benchmarkRows.map((benchmark) => ({
      ...benchmark,
      valueCount: statsByBenchmarkId.get(benchmark.id)?.valueCount ?? 0,
      overHundredValueCount: statsByBenchmarkId.get(benchmark.id)?.overHundredValueCount ?? 0
    }))
  };
}

async function loadSourceOptions(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ source: benchmarkValues.source })
    .from(benchmarkValues)
    .where(isNotNull(benchmarkValues.source))
    .orderBy(benchmarkValues.source);

  const normalized = rows
    .map((item) => item.source?.trim() ?? "")
    .filter((item): item is string => item.length > 0);

  // Keep post-trim uniqueness semantics stable even if DB distinct values differ
  // only by surrounding whitespace.
  return Array.from(new Set(normalized));
}

export async function getSourceOptions(forceVersion?: string): Promise<string[]> {
  return withVersionedCache(
    sourceOptionsStore,
    "all",
    {
      versionProbeTtlMs: CACHE_VERSION_PROBE_TTL_MS,
      staleIfErrorMs: CACHE_STALE_IF_ERROR_MS,
      getVersion: getDashboardCacheVersion,
      loader: loadSourceOptions,
      forceVersion
    }
  );
}

export type ModelParamsInfo = {
  modelId: number;
  modelName: string;
  /** 总参数量（B）。null 表示未填写 */
  totalParamsB: number | null;
  /** 激活参数量（B）。null 表示稠密模型或未填写 */
  activatedParamsB: number | null;
  isEstimated: boolean;
  note: string | null;
};

/**
 * 参数量是模型自身属性，与 benchmark_values 无关，因此不能复用 dashboard rows
 * （那是 benchmark_values 驱动的，尚无测评值的模型不会出现在里面）。
 */
async function loadModelParamsRows(): Promise<ModelParamsInfo[]> {
  const rows = await db
    .select({
      modelId: models.id,
      modelName: models.modelName,
      totalParamsB: models.totalParamsB,
      activatedParamsB: models.activatedParamsB,
      paramsIsEstimated: models.paramsIsEstimated,
      paramsNote: models.paramsNote
    })
    .from(models)
    .where(isNull(models.mergedIntoModelId))
    .orderBy(models.modelName);

  return rows
    .map((row) => ({
      modelId: row.modelId,
      modelName: row.modelName,
      totalParamsB: toNullableNumber(row.totalParamsB),
      activatedParamsB: toNullableNumber(row.activatedParamsB),
      isEstimated: row.paramsIsEstimated,
      note: row.paramsNote
    }))
    .filter((row) => row.totalParamsB !== null || row.activatedParamsB !== null);
}

export async function getModelParamsRows(forceVersion?: string): Promise<ModelParamsInfo[]> {
  return withVersionedCache(
    modelParamsStore,
    "all",
    {
      versionProbeTtlMs: CACHE_VERSION_PROBE_TTL_MS,
      staleIfErrorMs: CACHE_STALE_IF_ERROR_MS,
      getVersion: getDashboardCacheVersion,
      loader: loadModelParamsRows,
      forceVersion
    }
  );
}

function rowsToSettingsRecord(rows: Array<{ key: string; valueJson: unknown }>): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const row of rows) {
    if (isUnsafeSettingKey(row.key)) continue;
    Object.defineProperty(result, row.key, {
      value: row.valueJson,
      enumerable: true,
      writable: true,
      configurable: true
    });
  }

  return result;
}

export async function getSettings(executor: Pick<typeof db, "select"> = db) {
  const rows = await executor.select().from(settings);
  return rowsToSettingsRecord(rows);
}

export async function getSettingsByKeys(
  keys: readonly string[],
  executor: Pick<typeof db, "select"> = db
) {
  const safeKeys = keys.filter((key) => !isUnsafeSettingKey(key));
  if (safeKeys.length === 0) return {};

  const rows = await executor
    .select()
    .from(settings)
    .where(inArray(settings.key, safeKeys));
  return rowsToSettingsRecord(rows);
}

export type MergedEntityRecord = {
  entityType: "model" | "benchmark";
  sourceId: number;
  sourceName: string;
  targetId: number;
  targetName: string;
};

export async function getMergedEntityRecords(): Promise<MergedEntityRecord[]> {
  const [mergedModels, mergedBenchmarks] = await Promise.all([
    db
      .select({ sourceId: models.id, sourceName: models.modelName, targetId: models.mergedIntoModelId })
      .from(models)
      .where(isNotNull(models.mergedIntoModelId)),
    db
      .select({ sourceId: benchmarks.id, sourceName: benchmarks.benchmarkName, targetId: benchmarks.mergedIntoBenchmarkId })
      .from(benchmarks)
      .where(isNotNull(benchmarks.mergedIntoBenchmarkId))
  ]);

  const modelTargetIds = Array.from(
    new Set(mergedModels.map((item) => item.targetId).filter((id): id is number => id !== null))
  );
  const benchmarkTargetIds = Array.from(
    new Set(mergedBenchmarks.map((item) => item.targetId).filter((id): id is number => id !== null))
  );

  const [targetModels, targetBenchmarks] = await Promise.all([
    modelTargetIds.length > 0
      ? db.select({ id: models.id, modelName: models.modelName }).from(models).where(inArray(models.id, modelTargetIds))
      : Promise.resolve([]),
    benchmarkTargetIds.length > 0
      ? db
          .select({ id: benchmarks.id, benchmarkName: benchmarks.benchmarkName, benchmarkType: benchmarks.benchmarkType })
          .from(benchmarks)
          .where(inArray(benchmarks.id, benchmarkTargetIds))
      : Promise.resolve([])
  ]);

  const modelNameById = new Map(targetModels.map((item) => [item.id, item.modelName]));
  const benchmarkNameById = new Map(
    targetBenchmarks.map((item) => [item.id, `${item.benchmarkName} (${item.benchmarkType})`])
  );

  const modelRecords: MergedEntityRecord[] = mergedModels
    .filter((item) => item.targetId !== null)
    .map((item) => ({
      entityType: "model",
      sourceId: item.sourceId,
      sourceName: item.sourceName,
      targetId: item.targetId as number,
      targetName: modelNameById.get(item.targetId as number) ?? `#${item.targetId}`
    }));

  const benchmarkRecords: MergedEntityRecord[] = mergedBenchmarks
    .filter((item) => item.targetId !== null)
    .map((item) => ({
      entityType: "benchmark",
      sourceId: item.sourceId,
      sourceName: item.sourceName,
      targetId: item.targetId as number,
      targetName: benchmarkNameById.get(item.targetId as number) ?? `#${item.targetId}`
    }));

  return [...modelRecords, ...benchmarkRecords].sort((a, b) => {
    const typeCompare = a.entityType.localeCompare(b.entityType);
    if (typeCompare !== 0) return typeCompare;
    return a.sourceName.localeCompare(b.sourceName, "zh-Hans-CN");
  });
}

export async function saveSetting(input: {
  key: string;
  valueJson: unknown;
  updatedBy?: string;
  note?: string;
}, executor: Pick<typeof db, "insert"> = db) {
  await executor
    .insert(settings)
    .values({
      key: input.key,
      valueJson: input.valueJson,
      updatedAt: new Date(),
      updatedBy: input.updatedBy,
      note: input.note
    })
    .onConflictDoUpdate({
      target: settings.key,
      set: {
        valueJson: input.valueJson,
        updatedAt: new Date(),
        updatedBy: input.updatedBy,
        note: input.note
      }
    });
}
