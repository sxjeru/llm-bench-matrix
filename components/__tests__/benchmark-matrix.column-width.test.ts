import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, test } from "vitest";
import {
  BENCHMARK_COLUMN_WIDTH_KEY,
  DEFAULT_MODEL_COLUMN_BASELINE_WIDTH,
  DUAL_VALUE_QUESTION_MARK_MIN_WIDTH
} from "../benchmark-matrix/constants";
import {
  buildActiveColumnWidthMap,
  buildAutoModelWidthMap,
  buildModelColumnMeta,
  buildSourceMatchedGroupBoundaryByModel,
  buildSourceMatchedModelSet,
  measureCellDisplayWidth,
  useMatrixColumnWidths,
  type ActiveColumnWidthState
} from "../benchmark-matrix/column-width";
import { getModelColumnWidthKey } from "../benchmark-matrix/utils";
import { buildMatrixRows } from "../benchmark-matrix/selectors";
import type { MatrixCell, MatrixInputRow, MatrixRow } from "../benchmark-matrix/types";

describe("measureCellDisplayWidth", () => {
  const mockMeasure = (text: string) => text.length * 7;

  test("单值无问号计算包含基础边距", () => {
    // text length 4 -> 28px, decorationPadding 18 -> 46px
    const width = measureCellDisplayWidth("85.4", false, null, false, 0, mockMeasure);
    expect(width).toBe(46);
  });

  test("单值带问号计算包含问号边距", () => {
    // text length 5 -> 35px, decorationPadding 36 -> 71px
    const width = measureCellDisplayWidth("65.5*", false, null, true, 0, mockMeasure);
    expect(width).toBe(71);
  });

  test("双值无问号包含斜杠外边距与粗体buffer", () => {
    // first "58.4" (4*7=28) + "/" (1*7=7) + 4px margin + second "62.1" (4*7=28) + 4px bold buffer = 71px
    // decorationPadding 18 -> 89px
    const width = measureCellDisplayWidth(
      "58.4 / 62.1",
      true,
      { first: "58.4", second: "62.1" },
      false,
      0,
      mockMeasure
    );
    expect(width).toBe(89);
  });

  test("双值带问号至少达到 DUAL_VALUE_QUESTION_MARK_MIN_WIDTH (100px)", () => {
    // 71 + 28 = 99px, 自动应用 DUAL_VALUE_QUESTION_MARK_MIN_WIDTH (100px) 下限
    const width = measureCellDisplayWidth(
      "58.4 / 62.1",
      true,
      { first: "58.4", second: "62.1" },
      true,
      0,
      mockMeasure
    );
    expect(width).toBeGreaterThanOrEqual(DUAL_VALUE_QUESTION_MARK_MIN_WIDTH);
    expect(width).toBe(100);
  });

  test("较长双值带问号根据内容自适应扩宽至 110px 以上", () => {
    // "100.0" (35) + "/" (7) + 4 + "100.0" (35) + 4 = 85px
    // 85 + 28 = 113px
    const width = measureCellDisplayWidth(
      "100.0 / 100.0",
      true,
      { first: "100.0", second: "100.0" },
      true,
      0,
      mockMeasure
    );
    expect(width).toBeGreaterThanOrEqual(113);
  });

  test("带货币符号的长双值带问号自适应扩宽", () => {
    // "$0.15" (35) + "/" (7) + 4 + "$0.60" (35) + 4 = 85px -> 85 + 28 = 113px
    const width = measureCellDisplayWidth(
      "$0.15 / $0.60",
      true,
      { first: "$0.15", second: "$0.60" },
      true,
      0,
      mockMeasure
    );
    expect(width).toBeGreaterThanOrEqual(113);
  });
});

describe("buildAutoModelWidthMap", () => {
  test("单值无问号列保持默认基线宽度 88px", () => {
    const rows: MatrixInputRow[] = [
      {
        providerName: "OpenAI",
        modelName: "GPT-4o",
        benchmarkName: "MMLU",
        benchmarkType: "General",
        benchTime: "2026-01-01T00:00:00.000Z",
        valueRaw: "84.2",
        valueNum: 84.2,
        source: "text:demo"
      }
    ];

    const map = buildAutoModelWidthMap({
      modelColumns: ["GPT-4o"],
      coveragePrunedRows: rows,
      showDuplicateRows: false,
      displaySourceValuesInCells: false,
      displaySourceValueDeltasInCells: false,
      activeSource: "all",
      sourceValueMode: "latest"
    });

    expect(map.get(getModelColumnWidthKey("GPT-4o"))).toBe(DEFAULT_MODEL_COLUMN_BASELINE_WIDTH);
  });

  test("双值+问号单元格自动将列宽扩展至至少 100px", () => {
    const rows: MatrixInputRow[] = [
      {
        providerName: "OpenAI",
        modelName: "GPT-4o",
        benchmarkName: "SWE-bench",
        benchmarkType: "Coding",
        benchTime: "2026-01-01T00:00:00.000Z",
        valueRaw: "58.4 / 62.1",
        valueNum: 58.4,
        valueNum2: 62.1,
        valueNote: "pass@1 / pass@5",
        source: "text:demo"
      }
    ];

    const map = buildAutoModelWidthMap({
      modelColumns: ["GPT-4o"],
      coveragePrunedRows: rows,
      showDuplicateRows: false,
      displaySourceValuesInCells: false,
      displaySourceValueDeltasInCells: false,
      activeSource: "all",
      sourceValueMode: "latest"
    });

    const width = map.get(getModelColumnWidthKey("GPT-4o"))!;
    expect(width).toBeGreaterThanOrEqual(DUAL_VALUE_QUESTION_MARK_MIN_WIDTH);
    expect(width).toBe(100);
  });

  test("当传入 matrixRows 时，基于真实单元格自适应并包含参数/价格等合成行", () => {
    const cell: MatrixCell = {
      valueNum: 13,
      valueNum2: 284,
      valueRaw: "13B / 284B",
      valueNote: "Active / Total",
      noteText: "Active / Total",
      source: "official",
      benchTime: "2026-01-01T00:00:00.000Z",
      uniqueEntries: [],
      allEntries: [],
      displayValue: "13B / 284B",
      hasMultipleValues: false,
      hasMeaningfulMultipleValues: false,
      hasMultipleActiveSourceValues: false,
      shouldShowQuestionMark: true
    };

    const matrixRows: MatrixRow[] = [
      {
        rowKey: "__PARAMS__",
        category: "Model Info",
        benchmark: "Params",
        higherIsBetter: true,
        modalities: [],
        cells: new Map([["DeepSeek-V3", cell]]),
        firstSeenIndex: 0,
        sourceOrderKey: 0,
        rowDataCount: 1,
        rowNumericCount: 1,
        minComparable: null,
        maxComparable: null,
        minComparable2: null,
        maxComparable2: null,
        minNum: null,
        maxNum: null,
        minNum2: null,
        maxNum2: null
      }
    ];

    const map = buildAutoModelWidthMap({
      modelColumns: ["DeepSeek-V3"],
      coveragePrunedRows: [],
      matrixRows,
      showDuplicateRows: false,
      displaySourceValuesInCells: false,
      displaySourceValueDeltasInCells: false,
      activeSource: "all",
      sourceValueMode: "latest"
    });

    const width = map.get(getModelColumnWidthKey("DeepSeek-V3"))!;
    expect(width).toBeGreaterThanOrEqual(DUAL_VALUE_QUESTION_MARK_MIN_WIDTH);
  });

  test("在非 All 数据源标签页下，结合 baseSourceRows 正确识别多源问号并自适应", () => {
    const baseSourceRows: MatrixInputRow[] = [
      {
        providerName: "OpenAI",
        modelName: "GPT-4o",
        benchmarkName: "SWE-bench",
        benchmarkType: "Coding",
        benchTime: "2026-01-01T00:00:00.000Z",
        valueRaw: "58.4 / 62.1",
        valueNum: 58.4,
        valueNum2: 62.1,
        source: "opencompass"
      },
      {
        providerName: "OpenAI",
        modelName: "GPT-4o",
        benchmarkName: "SWE-bench",
        benchmarkType: "Coding",
        benchTime: "2026-01-02T00:00:00.000Z",
        valueRaw: "59.0 / 63.5",
        valueNum: 59.0,
        valueNum2: 63.5,
        source: "official"
      }
    ];

    const coveragePrunedRows: MatrixInputRow[] = [baseSourceRows[0]];

    const map = buildAutoModelWidthMap({
      modelColumns: ["GPT-4o"],
      coveragePrunedRows,
      baseSourceRows,
      showDuplicateRows: false,
      displaySourceValuesInCells: false,
      displaySourceValueDeltasInCells: false,
      activeSource: "opencompass",
      sourceValueMode: "latest"
    });

    const width = map.get(getModelColumnWidthKey("GPT-4o"))!;
    expect(width).toBeGreaterThanOrEqual(DUAL_VALUE_QUESTION_MARK_MIN_WIDTH);
  });

  test("Elo 基准展示 source 差值时在两个路径均按 latest 计算 delta 预留列宽", () => {
    const rows: MatrixInputRow[] = [
      {
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Chatbot Arena (Elo)",
        benchmarkType: "General",
        benchmarkCanonicalKey: "chatbot-arena-elo:general",
        benchTime: "2026-03-01T00:00:00.000Z",
        valueRaw: "1000",
        valueNum: 1000,
        source: "text:S1"
      },
      {
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Chatbot Arena (Elo)",
        benchmarkType: "General",
        benchmarkCanonicalKey: "chatbot-arena-elo:general",
        benchTime: "2026-04-01T00:00:00.000Z",
        valueRaw: "1100",
        valueNum: 1100,
        source: "text:S2"
      },
      {
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Chatbot Arena (Elo)",
        benchmarkType: "General",
        benchmarkCanonicalKey: "chatbot-arena-elo:general",
        benchTime: "2026-05-01T00:00:00.000Z",
        valueRaw: "2000",
        valueNum: 2000,
        source: "text:S2"
      }
    ];

    // 路径 2：未传入 matrixRows 的回退路径
    const mapFallback = buildAutoModelWidthMap({
      modelColumns: ["Model A"],
      coveragePrunedRows: rows,
      showDuplicateRows: false,
      displaySourceValuesInCells: true,
      displaySourceValueDeltasInCells: true,
      activeSource: "text:S1",
      sourceValueMode: "latest"
    });

    // 路径 1：传入 matrixRows 的主路径
    const matrixRows = buildMatrixRows(rows, rows, false, true, "text:S1");
    const mapWithMatrixRows = buildAutoModelWidthMap({
      modelColumns: ["Model A"],
      coveragePrunedRows: rows,
      matrixRows,
      showDuplicateRows: false,
      displaySourceValuesInCells: true,
      displaySourceValueDeltasInCells: true,
      activeSource: "text:S1",
      sourceValueMode: "latest"
    });

    const key = getModelColumnWidthKey("Model A");
    expect(mapFallback.get(key)).toBeDefined();
    expect(mapWithMatrixRows.get(key)).toBeDefined();
    // 两个路径的测算宽度完全一致，且均按 delta = -1000 测算
    expect(mapFallback.get(key)).toBe(mapWithMatrixRows.get(key));
  });
});

describe("buildActiveColumnWidthMap 与 buildModelColumnMeta 自适应优化", () => {
  const modelKey = getModelColumnWidthKey("GPT-4o");

  test("buildActiveColumnWidthMap 未存储时采用 autoWidth", () => {
    const autoModelWidthMap = new Map([[modelKey, 112]]);
    const savedForSource = {};

    const activeMap = buildActiveColumnWidthMap(
      savedForSource,
      autoModelWidthMap
    );

    expect(activeMap[modelKey]).toBe(112);
  });

  test("buildActiveColumnWidthMap 存在存储宽度时读取存储宽度", () => {
    const autoModelWidthMap = new Map([[modelKey, 112]]);
    const savedForSource = { [modelKey]: 80 };

    const activeMap = buildActiveColumnWidthMap(
      savedForSource,
      autoModelWidthMap
    );

    expect(activeMap[modelKey]).toBe(80);
  });

  test("buildModelColumnMeta 未手动覆盖时保证不小于 autoWidth", () => {
    const autoModelWidthMap = new Map([[modelKey, 112]]);
    const activeColumnWidthMap = { [modelKey]: 88 };

    const meta = buildModelColumnMeta({
      modelColumns: ["GPT-4o"],
      modelProviderMap: new Map(),
      modelProviderBrandColorMap: new Map(),
      sourceMatchedModelSet: new Set(),
      sourceMatchedGroupBoundaryByModel: { firstSet: new Set(), lastSet: new Set() },
      columnWidthOverrideKeySet: new Set(),
      autoModelWidthMap,
      activeColumnWidthMap,
      compareModelSet: new Set(),
      compareBaselineModelName: null,
      activeSource: "all"
    });

    expect(meta[0].columnWidth).toBe(112);
  });

  test("buildModelColumnMeta 手动缩小覆盖时尊重手动调整宽度", () => {
    const autoModelWidthMap = new Map([[modelKey, 112]]);
    const activeColumnWidthMap = { [modelKey]: 80 };

    const meta = buildModelColumnMeta({
      modelColumns: ["GPT-4o"],
      modelProviderMap: new Map(),
      modelProviderBrandColorMap: new Map(),
      sourceMatchedModelSet: new Set(),
      sourceMatchedGroupBoundaryByModel: { firstSet: new Set(), lastSet: new Set() },
      columnWidthOverrideKeySet: new Set([`all::${modelKey}`]),
      autoModelWidthMap,
      activeColumnWidthMap,
      compareModelSet: new Set(),
      compareBaselineModelName: null,
      activeSource: "all"
    });

    expect(meta[0].columnWidth).toBe(80);
  });
});

describe("buildSourceMatchedModelSet with compound source labels", () => {
  test("correctly matches GPT-6 Sol and GPT-6 Luna, forming contiguous box boundaries", () => {
    const modelColumns = ["GPT-6 Sol", "GPT-6 Luna", "Luna 8B", "Solar Luna", "Claude 3.5 Sonnet"];
    const sourceLabel = "GPT-6 Sol / Luna";

    const matchedSet = buildSourceMatchedModelSet(modelColumns, sourceLabel);
    expect(matchedSet.has("GPT-6 Sol")).toBe(true);
    expect(matchedSet.has("GPT-6 Luna")).toBe(true);
    expect(matchedSet.has("Luna 8B")).toBe(false);
    expect(matchedSet.has("Solar Luna")).toBe(false);
    expect(matchedSet.has("Claude 3.5 Sonnet")).toBe(false);

    const boundaries = buildSourceMatchedGroupBoundaryByModel(modelColumns, matchedSet);
    expect(boundaries.firstSet.has("GPT-6 Sol")).toBe(true);
    expect(boundaries.firstSet.has("GPT-6 Luna")).toBe(false);
    expect(boundaries.lastSet.has("GPT-6 Sol")).toBe(false);
    expect(boundaries.lastSet.has("GPT-6 Luna")).toBe(true);
  });

  test("correctly matches Claude Fable 5.1 and Claude Mythos 5.1 without selecting unrelated Claude versions", () => {
    const modelColumns = ["Claude Fable 5.1", "Claude Mythos 5.1", "Claude Sonnet 5.1", "Mythos 5.1"];
    const sourceLabel = "Claude Fable 5.1 / Mythos 5.1";

    const matchedSet = buildSourceMatchedModelSet(modelColumns, sourceLabel);
    expect(matchedSet.has("Claude Fable 5.1")).toBe(true);
    expect(matchedSet.has("Claude Mythos 5.1")).toBe(true);
    expect(matchedSet.has("Claude Sonnet 5.1")).toBe(false);
    expect(matchedSet.has("Mythos 5.1")).toBe(false);

    const boundaries = buildSourceMatchedGroupBoundaryByModel(modelColumns, matchedSet);
    expect(boundaries.firstSet.has("Claude Fable 5.1")).toBe(true);
    expect(boundaries.lastSet.has("Claude Mythos 5.1")).toBe(true);
  });
});

describe("useMatrixColumnWidths", () => {
  test("切换 activeSource 时不会把上一个来源的列宽映射错存进新来源", () => {
    const columnWidthBySourceRef = {
      current: {
        A: { [BENCHMARK_COLUMN_WIDTH_KEY]: 200 },
        B: { [BENCHMARK_COLUMN_WIDTH_KEY]: 300 }
      } as Record<string, Record<string, number>>
    };
    const columnWidthPersistTimeoutRef = { current: null as number | null };

    const { result, rerender } = renderHook(
      ({ activeSource }: { activeSource: string }) => {
        const [activeColumnWidthState, setActiveColumnWidthState] = useState<ActiveColumnWidthState>({
          source: null,
          map: {}
        });
        const widths = useMatrixColumnWidths({
          modelColumns: [],
          coveragePrunedRows: [],
          showDuplicateRows: false,
          displaySourceValuesInCells: false,
          displaySourceValueDeltasInCells: false,
          activeSource,
          sourceValueMode: "latest",
          activeColumnWidthState,
          setActiveColumnWidthState,
          columnWidthBySourceRef,
          columnWidthPersistTimeoutRef,
          columnWidthOverrideKeys: [],
          isColumnWidthLoaded: true,
          sourceTabMatchLabel: "",
          modelProviderMap: new Map(),
          modelProviderBrandColorMap: new Map(),
          compareModelSet: new Set(),
          compareBaselineModelName: null
        });
        return { activeColumnWidthState, ...widths };
      },
      { initialProps: { activeSource: "A" } }
    );

    expect(result.current.benchmarkColumnWidth).toBe(200);
    expect(columnWidthBySourceRef.current.B?.[BENCHMARK_COLUMN_WIDTH_KEY]).toBe(300);

    act(() => {
      rerender({ activeSource: "B" });
    });

    expect(result.current.activeColumnWidthState.source).toBe("B");
    expect(result.current.benchmarkColumnWidth).toBe(300);
    expect(columnWidthBySourceRef.current.A?.[BENCHMARK_COLUMN_WIDTH_KEY]).toBe(200);
    expect(columnWidthBySourceRef.current.B?.[BENCHMARK_COLUMN_WIDTH_KEY]).toBe(300);
  });
});
