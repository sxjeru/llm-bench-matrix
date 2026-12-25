import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { withCacheMutation } from "@/lib/cache-mutation";
import { db } from "@/lib/db/client";
import { models, providers } from "@/lib/db/schema";
import {
  MAX_PARAMS_B,
  MIN_PARAMS_B,
  hasParamsSuggestionValue,
  parseModelParamsFromName
} from "@/lib/model-params-parse";

/**
 * 参数量是模型自身属性，直接存在 models 表上。
 *
 * 这里不需要 pricing 那套 manualOverride / matchConfidence：没有后台自动同步，
 * 名称解析只作为建议呈现，落库的值全部经过管理员确认。
 */

export type ModelParamsAdminRow = {
  modelId: number;
  modelName: string;
  providerName: string;
  /** 模型在数据库中的添加时间，用于列表排序 */
  modelCreatedAt: string;
  totalParamsB: number | null;
  activatedParamsB: number | null;
  isEstimated: boolean;
  note: string | null;
  /** 由模型名推断出的建议值，前端展示为「可采纳」提示 */
  suggestion: {
    totalParamsB: number | null;
    activatedParamsB: number | null;
    isEstimated: boolean;
    note: string | null;
  } | null;
};

export type ModelParamsApplySuggestionsResult = {
  appliedCount: number;
  skippedCount: number;
};

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

async function selectModelParamsRows() {
  return db
    .select({
      modelId: models.id,
      modelName: models.modelName,
      modelCreatedAt: models.createdAt,
      providerName: providers.name,
      totalParamsB: models.totalParamsB,
      activatedParamsB: models.activatedParamsB,
      paramsIsEstimated: models.paramsIsEstimated,
      paramsNote: models.paramsNote
    })
    .from(models)
    .innerJoin(providers, eq(models.providerId, providers.id))
    .where(isNull(models.mergedIntoModelId))
    .orderBy(providers.name, models.modelName);
}

export async function getAdminModelParamsRows(): Promise<ModelParamsAdminRow[]> {
  const rows = await selectModelParamsRows();

  return rows
    .map((row) => {
      const parsed = parseModelParamsFromName(row.modelName);

      return {
        modelId: row.modelId,
        modelName: row.modelName,
        providerName: row.providerName,
        modelCreatedAt: row.modelCreatedAt instanceof Date
          ? row.modelCreatedAt.toISOString()
          : "1970-01-01T00:00:00.000Z",
        totalParamsB: toNullableNumber(row.totalParamsB),
        activatedParamsB: toNullableNumber(row.activatedParamsB),
        isEstimated: row.paramsIsEstimated,
        note: row.paramsNote,
        suggestion: parsed
      };
    })
    .sort((a, b) => Date.parse(b.modelCreatedAt) - Date.parse(a.modelCreatedAt));
}

// 上下界的来历见 MIN_PARAMS_B / MAX_PARAMS_B 的注释：都是 DB 列精度换算出来的，
// 在这里拦下才能返回可读错误，否则会变成 Postgres 的 numeric overflow / CHECK 报错。
const nullableParams = z
  .number()
  .min(MIN_PARAMS_B, `参数量不能小于 ${MIN_PARAMS_B}B`)
  .max(MAX_PARAMS_B, `参数量不能大于 ${MAX_PARAMS_B}B`)
  .nullable()
  .optional();

const updateSchema = z
  .object({
    modelId: z.number().int().positive(),
    totalParamsB: nullableParams,
    activatedParamsB: nullableParams,
    isEstimated: z.boolean().optional(),
    note: z.string().trim().max(500).nullable().optional()
  })
  .refine(
    (input) =>
      input.totalParamsB === null ||
      input.totalParamsB === undefined ||
      input.activatedParamsB === null ||
      input.activatedParamsB === undefined ||
      input.activatedParamsB <= input.totalParamsB,
    { message: "激活参数量不能大于总参数量", path: ["activatedParamsB"] }
  );

export type ModelParamsUpdateInput = z.input<typeof updateSchema>;

type ParsedModelParamsUpdate = z.output<typeof updateSchema>;

/** 把一条校验后的输入展开成 models 表的更新列，单条与批量共用 */
function buildModelParamsUpdateValues(parsed: ParsedModelParamsUpdate) {
  const updateValues: Partial<typeof models.$inferInsert> = {};

  if (parsed.totalParamsB !== undefined) {
    updateValues.totalParamsB = parsed.totalParamsB === null ? null : parsed.totalParamsB.toString();
  }
  if (parsed.activatedParamsB !== undefined) {
    updateValues.activatedParamsB = parsed.activatedParamsB === null ? null : parsed.activatedParamsB.toString();
  }
  if (parsed.isEstimated !== undefined) {
    updateValues.paramsIsEstimated = parsed.isEstimated;
  }
  if (parsed.note !== undefined) {
    updateValues.paramsNote = parsed.note && parsed.note.length > 0 ? parsed.note : null;
  }

  return updateValues;
}

export async function updateModelParams(input: ModelParamsUpdateInput) {
  const parsed = updateSchema.parse(input);
  const updateValues = buildModelParamsUpdateValues(parsed);

  if (Object.keys(updateValues).length === 0) {
    return { ok: true, modelId: parsed.modelId, updated: false };
  }

  return withCacheMutation(["dashboard"], async (tx) => {
    const [updated] = await tx
      .update(models)
      .set(updateValues)
      .where(eq(models.id, parsed.modelId))
      .returning({ id: models.id, modelName: models.modelName });

    if (!updated) {
      throw new Error(`model not found: ${parsed.modelId}`);
    }

    return { ok: true, modelId: updated.id, modelName: updated.modelName, updated: true };
  });
}

/** 后台「保存全部修改」一次最多提交的条数 */
const MAX_MODEL_PARAMS_BATCH_SIZE = 500;

/**
 * 批量保存参数量：先整体校验，再在一个事务里逐条更新。
 *
 * 任何一条不合法或找不到模型就整批回滚，避免出现保存一半的中间态；
 * 校验错误带上 modelId，前端才能指出是哪个模型填错了。同一 modelId 以最后一条为准。
 */
export async function updateModelParamsBatch(inputs: ModelParamsUpdateInput[]) {
  if (!Array.isArray(inputs)) {
    throw new Error("批量保存参数量需要传入数组");
  }
  if (inputs.length > MAX_MODEL_PARAMS_BATCH_SIZE) {
    throw new Error(`单次最多批量保存 ${MAX_MODEL_PARAMS_BATCH_SIZE} 条参数量`);
  }

  const parsedByModelId = new Map<number, ParsedModelParamsUpdate>();

  for (const [index, input] of inputs.entries()) {
    const result = updateSchema.safeParse(input);
    if (!result.success) {
      const rawModelId = (input as { modelId?: unknown } | null | undefined)?.modelId;
      const label = typeof rawModelId === "number" ? `模型 #${rawModelId}` : `第 ${index + 1} 条`;
      const detail = result.error.issues
        .map((issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`)
        .join("; ");
      throw new Error(`${label} 的参数量数据不合法（${detail}）`);
    }

    parsedByModelId.set(result.data.modelId, result.data);
  }

  const pending = [...parsedByModelId.values()]
    .map((parsed) => ({ modelId: parsed.modelId, updateValues: buildModelParamsUpdateValues(parsed) }))
    .filter((item) => Object.keys(item.updateValues).length > 0);

  if (pending.length === 0) {
    return { ok: true, updatedCount: 0 };
  }

  await withCacheMutation(["dashboard"], async (tx) => {
    for (const item of pending) {
      const [updated] = await tx
        .update(models)
        .set(item.updateValues)
        .where(eq(models.id, item.modelId))
        .returning({ id: models.id });

      if (!updated) {
        throw new Error(`model not found: ${item.modelId}`);
      }
    }
  });

  return { ok: true, updatedCount: pending.length };
}

/**
 * 批量采纳模型名解析建议。
 *
 * 只填空字段：已有数值的模型一律跳过，避免覆盖人工录入的结果。
 */
export async function applyModelParamsSuggestions(
  modelIds?: number[]
): Promise<ModelParamsApplySuggestionsResult> {
  const rows = await selectModelParamsRows();
  const targetIds = modelIds && modelIds.length > 0 ? new Set(modelIds) : null;

  let appliedCount = 0;
  let skippedCount = 0;
  const updates: Array<{ modelId: number; totalParamsB: string; activatedParamsB: string | null; isEstimated: boolean }> = [];

  for (const row of rows) {
    if (targetIds && !targetIds.has(row.modelId)) continue;

    const hasExistingValue =
      toNullableNumber(row.totalParamsB) !== null || toNullableNumber(row.activatedParamsB) !== null;
    if (hasExistingValue) {
      skippedCount += 1;
      continue;
    }

    const parsed = parseModelParamsFromName(row.modelName);
    if (!hasParamsSuggestionValue(parsed) || parsed?.totalParamsB == null) {
      skippedCount += 1;
      continue;
    }

    updates.push({
      modelId: row.modelId,
      totalParamsB: parsed.totalParamsB.toString(),
      activatedParamsB: parsed.activatedParamsB === null ? null : parsed.activatedParamsB.toString(),
      isEstimated: parsed.isEstimated
    });
  }

  if (updates.length > 0) {
    await withCacheMutation(["dashboard"], async (tx) => {
      for (const update of updates) {
        // Guard inside the transaction so concurrent manual edits or merges are never overwritten.
        const [updated] = await tx
          .update(models)
          .set({
            totalParamsB: update.totalParamsB,
            activatedParamsB: update.activatedParamsB,
            paramsIsEstimated: update.isEstimated
          })
          .where(and(
            eq(models.id, update.modelId),
            isNull(models.totalParamsB),
            isNull(models.activatedParamsB),
            isNull(models.mergedIntoModelId)
          ))
          .returning({ id: models.id });

        if (updated) {
          appliedCount += 1;
        } else {
          skippedCount += 1;
        }
      }
    });
  }

  return { appliedCount, skippedCount };
}

export async function getModelParamsFilledCount(): Promise<number> {
  const [result] = await db
    .select({ count: sql<number>`count(*)` })
    .from(models)
    .where(sql`${models.mergedIntoModelId} is null and ${models.totalParamsB} is not null`);

  return Number(result?.count ?? 0);
}
