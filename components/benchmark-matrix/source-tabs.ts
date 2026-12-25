import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from "react";
import {
  SOURCE_ALL,
  SOURCE_QUICK_BAR_MAX_CANDIDATES,
  SOURCE_RECENT_MAX_COUNT
} from "./constants";
import { formatTooltipTime } from "./formatters";
import {
  loadPinnedSources,
  loadRecentSources,
  savePinnedSources,
  saveRecentSources
} from "./persistence";
import {
  buildFirstRowSourceOptions,
  buildSourceNewStateByKey,
  buildSourceOptions,
  type SourceOption
} from "./selectors";
import { buildSourceMetaList, type SourceMeta } from "./source-meta";
import type { MatrixInputRow, RowSortMode } from "./types";
import {
  areStringArraysEqual,
  enqueueStateUpdate,
  sourceTabDisplayLabel
} from "./utils";

type MutableRefValue<T> = {
  current: T;
};

type UseMatrixSourceTabsOptions = {
  rows: MatrixInputRow[];
  allRows: MatrixInputRow[];
  allSourceOptions: string[];
  isClientReady: boolean;
  urlSyncEnabled: boolean;
  pathname: string;
  searchParams: Pick<URLSearchParams, "get" | "toString">;
  sourceNewReferenceTime: number | null;
  overflowSourceKeys: string[];
  setOverflowSourceKeys: Dispatch<SetStateAction<string[]>>;
  setIsSourceOverflowMenuOpen: Dispatch<SetStateAction<boolean>>;
  sourceTabsViewportRef: MutableRefValue<HTMLDivElement | null>;
  sourceTabsMeasureRef: MutableRefValue<HTMLDivElement | null>;
  skipSelectionPersistenceOnceRef: MutableRefValue<boolean>;
  setRowSortState: Dispatch<SetStateAction<{ column: "category" | "benchmark"; mode: RowSortMode }>>;
};

export function useMatrixSourceTabs({
  rows,
  allRows,
  allSourceOptions,
  isClientReady,
  urlSyncEnabled,
  pathname,
  searchParams,
  sourceNewReferenceTime,
  overflowSourceKeys,
  setOverflowSourceKeys,
  setIsSourceOverflowMenuOpen,
  sourceTabsViewportRef,
  sourceTabsMeasureRef,
  skipSelectionPersistenceOnceRef,
  setRowSortState
}: UseMatrixSourceTabsOptions) {
  const sourceOptions = useMemo(
    () => buildSourceOptions(rows, allSourceOptions),
    [rows, allSourceOptions]
  );

  const effectiveAllRows = allRows.length > 0 ? allRows : rows;

  const firstRowSourceOptions = useMemo(
    () => buildFirstRowSourceOptions(sourceOptions, effectiveAllRows),
    [sourceOptions, effectiveAllRows]
  );

  const [activeSource, setActiveSource] = useState(SOURCE_ALL);
  const activeSourceRef = useRef(SOURCE_ALL);
  const pendingSourceSyncRef = useRef<string | null>(null);

  const [pinnedSourceKeys, setPinnedSourceKeys] = useState<string[]>([]);
  const [recentSourceKeys, setRecentSourceKeys] = useState<string[]>([]);
  const [isSourcePrefsLoaded, setIsSourcePrefsLoaded] = useState(false);
  const sourcePrefsInitializedRef = useRef(false);

  useEffect(() => {
    if (sourcePrefsInitializedRef.current) return;
    sourcePrefsInitializedRef.current = true;
    const nextPinned = loadPinnedSources();
    const nextRecent = loadRecentSources();
    enqueueStateUpdate(() => {
      setPinnedSourceKeys(nextPinned);
      setRecentSourceKeys(nextRecent);
      setIsSourcePrefsLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (!isSourcePrefsLoaded) return;
    savePinnedSources(pinnedSourceKeys);
  }, [pinnedSourceKeys, isSourcePrefsLoaded]);

  useEffect(() => {
    if (!isSourcePrefsLoaded) return;
    saveRecentSources(recentSourceKeys);
  }, [recentSourceKeys, isSourcePrefsLoaded]);

  const togglePinnedSource = useCallback((sourceKey: string) => {
    if (sourceKey === SOURCE_ALL) return;
    setPinnedSourceKeys((prev) => (
      prev.includes(sourceKey)
        ? prev.filter((item) => item !== sourceKey)
        : [sourceKey, ...prev]
    ));
  }, []);

  const recordRecentSource = useCallback((sourceKey: string) => {
    if (sourceKey === SOURCE_ALL) return;
    setRecentSourceKeys((prev) => {
      const next = [sourceKey, ...prev.filter((item) => item !== sourceKey)].slice(0, SOURCE_RECENT_MAX_COUNT);
      return areStringArraysEqual(prev, next) ? prev : next;
    });
  }, []);

  const hasSourceData = useMemo(
    () => allSourceOptions.length > 0
      || allRows.some((row) => row.source?.trim()),
    [allSourceOptions, allRows]
  );

  const sourceNewStateByKey = useMemo(
    () => buildSourceNewStateByKey(allRows, sourceNewReferenceTime),
    [allRows, sourceNewReferenceTime]
  );

  const sourceMetaList = useMemo<SourceMeta[]>(
    () => buildSourceMetaList(effectiveAllRows, sourceOptions, sourceNewStateByKey),
    [effectiveAllRows, sourceOptions, sourceNewStateByKey]
  );

  const sourceMetaByKey = useMemo(() => {
    const map = new Map<string, SourceMeta>();
    for (const meta of sourceMetaList) {
      map.set(meta.key, meta);
    }
    return map;
  }, [sourceMetaList]);

  /**
   * 仅对顶栏候选集（All + AA + 最近新增 N 个 + 当前激活源）做隐藏测宽，
   * 避免在两三百个 source 时向隐藏 DOM 双倍渲染全部页签。
   */
  const quickBarCandidateOptions = useMemo(() => {
    const baseSlice = firstRowSourceOptions.slice(0, SOURCE_QUICK_BAR_MAX_CANDIDATES);
    if (
      activeSource === SOURCE_ALL
      || baseSlice.some((option) => option.key === activeSource)
    ) {
      return baseSlice;
    }

    const activeOption = firstRowSourceOptions.find((option) => option.key === activeSource);
    return activeOption ? [...baseSlice, activeOption] : baseSlice;
  }, [firstRowSourceOptions, activeSource]);

  const candidateKeySet = useMemo(
    () => new Set(quickBarCandidateOptions.map((item) => item.key)),
    [quickBarCandidateOptions]
  );

  const overflowSourceKeySet = useMemo(() => new Set(overflowSourceKeys), [overflowSourceKeys]);

  const visibleSourceOptions = useMemo(
    () => quickBarCandidateOptions.filter((source) => !overflowSourceKeySet.has(source.key)),
    [quickBarCandidateOptions, overflowSourceKeySet]
  );

  const overflowSourceOptions = useMemo(
    () => sourceOptions.filter(
      (source) => overflowSourceKeySet.has(source.key) || !candidateKeySet.has(source.key)
    ),
    [sourceOptions, overflowSourceKeySet, candidateKeySet]
  );

  const getSourceTabDisplayText = useCallback((source: SourceOption) => (
    source.key === SOURCE_ALL ? source.label : sourceTabDisplayLabel(source.key)
  ), []);

  const getSourceTabTextColor = useCallback(
    (source: SourceOption) => sourceMetaByKey.get(source.key)?.configuredBrandColor ?? null,
    [sourceMetaByKey]
  );

  const getSourceTabTitle = useCallback((source: SourceOption) => {
    const displayText = getSourceTabDisplayText(source);
    const newState = sourceNewStateByKey.get(source.key);
    if (!newState) return displayText;

    const formattedTime = formatTooltipTime(new Date(newState.updatedAtMs).toISOString());
    return newState.isNew
      ? `${displayText} · ${formattedTime} · 最近更新`
      : `${displayText} · ${formattedTime}`;
  }, [getSourceTabDisplayText, sourceNewStateByKey]);

  useEffect(() => {
    if (!urlSyncEnabled) return;

    const sourceFromUrl = searchParams.get("source");
    const isKnown = sourceFromUrl
      ? sourceOptions.some((item) => item.key === sourceFromUrl)
      : false;
    const nextSource = sourceFromUrl && isKnown ? sourceFromUrl : SOURCE_ALL;

    const pendingSource = pendingSourceSyncRef.current;
    if (pendingSource) {
      if (nextSource === pendingSource) {
        pendingSourceSyncRef.current = null;
      } else {
        return;
      }
    }

    setActiveSource((prev) => {
      if (prev === nextSource) return prev;
      skipSelectionPersistenceOnceRef.current = true;
      return nextSource;
    });

    if (activeSourceRef.current !== nextSource) {
      const nextMode: RowSortMode = nextSource === SOURCE_ALL ? "data" : "source";
      setRowSortState((prev) => (prev.mode === nextMode ? prev : { ...prev, mode: nextMode }));
    }
  }, [urlSyncEnabled, searchParams, sourceOptions, setRowSortState, skipSelectionPersistenceOnceRef]);

  useLayoutEffect(() => {
    if (!isClientReady) return;

    const allKeys = sourceOptions.map((item) => item.key);
    const candidateKeys = quickBarCandidateOptions.map((item) => item.key);
    const firstRowOrderMap = new Map(firstRowSourceOptions.map((item, index) => [item.key, index]));
    const hasHiddenBeyondCandidates = candidateKeys.length < allKeys.length;

    const computeOverflowKeys = () => {
      const viewportElement = sourceTabsViewportRef.current;
      const measureElement = sourceTabsMeasureRef.current;

      if (!viewportElement || !measureElement || allKeys.length === 0) {
        setOverflowSourceKeys((prev) => (prev.length > 0 ? [] : prev));
        return;
      }

      const availableWidth = viewportElement.clientWidth;
      const widthByKey = new Map<string, number>();

      measureElement.querySelectorAll<HTMLElement>("[data-source-tab-measure='item']").forEach((node) => {
        const key = node.dataset.sourceTabMeasureKey;
        if (!key) return;

        const width = Math.ceil(node.getBoundingClientRect().width);
        if (width > 0) {
          widthByKey.set(key, width);
        }
      });

      const overflowMeasureNode = measureElement.querySelector<HTMLElement>("[data-source-tab-measure='more']");
      const overflowButtonWidth = Math.ceil(overflowMeasureNode?.getBoundingClientRect().width ?? 88);

      const hasValidMeasurements =
        availableWidth > 0 &&
        candidateKeys.every((key) => (widthByKey.get(key) ?? 0) > 0);

      if (!hasValidMeasurements) {
        const fallbackOverflow = hasHiddenBeyondCandidates
          ? allKeys.filter((key) => !candidateKeys.includes(key))
          : [];
        setOverflowSourceKeys((prev) => (areStringArraysEqual(prev, fallbackOverflow) ? prev : fallbackOverflow));
        return;
      }

      const totalCandidateWidth = candidateKeys.reduce((sum, key) => sum + (widthByKey.get(key) ?? 0), 0);
      if (!hasHiddenBeyondCandidates && totalCandidateWidth <= availableWidth) {
        setOverflowSourceKeys((prev) => (prev.length > 0 ? [] : prev));
        return;
      }

      const widthLimit = Math.max(availableWidth - overflowButtonWidth - 8, 0);
      if (widthLimit <= 0) {
        const fallbackVisibleKeys = candidateKeys.includes(activeSource)
          ? [activeSource]
          : candidateKeys.slice(0, 1);
        const fallbackVisibleSet = new Set(fallbackVisibleKeys);
        const nextOverflowKeys = allKeys.filter((key) => !fallbackVisibleSet.has(key));
        setOverflowSourceKeys((prev) => (areStringArraysEqual(prev, nextOverflowKeys) ? prev : nextOverflowKeys));
        return;
      }

      const orderedCandidates = [...candidateKeys].sort(
        (left, right) => (firstRowOrderMap.get(left) ?? 0) - (firstRowOrderMap.get(right) ?? 0)
      );

      // 与真实 tablist 的 gap-0.5 (2px) 保持一致，避免多页签时末尾被微裁
      const TAB_GAP_PX = 2;
      const visibleKeys: string[] = [];
      let usedWidth = 0;

      for (const key of orderedCandidates) {
        const width = widthByKey.get(key) ?? 0;
        const gapWidth = visibleKeys.length > 0 ? TAB_GAP_PX : 0;
        if (usedWidth + gapWidth + width <= widthLimit || visibleKeys.length === 0) {
          visibleKeys.push(key);
          usedWidth += gapWidth + width;
        } else {
          break;
        }
      }

      const forceIncludeKey = (key: string, mandatory: boolean) => {
        if (!candidateKeys.includes(key) || visibleKeys.includes(key)) return;

        const width = widthByKey.get(key) ?? 0;

        if (!mandatory) {
          const gapWidth = visibleKeys.length > 0 ? TAB_GAP_PX : 0;
          if (usedWidth + gapWidth + width <= widthLimit) {
            visibleKeys.push(key);
            usedWidth += gapWidth + width;
          }
          return;
        }

        while (visibleKeys.length > 0 && usedWidth + TAB_GAP_PX + width > widthLimit) {
          const removed = visibleKeys.pop();
          if (!removed) break;
          usedWidth -= (widthByKey.get(removed) ?? 0) + (visibleKeys.length > 0 ? TAB_GAP_PX : 0);
        }

        const gapWidth = visibleKeys.length > 0 ? TAB_GAP_PX : 0;
        if (usedWidth + gapWidth + width <= widthLimit || visibleKeys.length === 0) {
          visibleKeys.push(key);
          usedWidth += gapWidth + width;
          return;
        }

        visibleKeys.splice(0, visibleKeys.length, key);
        usedWidth = width;
      };

      forceIncludeKey(activeSource, true);
      if (activeSource !== SOURCE_ALL) {
        forceIncludeKey(SOURCE_ALL, false);
      }

      const visibleSet = new Set(
        Array.from(new Set(visibleKeys)).sort(
          (left, right) => (firstRowOrderMap.get(left) ?? 0) - (firstRowOrderMap.get(right) ?? 0)
        )
      );

      const nextOverflowKeys = allKeys.filter((key) => !visibleSet.has(key));

      setOverflowSourceKeys((prev) => (areStringArraysEqual(prev, nextOverflowKeys) ? prev : nextOverflowKeys));
      if (nextOverflowKeys.length === 0) {
        setIsSourceOverflowMenuOpen(false);
      }
    };

    let rafId: number | null = null;
    const scheduleComputeOverflowKeys = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        computeOverflowKeys();
      });
    };

    // 首帧同步测宽，避免先画出「搜索」再等 rAF 补算成「全部 N」
    computeOverflowKeys();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        scheduleComputeOverflowKeys();
      });

      if (sourceTabsViewportRef.current) {
        observer.observe(sourceTabsViewportRef.current);
      }
    } else {
      window.addEventListener("resize", scheduleComputeOverflowKeys);
    }

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      observer?.disconnect();
      if (!observer) {
        window.removeEventListener("resize", scheduleComputeOverflowKeys);
      }
    };
  }, [
    isClientReady,
    sourceOptions,
    firstRowSourceOptions,
    quickBarCandidateOptions,
    activeSource,
    sourceTabsMeasureRef,
    sourceTabsViewportRef,
    setIsSourceOverflowMenuOpen,
    setOverflowSourceKeys
  ]);

  function setSourceAndUrl(nextSource: string) {
    setIsSourceOverflowMenuOpen(false);

    const isSameSource = activeSourceRef.current === nextSource;
    if (!isSameSource) {
      skipSelectionPersistenceOnceRef.current = true;
      pendingSourceSyncRef.current = urlSyncEnabled ? nextSource : null;
      setActiveSource(nextSource);
      recordRecentSource(nextSource);
      const nextMode: RowSortMode = nextSource === SOURCE_ALL ? "data" : "source";
      setRowSortState((prev) => (prev.mode === nextMode ? prev : { ...prev, mode: nextMode }));
    }

    if (!urlSyncEnabled) return;

    const params = new URLSearchParams(searchParams.toString());
    const nextSourceParam = nextSource === SOURCE_ALL ? null : nextSource;

    // 点击已选中的页签且 URL 已一致时，跳过无效的历史状态更新
    if (isSameSource && params.get("source") === nextSourceParam) return;

    if (nextSourceParam === null) {
      params.delete("source");
    } else {
      params.set("source", nextSourceParam);
    }

    const query = params.toString();
    window.history.replaceState(window.history.state, "", query ? `${pathname}?${query}` : pathname);
  }

  return {
    sourceOptions,
    firstRowSourceOptions,
    quickBarCandidateOptions,
    sourceMetaList,
    sourceMetaByKey,
    activeSource,
    activeSourceRef,
    hasSourceData,
    visibleSourceOptions,
    overflowSourceOptions,
    sourceNewStateByKey,
    pinnedSourceKeys,
    recentSourceKeys,
    togglePinnedSource,
    getSourceTabDisplayText,
    getSourceTabTextColor,
    getSourceTabTitle,
    setSourceAndUrl
  };
}
