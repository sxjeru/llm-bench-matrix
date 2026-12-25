import {
  ChevronDown,
  Copy,
  Expand,
  Eye,
  EyeOff,
  ImageDown,
  Minimize2,
  Search,
  Table2
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  type SetStateAction
} from "react";
import {
  ALL_SOURCE_COLUMN_COVERAGE_THRESHOLD,
  ALL_SOURCE_ROW_COVERAGE_THRESHOLD,
  EXPORT_PRESET_MAP,
  SOURCE_ALL
} from "./constants";
import { isExportPresetKey } from "./export-image";
import { SourcePickerPanel } from "./source-picker-panel";
import type { SourceMeta } from "./source-meta";
import type { ExportPresetKey } from "./types";
import type { SourceOption } from "./selectors";
import { isCompareModifierClick } from "./utils";

type TopControlsProps = {
  sourceTabsMenuRef: RefObject<HTMLDivElement | null>;
  sourceTabsViewportRef: RefObject<HTMLDivElement | null>;
  sourceTabsMeasureRef: RefObject<HTMLDivElement | null>;
  sourceOptions: SourceOption[];
  quickBarCandidateOptions: SourceOption[];
  visibleSourceOptions: SourceOption[];
  overflowSourceOptions: SourceOption[];
  sourceMetaList: SourceMeta[];
  sourceNewStateByKey: Map<string, { updatedAtMs: number; isNew: boolean }>;
  sourceNewReferenceTime: number | null;
  pinnedSourceKeys: string[];
  recentSourceKeys: string[];
  togglePinnedSource: (sourceKey: string) => void;
  activeSource: string;
  isSourceOverflowMenuOpen: boolean;
  setIsSourceOverflowMenuOpen: Dispatch<SetStateAction<boolean>>;
  setSourceAndUrl: (sourceKey: string) => void;
  getSourceTabDisplayText: (source: SourceOption) => string;
  getSourceTabTextColor: (source: SourceOption) => string | null;
  getSourceTabTitle: (source: SourceOption) => string;
  urlSyncEnabled: boolean;
  isFullscreen: boolean;
  toggleFullscreen: () => void;
  compareModelOrderLength: number;
  compareBaselineModelName: string | null;
  clearCompareSelection: () => void;
  exportMenuRef: RefObject<HTMLDivElement | null>;
  setIsExportMenuHovered: Dispatch<SetStateAction<boolean>>;
  setSuppressHoverMenu: Dispatch<SetStateAction<boolean>>;
  showExportMenu: boolean;
  isExportMenuOpen: boolean;
  setIsExportMenuOpen: Dispatch<SetStateAction<boolean>>;
  isImageActionBusy: boolean;
  downloadTableImage: () => void;
  copyTableImageToClipboard: () => void;
  copyTableMarkdownToClipboard: () => void;
  isDownloadingTableImage: boolean;
  isCopyingTableImage: boolean;
  exportPreset: ExportPresetKey;
  setExportPreset: Dispatch<SetStateAction<ExportPresetKey>>;
  availableExportPresetKeys: ExportPresetKey[];
  exportIncludeFootnote: boolean;
  setExportIncludeFootnote: Dispatch<SetStateAction<boolean>>;
  hasFootnoteText: boolean;
  showCategory: boolean;
  setShowCategory: Dispatch<SetStateAction<boolean>>;
  showDuplicateRows: boolean;
  setShowDuplicateRows: Dispatch<SetStateAction<boolean>>;
  showLowCoverageRows: boolean;
  setShowLowCoverageRows: Dispatch<SetStateAction<boolean>>;
  showPriceRows: boolean;
  setShowPriceRows: Dispatch<SetStateAction<boolean>>;
  hasPriceData: boolean;
  priceRowsInOverall: boolean;
  setPriceRowsInOverall: Dispatch<SetStateAction<boolean>>;
  showParamsRows: boolean;
  setShowParamsRows: Dispatch<SetStateAction<boolean>>;
  hasParamsData: boolean;
  paramsRowsInOverall: boolean;
  setParamsRowsInOverall: Dispatch<SetStateAction<boolean>>;
  hasSourceData: boolean;
  displaySourceValuesInCells: boolean;
  displaySourceValueMax: boolean;
  onSourceValuesButtonClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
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

// 双击页签时切换会重排列表、冲掉浏览器刚选好的词，这里在重渲染后主动把整段标签文字重新选中
function selectTabLabelText(button: HTMLElement) {
  if (typeof window === "undefined") return;
  const label = button.querySelector(".source-tab-label-text");
  const selection = window.getSelection();
  if (!label || !selection || !button.isConnected) return;
  const range = document.createRange();
  range.selectNodeContents(label);
  selection.removeAllRanges();
  selection.addRange(range);
}

function selectTabLabelTextAfterRerender(button: HTMLElement) {
  selectTabLabelText(button);
  window.requestAnimationFrame(() => selectTabLabelText(button));
}

function SourceTabLabel({
  text,
  textColor,
  isActive
}: {
  text: string;
  textColor: string | null;
  isActive: boolean;
}) {
  const [firstCharacter = "", ...restCharacters] = Array.from(text);
  const restText = restCharacters.join("");

  return (
    <span
      className="source-tab-label text-sm"
      data-label={text}
      style={!isActive && textColor ? { color: textColor } : undefined}
    >
      <span className={`source-tab-label-text ${isActive ? "font-bold" : "font-medium"}`}>
        {firstCharacter ? <span className="font-bold">{firstCharacter}</span> : null}
        {restText}
      </span>
    </span>
  );
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tagName = target.tagName;
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

const subscribeNoop = () => () => {};

function getIsMacPlatformSnapshot() {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || navigator.platform || navigator.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function getIsMacPlatformServerSnapshot() {
  return false;
}

export function BenchmarkMatrixTopControls({
  sourceTabsMenuRef,
  sourceTabsViewportRef,
  sourceTabsMeasureRef,
  sourceOptions,
  quickBarCandidateOptions,
  visibleSourceOptions,
  overflowSourceOptions,
  sourceMetaList,
  sourceNewStateByKey,
  sourceNewReferenceTime,
  pinnedSourceKeys,
  recentSourceKeys,
  togglePinnedSource,
  activeSource,
  isSourceOverflowMenuOpen,
  setIsSourceOverflowMenuOpen,
  setSourceAndUrl,
  getSourceTabDisplayText,
  getSourceTabTextColor,
  getSourceTabTitle,
  urlSyncEnabled,
  isFullscreen,
  toggleFullscreen,
  compareModelOrderLength,
  compareBaselineModelName,
  clearCompareSelection,
  exportMenuRef,
  setIsExportMenuHovered,
  setSuppressHoverMenu,
  showExportMenu,
  isExportMenuOpen,
  setIsExportMenuOpen,
  isImageActionBusy,
  downloadTableImage,
  copyTableImageToClipboard,
  copyTableMarkdownToClipboard,
  isDownloadingTableImage,
  isCopyingTableImage,
  exportPreset,
  setExportPreset,
  availableExportPresetKeys,
  exportIncludeFootnote,
  setExportIncludeFootnote,
  hasFootnoteText,
  showCategory,
  setShowCategory,
  showDuplicateRows,
  setShowDuplicateRows,
  showLowCoverageRows,
  setShowLowCoverageRows,
  showPriceRows,
  setShowPriceRows,
  hasPriceData,
  priceRowsInOverall,
  setPriceRowsInOverall,
  showParamsRows,
  setShowParamsRows,
  hasParamsData,
  paramsRowsInOverall,
  setParamsRowsInOverall,
  hasSourceData,
  displaySourceValuesInCells,
  displaySourceValueMax,
  onSourceValuesButtonClick
}: TopControlsProps) {
  const sourcePickerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const showSourcePickerTrigger = sourceOptions.length > 1;
  const sourcePickerId = "benchmark-matrix-source-picker";
  const isMacPlatform = useSyncExternalStore(
    subscribeNoop,
    getIsMacPlatformSnapshot,
    getIsMacPlatformServerSnapshot
  );

  // 排除 All 聚合页签，避免将聚合视图计入真实来源总数
  const selectableSourceCount = useMemo(
    () => sourceOptions.filter((option) => option.key !== SOURCE_ALL).length,
    [sourceOptions]
  );
  const sourcePickerAriaLabel = `搜索或浏览全部 ${selectableSourceCount} 个来源`;
  const sourcePickerTitle = urlSyncEnabled
    ? `${sourcePickerAriaLabel}（快捷键 ${isMacPlatform ? "⌘K" : "Ctrl+K"} 或 /）`
    : sourcePickerAriaLabel;

  const sourceOptionByKey = useMemo(() => {
    const map = new Map<string, SourceOption>();
    for (const option of sourceOptions) {
      map.set(option.key, option);
    }
    return map;
  }, [sourceOptions]);

  const getSourceTitleByKey = useCallback((sourceKey: string) => {
    const option = sourceOptionByKey.get(sourceKey);
    return option ? getSourceTabTitle(option) : sourceKey;
  }, [sourceOptionByKey, getSourceTabTitle]);

  const closeSourcePicker = useCallback((restoreFocus = false) => {
    setIsSourceOverflowMenuOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        sourcePickerTriggerRef.current?.focus({ preventScroll: true });
      });
    }
  }, [setIsSourceOverflowMenuOpen]);

  // ⌘K / Ctrl+K 切换数据源选择面板；非输入态按 / 快捷打开；面板打开时兜底响应 Esc
  useEffect(() => {
    if (!showSourcePickerTrigger) return;

    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;

      if (isSourceOverflowMenuOpen && event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        closeSourcePicker(true);
        return;
      }

      if (!urlSyncEnabled) return;

      const isCmdK = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k";
      if (isCmdK) {
        event.preventDefault();
        setIsSourceOverflowMenuOpen((prev) => !prev);
        return;
      }

      if (
        !isSourceOverflowMenuOpen
        && !event.metaKey
        && !event.ctrlKey
        && !event.altKey
        && event.key === "/"
        && !isEditableKeyboardTarget(event.target)
      ) {
        event.preventDefault();
        setIsSourceOverflowMenuOpen(true);
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [urlSyncEnabled, showSourcePickerTrigger, isSourceOverflowMenuOpen, setIsSourceOverflowMenuOpen, closeSourcePicker]);

  const renderSourceTabLabel = (source: SourceOption) => (
    <SourceTabLabel
      text={getSourceTabDisplayText(source)}
      textColor={getSourceTabTextColor(source)}
      isActive={activeSource === source.key}
    />
  );

  return (
    <div className="benchmark-matrix-controls space-y-2">
      <div className="flex items-center gap-2 mb-2">
        <div
          className={`relative min-w-0 flex-1 ${isSourceOverflowMenuOpen ? "z-[120]" : "z-[70]"}`}
          ref={sourceTabsMenuRef}
        >
          {/* 固定高度占位槽，防止打开弹层时撑开导致页面抖动：tab(36px) + p-0.5(4px) + border(2px) = 42px */}
          <div className="h-[42px] w-full" />

          <div
            ref={sourceTabsViewportRef}
            className="absolute left-0 top-0 flex h-[42px] w-full min-w-0 items-center justify-between gap-1 rounded-2xl border border-white/10 bg-[radial-gradient(140%_180%_at_0%_0%,rgba(255,255,255,0.14)_0%,rgba(255,255,255,0)_35%),radial-gradient(120%_160%_at_100%_100%,rgba(72,140,255,0.18)_0%,rgba(72,140,255,0)_42%),linear-gradient(135deg,rgba(21,36,64,0.58),rgba(14,24,43,0.38))] p-0.5 shadow-[0_10px_30px_rgba(2,8,20,0.24),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-md"
            data-source-tabs-viewport="1"
          >
            <div
              role="tablist"
              aria-label="快捷数据源"
              className="tabs flex h-full min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-hidden whitespace-nowrap rounded-[13px]"
            >
              {visibleSourceOptions.map((source) => {
                const isActive = activeSource === source.key;
                return (
                  <button
                    key={source.key}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`tab relative h-9 min-h-0 shrink-0 overflow-visible rounded-[13px] !pl-2.5 !pr-[10px] text-base-content/80 transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${
                      isActive
                        ? "tab-active !rounded-[13px] !bg-primary/55 !text-primary-content shadow-[0_2px_12px_rgba(93,167,255,0.26),inset_0_1px_0_rgba(255,255,255,0.18)]"
                        : "hover:!rounded-[13px] hover:bg-white/10 hover:text-base-content"
                    }`}
                    onClick={(event) => {
                      // 拖选页签文字后松开鼠标会触发 click，此时不切换数据源
                      if (hasTextSelectionInside(event.currentTarget)) return;
                      setSourceAndUrl(source.key);
                    }}
                    onDoubleClick={(event) => selectTabLabelTextAfterRerender(event.currentTarget)}
                    title={getSourceTabTitle(source)}
                  >
                    {renderSourceTabLabel(source)}
                    {sourceNewStateByKey.get(source.key)?.isNew ? (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute right-[3px] top-[5px] h-1.5 w-1.5 rounded-full bg-emerald-300 shadow-[0_0_0_1px_rgba(6,78,59,0.75),0_0_8px_rgba(110,231,183,0.45)]"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>

            {showSourcePickerTrigger ? (
              <div className="flex shrink-0 items-center pl-1">
                <span className="mr-0.5 h-4 w-px bg-white/12" aria-hidden="true" />
                <button
                  ref={sourcePickerTriggerRef}
                  type="button"
                  className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[13px] pl-2.5 pr-3.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${
                    isSourceOverflowMenuOpen
                      ? "bg-primary/28 text-primary-content ring-1 ring-inset ring-primary/45"
                      : "bg-white/[0.04] text-base-content/90 ring-1 ring-inset ring-white/[0.06] hover:bg-white/[0.09] hover:text-base-content hover:ring-white/12"
                  }`}
                  aria-label={sourcePickerAriaLabel}
                  aria-keyshortcuts={urlSyncEnabled ? (isMacPlatform ? "Meta+K /" : "Control+K /") : undefined}
                  aria-haspopup="dialog"
                  aria-controls={isSourceOverflowMenuOpen ? sourcePickerId : undefined}
                  aria-expanded={isSourceOverflowMenuOpen}
                  title={sourcePickerTitle}
                  onClick={() => setIsSourceOverflowMenuOpen((prev) => !prev)}
                >
                  <Search
                    size={14}
                    aria-hidden="true"
                    className={isSourceOverflowMenuOpen ? "text-primary-content/85" : "text-base-content/75"}
                  />
                  {overflowSourceOptions.length > 0 ? (
                    <span className="inline-flex items-baseline gap-1">
                      <span>全部</span>{" "}
                      <span
                        className={`tabular-nums text-xs font-normal ${
                          isSourceOverflowMenuOpen ? "text-primary-content/75" : "text-base-content/60"
                        }`}
                      >
                        {selectableSourceCount}
                      </span>
                    </span>
                  ) : (
                    <span>搜索</span>
                  )}
                </button>
              </div>
            ) : null}
          </div>

          {showSourcePickerTrigger ? (
            <SourcePickerPanel
              id={sourcePickerId}
              isOpen={isSourceOverflowMenuOpen}
              onClose={closeSourcePicker}
              sourceMetaList={sourceMetaList}
              activeSource={activeSource}
              pinnedSourceKeys={pinnedSourceKeys}
              recentSourceKeys={recentSourceKeys}
              sourceNewReferenceTime={sourceNewReferenceTime}
              onSelectSource={(sourceKey) => setSourceAndUrl(sourceKey)}
              onTogglePinnedSource={togglePinnedSource}
              getSourceTitle={getSourceTitleByKey}
            />
          ) : null}

          <div
            ref={sourceTabsMeasureRef}
            aria-hidden="true"
            className="pointer-events-none absolute -left-[9999px] top-0 opacity-0"
          >
            <div className="tabs tabs-boxed flex flex-nowrap items-center gap-0.5 whitespace-nowrap rounded-2xl border border-white/10 p-1">
              {quickBarCandidateOptions.map((source) => (
                <button
                  key={`measure-${source.key}`}
                  type="button"
                  data-source-tab-measure="item"
                  data-source-tab-measure-key={source.key}
                  className="tab relative h-9 min-h-0 shrink-0 overflow-visible rounded-xl !pl-2.5 !pr-[10px]"
                >
                  {renderSourceTabLabel(source)}
                  {sourceNewStateByKey.get(source.key)?.isNew ? (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute right-[3px] top-[5px] h-1.5 w-1.5 rounded-full bg-emerald-300"
                    />
                  ) : null}
                </button>
              ))}
              {showSourcePickerTrigger ? (
                <button
                  type="button"
                  data-source-tab-measure="more"
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[13px] pl-2.5 pr-3.5 text-[13px] font-medium whitespace-nowrap"
                >
                  <Search size={14} />
                  <span className="inline-flex items-baseline gap-1">
                    <span>全部</span>{" "}
                    <span className="tabular-nums text-xs font-normal">{selectableSourceCount}</span>
                  </span>
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <button
          type="button"
          className="btn btn-sm h-[42px] min-h-[42px] shrink-0 rounded-2xl border border-white/25 bg-[linear-gradient(135deg,rgba(24,38,66,0.32),rgba(14,24,43,0.2))] px-5 text-base-content/90 shadow-[0_8px_22px_rgba(2,8,20,0.22),inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-sm hover:border-white/35 hover:bg-white/10"
          onClick={toggleFullscreen}
        >
          {isFullscreen ? <Minimize2 size={15} /> : <Expand size={15} />}
          {isFullscreen ? "退出全屏" : "全屏显示表格"}
        </button>
      </div>

      <div className="benchmark-matrix-secondary-controls flex flex-wrap items-center gap-2 px-3 mt-4">
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-2 text-xs">
          {compareModelOrderLength > 0 ? (
            <>
              <span className="font-semibold text-amber-200">比较模式</span>
              <span className="opacity-80">
                基准：
                <span className="font-semibold text-amber-100">{compareBaselineModelName ?? "--"}</span>
              </span>
              <span className="opacity-75">已选 {compareModelOrderLength} 个模型</span>
              <button type="button" className="btn btn-xs btn-ghost h-7 min-h-0 px-2" onClick={clearCompareSelection}>
                清空比较
              </button>
            </>
          ) : (
            <span className="opacity-70">按住 Ctrl 点击模型表头，可选择并比较模型间差异</span>
          )}
        </div>

        <div
          className="relative"
          ref={exportMenuRef}
          onMouseEnter={() => setIsExportMenuHovered(true)}
          onMouseLeave={() => {
            setIsExportMenuHovered(false);
            setSuppressHoverMenu(false);
          }}
        >
          <div className="inline-flex h-8 items-center overflow-hidden rounded-lg border border-base-300/80 bg-base-100/55 shadow-sm">
            <button
              type="button"
              className="btn btn-sm btn-ghost h-8 gap-1 rounded-none border-0 px-1.5"
              aria-label="导出图片"
              onClick={downloadTableImage}
              disabled={isImageActionBusy}
            >
              <ImageDown size={15} />
              {isDownloadingTableImage ? "下载中..." : "导出图片"}
            </button>

            <span className="h-4 w-px bg-base-300/70" />

            <label className="inline-flex h-full items-center px-0">
              <select
                className="select select-ghost select-xs h-6 min-h-6 w-[82px] border-0 bg-base-200/45 px-0.5 pr-4 text-[11px] font-medium text-base-content shadow-none focus:bg-base-200/60 focus:outline-none"
                aria-label="导出规格"
                value={exportPreset}
                onChange={(event) => {
                  const next = event.target.value;
                  if (isExportPresetKey(next)) {
                    setExportPreset(next);
                  }
                }}
                disabled={isImageActionBusy}
              >
                {availableExportPresetKeys.map((key) => (
                  <option
                    key={key}
                    value={key}
                    style={{ backgroundColor: "#0f172a", color: "#e2e8f0" }}
                  >
                    {EXPORT_PRESET_MAP[key].label}
                  </option>
                ))}
              </select>
            </label>

            <span className="h-4 w-px bg-base-300/70" />

            <button
              type="button"
              className="btn btn-sm btn-ghost h-8 rounded-none border-0 px-1.5"
              aria-label="导出图片菜单"
              aria-haspopup="menu"
              aria-expanded={isExportMenuOpen}
              onClick={() => {
                setSuppressHoverMenu(false);
                setIsExportMenuOpen((prev) => !prev);
              }}
              disabled={isImageActionBusy}
            >
              <ChevronDown size={14} />
            </button>
          </div>

          <div
            role="menu"
            onMouseEnter={() => setIsExportMenuHovered(true)}
            className={`absolute right-0 top-full z-40 min-w-[170px] rounded-lg border border-base-300/80 bg-base-100/95 p-1 shadow-xl backdrop-blur transition-all duration-150 ${
              showExportMenu ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
            }`}
          >
            <button
              type="button"
              role="menuitem"
              className="btn btn-sm btn-ghost w-full justify-start"
              onClick={copyTableImageToClipboard}
              disabled={isImageActionBusy}
            >
              <Copy size={14} />
              {isCopyingTableImage ? "复制中..." : "复制到剪贴板"}
            </button>
            <button
              type="button"
              role="menuitem"
              className="btn btn-sm btn-ghost w-full justify-start"
              onClick={copyTableMarkdownToClipboard}
            >
              <Table2 size={14} />
              复制 Markdown 表格
            </button>
            {hasFootnoteText && (
              <label className="label mt-1 cursor-pointer justify-start gap-2 px-3 hover:bg-base-200/50">
                <input
                  type="checkbox"
                  className="checkbox checkbox-xs"
                  checked={exportIncludeFootnote}
                  onChange={(e) => setExportIncludeFootnote(e.target.checked)}
                />
                <span className="label-text text-xs">包含底部脚注</span>
              </label>
            )}
          </div>
        </div>

        <button
          type="button"
          className="btn btn-xs btn-ghost"
          onClick={() => setShowCategory((prev) => !prev)}
        >
          {showCategory ? <Eye size={14} /> : <EyeOff size={14} />}
          显示类别列
        </button>

        <button
          type="button"
          className="btn btn-xs btn-ghost"
          onClick={() => setShowDuplicateRows((prev) => !prev)}
        >
          {showDuplicateRows ? <Eye size={14} /> : <EyeOff size={14} />}
          显示重名行
        </button>

        {activeSource === SOURCE_ALL ? (
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            title={`隐藏时会过滤行覆盖率低于 ${ALL_SOURCE_ROW_COVERAGE_THRESHOLD * 100}% 的 benchmark 行，并基于保留行过滤列覆盖率低于 ${ALL_SOURCE_COLUMN_COVERAGE_THRESHOLD * 100}% 的模型列`}
            onClick={() => setShowLowCoverageRows((prev) => !prev)}
          >
            {showLowCoverageRows ? <Eye size={14} /> : <EyeOff size={14} />}
            {showLowCoverageRows ? "隐藏低覆盖行" : "显示低覆盖行"}
          </button>
        ) : null}

        {hasPriceData ? (
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            title={`普通点击切换价格行显示；按住 Ctrl 点击切换是否计入总评（当前${priceRowsInOverall ? "计入" : "不计入"}）`}
            onClick={(event) => {
              if (isCompareModifierClick(event)) {
                setPriceRowsInOverall((prev) => !prev);
                return;
              }
              setShowPriceRows((prev) => !prev);
            }}
          >
            {showPriceRows ? <Eye size={14} /> : <EyeOff size={14} />}
            显示价格
          </button>
        ) : null}

        {hasParamsData ? (
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            title={`普通点击切换参数量行显示；按住 Ctrl 点击切换是否计入总评（当前${paramsRowsInOverall ? "计入" : "不计入"}）`}
            onClick={(event) => {
              if (isCompareModifierClick(event)) {
                setParamsRowsInOverall((prev) => !prev);
                return;
              }
              setShowParamsRows((prev) => !prev);
            }}
          >
            {showParamsRows ? <Eye size={14} /> : <EyeOff size={14} />}
            显示参数量
          </button>
        ) : null}

        {hasSourceData && activeSource !== SOURCE_ALL ? (
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            title="普通点击切换当前 source 最新值；按住 Shift 点击切换多条记录最大值；按住 Ctrl 点击切换差值徽标"
            onClick={onSourceValuesButtonClick}
          >
            {displaySourceValuesInCells || displaySourceValueMax ? <Eye size={14} /> : <EyeOff size={14} />}
            {displaySourceValueMax ? "显示最大值" : "显示原始值"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
