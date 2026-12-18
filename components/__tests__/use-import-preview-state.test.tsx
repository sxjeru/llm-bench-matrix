import { renderHook } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { useImportPreviewState } from "@/components/admin-console/hooks/use-import-preview-state";
import type {
  BenchmarkOption,
  MergedRecord,
  ModelOption,
  ProviderOption,
  TextImportPreviewRow,
  ModelDedupeRule
} from "@/components/admin-console/types";

const defaultModelDedupeRule: ModelDedupeRule = {
  lowercase: true,
  removeHyphen: false,
  removeSpace: false,
  removeDot: false
};

function createMockOptions(overrides: Partial<Parameters<typeof useImportPreviewState>[0]> = {}) {
  return {
    benchmarks: [],
    textImportDraftRows: [],
    textImportPreviewRows: [],
    textImportPreviewVisibleCount: 10,
    csvSource: "",
    ignoredBenchmarkKeys: {},
    parenthesesModes: {},
    parenthesesCustomNames: {},
    modelParenthesesModes: {},
    modelParenthesesCustomNames: {},
    modelMergeTargets: {},
    benchmarkMergeTargets: {},
    modelById: new Map<number, ModelOption>(),
    providerById: new Map<number, ProviderOption>(),
    benchmarkById: new Map<number, BenchmarkOption>(),
    modelDedupeRule: defaultModelDedupeRule,
    existingModelExactMap: new Map<string, ModelOption>(),
    existingModelByCanonicalKey: new Map<string, ModelOption>(),
    existingModelByNameMap: new Map<string, ModelOption[]>(),
    existingModelByCompareKey: new Map<string, ModelOption[]>(),
    existingBenchmarkExactMap: new Map<string, BenchmarkOption>(),
    existingBenchmarkByNameMap: new Map<string, BenchmarkOption[]>(),
    existingBenchmarkModalitiesMap: new Map<string, string[]>(),
    ...overrides
  };
}

describe("useImportPreviewState Hook - benchmarkPreviewValueOverlapPayload", () => {
  test("导入 >100 数值且库内同名 benchmark 值均大于 100 时不显示缺失 Elo 警告", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "QwenVision2Code",
      benchmarkName: "QwenVision2Code",
      benchmarkType: "Multimodal Reasoning",
      rawValue: "1215",
      valueNum: 1215,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmark: BenchmarkOption = {
      id: 101,
      benchmarkName: "QwenVision2Code",
      benchmarkType: "Multimodal Reasoning",
      modalities: ["Vision"],
      valueCount: 3,
      overHundredValueCount: 3
    };

    const options = createMockOptions({
      benchmarks: [benchmark],
      textImportDraftRows: [draftRow],
      existingBenchmarkExactMap: new Map([["qwenvision2code@@multimodal reasoning", benchmark]]),
      existingBenchmarkByNameMap: new Map([["qwenvision2code", [benchmark]]])
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkWarnings).toEqual([]);
  });

  test("导入 >100 数值但库内同名 benchmark 存在 <=100 值时仍显示缺失 Elo 警告", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "QwenVision2Code",
      benchmarkName: "QwenVision2Code",
      benchmarkType: "Multimodal Reasoning",
      rawValue: "1215",
      valueNum: 1215,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmark: BenchmarkOption = {
      id: 101,
      benchmarkName: "QwenVision2Code",
      benchmarkType: "Multimodal Reasoning",
      modalities: ["Vision"],
      valueCount: 3,
      overHundredValueCount: 2
    };

    const options = createMockOptions({
      benchmarks: [benchmark],
      textImportDraftRows: [draftRow],
      existingBenchmarkExactMap: new Map([["qwenvision2code@@multimodal reasoning", benchmark]]),
      existingBenchmarkByNameMap: new Map([["qwenvision2code", [benchmark]]])
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkWarnings).toHaveLength(1);
    expect(result.current.benchmarkWarnings[0].reasons).toContain(
      "检测到 >100 Elo 数值，但库内不存在 QwenVision2Code (Elo)"
    );
  });

  test("带量级后缀的数值（$1.2M / 128K / 1.5B / 双值量级）不触发 Elo 告警，混含裸 >100 的双值仍告警", () => {
    const draftRows: TextImportPreviewRow[] = [
      {
        rowNumber: 1,
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Bounty",
        benchmarkType: "General",
        rawValue: "$1.2M",
        valueNum: 1_200_000,
        valueNum2: null,
        valueNote: null,
        source: null,
        valid: true
      },
      {
        rowNumber: 2,
        providerName: "OpenAI",
        modelName: "Model B",
        benchmarkName: "Context",
        benchmarkType: "General",
        rawValue: "128K",
        valueNum: 128_000,
        valueNum2: null,
        valueNote: null,
        source: null,
        valid: true
      },
      {
        rowNumber: 3,
        providerName: "OpenAI",
        modelName: "Model C",
        benchmarkName: "Params",
        benchmarkType: "General",
        rawValue: "n/a / 1.5B",
        valueNum: null,
        valueNum2: 1_500_000_000,
        valueNote: null,
        source: null,
        valid: true
      },
      {
        rowNumber: 4,
        providerName: "OpenAI",
        modelName: "Model D",
        benchmarkName: "MixedBench",
        benchmarkType: "General",
        rawValue: "$1.2M / 1215",
        valueNum: 1_200_000,
        valueNum2: 1215,
        valueNote: null,
        source: null,
        valid: true
      }
    ];

    const bountyBenchmark: BenchmarkOption = {
      id: 201,
      benchmarkName: "Bounty",
      benchmarkType: "General",
      modalities: ["Text"]
    };
    const contextBenchmark: BenchmarkOption = {
      id: 203,
      benchmarkName: "Context",
      benchmarkType: "General",
      modalities: ["Text"]
    };
    const paramsBenchmark: BenchmarkOption = {
      id: 204,
      benchmarkName: "Params",
      benchmarkType: "General",
      modalities: ["Text"]
    };
    const mixedBenchmark: BenchmarkOption = {
      id: 205,
      benchmarkName: "MixedBench",
      benchmarkType: "General",
      modalities: ["Text"]
    };

    const options = createMockOptions({
      benchmarks: [bountyBenchmark, contextBenchmark, paramsBenchmark, mixedBenchmark],
      textImportDraftRows: draftRows,
      existingBenchmarkExactMap: new Map([
        ["bounty@@general", bountyBenchmark],
        ["context@@general", contextBenchmark],
        ["params@@general", paramsBenchmark],
        ["mixedbench@@general", mixedBenchmark]
      ]),
      existingBenchmarkByNameMap: new Map([
        ["bounty", [bountyBenchmark]],
        ["context", [contextBenchmark]],
        ["params", [paramsBenchmark]],
        ["mixedbench", [mixedBenchmark]]
      ])
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkWarnings).toHaveLength(1);
    expect(result.current.benchmarkWarnings[0].benchmarkName).toBe("MixedBench");
    expect(result.current.benchmarkWarnings[0].reasons).toContain(
      "检测到 >100 Elo 数值，但库内不存在 MixedBench (Elo)"
    );
  });

  test("在没有输入行或 benchmarks 时，返回空的 overlap 负载", () => {
    const options = createMockOptions({
      benchmarks: [],
      textImportDraftRows: []
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkPreviewValueOverlapPayload).toEqual({
      key: "",
      items: []
    });
  });

  test("当输入行不匹配任何 benchmarks 时，返回空的 overlap 负载", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "NonExistentBench",
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmark: BenchmarkOption = {
      id: 1,
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      modalities: ["Text"]
    };

    const options = createMockOptions({
      benchmarks: [benchmark],
      textImportDraftRows: [draftRow]
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkPreviewValueOverlapPayload).toEqual({
      key: "",
      items: []
    });
  });

  test("当输入行和 benchmark 名称、类型完全一致时，能高优先级匹配且正确输出 cells 信息", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmark: BenchmarkOption = {
      id: 101,
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      modalities: ["Text"]
    };

    const options = createMockOptions({
      benchmarks: [benchmark],
      textImportDraftRows: [draftRow],
      // 忽略此 benchmark 的 merge candidate 计算，完全依靠 search candidate 逻辑
      ignoredBenchmarkKeys: { "MMLU@@Multiple Choice": true }
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkPreviewValueOverlapPayload.items).toHaveLength(1);
    const item = result.current.benchmarkPreviewValueOverlapPayload.items[0];
    expect(item.previewBenchmarkKey).toBe("MMLU@@Multiple Choice");
    expect(item.candidateBenchmarkIds).toEqual([101]);
    expect(item.cells).toEqual([
      { modelName: "GPT-4", rawValue: "0.85" }
    ]);
  });

  test("模型名编辑草稿会立即用于重复率检查并更新重算触发 key", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmark: BenchmarkOption = {
      id: 101,
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      modalities: ["Text"]
    };

    const { result, rerender } = renderHook(
      ({ modelNameDrafts }) => useImportPreviewState(createMockOptions({
        benchmarks: [benchmark],
        textImportDraftRows: [draftRow],
        matrixModelNameDrafts: modelNameDrafts
      })),
      { initialProps: { modelNameDrafts: {} as Record<string, string> } }
    );

    const initialTriggerKey = result.current.benchmarkPreviewValueOverlapTriggerKey;

    rerender({ modelNameDrafts: { "GPT-4": "GPT-4o" } });

    expect(result.current.benchmarkPreviewValueOverlapPayload.items[0].cells).toEqual([
      { modelName: "GPT-4o", rawValue: "0.85" }
    ]);
    expect(result.current.benchmarkPreviewValueOverlapTriggerKey).not.toBe(initialTriggerKey);
  });

  test("Benchmark 名编辑草稿会立即用于重复率检查并更新重算触发 key", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmarkMMLU: BenchmarkOption = {
      id: 101,
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      modalities: ["Text"]
    };

    const benchmarkGSM8K: BenchmarkOption = {
      id: 202,
      benchmarkName: "GSM8K",
      benchmarkType: "Multiple Choice",
      modalities: ["Text"]
    };

    const { result, rerender } = renderHook(
      ({ benchmarkNameDrafts }) => useImportPreviewState(createMockOptions({
        benchmarks: [benchmarkMMLU, benchmarkGSM8K],
        textImportDraftRows: [draftRow],
        matrixBenchmarkNameDrafts: benchmarkNameDrafts
      })),
      { initialProps: { benchmarkNameDrafts: {} as Record<string, string> } }
    );

    const initialTriggerKey = result.current.benchmarkPreviewValueOverlapTriggerKey;
    expect(result.current.benchmarkPreviewValueOverlapPayload.items[0].candidateBenchmarkIds).toEqual([101]);

    rerender({ benchmarkNameDrafts: { "MMLU@@Multiple Choice": "GSM8K" } });

    expect(result.current.benchmarkPreviewValueOverlapPayload.items[0].candidateBenchmarkIds).toContain(202);
    expect(result.current.benchmarkPreviewValueOverlapTriggerKey).not.toBe(initialTriggerKey);
  });

  test("Benchmark 名编辑草稿命中已合并记录时，重复率检查包含合并目标 benchmarkId", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "New Bench",
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const targetBenchmark: BenchmarkOption = {
      id: 303,
      benchmarkName: "Canonical Bench",
      benchmarkType: "Multiple Choice",
      modalities: ["Text"]
    };

    const { result, rerender } = renderHook(
      ({ benchmarkNameDrafts }) => useImportPreviewState(createMockOptions({
        benchmarks: [targetBenchmark],
        textImportDraftRows: [draftRow],
        matrixBenchmarkNameDrafts: benchmarkNameDrafts,
        mergedRecords: [
          {
            entityType: "benchmark",
            sourceId: 99,
            sourceName: "Legacy Bench",
            targetId: 303,
            targetName: "Canonical Bench (Multiple Choice)"
          }
        ]
      })),
      { initialProps: { benchmarkNameDrafts: {} as Record<string, string> } }
    );

    expect(result.current.benchmarkPreviewValueOverlapPayload.items).toHaveLength(0);

    rerender({ benchmarkNameDrafts: { "New Bench@@Multiple Choice": "Legacy Bench" } });

    expect(result.current.benchmarkPreviewValueOverlapPayload.items).toHaveLength(1);
    expect(result.current.benchmarkPreviewValueOverlapPayload.items[0].candidateBenchmarkIds).toContain(303);
  });

  test("Benchmark 类别编辑草稿会立即更新重算触发 key", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmark: BenchmarkOption = {
      id: 101,
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      modalities: ["Text"]
    };

    const { result, rerender } = renderHook(
      ({ benchmarkTypeDrafts }) => useImportPreviewState(createMockOptions({
        benchmarks: [benchmark],
        textImportDraftRows: [draftRow],
        matrixBenchmarkTypeDrafts: benchmarkTypeDrafts
      })),
      { initialProps: { benchmarkTypeDrafts: {} as Record<string, string> } }
    );

    const initialTriggerKey = result.current.benchmarkPreviewValueOverlapTriggerKey;

    rerender({ benchmarkTypeDrafts: { "MMLU@@Multiple Choice": "Reasoning" } });

    expect(result.current.benchmarkPreviewValueOverlapTriggerKey).not.toBe(initialTriggerKey);
  });

  test("提交（commit）修改后的 Benchmark 名或类别后，重算触发 key 随之更新", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmark: BenchmarkOption = {
      id: 101,
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      modalities: ["Text"]
    };

    const { result, rerender } = renderHook(
      ({ rows }) => useImportPreviewState(createMockOptions({
        benchmarks: [benchmark],
        textImportDraftRows: rows
      })),
      { initialProps: { rows: [draftRow] } }
    );

    const initialTriggerKey = result.current.benchmarkPreviewValueOverlapTriggerKey;

    rerender({
      rows: [
        {
          ...draftRow,
          benchmarkName: "MMLU-Pro"
        }
      ]
    });

    expect(result.current.benchmarkPreviewValueOverlapTriggerKey).not.toBe(initialTriggerKey);
  });

  test("评分排序：完全匹配名称及类型 > 完全匹配名称不同类型 > 部分匹配且类型匹配 > 部分匹配且类型不匹配", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "MMLU-v1",
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmarks: BenchmarkOption[] = [
      {
        id: 3,
        benchmarkName: "MMLU-v1-Other", // 部分匹配且类型不匹配 -> 120 分
        benchmarkType: "Chat",
        modalities: ["Text"]
      },
      {
        id: 2,
        benchmarkName: "MMLU-v1-Part", // 部分匹配且类型匹配 -> 130 分
        benchmarkType: "Multiple Choice",
        modalities: ["Text"]
      },
      {
        id: 1,
        benchmarkName: "MMLU-v1", // 完全匹配名称且类型匹配 -> 310 分
        benchmarkType: "Multiple Choice",
        modalities: ["Text"]
      }
    ];

    const options = createMockOptions({
      benchmarks,
      textImportDraftRows: [draftRow],
      // 设置 exact map 以避免 warnings，同时忽略 merge map 计算以防干扰排序
      existingBenchmarkExactMap: new Map([["mmlu-v1@@multiple choice", benchmarks[2]]]),
      ignoredBenchmarkKeys: { "MMLU-v1@@Multiple Choice": true }
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkPreviewValueOverlapPayload.items).toHaveLength(1);
    const item = result.current.benchmarkPreviewValueOverlapPayload.items[0];
    
    // 应该按照打分从高到低排序：
    // id 1 (310) > id 2 (130) > id 3 (120)
    expect(item.candidateBenchmarkIds).toEqual([1, 2, 3]);
  });

  test("匹配结果限制在最多 30 个 candidates 内", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    // 构造 35 个能匹配上 "MMLU" 的候选
    const benchmarks: BenchmarkOption[] = Array.from({ length: 35 }, (_, index) => ({
      id: index + 1,
      benchmarkName: `MMLU-${index + 1}`,
      benchmarkType: "Multiple Choice",
      modalities: ["Text"]
    }));

    const options = createMockOptions({
      benchmarks,
      textImportDraftRows: [draftRow],
      // 忽略 merge map 计算以保证完全由搜索模块限制 30 个结果
      ignoredBenchmarkKeys: { "MMLU@@Multiple Choice": true }
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkPreviewValueOverlapPayload.items).toHaveLength(1);
    const item = result.current.benchmarkPreviewValueOverlapPayload.items[0];
    expect(item.candidateBenchmarkIds).toHaveLength(30);
  });

  test("benchmark 搜索候选会忽略横杠差异", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "Deep-Planning",
      benchmarkType: "Agentic",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmark: BenchmarkOption = {
      id: 42,
      benchmarkName: "DeepPlanning",
      benchmarkType: "Agentic",
      modalities: ["Text"]
    };

    const options = createMockOptions({
      benchmarks: [benchmark],
      textImportDraftRows: [draftRow],
      ignoredBenchmarkKeys: { "Deep-Planning@@Agentic": true }
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkPreviewValueOverlapPayload.items).toHaveLength(1);
    expect(result.current.benchmarkPreviewValueOverlapPayload.items[0].candidateBenchmarkIds).toEqual([42]);
  });

  test("benchmark 搜索候选会忽略空格差异", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "AutomationBench",
      benchmarkType: "General",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmark: BenchmarkOption = {
      id: 42,
      benchmarkName: "Automation Bench",
      benchmarkType: "General",
      modalities: ["Text"]
    };

    const options = createMockOptions({
      benchmarks: [benchmark],
      textImportDraftRows: [draftRow],
      ignoredBenchmarkKeys: { "AutomationBench@@General": true }
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkPreviewValueOverlapPayload.items).toHaveLength(1);
    expect(result.current.benchmarkPreviewValueOverlapPayload.items[0].candidateBenchmarkIds).toEqual([42]);
  });

  test("空输入或空 compare key 时不返回候选 id", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: " ", // 空格
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmark: BenchmarkOption = {
      id: 1,
      benchmarkName: "MMLU",
      benchmarkType: "Multiple Choice",
      modalities: ["Text"]
    };

    const options = createMockOptions({
      benchmarks: [benchmark],
      textImportDraftRows: [draftRow]
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkPreviewValueOverlapPayload).toEqual({
      key: "",
      items: []
    });
  });

  test("正确合并警告候选（benchmarkWarnings）、自定义合并候选（benchmarkMergeCandidateMap）与搜索候选", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "GPT-4",
      benchmarkName: "MMLU-v1",
      benchmarkType: "Multiple Choice",
      rawValue: "0.85",
      valueNum: 0.85,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const benchmarks: BenchmarkOption[] = [
      {
        id: 101,
        benchmarkName: "MMLU-v1-Part", // 属于搜索候选且评分 > 0
        benchmarkType: "Multiple Choice",
        modalities: ["Text"]
      },
      {
        id: 201,
        benchmarkName: "MMLU v1", // CompareKey 匹配 (将产生 warning 候选与 merge candidate)
        benchmarkType: "Multiple Choice",
        modalities: ["Text"]
      }
    ];

    const options = createMockOptions({
      benchmarks,
      textImportDraftRows: [draftRow]
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkPreviewValueOverlapPayload.items).toHaveLength(1);
    const item = result.current.benchmarkPreviewValueOverlapPayload.items[0];
    
    // 预期：
    // 1. 由于 "MMLU-v1" 的 compareKey 与 "MMLU v1" 一致，会生成警告及合并候选 id 201
    // 2. 搜索模块会因为部分包含匹配到 "MMLU-v1-Part" (id 101)，以及 "MMLU v1" (id 201)
    // 3. 最终返回的所有候选 id 集合中去重合并包含 101 和 201
    expect(item.candidateBenchmarkIds).toContain(101);
    expect(item.candidateBenchmarkIds).toContain(201);
    expect(item.candidateBenchmarkIds.length).toBe(2);
  });
});

describe("useImportPreviewState Hook - merged benchmark reimport", () => {
  test("再次导入已合并的 benchmark 时，将目标加入候选且不产生未知警告", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "Model A",
      benchmarkName: "A",
      benchmarkType: "Type-A",
      rawValue: "70.1",
      valueNum: 70.1,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const targetBenchmark: BenchmarkOption = {
      id: 12,
      benchmarkName: "Bench-2",
      benchmarkType: "Type-B",
      modalities: ["Vision"]
    };

    const mergedRecords: MergedRecord[] = [
      {
        entityType: "benchmark",
        sourceId: 99,
        sourceName: "A",
        targetId: 12,
        targetName: "Bench-2 (Type-B)"
      }
    ];

    const options = createMockOptions({
      benchmarks: [targetBenchmark],
      textImportDraftRows: [draftRow],
      existingBenchmarkExactMap: new Map([["bench-2@@type-b", targetBenchmark]]),
      existingBenchmarkByNameMap: new Map([["bench-2", [targetBenchmark]]]),
      mergedRecords
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.benchmarkWarnings).toEqual([]);
    expect(result.current.benchmarkMergeCandidateMap.get("A@@Type-A")).toEqual([12]);
  });
});

describe("useImportPreviewState Hook - merged model reimport", () => {
  test("再次导入已合并的 model 时，不产生未知警告且 finalizedTextImportRows 自动映射到目标 modelName", () => {
    const draftRow: TextImportPreviewRow = {
      rowNumber: 1,
      providerName: "OpenAI",
      modelName: "Model-Old",
      benchmarkName: "MMLU",
      benchmarkType: "General",
      rawValue: "70.1",
      valueNum: 70.1,
      valueNum2: null,
      valueNote: null,
      source: null,
      valid: true
    };

    const targetModel: ModelOption = {
      id: 12,
      providerId: 1,
      modelName: "Model-New",
      canonicalKey: "modelnew"
    };

    const targetProvider: ProviderOption = {
      id: 1,
      name: "OpenAI",
      slug: "openai"
    };

    const mergedRecords: MergedRecord[] = [
      {
        entityType: "model",
        sourceId: 99,
        sourceName: "Model-Old",
        targetId: 12,
        targetName: "Model-New (OpenAI)"
      }
    ];

    const options = createMockOptions({
      modelById: new Map([[12, targetModel]]),
      providerById: new Map([[1, targetProvider]]),
      existingModelExactMap: new Map([["model-new", targetModel]]),
      textImportDraftRows: [draftRow],
      mergedRecords
    });

    const { result } = renderHook(() => useImportPreviewState(options));

    expect(result.current.modelWarnings).toEqual([]);
    expect(result.current.finalizedTextImportRows[0].modelName).toBe("Model-New");
  });
});

describe("useImportPreviewState Hook - matrixPreview column order", () => {
  test("当排在前面的模型在首行缺失时，matrixPreview.modelNames 依然保持 importModelColumns 的原始列顺序", () => {
    // 模拟原始表格:
    // Benchmark | Model A | Model B | Model C
    // Bench 1   | (空)    | 85.0    | 90.0
    // Bench 2   | 72.0    | 86.0    | 91.0
    // 扁平化后，draftRows 中 Model B, Model C 先出现，Model A 后出现
    const draftRows: TextImportPreviewRow[] = [
      {
        rowNumber: 1,
        providerName: "Provider",
        modelName: "Model B",
        benchmarkName: "Bench 1",
        benchmarkType: "General",
        rawValue: "85.0",
        valueNum: 85.0,
        valueNum2: null,
        valueNote: null,
        source: null,
        valid: true
      },
      {
        rowNumber: 1,
        providerName: "Provider",
        modelName: "Model C",
        benchmarkName: "Bench 1",
        benchmarkType: "General",
        rawValue: "90.0",
        valueNum: 90.0,
        valueNum2: null,
        valueNote: null,
        source: null,
        valid: true
      },
      {
        rowNumber: 2,
        providerName: "Provider",
        modelName: "Model A",
        benchmarkName: "Bench 2",
        benchmarkType: "General",
        rawValue: "72.0",
        valueNum: 72.0,
        valueNum2: null,
        valueNote: null,
        source: null,
        valid: true
      },
      {
        rowNumber: 2,
        providerName: "Provider",
        modelName: "Model B",
        benchmarkName: "Bench 2",
        benchmarkType: "General",
        rawValue: "86.0",
        valueNum: 86.0,
        valueNum2: null,
        valueNote: null,
        source: null,
        valid: true
      }
    ];

    const optionsWithOriginalOrder = createMockOptions({
      textImportDraftRows: draftRows,
      importModelColumns: ["Model A", "Model B", "Model C"]
    });

    const { result: withOrderResult } = renderHook(() => useImportPreviewState(optionsWithOriginalOrder));
    expect(withOrderResult.current.matrixPreview.modelNames).toEqual(["Model A", "Model B", "Model C"]);

    // 未提供 importModelColumns 时回退到首次出现顺序
    const optionsWithoutOriginalOrder = createMockOptions({
      textImportDraftRows: draftRows
    });

    const { result: withoutOrderResult } = renderHook(() => useImportPreviewState(optionsWithoutOriginalOrder));
    expect(withoutOrderResult.current.matrixPreview.modelNames).toEqual(["Model B", "Model C", "Model A"]);
  });

  test("当 draftRows 中存在未在 importModelColumns 中的新模型时，将其追加在末尾", () => {
    const draftRows: TextImportPreviewRow[] = [
      {
        rowNumber: 1,
        providerName: "Provider",
        modelName: "Model A",
        benchmarkName: "Bench 1",
        benchmarkType: "General",
        rawValue: "80.0",
        valueNum: 80.0,
        valueNum2: null,
        valueNote: null,
        source: null,
        valid: true
      },
      {
        rowNumber: 1,
        providerName: "Provider",
        modelName: "Model Extra",
        benchmarkName: "Bench 1",
        benchmarkType: "General",
        rawValue: "90.0",
        valueNum: 90.0,
        valueNum2: null,
        valueNote: null,
        source: null,
        valid: true
      }
    ];

    const options = createMockOptions({
      textImportDraftRows: draftRows,
      importModelColumns: ["Model A", "Model B"]
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    // Model B 没有在 draftRows 中出现所以被过滤，Model Extra 追加在后面
    expect(result.current.matrixPreview.modelNames).toEqual(["Model A", "Model Extra"]);
  });
});

describe("useImportPreviewState Hook - duplicate row filtering and slot key invalidation", () => {
  const baseDuplicateRow: TextImportPreviewRow = {
    rowNumber: 1,
    providerName: "OpenAI",
    modelName: "Model A",
    benchmarkName: "MMLU",
    benchmarkType: "General",
    rawValue: "85.5",
    originalRawValue: "85.5",
    valueNum: 85.5,
    valueNum2: null,
    valueNote: null,
    source: "arXiv:2026.0001",
    valid: true,
    isDuplicate: true,
    duplicateReason: "与现有记录重复：Model A 在 MMLU 下的分数已存在相同值 (85.5)",
    duplicateSlotKey: "model a::mmlu"
  };

  test("当未修改数值且槽位匹配 duplicateSlotKey 时，finalizedTextImportRows 跳过该行且记录到 skippedDuplicateRowIndices", () => {
    const options = createMockOptions({
      textImportDraftRows: [baseDuplicateRow]
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toEqual([]);
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(true);
  });

  test("当修改了数值时，即使是重复标记行也不再跳过，正常进入提交列表", () => {
    const editedRow: TextImportPreviewRow = {
      ...baseDuplicateRow,
      rawValue: "89.0"
    };

    const options = createMockOptions({
      textImportDraftRows: [editedRow]
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(1);
    expect(result.current.finalizedTextImportRows[0].rawValue).toBe("89.0");
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(false);
  });

  test("当通过 modelMergeTargets 将模型合并为另一模型时，槽位变化不再跳过，导入目标模型", () => {
    const targetModel: ModelOption = {
      id: 201,
      providerId: 1,
      modelName: "Model B",
      canonicalKey: "model b"
    };

    const options = createMockOptions({
      textImportDraftRows: [baseDuplicateRow],
      modelMergeTargets: {
        "Model A": "201"
      },
      modelById: new Map([[201, targetModel]])
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(1);
    expect(result.current.finalizedTextImportRows[0].modelName).toBe("Model B");
    expect(result.current.finalizedTextImportRows[0].benchmarkName).toBe("MMLU");
    expect(result.current.finalizedTextImportRows[0].rawValue).toBe("85.5");
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(false);
  });

  test("当通过 matrixModelNameDrafts 改写模型名时，槽位变化不再跳过", () => {
    const options = createMockOptions({
      textImportDraftRows: [baseDuplicateRow],
      matrixModelNameDrafts: {
        "Model A": "Model C"
      }
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(1);
    expect(result.current.finalizedTextImportRows[0].modelName).toBe("Model C");
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(false);
  });

  test("当通过 benchmarkMergeTargets 合并 benchmark 时，槽位变化不再跳过，导入目标 benchmark", () => {
    const targetBenchmark: BenchmarkOption = {
      id: 301,
      benchmarkName: "MMLU-Pro",
      benchmarkType: "General",
      modalities: ["Text"]
    };

    const benchmarkKey = "MMLU@@General";
    const options = createMockOptions({
      textImportDraftRows: [baseDuplicateRow],
      benchmarkMergeTargets: {
        [benchmarkKey]: "301"
      },
      benchmarkById: new Map([[301, targetBenchmark]]),
      benchmarks: [targetBenchmark]
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(1);
    expect(result.current.finalizedTextImportRows[0].benchmarkName).toBe("MMLU-Pro");
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(false);
  });

  test("当通过 matrixBenchmarkNameDrafts 改写 benchmark 名时，槽位变化不再跳过", () => {
    const benchmarkKey = "MMLU@@General";
    const options = createMockOptions({
      textImportDraftRows: [baseDuplicateRow],
      matrixBenchmarkNameDrafts: {
        [benchmarkKey]: "MMLU Redux"
      }
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(1);
    expect(result.current.finalizedTextImportRows[0].benchmarkName).toBe("MMLU Redux");
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(false);
  });

  test("当通过 matrixBenchmarkTypeDrafts 改写 benchmark 类别时，仍然保持重复忽略（类型不参与查重）", () => {
    const benchmarkKey = "MMLU@@General";
    const options = createMockOptions({
      textImportDraftRows: [baseDuplicateRow],
      matrixBenchmarkTypeDrafts: {
        [benchmarkKey]: "5-shot"
      }
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(0);
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(true);
  });

  test("兼容历史三段式 duplicateSlotKey：仅改类型仍视为同一槽位", () => {
    const benchmarkKey = "MMLU@@General";
    const rowWithLegacySlotKey: TextImportPreviewRow = {
      ...baseDuplicateRow,
      duplicateSlotKey: "model a::mmlu::general"
    };
    const options = createMockOptions({
      textImportDraftRows: [rowWithLegacySlotKey],
      matrixBenchmarkTypeDrafts: {
        [benchmarkKey]: "5-shot"
      }
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(0);
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(true);
  });

  test("当预览后修改了 csvSource 且与 row.source 不一致时，旧来源的重复标记失效，正常进入提交列表", () => {
    const options = createMockOptions({
      textImportDraftRows: [baseDuplicateRow],
      csvSource: "arXiv:2026.9999"
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(1);
    expect(result.current.finalizedTextImportRows[0].source).toBe("arXiv:2026.9999");
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(false);
  });

  test("当 csvSource 与 row.source 来源相同时（包括 text: 前缀格式归一化），正常识别重复并跳过", () => {
    const rowWithTextPrefix: TextImportPreviewRow = {
      ...baseDuplicateRow,
      source: "text:arXiv:2026.0001"
    };

    const options = createMockOptions({
      textImportDraftRows: [rowWithTextPrefix],
      csvSource: "arXiv:2026.0001"
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(0);
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(true);
  });

  test("当预览时有来源，预览后显式清空 csvSource 时，解除重复忽略并以 null 来源提交", () => {
    const options = createMockOptions({
      textImportDraftRows: [baseDuplicateRow],
      textImportPreviewSource: "arXiv:2026.0001",
      csvSource: ""
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(1);
    expect(result.current.finalizedTextImportRows[0].source).toBeNull();
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(false);
  });

  test("当预览时无全局来源，保持 csvSource 为空时正常回退保留逐行来源并执行重复跳过", () => {
    const options = createMockOptions({
      textImportDraftRows: [baseDuplicateRow],
      textImportPreviewSource: "",
      csvSource: ""
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.finalizedTextImportRows).toHaveLength(0);
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(true);
  });
});

describe("useImportPreviewState Hook - textImportDuplicateCheckPayload", () => {
  const draftRow: TextImportPreviewRow = {
    rowNumber: 1,
    providerName: "OpenAI",
    modelName: "Model A",
    benchmarkName: "MMLU",
    benchmarkType: "General",
    rawValue: "85.5",
    originalRawValue: "85.5",
    valueNum: 85.5,
    valueNum2: null,
    valueNote: null,
    source: "paper-src",
    valid: true
  };

  test("未填写来源时不产生查重请求", () => {
    const options = createMockOptions({ textImportDraftRows: [draftRow], csvSource: "" });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.textImportDuplicateCheckPayload).toEqual({ key: "", source: "", rows: [] });
  });

  test("查重载荷包含当前矩阵内容，且未 blur 的 name / model 草稿也生效", () => {
    const options = createMockOptions({
      textImportDraftRows: [draftRow],
      csvSource: "paper-src",
      matrixBenchmarkNameDrafts: { "MMLU@@General": "MMLU-Pro" },
      matrixModelNameDrafts: { "Model A": "Model A (New)" }
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    const payload = result.current.textImportDuplicateCheckPayload;

    expect(payload.source).toBe("paper-src");
    expect(payload.rows).toEqual([
      {
        rowIndex: 0,
        modelName: "Model A (New)",
        benchmarkName: "MMLU-Pro",
        rawValue: "85.5"
      }
    ]);
    expect(payload.key).toContain("MMLU-Pro");
  });

  test("修改单元格值后触发键变化，仅改动重复标记时触发键保持稳定", () => {
    const options = createMockOptions({
      textImportDraftRows: [draftRow],
      csvSource: "paper-src"
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    const initialKey = result.current.textImportDuplicateCheckPayload.key;

    const flaggedOptions = createMockOptions({
      textImportDraftRows: [{ ...draftRow, isDuplicate: true, duplicateSlotKey: "model a::mmlu" }],
      csvSource: "paper-src"
    });
    const { result: flaggedResult } = renderHook(() => useImportPreviewState(flaggedOptions));
    expect(flaggedResult.current.textImportDuplicateCheckPayload.key).toBe(initialKey);

    const editedOptions = createMockOptions({
      textImportDraftRows: [{ ...draftRow, rawValue: "88.0" }],
      csvSource: "paper-src"
    });
    const { result: editedResult } = renderHook(() => useImportPreviewState(editedOptions));
    expect(editedResult.current.textImportDuplicateCheckPayload.key).not.toBe(initialKey);
  });

  test("已被标记为重复而跳过的行仍留在查重载荷中，便于解绑后再次校验", () => {
    const options = createMockOptions({
      textImportDraftRows: [{ ...draftRow, isDuplicate: true, duplicateSlotKey: "model a::mmlu" }],
      csvSource: "paper-src"
    });

    const { result } = renderHook(() => useImportPreviewState(options));
    expect(result.current.skippedDuplicateRowIndices.has(0)).toBe(true);
    expect(result.current.textImportDuplicateCheckPayload.rows).toHaveLength(1);
    expect(result.current.textImportDuplicateCheckPayload.rows[0].rowIndex).toBe(0);
  });
});

describe("useImportPreviewState Hook - textImportPreviewTableRows", () => {
  test("预览表行根据 finalized rawValue 实时解析 valueNum、valueNum2 与 valid", () => {
    const draftRows: TextImportPreviewRow[] = [
      {
        rowNumber: 1,
        providerName: "OpenAI",
        modelName: "GPT-6.2 Astra",
        benchmarkName: "DeepBinary",
        benchmarkType: "General",
        rawValue: "$1.03825M",
        valueNum: 1_038_250,
        valueNum2: null,
        valueNote: null,
        source: "GPT-6.2 Astra / Sol",
        valid: true
      },
      {
        rowNumber: 2,
        providerName: "OpenAI",
        modelName: "GPT-6.2 Sol",
        benchmarkName: "DeepBinary",
        benchmarkType: "General",
        rawValue: "$687.25k / $438k",
        valueNum: 687_250,
        valueNum2: 438_000,
        valueNote: null,
        source: "GPT-6.2 Astra / Sol",
        valid: true
      },
      {
        rowNumber: 3,
        providerName: "OpenAI",
        modelName: "GPT-6 Astra",
        benchmarkName: "DeepBinary",
        benchmarkType: "General",
        rawValue: "n/a / $317.5k",
        valueNum: null,
        valueNum2: 317_500,
        valueNote: null,
        source: "GPT-6.2 Astra / Sol",
        valid: true
      },
      {
        rowNumber: 4,
        providerName: "OpenAI",
        modelName: "GPT-6.1 Sol",
        benchmarkName: "DeepBinary",
        benchmarkType: "General",
        rawValue: "TBD",
        valueNum: null,
        valueNum2: null,
        valueNote: null,
        source: "GPT-6.2 Astra / Sol",
        valid: false
      }
    ];

    const { result } = renderHook(() =>
      useImportPreviewState(createMockOptions({ textImportDraftRows: draftRows }))
    );

    expect(result.current.textImportPreviewTableRows).toMatchObject([
      {
        rawValue: "$1.03825M",
        valueNum: 1_038_250,
        valueNum2: null,
        valid: true
      },
      {
        rawValue: "$687.25k / $438k",
        valueNum: 687_250,
        valueNum2: 438_000,
        valid: true
      },
      {
        rawValue: "n/a / $317.5k",
        valueNum: null,
        valueNum2: 317_500,
        valid: true
      },
      {
        rawValue: "TBD",
        valueNum: null,
        valueNum2: null,
        valid: false
      }
    ]);
  });
});

