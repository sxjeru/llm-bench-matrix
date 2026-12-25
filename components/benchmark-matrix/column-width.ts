import {
  useCallback,
  useEffect,
  useMemo,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction
} from "react";
import { resolveProviderBrandColorForDarkTheme } from "@/lib/provider-config";
import {
  BENCHMARK_COLUMN_WIDTH_KEY,
  CATEGORY_COLUMN_WIDTH_KEY,
  COLUMN_WIDTH_STORAGE_DEBOUNCE_MS,
  COMPARE_BADGE_DEFAULT_EXPANDED_WIDTH,
  COMPARE_BASELINE_DEFAULT_EXPANDED_WIDTH,
  DEFAULT_BENCHMARK_COLUMN_WIDTH,
  DEFAULT_CATEGORY_COLUMN_WIDTH,
  DEFAULT_MODEL_COLUMN_BASELINE_WIDTH,
  DUAL_VALUE_QUESTION_MARK_MIN_WIDTH,
  FRONTEND_TABLE_PAIR_VALUE_REGEX,
  MAX_BENCHMARK_COLUMN_WIDTH,
  MAX_CATEGORY_COLUMN_WIDTH,
  MAX_MODEL_COLUMN_WIDTH,
  MIN_BENCHMARK_COLUMN_WIDTH,
  MIN_CATEGORY_COLUMN_WIDTH,
  MIN_MODEL_COLUMN_RESIZE_WIDTH,
  SOURCE_ALL
} from "./constants";
import { formatComparisonDeltaValue } from "./formatters";
import {
  getMatrixCellDisplayValue,
  getMatrixCellPairDisplayParts,
  hasMatrixCellPairRawValue,
  isLowerBetterBenchmark
} from "./scoring";
import type {
  MatrixCellEntry,
  MatrixInputRow,
  MatrixRow,
  ProviderIdentity
} from "./types";
import { saveColumnWidthBySource } from "./persistence";
import {
  areColumnWidthMapsEqual,
  clampColumnWidth,
  compareMatrixCellEntryRecency,
  getLatestMatrixCellEntry,
  resolveMatrixCellAggregateModeFromEntries,
  getColumnWidthOverrideKey,
  getMatrixCellSourceValueDedupKey,
  getMatrixCellValueIdentity,
  getMatrixGroupingKey,
  getModelColumnWidthKey,
  getSourceKey,
  getSourceValueDeltaRaw,
  getSourceValueDisplayItem,
  type SourceValueMode
} from "./utils";
import { isSourceHeaderPrefixMatch } from "./model-matching";
import { getLazyTrendSourceTargetFromEntries } from "./cell-trend";

export type ColumnResizeState = {
  columnKey: string;
  startX: number;
  startWidth: number;
  minWidth: number;
  maxWidth: number;
};

export type ModelColumnMeta = {
  modelName: string;
  columnWidthKey: string;
  providerName: string;
  color: string;
  columnWidth: number;
  isSourceMatched: boolean;
  isSourceMatchedFirst: boolean;
  isSourceMatchedLast: boolean;
};

type MutableRefValue<T> = {
  current: T;
};

type SourceMatchedGroupBoundaryByModel = {
  firstSet: Set<string>;
  lastSet: Set<string>;
};

type BuildAutoModelWidthMapOptions = {
  modelColumns: readonly string[];
  coveragePrunedRows?: readonly MatrixInputRow[];
  matrixRows?: readonly MatrixRow[];
  baseSourceRows?: readonly MatrixInputRow[];
  showDuplicateRows: boolean;
  displaySourceValuesInCells: boolean;
  displaySourceValueDeltasInCells: boolean;
  activeSource: string;
  sourceValueMode: SourceValueMode;
};

type BuildModelColumnMetaOptions = {
  modelColumns: readonly string[];
  modelProviderMap: Map<string, ProviderIdentity>;
  modelProviderBrandColorMap: Map<string, string | null>;
  sourceMatchedModelSet: Set<string>;
  sourceMatchedGroupBoundaryByModel: SourceMatchedGroupBoundaryByModel;
  columnWidthOverrideKeySet: Set<string>;
  autoModelWidthMap: Map<string, number>;
  activeColumnWidthMap: Record<string, number>;
  compareModelSet: Set<string>;
  compareBaselineModelName: string | null;
  activeSource: string;
};

export type ActiveColumnWidthState = {
  source: string | null;
  map: Record<string, number>;
};

type UseMatrixColumnResizeOptions = {
  activeSourceRef: MutableRefValue<string>;
  columnResizeStateRef: MutableRefValue<ColumnResizeState | null>;
  headerInteractionSuppressUntilRef: MutableRefValue<number>;
  resizingColumnKey: string | null;
  setActiveColumnWidthState: Dispatch<SetStateAction<ActiveColumnWidthState>>;
  setColumnWidthOverrideKeys: Dispatch<SetStateAction<readonly string[]>>;
  setResizingColumnKey: Dispatch<SetStateAction<string | null>>;
};

const EMPTY_AUTO_MODEL_WIDTH_MAP: Map<string, number> = new Map();

type UseMatrixColumnWidthsOptions = BuildAutoModelWidthMapOptions & {
  activeColumnWidthState: ActiveColumnWidthState;
  setActiveColumnWidthState: Dispatch<SetStateAction<ActiveColumnWidthState>>;
  columnWidthBySourceRef: MutableRefValue<Record<string, Record<string, number>>>;
  columnWidthPersistTimeoutRef: MutableRefValue<number | null>;
  columnWidthOverrideKeys: readonly string[];
  isColumnWidthLoaded: boolean;
  sourceTabMatchLabel: string;
  modelProviderMap: Map<string, ProviderIdentity>;
  modelProviderBrandColorMap: Map<string, string | null>;
  compareModelSet: Set<string>;
  compareBaselineModelName: string | null;
};

function createMeasureTextWidth(): (text: string, font: string) => number {
  if (typeof document === "undefined") {
    return (text: string) => text.length * 7;
  }

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");

  if (!context) {
    return (text: string) => text.length * 7;
  }

  return (text: string, font: string) => {
    context.font = font;
    return context.measureText(text).width;
  };
}

export function measureCellDisplayWidth(
  displayValue: string,
  isPair: boolean,
  pairParts: { first: string; second: string } | null,
  showQuestionMark: boolean,
  sourceDeltaPadding: number,
  measureTextWidth: (text: string, font: string) => number
): number {
  let textWidth = 0;
  if (isPair) {
    let first = "";
    let second = "";
    if (pairParts) {
      first = pairParts.first;
      second = pairParts.second;
    } else {
      const match = displayValue.match(FRONTEND_TABLE_PAIR_VALUE_REGEX);
      if (match) {
        first = match[1].trim();
        second = match[2].trim();
      }
    }

    if (first && second) {
      // 真实 DOM 渲染为：first + mx-[2px] (4px margin) + "/" + second
      // 粗体名次样式 (fontWeight: 800) 会增加字宽，额外预留 4px buffer
      textWidth =
        measureTextWidth(first, "600 14px Inter, ui-sans-serif, system-ui") +
        measureTextWidth("/", "600 14px Inter, ui-sans-serif, system-ui") +
        4 +
        measureTextWidth(second, "600 14px Inter, ui-sans-serif, system-ui") +
        4;
    } else {
      textWidth = measureTextWidth(displayValue, "600 14px Inter, ui-sans-serif, system-ui") + 4;
    }
  } else {
    textWidth = measureTextWidth(displayValue, "600 14px Inter, ui-sans-serif, system-ui");
  }

  // 单元格横向装饰空间与内边距：
  // 基础 paddingLeft 为 6px。
  // 问号存在时：
  // - 双值场景：紧凑排布，左内边距 6px + 问号占位 20px (图标 16px + 距右 4px) + 紧凑缓冲 2px = 28px，避免双值与问号间距过大
  // - 单值场景：左内边距 6px + 右内边距 22px + 安全缓冲 8px = 36px
  // 无问号时：paddingLeft 6px + paddingRight 6px + buffer 6px = 18px
  let decorationPadding = 18;
  if (showQuestionMark) {
    decorationPadding = isPair ? 28 : 36;
  } else if (sourceDeltaPadding > 0) {
    decorationPadding = 18 + sourceDeltaPadding;
  }

  let measured = textWidth + decorationPadding;
  if (isPair && showQuestionMark) {
    measured = Math.max(measured, DUAL_VALUE_QUESTION_MARK_MIN_WIDTH);
  }

  return measured;
}

export function buildAutoModelWidthMap({
  modelColumns,
  coveragePrunedRows = [],
  matrixRows,
  baseSourceRows,
  showDuplicateRows,
  displaySourceValuesInCells,
  displaySourceValueDeltasInCells,
  activeSource,
  sourceValueMode
}: BuildAutoModelWidthMapOptions): Map<string, number> {
  const map = new Map<string, number>();
  const valueWidthByModel = new Map<string, number>();
  const measureTextWidth = createMeasureTextWidth();

  if (matrixRows && matrixRows.length > 0) {
    matrixRows.forEach((row) => {
      modelColumns.forEach((modelName) => {
        const cell = row.cells.get(modelName);
        if (!cell) return;

        const noteText = (cell.noteText ?? "").trim();
        const hasMeaningfulMultipleValues = cell.hasMeaningfulMultipleValues;
        const hasMultipleActiveSourceValues = cell.hasMultipleActiveSourceValues;
        const shouldShowQuestionMark = cell.shouldShowQuestionMark;

        const sourceValueItem = displaySourceValuesInCells && hasMeaningfulMultipleValues
          ? getSourceValueDisplayItem(cell.uniqueEntries, activeSource, row.higherIsBetter, sourceValueMode)
          : null;
        const sourceDeltaRaw = displaySourceValueDeltasInCells && hasMeaningfulMultipleValues
          ? getSourceValueDeltaRaw(cell.allEntries, activeSource, row.higherIsBetter, sourceValueMode, {
            benchmarkName: row.benchmark,
            benchmarkType: row.category
          })
          : null;
        const shouldRenderSourceValues = Boolean(sourceValueItem);
        const hasSourceValueNote = noteText.length > 0 && noteText.toLowerCase() !== "x";
        const showQuestionMarkIcon = shouldRenderSourceValues
          ? (hasSourceValueNote || hasMultipleActiveSourceValues)
          : shouldShowQuestionMark;

        const rawDisplayValue = shouldRenderSourceValues && sourceValueItem
          ? sourceValueItem.displayValue
          : (cell.displayValue ?? "--");

        const pairParts = getMatrixCellPairDisplayParts(cell.valueNum, cell.valueNum2, cell.valueRaw, cell.valueNote);
        const isPair =
          cell.valueNum2 !== null ||
          hasMatrixCellPairRawValue(cell.valueRaw) ||
          Boolean(pairParts) ||
          FRONTEND_TABLE_PAIR_VALUE_REGEX.test(rawDisplayValue);

        const sourceDeltaPadding = sourceDeltaRaw !== null
          ? Math.min(28, 9 + formatComparisonDeltaValue(sourceDeltaRaw).length * 3)
          : 0;

        const measured = measureCellDisplayWidth(
          rawDisplayValue,
          isPair,
          pairParts,
          showQuestionMarkIcon,
          sourceDeltaPadding,
          measureTextWidth
        );

        const previous = valueWidthByModel.get(modelName) ?? 0;
        if (measured > previous) {
          valueWidthByModel.set(modelName, measured);
        }
      });
    });
  } else {
    const entriesByGroup = new Map<string, MatrixCellEntry[]>();
    const preferredEntryByGroup = new Map<string, MatrixCellEntry>();
    const higherIsBetterByGroup = new Map<string, boolean>();
    const modelNameByGroup = new Map<string, string>();
    const rowContextByGroup = new Map<string, { benchmarkName: string; benchmarkType?: string }>();

    const rowsForEntries = baseSourceRows && baseSourceRows.length > 0 ? baseSourceRows : coveragePrunedRows;
    rowsForEntries.forEach((row) => {
      const groupKey = `${getMatrixGroupingKey(row, showDuplicateRows)}::${row.modelName}`;

      const entry: MatrixCellEntry = {
        recordId: row.recordId ?? null,
        valueRaw: row.valueRaw,
        valueNum: row.valueNum,
        valueNum2: row.valueNum2 ?? null,
        valueNote: row.valueNote ?? null,
        source: row.source ?? null,
        benchTime: row.benchTime,
        ...(typeof row.historyCount === "number" && row.historyCount > 1 ? { historyCount: row.historyCount } : {})
      };

      if (!entriesByGroup.has(groupKey)) {
        entriesByGroup.set(groupKey, []);
        rowContextByGroup.set(groupKey, {
          benchmarkName: row.benchmarkName,
          benchmarkType: row.benchmarkType
        });
        const rowHigherIsBetter = typeof row.higherIsBetter === "boolean"
          ? row.higherIsBetter
          : !isLowerBetterBenchmark(row.benchmarkName, row.benchmarkType);
        higherIsBetterByGroup.set(groupKey, rowHigherIsBetter);
      }
      entriesByGroup.get(groupKey)!.push(entry);

      const groupHigherIsBetter = higherIsBetterByGroup.get(groupKey) ?? true;
      const groupEntries = entriesByGroup.get(groupKey) ?? [entry];
      const rowAggregateContext = rowContextByGroup.get(groupKey);
      if (resolveMatrixCellAggregateModeFromEntries(groupEntries, rowAggregateContext) === "latest") {
        const latest = getLatestMatrixCellEntry(groupEntries);
        if (latest) preferredEntryByGroup.set(groupKey, latest);
      } else {
        const preferred = preferredEntryByGroup.get(groupKey);
        if (!preferred || (entry.valueNum !== null && (preferred.valueNum === null || (groupHigherIsBetter ? entry.valueNum > preferred.valueNum : entry.valueNum < preferred.valueNum)))) {
          preferredEntryByGroup.set(groupKey, entry);
        }
      }

      modelNameByGroup.set(groupKey, row.modelName);
    });

    entriesByGroup.forEach((entries, groupKey) => {
      const modelName = modelNameByGroup.get(groupKey);
      if (!modelName || entries.length === 0) return;

      const rowAggregateContext = rowContextByGroup.get(groupKey);
      const preferredEntry = resolveMatrixCellAggregateModeFromEntries(entries, rowAggregateContext) === "latest"
        ? (getLatestMatrixCellEntry(entries) ?? preferredEntryByGroup.get(groupKey) ?? entries[0]!)
        : (preferredEntryByGroup.get(groupKey) ?? entries[0]!);
      const displayValue = getMatrixCellDisplayValue(
        preferredEntry.valueNum,
        preferredEntry.valueNum2,
        preferredEntry.valueRaw,
        preferredEntry.valueNote
      );

      const uniqueEntriesMap = new Map<string, MatrixCellEntry>();
      entries.forEach((entry) => {
        const dedupKey = getMatrixCellSourceValueDedupKey(entry);
        const existing = uniqueEntriesMap.get(dedupKey);
        if (!existing || compareMatrixCellEntryRecency(entry, existing) > 0) {
          uniqueEntriesMap.set(dedupKey, entry);
        }
      });

      const uniqueEntries = Array.from(uniqueEntriesMap.values());
      const valueIdentitySet = new Set(uniqueEntries.map((entry) => getMatrixCellValueIdentity(entry)));
      const noteText = (preferredEntry.valueNote ?? "").trim();
      const hasMeaningfulMultipleValues = uniqueEntries.length > 1 && valueIdentitySet.size > 1;
      const groupHigherIsBetter = higherIsBetterByGroup.get(groupKey) ?? true;
      const sourceValueItem = displaySourceValuesInCells && hasMeaningfulMultipleValues
        ? getSourceValueDisplayItem(uniqueEntries, activeSource, groupHigherIsBetter, sourceValueMode)
        : null;
      const shouldRenderSourceValues = Boolean(sourceValueItem);
      const hasRemoteHistory =
        getLazyTrendSourceTargetFromEntries(uniqueEntries, activeSource, rowAggregateContext?.benchmarkName) !== null;
      const activeSourceEntries = activeSource !== SOURCE_ALL
        ? uniqueEntries.filter((entry) => getSourceKey(entry.source) === activeSource)
        : [];
      const hasMultipleActiveSourceValues = activeSource !== SOURCE_ALL && (
        activeSourceEntries.length > 1 || hasRemoteHistory
      );
      const showQuestionMarkIcon = shouldRenderSourceValues
        ? ((noteText.length > 0 && noteText.toLowerCase() !== "x") || hasMultipleActiveSourceValues)
        : (hasMeaningfulMultipleValues || hasRemoteHistory || (noteText.length > 0 && noteText.toLowerCase() !== "x"));
      const sourceDeltaRaw = displaySourceValueDeltasInCells && hasMeaningfulMultipleValues
        ? getSourceValueDeltaRaw(entries, activeSource, groupHigherIsBetter, sourceValueMode, rowAggregateContext)
        : null;
      const sourceDeltaPadding = sourceDeltaRaw !== null
        ? Math.min(28, 9 + formatComparisonDeltaValue(sourceDeltaRaw).length * 3)
        : 0;

      const pairParts = getMatrixCellPairDisplayParts(
        preferredEntry.valueNum,
        preferredEntry.valueNum2,
        preferredEntry.valueRaw,
        preferredEntry.valueNote
      );
      const isPair =
        preferredEntry.valueNum2 !== null ||
        hasMatrixCellPairRawValue(preferredEntry.valueRaw) ||
        Boolean(pairParts) ||
        FRONTEND_TABLE_PAIR_VALUE_REGEX.test(displayValue);

      let measured = measureCellDisplayWidth(
        displayValue,
        isPair,
        pairParts,
        showQuestionMarkIcon,
        sourceDeltaPadding,
        measureTextWidth
      );

      if (displaySourceValuesInCells && sourceValueItem) {
        const sourcePairParts = FRONTEND_TABLE_PAIR_VALUE_REGEX.test(sourceValueItem.displayValue)
          ? {
              first: sourceValueItem.displayValue.match(FRONTEND_TABLE_PAIR_VALUE_REGEX)![1].trim(),
              second: sourceValueItem.displayValue.match(FRONTEND_TABLE_PAIR_VALUE_REGEX)![2].trim()
            }
          : null;
        const sourceWidth = measureCellDisplayWidth(
          sourceValueItem.displayValue,
          Boolean(sourcePairParts),
          sourcePairParts,
          showQuestionMarkIcon,
          sourceDeltaPadding,
          measureTextWidth
        );
        measured = Math.max(measured, sourceWidth);
      }

      const previous = valueWidthByModel.get(modelName) ?? 0;
      if (measured > previous) {
        valueWidthByModel.set(modelName, measured);
      }
    });
  }

  modelColumns.forEach((modelName) => {
    const valueWidth = valueWidthByModel.get(modelName) ?? 0;
    const autoWidth = clampColumnWidth(
      Math.max(DEFAULT_MODEL_COLUMN_BASELINE_WIDTH, valueWidth),
      MIN_MODEL_COLUMN_RESIZE_WIDTH,
      MAX_MODEL_COLUMN_WIDTH
    );

    map.set(getModelColumnWidthKey(modelName), autoWidth);
  });

  return map;
}

export function buildActiveColumnWidthMap(
  savedForSource: Record<string, number>,
  autoModelWidthMap: Map<string, number>
): Record<string, number> {
  const nextMap: Record<string, number> = {
    ...savedForSource,
    [CATEGORY_COLUMN_WIDTH_KEY]: clampColumnWidth(
      savedForSource[CATEGORY_COLUMN_WIDTH_KEY] ?? DEFAULT_CATEGORY_COLUMN_WIDTH,
      MIN_CATEGORY_COLUMN_WIDTH,
      MAX_CATEGORY_COLUMN_WIDTH
    ),
    [BENCHMARK_COLUMN_WIDTH_KEY]: clampColumnWidth(
      savedForSource[BENCHMARK_COLUMN_WIDTH_KEY] ?? DEFAULT_BENCHMARK_COLUMN_WIDTH,
      MIN_BENCHMARK_COLUMN_WIDTH,
      MAX_BENCHMARK_COLUMN_WIDTH
    )
  };

  autoModelWidthMap.forEach((autoWidth, modelWidthKey) => {
    const stored = savedForSource[modelWidthKey];
    nextMap[modelWidthKey] = clampColumnWidth(
      stored ?? autoWidth,
      MIN_MODEL_COLUMN_RESIZE_WIDTH,
      MAX_MODEL_COLUMN_WIDTH
    );
  });

  return nextMap;
}

export function buildCategoryColumnWidth(activeColumnWidthMap: Record<string, number>): number {
  return clampColumnWidth(
    activeColumnWidthMap[CATEGORY_COLUMN_WIDTH_KEY] ?? DEFAULT_CATEGORY_COLUMN_WIDTH,
    MIN_CATEGORY_COLUMN_WIDTH,
    MAX_CATEGORY_COLUMN_WIDTH
  );
}

export function buildBenchmarkColumnWidth(activeColumnWidthMap: Record<string, number>): number {
  return clampColumnWidth(
    activeColumnWidthMap[BENCHMARK_COLUMN_WIDTH_KEY] ?? DEFAULT_BENCHMARK_COLUMN_WIDTH,
    MIN_BENCHMARK_COLUMN_WIDTH,
    MAX_BENCHMARK_COLUMN_WIDTH
  );
}

export function buildSourceMatchedModelSet(
  modelColumns: readonly string[],
  sourceTabMatchLabel: string
): Set<string> {
  if (!sourceTabMatchLabel) return new Set<string>();

  return new Set(
    modelColumns.filter((modelName) => isSourceHeaderPrefixMatch(modelName, sourceTabMatchLabel))
  );
}

export function buildSourceMatchedGroupBoundaryByModel(
  modelColumns: readonly string[],
  sourceMatchedModelSet: Set<string>
): SourceMatchedGroupBoundaryByModel {
  const firstSet = new Set<string>();
  const lastSet = new Set<string>();

  modelColumns.forEach((modelName, index) => {
    if (!sourceMatchedModelSet.has(modelName)) return;

    const previousModel = modelColumns[index - 1];
    const nextModel = modelColumns[index + 1];
    const hasPreviousMatched = previousModel ? sourceMatchedModelSet.has(previousModel) : false;
    const hasNextMatched = nextModel ? sourceMatchedModelSet.has(nextModel) : false;

    if (!hasPreviousMatched) {
      firstSet.add(modelName);
    }

    if (!hasNextMatched) {
      lastSet.add(modelName);
    }
  });

  return {
    firstSet,
    lastSet
  };
}

export function buildColumnWidthOverrideKeySet(columnWidthOverrideKeys: readonly string[]): Set<string> {
  return new Set(columnWidthOverrideKeys);
}

export function buildModelColumnMeta({
  modelColumns,
  modelProviderMap,
  modelProviderBrandColorMap,
  sourceMatchedModelSet,
  sourceMatchedGroupBoundaryByModel,
  columnWidthOverrideKeySet,
  autoModelWidthMap,
  activeColumnWidthMap,
  compareModelSet,
  compareBaselineModelName,
  activeSource
}: BuildModelColumnMetaOptions): ModelColumnMeta[] {
  return modelColumns.map((modelName) => {
    const providerIdentity = modelProviderMap.get(modelName);
    const providerName = providerIdentity?.displayName ?? "Unknown";
    const canonicalProviderName = providerIdentity?.canonicalName ?? providerName;
    const columnWidthKey = getModelColumnWidthKey(modelName);
    const autoWidth = autoModelWidthMap.get(columnWidthKey) ?? DEFAULT_MODEL_COLUMN_BASELINE_WIDTH;
    const storedWidth = activeColumnWidthMap[columnWidthKey];
    const isCompareSelected = compareModelSet.has(modelName);
    const isCompareBaseline = compareBaselineModelName === modelName;
    const hasManualWidthOverride = columnWidthOverrideKeySet.has(
      getColumnWidthOverrideKey(activeSource, columnWidthKey)
    );
    const compareExpandedDefaultWidth = isCompareBaseline
      ? COMPARE_BASELINE_DEFAULT_EXPANDED_WIDTH
      : COMPARE_BADGE_DEFAULT_EXPANDED_WIDTH;
    const shouldApplyCompareExpandedDefault = isCompareSelected && !hasManualWidthOverride;
    const baseWidth = hasManualWidthOverride
      ? (storedWidth ?? autoWidth)
      : Math.max(storedWidth ?? autoWidth, autoWidth);
    const preferredWidth = shouldApplyCompareExpandedDefault
      ? Math.max(baseWidth, compareExpandedDefaultWidth)
      : baseWidth;
    const columnWidth = clampColumnWidth(
      preferredWidth,
      MIN_MODEL_COLUMN_RESIZE_WIDTH,
      MAX_MODEL_COLUMN_WIDTH
    );

    return {
      modelName,
      columnWidthKey,
      providerName,
      color: resolveProviderBrandColorForDarkTheme(canonicalProviderName, modelProviderBrandColorMap.get(modelName) ?? null),
      columnWidth,
      isSourceMatched: sourceMatchedModelSet.has(modelName),
      isSourceMatchedFirst: sourceMatchedGroupBoundaryByModel.firstSet.has(modelName),
      isSourceMatchedLast: sourceMatchedGroupBoundaryByModel.lastSet.has(modelName)
    };
  });
}

export function buildHiddenResizeHandleKeys(modelColumnMeta: readonly ModelColumnMeta[]): Set<string> {
  const hidden = new Set<string>();

  modelColumnMeta.forEach((model, index) => {
    if (model.isSourceMatchedFirst) {
      if (index === 0) {
        hidden.add(BENCHMARK_COLUMN_WIDTH_KEY);
      } else {
        const previousModel = modelColumnMeta[index - 1];
        if (previousModel) {
          hidden.add(previousModel.columnWidthKey);
        }
      }
    }

    if (model.isSourceMatchedLast) {
      hidden.add(model.columnWidthKey);
    }
  });

  return hidden;
}

export function useMatrixColumnResize({
  activeSourceRef,
  columnResizeStateRef,
  headerInteractionSuppressUntilRef,
  resizingColumnKey,
  setActiveColumnWidthState,
  setColumnWidthOverrideKeys,
  setResizingColumnKey
}: UseMatrixColumnResizeOptions) {
  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const resizeState = columnResizeStateRef.current;
      if (!resizeState) return;

      const currentSource = activeSourceRef.current;
      const overrideKey = getColumnWidthOverrideKey(currentSource, resizeState.columnKey);
      setColumnWidthOverrideKeys((prev) => (prev.includes(overrideKey) ? prev : [...prev, overrideKey]));

      const nextWidth = clampColumnWidth(
        resizeState.startWidth + (event.clientX - resizeState.startX),
        resizeState.minWidth,
        resizeState.maxWidth
      );

      setActiveColumnWidthState((prev) => {
        if (prev.source === currentSource && prev.map[resizeState.columnKey] === nextWidth) {
          return prev;
        }
        return {
          source: currentSource,
          map: {
            ...prev.map,
            [resizeState.columnKey]: nextWidth
          }
        };
      });
    };

    const stopResize = () => {
      if (!columnResizeStateRef.current) return;
      headerInteractionSuppressUntilRef.current = Math.max(
        headerInteractionSuppressUntilRef.current,
        Date.now() + 180
      );
      columnResizeStateRef.current = null;
      setResizingColumnKey(null);
      document.body.classList.remove("column-resizing");
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", stopResize);
    window.addEventListener("pointercancel", stopResize);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", stopResize);
      window.removeEventListener("pointercancel", stopResize);
      document.body.classList.remove("column-resizing");
    };
  }, [
    activeSourceRef,
    columnResizeStateRef,
    headerInteractionSuppressUntilRef,
    setActiveColumnWidthState,
    setColumnWidthOverrideKeys,
    setResizingColumnKey
  ]);

  const suppressHeaderInteractionsFor = useCallback((durationMs = 180) => {
    headerInteractionSuppressUntilRef.current = Math.max(
      headerInteractionSuppressUntilRef.current,
      Date.now() + durationMs
    );
  }, [headerInteractionSuppressUntilRef]);

  const beginColumnResize = useCallback((
    event: ReactPointerEvent<HTMLElement>,
    columnKey: string,
    currentWidth: number,
    minWidth: number,
    maxWidth: number
  ) => {
    event.preventDefault();
    event.stopPropagation();

    columnResizeStateRef.current = {
      columnKey,
      startX: event.clientX,
      startWidth: currentWidth,
      minWidth,
      maxWidth
    };

    setResizingColumnKey(columnKey);
    document.body.classList.add("column-resizing");
    suppressHeaderInteractionsFor();
  }, [columnResizeStateRef, setResizingColumnKey, suppressHeaderInteractionsFor]);

  const shouldSuppressHeaderInteractions = useCallback((): boolean => {
    if (resizingColumnKey !== null) return true;
    return Date.now() < headerInteractionSuppressUntilRef.current;
  }, [headerInteractionSuppressUntilRef, resizingColumnKey]);

  return {
    beginColumnResize,
    shouldSuppressHeaderInteractions
  };
}

export function useMatrixColumnWidths({
  modelColumns,
  coveragePrunedRows,
  matrixRows,
  baseSourceRows,
  showDuplicateRows,
  displaySourceValuesInCells,
  displaySourceValueDeltasInCells,
  activeSource,
  sourceValueMode,
  activeColumnWidthState,
  setActiveColumnWidthState,
  columnWidthBySourceRef,
  columnWidthPersistTimeoutRef,
  columnWidthOverrideKeys,
  isColumnWidthLoaded,
  sourceTabMatchLabel,
  modelProviderMap,
  modelProviderBrandColorMap,
  compareModelSet,
  compareBaselineModelName
}: UseMatrixColumnWidthsOptions) {
  const activeColumnWidthMap = activeColumnWidthState.map;
  const autoModelWidthMap = useMemo(
    () => {
      if (!isColumnWidthLoaded) return EMPTY_AUTO_MODEL_WIDTH_MAP;

      return buildAutoModelWidthMap({
        modelColumns,
        coveragePrunedRows,
        matrixRows,
        baseSourceRows,
        showDuplicateRows,
        displaySourceValuesInCells,
        displaySourceValueDeltasInCells,
        activeSource,
        sourceValueMode
      });
    },
    [isColumnWidthLoaded, modelColumns, coveragePrunedRows, matrixRows, baseSourceRows, showDuplicateRows, displaySourceValuesInCells, displaySourceValueDeltasInCells, activeSource, sourceValueMode]
  );

  const columnWidthOverrideKeySet = useMemo(
    () => buildColumnWidthOverrideKeySet(columnWidthOverrideKeys),
    [columnWidthOverrideKeys]
  );

  useEffect(() => {
    if (!isColumnWidthLoaded) return;

    const savedForSource = columnWidthBySourceRef.current[activeSource] ?? {};
    const nextMap = buildActiveColumnWidthMap(savedForSource, autoModelWidthMap);

    setActiveColumnWidthState((prev) => (
      prev.source === activeSource && areColumnWidthMapsEqual(prev.map, nextMap)
        ? prev
        : { source: activeSource, map: nextMap }
    ));
  }, [activeSource, autoModelWidthMap, columnWidthBySourceRef, isColumnWidthLoaded, setActiveColumnWidthState]);

  useEffect(() => {
    if (!isColumnWidthLoaded) return;
    // Skip persistence while the width map still belongs to the previously active source.
    if (activeColumnWidthState.source !== activeSource) return;

    const previousForSource = columnWidthBySourceRef.current[activeSource] ?? {};

    if (areColumnWidthMapsEqual(previousForSource, activeColumnWidthState.map)) {
      return;
    }

    columnWidthBySourceRef.current = {
      ...columnWidthBySourceRef.current,
      [activeSource]: activeColumnWidthState.map
    };

    if (columnWidthPersistTimeoutRef.current !== null) {
      window.clearTimeout(columnWidthPersistTimeoutRef.current);
    }

    columnWidthPersistTimeoutRef.current = window.setTimeout(() => {
      columnWidthPersistTimeoutRef.current = null;

      saveColumnWidthBySource(columnWidthBySourceRef.current);
    }, COLUMN_WIDTH_STORAGE_DEBOUNCE_MS);
  }, [activeColumnWidthState, activeSource, columnWidthBySourceRef, columnWidthPersistTimeoutRef, isColumnWidthLoaded]);

  useEffect(() => {
    return () => {
      if (columnWidthPersistTimeoutRef.current !== null) {
        window.clearTimeout(columnWidthPersistTimeoutRef.current);
        columnWidthPersistTimeoutRef.current = null;
        saveColumnWidthBySource(columnWidthBySourceRef.current);
      }
    };
  }, [columnWidthBySourceRef, columnWidthPersistTimeoutRef]);

  const categoryColumnWidth = useMemo(
    () => buildCategoryColumnWidth(activeColumnWidthMap),
    [activeColumnWidthMap]
  );

  const benchmarkColumnWidth = useMemo(
    () => buildBenchmarkColumnWidth(activeColumnWidthMap),
    [activeColumnWidthMap]
  );

  const sourceMatchedModelSet = useMemo(
    () => buildSourceMatchedModelSet(modelColumns, sourceTabMatchLabel),
    [modelColumns, sourceTabMatchLabel]
  );

  const sourceMatchedGroupBoundaryByModel = useMemo(
    () => buildSourceMatchedGroupBoundaryByModel(modelColumns, sourceMatchedModelSet),
    [modelColumns, sourceMatchedModelSet]
  );

  const modelColumnMeta = useMemo(
    () => buildModelColumnMeta({
      modelColumns,
      modelProviderMap,
      modelProviderBrandColorMap,
      sourceMatchedModelSet,
      sourceMatchedGroupBoundaryByModel,
      columnWidthOverrideKeySet,
      autoModelWidthMap,
      activeColumnWidthMap,
      compareModelSet,
      compareBaselineModelName,
      activeSource
    }),
    [
      modelColumns,
      modelProviderMap,
      modelProviderBrandColorMap,
      sourceMatchedModelSet,
      sourceMatchedGroupBoundaryByModel,
      columnWidthOverrideKeySet,
      autoModelWidthMap,
      activeColumnWidthMap,
      compareModelSet,
      compareBaselineModelName,
      activeSource
    ]
  );

  const hiddenResizeHandleKeys = useMemo(
    () => buildHiddenResizeHandleKeys(modelColumnMeta),
    [modelColumnMeta]
  );

  return {
    categoryColumnWidth,
    benchmarkColumnWidth,
    modelColumnMeta,
    hiddenResizeHandleKeys
  };
}
