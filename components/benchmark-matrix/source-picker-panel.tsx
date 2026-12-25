"use client";

import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Layers,
  Search,
  Sparkles,
  Star,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HighlightText } from "./highlight-text";
import {
  buildRecentUpdatedSourceItems,
  buildSourceMetaGroups,
  buildSourceTimeBuckets,
  filterAndSortSourceMeta,
  formatSourceShortTime,
  SOURCE_GROUP_COLLAPSE_THRESHOLD,
  type SourceGroupSortMode,
  type SourceMeta,
  type SourcePickerScope,
  type SourcePickerSortMode
} from "./source-meta";

type SourcePickerPanelProps = {
  id: string;
  isOpen: boolean;
  onClose: (restoreFocus?: boolean) => void;
  sourceMetaList: SourceMeta[];
  activeSource: string;
  pinnedSourceKeys: string[];
  recentSourceKeys: string[];
  sourceNewReferenceTime: number | null;
  onSelectSource: (sourceKey: string) => void;
  onTogglePinnedSource: (sourceKey: string) => void;
  getSourceTitle: (sourceKey: string) => string;
};

function hasTextSelectionInside(element: HTMLElement) {
  if (typeof window === "undefined") return false;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return false;
  const { anchorNode, focusNode } = selection;
  return Boolean(
    (anchorNode && element.contains(anchorNode)) || (focusNode && element.contains(focusNode))
  );
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to legacy fallback
    }
  }

  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

function selectCloudLabelText(button: HTMLElement) {
  if (typeof window === "undefined") return;
  const label = button.querySelector(".source-tab-label-text");
  const selection = window.getSelection();
  if (!label || !selection || !button.isConnected) return;
  const range = document.createRange();
  range.selectNodeContents(label);
  selection.removeAllRanges();
  selection.addRange(range);
}

function renderCloudItem(
  item: SourceMeta,
  {
    isSelected,
    isPinned,
    isFocused,
    navIndex,
    title,
    onHoverStart,
    onHoverEnd,
    onSelect
  }: {
    isSelected: boolean;
    isPinned: boolean;
    isFocused: boolean;
    navIndex: number;
    title: string;
    onHoverStart: () => void;
    onHoverEnd: () => void;
    onSelect: (sourceKey: string) => void;
  }
) {
  const [firstChar = "", ...restChars] = Array.from(item.displayText);
  const restText = restChars.join("");

  return (
    <button
      key={item.key}
      type="button"
      data-picker-index={navIndex >= 0 ? navIndex : undefined}
      data-source-picker-item={item.key}
      data-source-cloud-item="1"
      data-focused={isFocused ? "1" : "0"}
      aria-pressed={isSelected}
      title={title}
      className={`relative inline-flex h-8 shrink-0 items-center gap-1 overflow-visible rounded-[10px] px-2.5 text-[13px] transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400/80 ${
        isSelected
          ? "bg-primary/55 font-bold text-primary-content shadow-[0_2px_12px_rgba(93,167,255,0.26),inset_0_1px_0_rgba(255,255,255,0.18)]"
          : isFocused
            ? "bg-white/12 text-slate-50"
            : "text-slate-100/90 hover:bg-white/10"
      }`}
      onMouseEnter={onHoverStart}
      onMouseLeave={onHoverEnd}
      onClick={(event) => {
        if (hasTextSelectionInside(event.currentTarget)) return;
        onSelect(item.key);
      }}
      onDoubleClick={(event) => selectCloudLabelText(event.currentTarget)}
    >
      {isPinned ? (
        <Star size={10} fill="currentColor" className="shrink-0 text-amber-300" aria-hidden="true" />
      ) : null}
      <span
        className="source-tab-label"
        data-label={item.displayText}
        style={!isSelected && item.configuredBrandColor ? { color: item.configuredBrandColor } : undefined}
      >
        <span className={`source-tab-label-text ${isSelected ? "font-bold" : "font-medium"}`}>
          {firstChar ? <span className="font-bold">{firstChar}</span> : null}
          {restText}
        </span>
      </span>
      {item.isNew ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-[3px] top-[4px] h-1.5 w-1.5 rounded-full bg-emerald-300 shadow-[0_0_0_1px_rgba(6,78,59,0.75),0_0_8px_rgba(110,231,183,0.45)]"
        />
      ) : null}
    </button>
  );
}

function SourceBrandDot({ item }: { item: SourceMeta }) {
  if (item.isAll) {
    return <Layers size={12} className="shrink-0 text-sky-300/85" aria-hidden="true" />;
  }
  if (item.isAggregator) {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-2 w-2 shrink-0 rotate-45 rounded-[2px]"
        style={{ backgroundColor: item.brandDotColor ?? "#38bdf8" }}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="inline-block h-2 w-2 shrink-0 rounded-full"
      style={{
        backgroundColor: item.brandDotColor ?? "rgba(148, 163, 184, 0.55)"
      }}
    />
  );
}

export function SourcePickerPanel({
  id,
  isOpen,
  onClose,
  sourceMetaList,
  activeSource,
  pinnedSourceKeys,
  recentSourceKeys,
  sourceNewReferenceTime,
  onSelectSource,
  onTogglePinnedSource,
  getSourceTitle
}: SourcePickerPanelProps) {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<SourcePickerSortMode>("provider");
  const [groupSortMode, setGroupSortMode] = useState<SourceGroupSortMode>("count");
  const [scope, setScope] = useState<SourcePickerScope>("all");
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [keyboardIndex, setKeyboardIndex] = useState<number | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);

  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (!isOpen) {
      setQuery("");
      setKeyboardIndex(null);
      setHoveredKey(null);
    }
  }

  const metaByKey = useMemo(() => {
    const map = new Map<string, SourceMeta>();
    for (const meta of sourceMetaList) {
      map.set(meta.key, meta);
    }
    return map;
  }, [sourceMetaList]);

  const pinnedSet = useMemo(() => new Set(pinnedSourceKeys), [pinnedSourceKeys]);

  const pinnedItems = useMemo(
    () => pinnedSourceKeys
      .map((key) => metaByKey.get(key))
      .filter((item): item is SourceMeta => Boolean(item)),
    [pinnedSourceKeys, metaByKey]
  );

  const recentItems = useMemo(
    () => recentSourceKeys
      .map((key) => metaByKey.get(key))
      .filter((item): item is SourceMeta => Boolean(item)),
    [recentSourceKeys, metaByKey]
  );

  const newItems = useMemo(
    () => buildRecentUpdatedSourceItems(sourceMetaList),
    [sourceMetaList]
  );

  const allGroups = useMemo(
    () => buildSourceMetaGroups(sourceMetaList, groupSortMode),
    [sourceMetaList, groupSortMode]
  );

  const trimmedQuery = query.trim();
  const isSearching = trimmedQuery.length > 0;

  const scopedBaseItems = useMemo(() => {
    if (scope === "pinned") return pinnedItems;
    if (scope === "recent") return recentItems;
    if (scope === "new") return newItems;
    if (selectedGroupKey) {
      return sourceMetaList.filter((item) => item.groupKey === selectedGroupKey);
    }
    return sourceMetaList;
  }, [scope, selectedGroupKey, pinnedItems, recentItems, newItems, sourceMetaList]);

  const filteredItems = useMemo(
    () => filterAndSortSourceMeta(scopedBaseItems, trimmedQuery, sortMode),
    [scopedBaseItems, trimmedQuery, sortMode]
  );

  const visibleGroups = useMemo(() => {
    if (isSearching || sortMode !== "provider") return [];
    return buildSourceMetaGroups(filteredItems, groupSortMode);
  }, [isSearching, sortMode, filteredItems, groupSortMode]);

  const shouldCollapseGroups = !isSearching && sortMode === "provider" && scope === "all" && !selectedGroupKey;

  const useRecentBucketsView = !isSearching && sortMode === "recent";
  const useAlphaCloudView = !isSearching && sortMode === "alpha";

  const timeBuckets = useMemo(() => {
    if (!useRecentBucketsView) return [];
    return buildSourceTimeBuckets(filteredItems, sourceNewReferenceTime);
  }, [useRecentBucketsView, filteredItems, sourceNewReferenceTime]);

  // 展平当前可见顺序，供 ↑↓ 键盘导航和 Enter 选择共用
  const navigableItems = useMemo(() => {
    if (useRecentBucketsView) {
      return timeBuckets.flatMap((bucket) => bucket.items);
    }

    if (isSearching || sortMode !== "provider") {
      return filteredItems;
    }

    const result: SourceMeta[] = [];
    for (const group of visibleGroups) {
      const canCollapse = shouldCollapseGroups && !group.isPinnedGroup && !group.isOtherGroup && group.items.length > SOURCE_GROUP_COLLAPSE_THRESHOLD;
      const isExpanded = expandedGroups[group.key] === true;

      if (!canCollapse || isExpanded) {
        result.push(...group.items);
        continue;
      }

      const leading = group.items.slice(0, SOURCE_GROUP_COLLAPSE_THRESHOLD);
      const hiddenActive = group.items
        .slice(SOURCE_GROUP_COLLAPSE_THRESHOLD)
        .find((item) => item.key === activeSource);

      result.push(...leading);
      if (hiddenActive) result.push(hiddenActive);
    }
    return result;
  }, [useRecentBucketsView, timeBuckets, isSearching, sortMode, filteredItems, visibleGroups, shouldCollapseGroups, expandedGroups, activeSource]);

  const activeKeyboardIndex =
    keyboardIndex === null || navigableItems.length === 0
      ? null
      : Math.min(keyboardIndex, navigableItems.length - 1);

  const navIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    navigableItems.forEach((item, index) => {
      map.set(item.key, index);
    });
    return map;
  }, [navigableItems]);

  const scrollMainToTop = useCallback(() => {
    if (scrollAreaRef.current) {
      scrollAreaRef.current.scrollTop = 0;
    }
  }, []);

  // 每次打开面板时聚焦搜索框
  useEffect(() => {
    if (!isOpen) return;
    const rafId = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [isOpen]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || activeKeyboardIndex === null) return;
    const target = scrollAreaRef.current?.querySelector<HTMLElement>(`[data-picker-index="${activeKeyboardIndex}"]`);
    target?.scrollIntoView?.({ block: "nearest" });
  }, [isOpen, activeKeyboardIndex]);

  const handleCopy = useCallback(async (item: SourceMeta) => {
    const ok = await copyTextToClipboard(item.displayText);
    if (!ok) return;
    setCopiedKey(item.key);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey((prev) => (prev === item.key ? null : prev));
    }, 1500);
  }, []);

  const handleSelectScope = (nextScope: SourcePickerScope) => {
    setScope(nextScope);
    setSelectedGroupKey(null);
    setKeyboardIndex(null);
    setHoveredKey(null);
    scrollMainToTop();
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const handleSelectGroup = (groupKey: string) => {
    setScope("all");
    setSelectedGroupKey((prev) => (prev === groupKey ? null : groupKey));
    setKeyboardIndex(null);
    setHoveredKey(null);
    scrollMainToTop();
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const handleClose = useCallback((restoreFocus = false) => {
    setQuery("");
    setKeyboardIndex(null);
    setHoveredKey(null);
    onClose(restoreFocus);
  }, [onClose]);

  const handleSelectSource = useCallback((sourceKey: string) => {
    setQuery("");
    setKeyboardIndex(null);
    setHoveredKey(null);
    onSelectSource(sourceKey);
  }, [onSelectSource]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query) {
        setQuery("");
        setKeyboardIndex(null);
        setHoveredKey(null);
        scrollMainToTop();
        return;
      }
      handleClose(true);
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (navigableItems.length === 0) return;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const baseIndex = activeKeyboardIndex !== null
        ? activeKeyboardIndex
        : hoveredKey !== null
          ? (navIndexByKey.get(hoveredKey) ?? null)
          : null;
      const nextIndex = baseIndex === null
        ? (step > 0 ? 0 : navigableItems.length - 1)
        : (baseIndex + step + navigableItems.length) % navigableItems.length;
      setHoveredKey(null);
      setKeyboardIndex(nextIndex);
      return;
    }

    if (event.key === "Enter" && event.target === searchInputRef.current) {
      const targetIndex = activeKeyboardIndex ?? (isSearching ? 0 : null);
      const target = targetIndex !== null ? navigableItems[targetIndex] : null;
      if (!target) return;
      event.preventDefault();
      handleSelectSource(target.key);
    }
  };

  if (!isOpen) return null;

  const renderSourceRow = (item: SourceMeta) => {
    const isSelected = item.key === activeSource;
    const isPinned = pinnedSet.has(item.key);
    const isCopied = copiedKey === item.key;
    const navIndex = navIndexByKey.get(item.key) ?? -1;
    const isHovered = hoveredKey === item.key;
    const isFocused = isHovered || (hoveredKey === null && navIndex >= 0 && navIndex === activeKeyboardIndex);
    const timeLabel = formatSourceShortTime(item.latestUpdatedAtMs ?? item.earliestAddedAtMs, sourceNewReferenceTime);
    const showPersistentActions = isPinned || isCopied;

    return (
      <div
        key={item.key}
        data-picker-index={navIndex >= 0 ? navIndex : undefined}
        data-source-picker-item={item.key}
        data-focused={isFocused ? "1" : "0"}
        className={`source-picker-item group relative flex min-w-0 items-center rounded-lg border px-1.5 py-1 transition-colors ${
          isSelected
            ? "border-sky-400/50 bg-sky-500/20 text-white"
            : isFocused
              ? "border-white/20 bg-white/[0.1] text-slate-50"
              : "border-transparent bg-white/[0.025] text-slate-200/90 hover:border-white/15 hover:bg-white/[0.08]"
        }`}
        onMouseEnter={() => {
          setHoveredKey(item.key);
          setKeyboardIndex(null);
        }}
        onMouseLeave={() => {
          setHoveredKey((prev) => (prev === item.key ? null : prev));
        }}
      >
        <button
          type="button"
          className={`flex min-w-0 flex-1 items-center gap-2 rounded py-0.5 pl-0.5 text-left text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400/80 ${
            !item.isAll ? (showPersistentActions ? "pr-[52px]" : "pr-1 sm:group-hover:pr-[52px] sm:group-focus-within:pr-[52px]") : "pr-1"
          }`}
          aria-pressed={isSelected}
          title={getSourceTitle(item.key)}
          onClick={(event) => {
            if (hasTextSelectionInside(event.currentTarget)) return;
            handleSelectSource(item.key);
          }}
        >
          <SourceBrandDot item={item} />
          <span className={`min-w-0 flex-1 truncate select-text ${isSelected ? "font-semibold" : "font-medium"}`}>
            <HighlightText text={item.displayText} query={trimmedQuery} />
          </span>
          {item.isNew ? (
            <span className="shrink-0 rounded-full bg-emerald-400/15 px-1.5 py-px text-[10px] font-semibold leading-tight text-emerald-300 ring-1 ring-emerald-300/35">
              新
            </span>
          ) : null}
          {isSearching && item.providerName && item.providerName !== item.displayText ? (
            <span className="hidden shrink-0 rounded bg-white/8 px-1.5 py-px text-[10px] text-slate-300/75 sm:inline">
              <HighlightText text={item.providerName} query={trimmedQuery} />
            </span>
          ) : null}
          {timeLabel && !item.isAll ? (
            <span className="shrink-0 text-[10px] tabular-nums text-slate-300/55">
              {timeLabel}
            </span>
          ) : null}
        </button>

        {!item.isAll ? (
          <div
            className={`absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5 transition-opacity ${
              showPersistentActions
                ? "opacity-100"
                : "opacity-80 sm:pointer-events-none sm:opacity-0 sm:group-hover:pointer-events-auto sm:group-hover:opacity-100 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100"
            }`}
          >
            <button
              type="button"
              className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-white/15 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400/80 ${
                isCopied ? "text-emerald-300" : "text-slate-300/70"
              }`}
              aria-label={`复制 ${item.displayText}`}
              title={isCopied ? "已复制" : "复制名称"}
              onClick={() => void handleCopy(item)}
            >
              {isCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            </button>

            <button
              type="button"
              className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400/80 ${
                isPinned ? "text-amber-300" : "text-slate-300/70 hover:text-amber-200"
              }`}
              aria-label={isPinned ? `取消收藏 ${item.displayText}` : `收藏 ${item.displayText}`}
              aria-pressed={isPinned}
              title={isPinned ? "取消收藏" : "收藏"}
              onClick={() => onTogglePinnedSource(item.key)}
            >
              <Star size={12} fill={isPinned ? "currentColor" : "none"} aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  const renderQuickChip = (item: SourceMeta, singleRow = false) => {
    const isSelected = item.key === activeSource;
    return (
      <button
        key={`chip-${item.key}`}
        type="button"
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${
          singleRow ? "h-[26px] max-w-[210px] shrink-0 whitespace-nowrap leading-none" : "max-w-full py-1"
        } ${
          isSelected
            ? "border-primary/60 bg-primary/25 font-semibold text-primary-content"
            : "border-white/12 bg-white/[0.04] text-base-content/80 hover:border-white/25 hover:bg-white/10"
        }`}
        onClick={() => handleSelectSource(item.key)}
        title={getSourceTitle(item.key)}
      >
        <SourceBrandDot item={item} />
        <span className="truncate">{item.displayText}</span>
        {item.isNew ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-300" aria-hidden="true" /> : null}
      </button>
    );
  };

  const showQuickStrips = !isSearching && scope === "all" && !selectedGroupKey && (pinnedItems.length > 0 || recentItems.length > 0);
  const recentStripItems = recentItems.filter((item) => !pinnedSet.has(item.key));

  return (
    <>
      <div
        aria-hidden="true"
        className="source-picker-backdrop md:hidden"
        onClick={() => handleClose(true)}
      />

      <div
        id={id}
        role="dialog"
        aria-modal="false"
        aria-label="选择数据源"
        className="source-picker-panel"
        onKeyDown={handleKeyDown}
      >
        {/* 头部：搜索 + 排序 + 关闭 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-white/12 px-3 py-2.5">
          <div className="relative flex min-w-[200px] flex-1 items-center">
            <Search size={14} className="pointer-events-none absolute left-2.5 text-slate-300/55" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              autoComplete="off"
              className="source-picker-search-input h-9 w-full rounded-xl border border-white/15 bg-slate-950/45 pl-8 pr-8 text-sm text-slate-100 placeholder:text-slate-300/45 transition-colors focus:border-sky-400/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/35"
              placeholder="搜索来源名称或厂商"
              aria-label="搜索数据源"
              value={query}
              onChange={(event) => {
                const next = event.target.value;
                setQuery(next);
                setHoveredKey(null);
                setKeyboardIndex(next.trim() ? 0 : null);
                scrollMainToTop();
              }}
            />
            {query ? (
              <button
                type="button"
                aria-label="清除搜索"
                className="absolute right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-300/60 transition-colors hover:bg-white/12 hover:text-white"
                onClick={() => {
                  setQuery("");
                  setKeyboardIndex(null);
                  setHoveredKey(null);
                  scrollMainToTop();
                  searchInputRef.current?.focus({ preventScroll: true });
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-0.5 rounded-xl border border-white/12 bg-slate-950/35 p-0.5 text-xs">
            {(
              [
                { value: "provider", label: "厂商分组" },
                { value: "recent", label: "最近更新" },
                { value: "alpha", label: "名称" }
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={sortMode === option.value}
                className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 transition-colors ${
                  sortMode === option.value
                    ? "bg-sky-500/30 font-semibold text-white"
                    : "text-slate-300/75 hover:bg-white/10 hover:text-white"
                }`}
                onClick={() => {
                  setSortMode(option.value);
                  setKeyboardIndex(null);
                  setHoveredKey(null);
                  scrollMainToTop();
                }}
              >
                {option.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-label="关闭数据源面板"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-300/65 transition-colors hover:bg-white/12 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400/80"
            onClick={() => handleClose(true)}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        {/* 移动端横向快捷筛选 */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-white/8 px-3 py-2 text-xs md:hidden">
          <button
            type="button"
            aria-pressed={scope === "all" && !selectedGroupKey}
            className={`shrink-0 rounded-full border px-2.5 py-1 ${
              scope === "all" && !selectedGroupKey
                ? "border-primary/60 bg-primary/25 font-semibold text-primary-content"
                : "border-white/12 bg-white/[0.03] text-base-content/75"
            }`}
            onClick={() => handleSelectScope("all")}
          >
            全部 {sourceMetaList.length}
          </button>
          <button
            type="button"
            aria-pressed={scope === "pinned"}
            className={`shrink-0 rounded-full border px-2.5 py-1 ${
              scope === "pinned"
                ? "border-amber-400/55 bg-amber-500/20 font-semibold text-amber-200"
                : "border-white/12 bg-white/[0.03] text-base-content/75"
            }`}
            onClick={() => handleSelectScope("pinned")}
          >
            已收藏 {pinnedItems.length}
          </button>
          <button
            type="button"
            aria-pressed={scope === "recent"}
            className={`shrink-0 rounded-full border px-2.5 py-1 ${
              scope === "recent"
                ? "border-primary/60 bg-primary/25 font-semibold text-primary-content"
                : "border-white/12 bg-white/[0.03] text-base-content/75"
            }`}
            onClick={() => handleSelectScope("recent")}
          >
            最近访问 {recentItems.length}
          </button>
          <button
            type="button"
            aria-pressed={scope === "new"}
            className={`shrink-0 rounded-full border px-2.5 py-1 ${
              scope === "new"
                ? "border-emerald-400/55 bg-emerald-500/20 font-semibold text-emerald-200"
                : "border-white/12 bg-white/[0.03] text-base-content/75"
            }`}
            onClick={() => handleSelectScope("new")}
          >
            最近更新 {newItems.length}
          </button>
        </div>

        {/* 主体：左厂商索引 + 右来源列表 */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside
            aria-label="数据源筛选"
            className="hidden w-[204px] shrink-0 flex-col border-r border-white/12 md:flex"
          >
            <div className="shrink-0 space-y-0.5 p-2 text-xs">
              <button
                type="button"
                aria-pressed={scope === "all" && !selectedGroupKey}
                className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left transition-colors ${
                  scope === "all" && !selectedGroupKey
                    ? "bg-sky-500/25 font-semibold text-white"
                    : "text-slate-200/80 hover:bg-white/10 hover:text-white"
                }`}
                onClick={() => handleSelectScope("all")}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Layers size={12} aria-hidden="true" />
                  全部来源
                </span>
                <span className="tabular-nums opacity-65">{sourceMetaList.length}</span>
              </button>

              <button
                type="button"
                aria-pressed={scope === "pinned"}
                className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left transition-colors ${
                  scope === "pinned"
                    ? "bg-amber-500/22 font-semibold text-amber-200"
                    : "text-slate-200/80 hover:bg-white/10 hover:text-white"
                }`}
                onClick={() => handleSelectScope("pinned")}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Star size={12} aria-hidden="true" />
                  已收藏
                </span>
                <span className="tabular-nums opacity-65">{pinnedItems.length}</span>
              </button>

              <button
                type="button"
                aria-pressed={scope === "recent"}
                className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left transition-colors ${
                  scope === "recent"
                    ? "bg-sky-500/25 font-semibold text-white"
                    : "text-slate-200/80 hover:bg-white/10 hover:text-white"
                }`}
                onClick={() => handleSelectScope("recent")}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Clock size={12} aria-hidden="true" />
                  最近访问
                </span>
                <span className="tabular-nums opacity-65">{recentItems.length}</span>
              </button>

              <button
                type="button"
                title="最近 3 天内更新，除 AA 外保底最新 3 个；绿点仍按 3 天内或最新前 2 个标记"
                aria-pressed={scope === "new"}
                className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left transition-colors ${
                  scope === "new"
                    ? "bg-emerald-500/22 font-semibold text-emerald-200"
                    : "text-slate-200/80 hover:bg-white/10 hover:text-white"
                }`}
                onClick={() => handleSelectScope("new")}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles size={12} aria-hidden="true" />
                  最近更新
                </span>
                <span className="tabular-nums opacity-65">{newItems.length}</span>
              </button>
            </div>

            {allGroups.length > 0 ? (
              <div className="flex min-h-0 flex-1 flex-col border-t border-white/10 px-2 pb-2 pt-2">
                <div className="mb-1 flex shrink-0 items-center justify-between gap-1 px-1.5">
                  <span className="text-[10px] font-semibold tracking-wider text-slate-300/55">
                    厂商 / 家族
                  </span>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-slate-300/70 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400/80"
                    aria-label={groupSortMode === "count" ? "切换为按字母排序" : "切换为按数量排序"}
                    title={groupSortMode === "count" ? "当前按来源数倒序，点击切换为按字母排序" : "当前按字母排序，点击切换为按来源数倒序"}
                    onClick={() => setGroupSortMode((prev) => (prev === "count" ? "alpha" : "count"))}
                  >
                    {groupSortMode === "count" ? (
                      <>
                        <ArrowDownWideNarrow size={11} aria-hidden="true" />
                        数量
                      </>
                    ) : (
                      <>
                        <ArrowDownAZ size={11} aria-hidden="true" />
                        字母
                      </>
                    )}
                  </button>
                </div>

                <div className="source-picker-scroll min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5 text-xs">
                  {allGroups.map((group) => {
                    const isActiveGroup = scope === "all" && selectedGroupKey === group.key;
                    return (
                      <button
                        key={group.key}
                        type="button"
                        aria-pressed={isActiveGroup}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left transition-colors ${
                          isActiveGroup
                            ? "bg-white/16 font-semibold text-white"
                            : "text-slate-200/75 hover:bg-white/10 hover:text-white"
                        }`}
                        onClick={() => handleSelectGroup(group.key)}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: group.brandDotColor ?? "rgba(148, 163, 184, 0.55)" }}
                          />
                          <span className="truncate">{group.label}</span>
                        </span>
                        <span className="shrink-0 tabular-nums text-[10px] opacity-55">
                          {group.items.length}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </aside>

          <div
            ref={scrollAreaRef}
            className="source-picker-scroll min-w-0 flex-1 overflow-y-auto p-3"
            onMouseLeave={() => setHoveredKey(null)}
          >
            {isSearching ? (
              <div className="mb-2 flex items-center justify-between text-[11px] text-slate-300/65">
                <span>匹配 {filteredItems.length} / {scopedBaseItems.length} 个来源</span>
                <button
                  type="button"
                  className="text-sky-300 hover:underline"
                  onClick={() => {
                    setQuery("");
                    setKeyboardIndex(null);
                    setHoveredKey(null);
                    scrollMainToTop();
                    searchInputRef.current?.focus({ preventScroll: true });
                  }}
                >
                  清除关键词
                </button>
              </div>
            ) : null}

            {showQuickStrips ? (
              <div className="mb-3 space-y-2.5 border-b border-white/10 pb-3">
                {pinnedItems.length > 0 ? (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-amber-200/90">
                      <Star size={11} fill="currentColor" aria-hidden="true" />
                      已收藏
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {pinnedItems.map((item) => renderQuickChip(item, false))}
                    </div>
                  </div>
                ) : null}

                {recentStripItems.length > 0 ? (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-base-content/60">
                      <Clock size={11} aria-hidden="true" />
                      最近访问
                    </div>
                    <div
                      data-recent-strip="1"
                      className="flex max-h-[26px] flex-wrap items-center gap-1.5 overflow-hidden"
                    >
                      {recentStripItems.map((item) => renderQuickChip(item, true))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {filteredItems.length === 0 ? (
              <div className="flex h-36 flex-col items-center justify-center gap-1.5 text-center text-xs text-base-content/50">
                <span>
                  {isSearching
                    ? "没有匹配的来源"
                    : scope === "pinned"
                      ? "暂无收藏来源，点击任意来源右侧的星标即可收藏"
                      : scope === "recent"
                        ? "暂无最近访问记录"
                        : "当前分类下暂无来源"}
                </span>
              </div>
            ) : !isSearching && sortMode === "provider" ? (
              <div className="space-y-4">
                {visibleGroups.map((group) => {
                  const canCollapse =
                    shouldCollapseGroups
                    && !group.isPinnedGroup
                    && !group.isOtherGroup
                    && group.items.length > SOURCE_GROUP_COLLAPSE_THRESHOLD;
                  const isExpanded = expandedGroups[group.key] === true;
                  const leadingItems = canCollapse && !isExpanded
                    ? group.items.slice(0, SOURCE_GROUP_COLLAPSE_THRESHOLD)
                    : group.items;
                  const trailingItems = canCollapse && !isExpanded
                    ? group.items.slice(SOURCE_GROUP_COLLAPSE_THRESHOLD)
                    : [];
                  const hiddenActive = trailingItems.find((item) => item.key === activeSource) ?? null;
                  const visibleItems = hiddenActive ? [...leadingItems, hiddenActive] : leadingItems;
                  const hiddenCount = trailingItems.length - (hiddenActive ? 1 : 0);

                  return (
                    <section key={group.key} aria-label={group.label}>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-base-content/80">
                          {group.brandDotColor ? (
                            <span
                              aria-hidden="true"
                              className="inline-block h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: group.brandDotColor }}
                            />
                          ) : null}
                          <span className="truncate">{group.label}</span>
                          <span className="tabular-nums text-[11px] font-normal text-base-content/45">
                            {group.items.length}
                          </span>
                        </div>
                        {canCollapse && (hiddenCount > 0 || isExpanded) ? (
                          <button
                            type="button"
                            className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-sky-300/85 hover:bg-white/8 hover:text-sky-200"
                            onClick={() => {
                              setExpandedGroups((prev) => ({
                                ...prev,
                                [group.key]: !prev[group.key]
                              }));
                            }}
                          >
                            {isExpanded ? (
                              <>
                                <ChevronUp size={12} aria-hidden="true" />
                                收起
                              </>
                            ) : (
                              <>
                                <ChevronDown size={12} aria-hidden="true" />
                                展开其余 {hiddenCount} 个
                              </>
                            )}
                          </button>
                        ) : null}
                      </div>

                      <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                        {visibleItems.map(renderSourceRow)}
                      </div>
                    </section>
                  );
                })}
              </div>
            ) : useRecentBucketsView ? (
              <div className="space-y-3.5" data-source-time-buckets="1">
                {timeBuckets.map((bucket) => (
                  <section key={bucket.key} aria-label={bucket.label} data-source-time-bucket={bucket.key}>
                    <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold text-slate-300/80">
                      <span>{bucket.label}</span>
                      <span className="tabular-nums text-[11px] font-normal text-slate-300/45">
                        {bucket.items.length}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
                      {bucket.items.map((item) => {
                        const navIndex = navIndexByKey.get(item.key) ?? -1;
                        const isHovered = hoveredKey === item.key;
                        const isFocused = isHovered || (hoveredKey === null && navIndex >= 0 && navIndex === activeKeyboardIndex);
                        return renderCloudItem(item, {
                          isSelected: item.key === activeSource,
                          isPinned: pinnedSet.has(item.key),
                          isFocused,
                          navIndex,
                          title: getSourceTitle(item.key),
                          onHoverStart: () => {
                            setHoveredKey(item.key);
                            setKeyboardIndex(null);
                          },
                          onHoverEnd: () => {
                            setHoveredKey((prev) => (prev === item.key ? null : prev));
                          },
                          onSelect: handleSelectSource
                        });
                      })}
                    </div>
                  </section>
                ))}
              </div>
            ) : useAlphaCloudView ? (
              <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5" data-source-cloud-view="1">
                {filteredItems.map((item) => {
                  const navIndex = navIndexByKey.get(item.key) ?? -1;
                  const isHovered = hoveredKey === item.key;
                  const isFocused = isHovered || (hoveredKey === null && navIndex >= 0 && navIndex === activeKeyboardIndex);
                  return renderCloudItem(item, {
                    isSelected: item.key === activeSource,
                    isPinned: pinnedSet.has(item.key),
                    isFocused,
                    navIndex,
                    title: getSourceTitle(item.key),
                    onHoverStart: () => {
                      setHoveredKey(item.key);
                      setKeyboardIndex(null);
                    },
                    onHoverEnd: () => {
                      setHoveredKey((prev) => (prev === item.key ? null : prev));
                    },
                    onSelect: handleSelectSource
                  });
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                {filteredItems.map(renderSourceRow)}
              </div>
            )}
          </div>
        </div>

        {/* 底部快捷键提示 */}
        <div className="hidden items-center justify-between border-t border-white/10 px-3 py-1.5 text-[11px] text-base-content/50 md:flex">
          <span className="tabular-nums">共 {sourceMetaList.length} 个来源</span>
          <div className="flex items-center gap-3">
            <span><kbd className="rounded border border-white/15 bg-white/6 px-1 py-px font-mono text-[10px]">↑↓</kbd> 选择</span>
            <span><kbd className="rounded border border-white/15 bg-white/6 px-1 py-px font-mono text-[10px]">Enter</kbd> 切换</span>
            <span><kbd className="rounded border border-white/15 bg-white/6 px-1 py-px font-mono text-[10px]">Esc</kbd> 关闭</span>
          </div>
        </div>
      </div>
    </>
  );
}
