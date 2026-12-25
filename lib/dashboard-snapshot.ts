import { toMatrixInputRow } from "@/components/benchmark-matrix/map-row";
import { hasPublicModelPriceData, type ModelPriceInfo } from "@/components/benchmark-matrix/types";
import { getCacheVersions } from "@/lib/cache-versions";
import {
  getDashboardStats,
  getModelParamsRows,
  getPublicSnapshotRows,
  getSettingsByKeys,
  getSourceOptions
} from "@/lib/db/queries";
import { getModelPricingRows, type ModelPricingRow } from "@/lib/model-pricing";
import {
  EXPORT_FOOTNOTE_ALIGNS,
  type ExportFootnoteAlign,
  type PublicDashboardSnapshot,
  type PublicDashboardSnapshotVersions
} from "@/lib/dashboard-snapshot-cache";
import {
  ARTIFICIAL_ANALYSIS_SETTINGS_KEY,
  normalizeImportConfig,
  toAaVersionCutoffs
} from "@/lib/external-providers/artificial-analysis";

type ParsedExportFootnote = {
  exportFootnoteText?: string;
  exportFootnoteAlign: ExportFootnoteAlign;
};

function isExportFootnoteAlign(value: unknown): value is ExportFootnoteAlign {
  return typeof value === "string" && (EXPORT_FOOTNOTE_ALIGNS as readonly string[]).includes(value);
}

export function parseExportFootnote(rawFootnote: unknown): ParsedExportFootnote {
  if (typeof rawFootnote === "string") {
    return {
      exportFootnoteText: rawFootnote,
      exportFootnoteAlign: "center"
    };
  }

  if (rawFootnote && typeof rawFootnote === "object") {
    const config = rawFootnote as Record<string, unknown>;
    return {
      exportFootnoteText: typeof config.text === "string" ? config.text : undefined,
      exportFootnoteAlign: isExportFootnoteAlign(config.align) ? config.align : "center"
    };
  }

  return { exportFootnoteAlign: "center" };
}

export function toPublicModelPrice(row: Pick<
  ModelPricingRow,
  "modelId" | "modelName" | "inputCost" | "outputCost" | "cacheReadCost" | "lastSyncedAt" | "updatedAt"
> & {
  releaseDate?: string | null;
}): PublicDashboardSnapshot["modelPrices"][number] {
  const mapped: ModelPriceInfo = {
    modelName: row.modelName,
    inputCost: row.inputCost,
    outputCost: row.outputCost,
    cacheReadCost: row.cacheReadCost
  };

  if (typeof row.modelId === "number") {
    mapped.modelId = row.modelId;
  }

  const releaseDate = row.releaseDate?.trim();
  if (releaseDate) {
    mapped.releaseDate = releaseDate;
  }

  if (row.lastSyncedAt) {
    mapped.lastSyncedAt = row.lastSyncedAt;
  }

  if (row.updatedAt) {
    mapped.updatedAt = row.updatedAt;
  }

  return mapped;
}

export async function getPublicDashboardSnapshotVersions(options?: { fresh?: boolean }): Promise<PublicDashboardSnapshotVersions> {
  const { dashboard, pricing, settings } = await getCacheVersions(options);

  return { dashboard, pricing, settings };
}

export async function loadPublicDashboardSnapshot(
  versions?: PublicDashboardSnapshotVersions
): Promise<PublicDashboardSnapshot> {
  const resolved = versions ?? await getPublicDashboardSnapshotVersions();
  const [rows, sourceOptions, stats, modelPrices, modelParams, settings] = await Promise.all([
    getPublicSnapshotRows(resolved.dashboard),
    getSourceOptions(resolved.dashboard),
    getDashboardStats(null, resolved.dashboard),
    getModelPricingRows(resolved.pricing),
    getModelParamsRows(resolved.dashboard),
    getSettingsByKeys([ARTIFICIAL_ANALYSIS_SETTINGS_KEY, "export_footnote_text"])
  ]);

  const rawAaConfig = settings[ARTIFICIAL_ANALYSIS_SETTINGS_KEY];
  const aaConfig = normalizeImportConfig(rawAaConfig);
  const aaVersionCutoffs = toAaVersionCutoffs(aaConfig.intelligenceIndexVersionHistory);

  return {
    versions: resolved,
    rows: rows.map(toMatrixInputRow),
    sourceOptions,
    stats,
    modelPrices: modelPrices.map(toPublicModelPrice).filter(hasPublicModelPriceData),
    modelParams,
    // 只有真拿到切分点才下发。老配置没有版本历史字段、历史为空、历史全是非法日期，
    // 都属于「不知道版本时间轴」，不能当成「明确关闭版本切分」：字段缺省后前端
    // 退回代码里的冷启动种子，与导入路径对 undefined 的处理保持一致。
    ...(aaVersionCutoffs.length > 0 ? { aaVersionCutoffs } : {}),
    ...parseExportFootnote(settings.export_footnote_text)
  };
}
