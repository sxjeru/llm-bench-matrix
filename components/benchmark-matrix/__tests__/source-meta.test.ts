import { describe, expect, test } from "vitest";
import { SOURCE_ALL, SOURCE_EMPTY } from "@/components/benchmark-matrix/constants";
import {
  buildRecentUpdatedSourceItems,
  buildSourceMetaGroups,
  buildSourceMetaList,
  buildSourceTimeBuckets,
  filterAndSortSourceMeta,
  formatSourceShortTime,
  SOURCE_GROUP_OTHER_KEY,
  SOURCE_GROUP_SPECIAL_KEY
} from "@/components/benchmark-matrix/source-meta";
import type { MatrixInputRow } from "@/components/benchmark-matrix/types";

function makeRow(partial: Partial<MatrixInputRow> & { modelName: string; providerName: string; source: string }): MatrixInputRow {
  return {
    benchmarkName: "Bench-1",
    benchmarkType: "General",
    benchTime: "2026-05-01T00:00:00.000Z",
    valueRaw: "80",
    valueNum: 80,
    ...partial
  };
}

describe("source-meta", () => {
  test("按厂商归属分组，单源厂商收进其他来源，特殊源置于总览组", () => {
    const rows: MatrixInputRow[] = [
      makeRow({ providerName: "Anthropic", providerBrandColor: "#e09a0e", modelName: "Claude Opus 5", source: "text:Claude Opus 5" }),
      makeRow({ providerName: "Anthropic", providerBrandColor: "#e09a0e", modelName: "Claude Sonnet 5", source: "text:Claude Sonnet 5" }),
      makeRow({ providerName: "SoloLab", modelName: "Solo-1", source: "text:Solo-1" }),
      makeRow({ providerName: "AA", modelName: "Model X", source: "text:Artificial Analysis" })
    ];
    const sourceOptions = [
      { key: SOURCE_ALL, label: "All" },
      { key: "text:Artificial Analysis", label: "text:Artificial Analysis" },
      { key: "text:Claude Opus 5", label: "text:Claude Opus 5" },
      { key: "text:Claude Sonnet 5", label: "text:Claude Sonnet 5" },
      { key: "text:Solo-1", label: "text:Solo-1" },
      { key: "text:Ghost-2", label: "text:Ghost-2" },
      { key: "text:Ghost-1", label: "text:Ghost-1" },
      { key: SOURCE_EMPTY, label: "未标注" }
    ];
    const newState = new Map([
      ["text:Claude Opus 5", { updatedAtMs: Date.parse("2026-05-10T00:00:00.000Z"), isNew: true }]
    ]);

    const list = buildSourceMetaList(rows, sourceOptions, newState);
    const byKey = new Map(list.map((item) => [item.key, item]));

    expect(byKey.get(SOURCE_ALL)?.groupKey).toBe(SOURCE_GROUP_SPECIAL_KEY);
    expect(byKey.get("text:Artificial Analysis")?.isAggregator).toBe(true);
    expect(byKey.get("text:Claude Opus 5")?.groupLabel).toBe("Anthropic");
    expect(byKey.get("text:Claude Opus 5")?.isNew).toBe(true);
    expect(byKey.get("text:Solo-1")?.groupKey).toBe(SOURCE_GROUP_OTHER_KEY);
    // 无 provider 匹配但同 family key >= 2 个的源会自动归组
    expect(byKey.get("text:Ghost-1")?.groupKey).toMatch(/^family:/);
    expect(byKey.get("text:Ghost-1")?.groupKey).toBe(byKey.get("text:Ghost-2")?.groupKey);
    expect(byKey.get("text:Ghost-1")?.groupLabel).toBe("Ghost");
    expect(byKey.get(SOURCE_EMPTY)?.groupKey).toBe(SOURCE_GROUP_OTHER_KEY);

    const groupsByCount = buildSourceMetaGroups(list);
    expect(groupsByCount[0]?.key).toBe(SOURCE_GROUP_SPECIAL_KEY);
    expect(groupsByCount[0]?.label).toBe("总览");
    expect(groupsByCount.at(-1)?.key).toBe(SOURCE_GROUP_OTHER_KEY);
    expect(groupsByCount.find((g) => g.label === "Anthropic")?.items.map((i) => i.displayText)).toEqual([
      "Claude Opus 5",
      "Claude Sonnet 5"
    ]);

    const groupsByAlpha = buildSourceMetaGroups(list, "alpha");
    expect(groupsByAlpha.map((g) => g.label)).toEqual(["总览", "Anthropic", "Ghost", "其他来源"]);
  });

  test("搜索按相关度排序并支持厂商名与语法过滤", () => {
    const rows: MatrixInputRow[] = [
      makeRow({ providerName: "Anthropic", modelName: "Claude Opus 5", source: "text:Claude Opus 5" }),
      makeRow({ providerName: "Anthropic", modelName: "Claude Sonnet 5", source: "text:Claude Sonnet 5" }),
      makeRow({ providerName: "OpenAI", modelName: "GPT-5.6", source: "text:GPT-5.6" })
    ];
    const list = buildSourceMetaList(
      rows,
      [
        { key: SOURCE_ALL, label: "All" },
        { key: "text:Claude Opus 5", label: "text:Claude Opus 5" },
        { key: "text:Claude Sonnet 5", label: "text:Claude Sonnet 5" },
        { key: "text:GPT-5.6", label: "text:GPT-5.6" }
      ],
      new Map([
        ["text:Claude Sonnet 5", { updatedAtMs: Date.parse("2026-05-12T00:00:00.000Z"), isNew: true }],
        ["text:GPT-5.6", { updatedAtMs: Date.parse("2026-05-15T00:00:00.000Z"), isNew: true }]
      ])
    );

    expect(filterAndSortSourceMeta(list, "Anthropic !Opus", "provider").map((i) => i.displayText)).toEqual([
      "Claude Sonnet 5"
    ]);
    expect(filterAndSortSourceMeta(list, "^GPT", "provider").map((i) => i.displayText)).toEqual([
      "GPT-5.6"
    ]);
    expect(filterAndSortSourceMeta(list, "", "recent").map((i) => i.displayText)).toEqual([
      "All",
      "GPT-5.6",
      "Claude Sonnet 5",
      "Claude Opus 5"
    ]);
  });

  test("formatSourceShortTime 格式化相对时间与跨年日期", () => {
    const ref = Date.parse("2026-05-10T12:00:00.000Z");
    expect(formatSourceShortTime(ref - 30_000, ref)).toBe("刚刚");
    expect(formatSourceShortTime(ref - 20 * 60_000, ref)).toBe("20分钟前");
    expect(formatSourceShortTime(ref - 3 * 3_600_000, ref)).toBe("3小时前");
    expect(formatSourceShortTime(ref - 4 * 86_400_000, ref)).toBe("4天前");
    expect(formatSourceShortTime(Date.parse("2025-12-01T00:00:00.000Z"), ref)).toBe("2025-12-01");
  });

  test("buildRecentUpdatedSourceItems 除 AA 外保底 3 个且不影响 isNew 标记", () => {
    const list = buildSourceMetaList(
      [
        makeRow({ providerName: "AA", modelName: "M0", source: "text:Artificial Analysis", benchTime: "2026-04-20T00:00:00.000Z" }),
        makeRow({ providerName: "P1", modelName: "M1", source: "text:S1", benchTime: "2026-04-19T00:00:00.000Z" }),
        makeRow({ providerName: "P2", modelName: "M2", source: "text:S2", benchTime: "2026-04-18T00:00:00.000Z" }),
        makeRow({ providerName: "P3", modelName: "M3", source: "text:S3", benchTime: "2026-04-17T00:00:00.000Z" }),
        makeRow({ providerName: "P4", modelName: "M4", source: "text:S4", benchTime: "2026-04-16T00:00:00.000Z" })
      ],
      [
        { key: SOURCE_ALL, label: "All" },
        { key: "text:Artificial Analysis", label: "text:Artificial Analysis" },
        { key: "text:S1", label: "text:S1" },
        { key: "text:S2", label: "text:S2" },
        { key: "text:S3", label: "text:S3" },
        { key: "text:S4", label: "text:S4" }
      ],
      new Map([
        ["text:Artificial Analysis", { updatedAtMs: Date.parse("2026-04-20T00:00:00.000Z"), isNew: true }],
        ["text:S1", { updatedAtMs: Date.parse("2026-04-19T00:00:00.000Z"), isNew: true }],
        ["text:S2", { updatedAtMs: Date.parse("2026-04-18T00:00:00.000Z"), isNew: false }],
        ["text:S3", { updatedAtMs: Date.parse("2026-04-17T00:00:00.000Z"), isNew: false }],
        ["text:S4", { updatedAtMs: Date.parse("2026-04-16T00:00:00.000Z"), isNew: false }]
      ])
    );

    const recentItems = buildRecentUpdatedSourceItems(list);
    expect(recentItems.map((i) => i.displayText)).toEqual([
      "Artificial Analysis",
      "S1",
      "S2",
      "S3"
    ]);
    // S2/S3 仍保持 isNew === false（绿点规则未被改动）
    expect(recentItems.find((i) => i.displayText === "S2")?.isNew).toBe(false);
    expect(recentItems.find((i) => i.displayText === "S3")?.isNew).toBe(false);
  });

  test("buildSourceTimeBuckets 按时间段分桶并跳过空桶与 All", () => {
    const ref = Date.parse("2026-05-10T12:00:00.000Z");
    const list = buildSourceMetaList(
      [
        makeRow({ providerName: "P1", modelName: "M1", source: "text:Today", benchTime: "2026-05-10T06:00:00.000Z" }),
        makeRow({ providerName: "P2", modelName: "M2", source: "text:Week", benchTime: "2026-05-05T06:00:00.000Z" }),
        makeRow({ providerName: "P3", modelName: "M3", source: "text:Old", benchTime: "2026-03-01T00:00:00.000Z" })
      ],
      [
        { key: SOURCE_ALL, label: "All" },
        { key: "text:Today", label: "text:Today" },
        { key: "text:Week", label: "text:Week" },
        { key: "text:Old", label: "text:Old" }
      ],
      new Map([
        ["text:Today", { updatedAtMs: Date.parse("2026-05-10T06:00:00.000Z"), isNew: true }],
        ["text:Week", { updatedAtMs: Date.parse("2026-05-05T06:00:00.000Z"), isNew: false }],
        ["text:Old", { updatedAtMs: Date.parse("2026-03-01T00:00:00.000Z"), isNew: false }]
      ])
    );

    const buckets = buildSourceTimeBuckets(list, ref);
    expect(buckets.map((b) => [b.label, b.items.map((i) => i.displayText)])).toEqual([
      ["今天", ["Today"]],
      ["近 7 天", ["Week"]],
      ["更早", ["Old"]]
    ]);
  });
});
