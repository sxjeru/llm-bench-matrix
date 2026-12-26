import { describe, expect, test } from "vitest";

import {
  buildActiveCoverageRowKeys,
  buildAllRowsIndex,
  buildCoveredModelsByGroupingKey,
  buildDisplayedCoverageMetaByModel,
  buildProviderAverageCoveragePercentMap,
  buildProviderGroups,
  type CoverageMetaByModel,
  type DisplayedCoverageMetaByModel,
  type ProviderGroup
} from "@/components/benchmark-matrix/selectors";
import { getMatrixGroupingKey } from "@/components/benchmark-matrix/utils";
import type { MatrixInputRow } from "@/components/benchmark-matrix/types";

function createDisplayedCoverage(
  ratesByModel: Record<string, number>,
  displayedRowCount = 100
): DisplayedCoverageMetaByModel {
  const metaMap = new Map<string, { coveredCount: number; coverageRate: number }>();

  Object.entries(ratesByModel).forEach(([modelName, coverageRate]) => {
    metaMap.set(modelName, {
      coveredCount: Math.round(coverageRate * displayedRowCount),
      coverageRate
    });
  });

  return { displayedRowCount, metaMap };
}

describe("provider Top-3 覆盖率", () => {
  test("buildProviderAverageCoveragePercentMap 对超过 3 个模型的厂商只取最高的 3 个求均值", () => {
    const providerGroups: ProviderGroup[] = [
      {
        providerName: "Gemini",
        // 刻意打乱顺序，确保不依赖 group.models 既有排序
        models: ["Old-2", "Flagship-3", "Old-1", "Flagship-1", "Flagship-2"]
      },
      {
        providerName: "Duo",
        models: ["Duo-1", "Duo-2"]
      },
      {
        providerName: "Solo",
        models: ["Solo-1"]
      },
      {
        providerName: "Empty",
        models: []
      }
    ];

    const displayedCoverage = createDisplayedCoverage({
      "Flagship-1": 0.49,
      "Flagship-2": 0.38,
      "Flagship-3": 0.26,
      "Old-1": 0.08,
      "Old-2": 0.04,
      "Duo-1": 0.4,
      "Duo-2": 0.2,
      "Solo-1": 0.26
    });

    const percentMap = buildProviderAverageCoveragePercentMap(providerGroups, displayedCoverage);

    // (0.49 + 0.38 + 0.26) / 3 = 0.3766... -> 38%（若按全量均值仅 25%）
    expect(percentMap.get("Gemini")).toBe(38);
    expect(percentMap.get("Duo")).toBe(30);
    expect(percentMap.get("Solo")).toBe(26);
    expect(percentMap.get("Empty")).toBe(0);
  });

  test("buildProviderGroups 按 Top-3 均值排序，且不受 baseModel 置顶影响", () => {
    const coverageMetaByModel: CoverageMetaByModel = new Map([
      // Base 模型覆盖率很低，但跨页签 3 个模型覆盖率很高，Top-3 应取 (0.5 + 0.4 + 0.3) / 3 = 0.4
      // 全量均值仅 (0.05 + 0.04 + 0.04 + 0.03 + 0.5 + 0.4 + 0.3) / 7 ≈ 0.194
      ["BigBaseLow", { providerName: "BigLab", coveredCount: 5, coverageRate: 0.05, isBaseModel: true }],
      ["BigBaseLow2", { providerName: "BigLab", coveredCount: 4, coverageRate: 0.04, isBaseModel: true }],
      ["BigBaseLow3", { providerName: "BigLab", coveredCount: 4, coverageRate: 0.04, isBaseModel: true }],
      ["BigOld", { providerName: "BigLab", coveredCount: 3, coverageRate: 0.03, isBaseModel: false }],
      ["BigTop1", { providerName: "BigLab", coveredCount: 50, coverageRate: 0.5, isBaseModel: false }],
      ["BigTop2", { providerName: "BigLab", coveredCount: 40, coverageRate: 0.4, isBaseModel: false }],
      ["BigTop3", { providerName: "BigLab", coveredCount: 30, coverageRate: 0.3, isBaseModel: false }],
      // 单模型厂商覆盖率 0.26：旧算法下会排在 BigLab 前，Top-3 下应排在 BigLab 后
      ["SoloModel", { providerName: "SoloLab", coveredCount: 26, coverageRate: 0.26, isBaseModel: false }],
      // 当前页签相关厂商仍置顶
      ["PinnedModel", { providerName: "PinnedLab", coveredCount: 10, coverageRate: 0.1, isBaseModel: true }]
    ]);

    const groups = buildProviderGroups(coverageMetaByModel, "pinned");

    expect(groups.map((group) => group.providerName)).toEqual(["PinnedLab", "BigLab", "SoloLab"]);
  });
});

describe("buildActiveCoverageRowKeys", () => {
  const sampleRows: MatrixInputRow[] = [
    {
      providerName: "Alpha",
      modelName: "Model A",
      benchmarkName: "MMLU",
      benchmarkType: "General",
      benchmarkCanonicalKey: "mmlu:general",
      modalities: ["Text"],
      benchTime: "2026-04-06T00:00:00.000Z",
      valueRaw: "80",
      valueNum: 80,
      source: "text:S1"
    },
    {
      providerName: "Alpha",
      modelName: "Model A",
      benchmarkName: "MMMU",
      benchmarkType: "Vision",
      benchmarkCanonicalKey: "mmmu:vision",
      modalities: ["Vision"],
      benchTime: "2026-04-06T00:00:00.000Z",
      valueRaw: "70",
      valueNum: 70,
      source: "text:S1"
    },
    {
      providerName: "Beta",
      modelName: "Model B",
      benchmarkName: "MMLU",
      benchmarkType: "General",
      benchmarkCanonicalKey: "mmlu:general",
      modalities: ["Text"],
      benchTime: "2026-04-06T00:00:00.000Z",
      valueRaw: "75",
      valueNum: 75,
      source: "text:S1"
    },
    {
      providerName: "Alpha",
      modelName: "Model A",
      benchmarkName: "EmptyBench",
      benchmarkType: "General",
      benchmarkCanonicalKey: "emptybench:general",
      modalities: ["Text"],
      benchTime: "2026-04-06T00:00:00.000Z",
      valueRaw: "--",
      valueNum: null,
      source: "text:S1"
    }
  ];

  const allRowsIndex = buildAllRowsIndex(sampleRows, false);
  const coveredModelsByGroupingKey = buildCoveredModelsByGroupingKey(allRowsIndex);
  const mmluKey = getMatrixGroupingKey(sampleRows[0]!, false);
  const mmmuKey = getMatrixGroupingKey(sampleRows[1]!, false);

  test("按模态、搜索、聚焦模型列与隐藏行过滤，并排除全空行", () => {
    const allKeys = buildActiveCoverageRowKeys(
      sampleRows,
      coveredModelsByGroupingKey,
      ["Model A", "Model B"],
      false,
      new Set(["Text", "Vision"])
    );
    expect(allKeys).toEqual([mmluKey, mmmuKey]);

    const textOnlyKeys = buildActiveCoverageRowKeys(
      sampleRows,
      coveredModelsByGroupingKey,
      ["Model A", "Model B"],
      false,
      new Set(["Text"])
    );
    expect(textOnlyKeys).toEqual([mmluKey]);

    const searchKeys = buildActiveCoverageRowKeys(
      sampleRows,
      coveredModelsByGroupingKey,
      ["Model A", "Model B"],
      false,
      new Set(["Text", "Vision"]),
      "MMMU"
    );
    expect(searchKeys).toEqual([mmmuKey]);

    const presenceKeys = buildActiveCoverageRowKeys(
      sampleRows,
      coveredModelsByGroupingKey,
      ["Model A", "Model B"],
      false,
      new Set(["Text", "Vision"]),
      "",
      "Model B"
    );
    expect(presenceKeys).toEqual([mmluKey]);

    const hiddenKeys = buildActiveCoverageRowKeys(
      sampleRows,
      coveredModelsByGroupingKey,
      ["Model A", "Model B"],
      false,
      new Set(["Text", "Vision"]),
      "",
      null,
      new Set([mmluKey])
    );
    expect(hiddenKeys).toEqual([mmmuKey]);

    const meta = buildDisplayedCoverageMetaByModel(
      ["Model A", "Model B"],
      coveredModelsByGroupingKey,
      presenceKeys
    );
    expect(meta.displayedRowCount).toBe(1);
    expect(meta.metaMap.get("Model A")?.coverageRate).toBe(1);
    expect(meta.metaMap.get("Model B")?.coverageRate).toBe(1);
  });
});
