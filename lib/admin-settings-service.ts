import { z } from "zod";
import { ADMIN_EDITABLE_SETTING_KEYS, isRestrictedSettingKey } from "@/lib/admin-constants";
import { withCacheMutation } from "@/lib/cache-mutation";
import { ENTITY_CACHE_DOMAINS } from "@/lib/cache-invalidation";
import { rebuildBenchmarkCanonicalKeysByRule, rebuildModelCanonicalKeysByRule } from "@/lib/admin-service";
import { saveSetting } from "@/lib/db/queries";

const exportFootnoteSchema = z.union([
  z.string().max(2000),
  z.object({
    text: z.string().max(2000),
    align: z.enum(["left", "center", "right"]).optional()
  })
]);

const modelDedupeRuleSchema = z.object({
  lowercase: z.boolean().optional(),
  removeHyphen: z.boolean().optional(),
  removeSpace: z.boolean().optional(),
  removeDot: z.boolean().optional()
});

function assertEditableSetting(key: string, valueJson: unknown): unknown {
  if (key.startsWith("cache_version:")) {
    throw new Error("缓存版本号由系统管理");
  }
  if (isRestrictedSettingKey(key) || !ADMIN_EDITABLE_SETTING_KEYS.has(key)) {
    throw new Error("不允许通过此接口修改该设置项");
  }
  if (key === "export_footnote_text") {
    const parsed = exportFootnoteSchema.safeParse(valueJson);
    if (!parsed.success) {
      throw new Error("脚注配置格式不正确");
    }
    return parsed.data;
  }
  if (key === "model_dedupe_rule") {
    const parsed = modelDedupeRuleSchema.safeParse(valueJson);
    if (!parsed.success) {
      throw new Error("模型重复识别规则格式不正确");
    }
    return parsed.data;
  }
  throw new Error("不允许通过此接口修改该设置项");
}

export async function updateAdminSetting(input: Parameters<typeof saveSetting>[0]) {
  const validatedValueJson = assertEditableSetting(input.key, input.valueJson);
  const nextInput = { ...input, valueJson: validatedValueJson };

  return withCacheMutation(
    nextInput.key === "model_dedupe_rule" ? [...ENTITY_CACHE_DOMAINS, "settings"] : ["settings"],
    async (tx) => {
      await saveSetting(nextInput, tx);
      if (nextInput.key !== "model_dedupe_rule") return { ok: true };

      // Both rebuilds share the setting transaction, so a failure rolls back all three.
      const model = await rebuildModelCanonicalKeysByRule(nextInput.valueJson, tx);
      const benchmark = await rebuildBenchmarkCanonicalKeysByRule(nextInput.valueJson, tx);
      return {
        ok: true,
        rebuildResult: {
          model,
          benchmark,
          mergedCount: model.mergedCount,
          benchmarkMergedCount: benchmark.mergedCount
        }
      };
    }
  );
}
