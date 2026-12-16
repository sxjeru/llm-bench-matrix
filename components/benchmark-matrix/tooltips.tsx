/* eslint-disable react-hooks/set-state-in-effect */
import { useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { formatTooltipTime } from "./formatters";
import { getMatrixCellDisplayValue } from "./scoring";
import type { MatrixCellEntry, OverallModelSummary } from "./types";

export type CellTooltip = {
  x: number;
  y: number;
  entries: MatrixCellEntry[];
  note: string | null;
  targetHeight?: number;
  lazyHistoryCount?: number | null;
};

export type OverallTooltip = {
  x: number;
  y: number;
  modelName: string;
  summary: OverallModelSummary;
  targetHeight?: number;
};

type MatrixCellTooltipProps = {
  tooltip: CellTooltip | null;
  onHoverChange?: (hovered: boolean) => void;
  onScrollableChange?: (scrollable: boolean) => void;
};

type OverallScoreTooltipProps = {
  tooltip: OverallTooltip | null;
};

const TOOLTIP_VIEWPORT_MARGIN = 8;

function clampTooltipTop(preferredTop: number, height: number, viewportHeight: number): number {
  const maxTop = Math.max(TOOLTIP_VIEWPORT_MARGIN, viewportHeight - height - TOOLTIP_VIEWPORT_MARGIN);
  return Math.min(Math.max(preferredTop, TOOLTIP_VIEWPORT_MARGIN), maxTop);
}

export function MatrixCellTooltip({ tooltip, onHoverChange, onScrollableChange }: MatrixCellTooltipProps) {
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLSpanElement>(null);
  const [adjustedTop, setAdjustedTop] = useState<number | null>(null);
  const [isListScrollable, setIsListScrollable] = useState(false);

  /**
   * 高度约束全部交给 CSS：外层 flex 列 + max-height，记录列表 flex-auto + min-h-0 自行收缩。
   * 之前用 JS 估算列表 max-height（视口高度减固定 48px）时，标题行/注释的实际高度常常超过这个余量，
   * 结果整框被 max-height 截断、列表却始终没到「内容高于容器」的阈值，滚动条永远不出现。
   */
  useLayoutEffect(() => {
    if (!tooltip) {
      setAdjustedTop(null);
      setIsListScrollable(false);
      onScrollableChange?.(false);
      return;
    }

    if (ref.current) {
      const viewportHeight = window.innerHeight;
      const height = Math.min(ref.current.offsetHeight, viewportHeight - TOOLTIP_VIEWPORT_MARGIN * 2);
      const spaceAbove = tooltip.y - TOOLTIP_VIEWPORT_MARGIN;
      const preferredTop = spaceAbove >= height
        ? tooltip.y - height
        : tooltip.y + 12 + (tooltip.targetHeight ?? 24);
      setAdjustedTop(clampTooltipTop(preferredTop, height, viewportHeight));
    }

    const list = listRef.current;
    const scrollable = Boolean(list && list.scrollHeight > list.clientHeight + 1);
    setIsListScrollable(scrollable);
    onScrollableChange?.(scrollable);
  }, [onScrollableChange, tooltip]);

  if (!tooltip) return null;

  return (
    <div
      ref={ref}
      data-cell-tooltip="1"
      data-cell-tooltip-scrollable={isListScrollable ? "1" : "0"}
      className={`${isListScrollable ? "pointer-events-auto" : "pointer-events-none"} fixed z-[2600] flex w-[320px] max-w-[320px] flex-col overflow-hidden rounded-xl border border-white/20 bg-slate-900/80 p-2 text-left text-[11px] font-medium text-slate-100 shadow-2xl backdrop-blur-lg`}
      style={{
        left: tooltip.x,
        top: adjustedTop !== null ? adjustedTop : tooltip.y,
        maxHeight: `calc(100vh - ${TOOLTIP_VIEWPORT_MARGIN * 2}px)`
      }}
      onMouseEnter={() => {
        if (isListScrollable) onHoverChange?.(true);
      }}
      onMouseLeave={() => {
        if (isListScrollable) onHoverChange?.(false);
      }}
    >
      {tooltip.entries.length > 1 ? (
        <span className="mb-1 block shrink-0 text-[10px] text-slate-300">存在多条记录</span>
      ) : (tooltip.lazyHistoryCount ?? 0) > 1 ? (
        <span className="mb-1 block shrink-0 text-[10px] text-sky-300">
          共有 {tooltip.lazyHistoryCount} 条历史记录 · 点击 ? 查看趋势图
        </span>
      ) : null}

      {tooltip.note ? (
        <span className="mb-1 block max-h-[30vh] shrink-0 overflow-y-auto rounded-md bg-amber-400/10 px-2 py-1 text-[10px] text-amber-200">
          注释：{tooltip.note}
        </span>
      ) : null}

      <span
        ref={listRef}
        className="matrix-cell-tooltip-list block min-h-0 flex-auto overflow-auto pr-1"
      >
        {tooltip.entries.map((entry) => {
          const formattedTime = entry.benchTime ? formatTooltipTime(entry.benchTime) : null;

          return (
            <span
              key={`${entry.valueRaw}-${entry.valueNote ?? ""}-${entry.source ?? "-"}-${entry.benchTime ?? "no-time"}`}
              className="mb-1 block rounded-md bg-white/5 px-2 py-1 leading-4"
            >
              {getMatrixCellDisplayValue(entry.valueNum, entry.valueNum2, entry.valueRaw, entry.valueNote)}
              {entry.valueNote ? <span className="opacity-80"> · note: {entry.valueNote}</span> : null}
              <span className="opacity-80">
                · {entry.source ?? "unknown-source"}
                {formattedTime ? ` · ${formattedTime}` : null}
              </span>
            </span>
          );
        })}
      </span>
    </div>
  );
}

export function OverallScoreTooltip({ tooltip }: OverallScoreTooltipProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [adjustedTop, setAdjustedTop] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!tooltip) {
      setAdjustedTop(null);
      return;
    }

    if (ref.current) {
      const height = ref.current.offsetHeight;
      const viewportHeight = window.innerHeight;
      const spaceAbove = tooltip.y - TOOLTIP_VIEWPORT_MARGIN;
      const preferredTop = spaceAbove >= height
        ? tooltip.y - height
        : tooltip.y + 12 + (tooltip.targetHeight ?? 24);
      setAdjustedTop(clampTooltipTop(preferredTop, height, viewportHeight));
    }
  }, [tooltip]);

  if (!tooltip) return null;

  return (
    <div
      ref={ref}
      className="pointer-events-none fixed z-[2600] w-[320px] max-w-[320px] rounded-xl border border-white/20 bg-slate-900/80 p-2 text-left text-[11px] font-medium text-slate-100 shadow-2xl backdrop-blur-lg"
      style={{
        left: tooltip.x,
        top: adjustedTop !== null ? adjustedTop : tooltip.y,
        maxHeight: `calc(100vh - ${TOOLTIP_VIEWPORT_MARGIN * 2}px)`
      }}
    >
      <span className="mb-1 block text-[10px] text-slate-300">{tooltip.modelName} · 总评细节</span>

      <span className="block rounded-md bg-white/5 px-2 py-1 leading-4">
        原始总评分：{tooltip.summary.rawScore !== null ? `${tooltip.summary.rawScore.toFixed(1)}%` : "--"}
      </span>
      <span className="mt-1 block rounded-md bg-white/5 px-2 py-1 leading-4">
        原始名次：{tooltip.summary.rawRank !== null ? `No.${tooltip.summary.rawRank}` : "--"}
      </span>
      <span className="mt-1 block rounded-md bg-white/5 px-2 py-1 leading-4">
        覆盖率：{(tooltip.summary.coverage * 100).toFixed(1)}%
        （{tooltip.summary.coveredRows}/{tooltip.summary.totalRows}）
      </span>
      <span className="mt-1 block rounded-md bg-white/5 px-2 py-1 leading-4">
        修正后总评：{tooltip.summary.correctedScore !== null ? `${tooltip.summary.correctedScore.toFixed(1)}%` : "--"}
        （系数 {tooltip.summary.correctionFactor.toFixed(3)}）
      </span>
      <span className="mt-1 block rounded-md bg-white/5 px-2 py-1 leading-4">
        修正后名次：{tooltip.summary.correctedRank !== null ? `No.${tooltip.summary.correctedRank}` : "--"}
      </span>

      <span className="mt-1 block text-[10px] text-slate-300">注：表格主展示名次按原始总评分计算</span>
    </div>
  );
}

export type CellTooltipHandle = {
  show: (tooltip: CellTooltip) => void;
  hide: () => void;
};

export type OverallTooltipHandle = {
  show: (tooltip: OverallTooltip) => void;
  hide: () => void;
};

type MatrixCellTooltipHostProps = {
  handleRef: RefObject<CellTooltipHandle | null>;
  onHoverChange?: (hovered: boolean) => void;
  onScrollableChange?: (scrollable: boolean) => void;
};

/**
 * 把 tooltip 的可见态关在自己的组件里。
 * 矩阵表格有上万个单元格，如果 hover 态存在父组件上，
 * 每次移动鼠标都会让整张表重新走一遍 render；这里只重渲染 tooltip 自身。
 */
export function MatrixCellTooltipHost({
  handleRef,
  onHoverChange,
  onScrollableChange
}: MatrixCellTooltipHostProps) {
  const [tooltip, setTooltip] = useState<CellTooltip | null>(null);

  useLayoutEffect(() => {
    handleRef.current = {
      show: (next) => setTooltip(next),
      hide: () => setTooltip(null)
    };

    return () => {
      handleRef.current = null;
    };
  }, [handleRef]);

  return (
    <MatrixCellTooltip
      tooltip={tooltip}
      onHoverChange={onHoverChange}
      onScrollableChange={onScrollableChange}
    />
  );
}

type OverallScoreTooltipHostProps = {
  handleRef: RefObject<OverallTooltipHandle | null>;
};

/** 与 MatrixCellTooltipHost 同理：总评列 hover 不该牵动整张表 */
export function OverallScoreTooltipHost({ handleRef }: OverallScoreTooltipHostProps) {
  const [tooltip, setTooltip] = useState<OverallTooltip | null>(null);

  useLayoutEffect(() => {
    handleRef.current = {
      show: (next) => setTooltip(next),
      hide: () => setTooltip(null)
    };

    return () => {
      handleRef.current = null;
    };
  }, [handleRef]);

  return <OverallScoreTooltip tooltip={tooltip} />;
}
