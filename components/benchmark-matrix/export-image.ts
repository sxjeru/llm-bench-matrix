import { AVIF_EXPORT_QUALITY, COMPARE_BASELINE_FRAME_COLOR, COMPARE_BASELINE_FRAME_EXPORT_COLOR, EXPORT_PRESET_MAP, SOURCE_MATCH_FRAME_COLOR, WEBP_EXPORT_QUALITY } from "./constants";
import type { CompareBaselineShadowBuildInput, ExportFormat, ExportMimeType, ExportPresetKey, Html2CanvasFn, SourceFrameShadowBuildInput } from "./types";

export function isExportPresetKey(value: string): value is ExportPresetKey {
  return value in EXPORT_PRESET_MAP;
}

export function canEncodeCanvasMimeType(mimeType: ExportMimeType): boolean {
  if (typeof document === "undefined") return false;

  const probeCanvas = document.createElement("canvas");
  probeCanvas.width = 2;
  probeCanvas.height = 2;
  const context = probeCanvas.getContext("2d");
  if (!context) return false;

  context.fillStyle = "#111827";
  context.fillRect(0, 0, 2, 2);

  try {
    return probeCanvas.toDataURL(mimeType, 0.9).startsWith(`data:${mimeType}`);
  } catch {
    return false;
  }
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64 = ""] = dataUrl.split(",");
  const mimeMatch = header.match(/^data:(.*?);base64$/);
  const mimeType = mimeMatch?.[1] ?? "application/octet-stream";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  return new Blob([bytes], { type: mimeType });
}

export function getMimeTypeFallbackChain(mimeType: ExportMimeType): ExportMimeType[] {
  if (mimeType === "image/avif") {
    return ["image/avif", "image/webp", "image/png"];
  }
  if (mimeType === "image/webp") {
    return ["image/webp", "image/png"];
  }
  return ["image/png"];
}

export function getEncoderQuality(mimeType: ExportMimeType): number | undefined {
  if (mimeType === "image/webp") return WEBP_EXPORT_QUALITY;
  if (mimeType === "image/avif") return AVIF_EXPORT_QUALITY;
  return undefined;
}

export function mimeTypeToFormat(mimeType: string): ExportFormat {
  const normalized = mimeType.toLowerCase();
  if (normalized.includes("avif")) return "avif";
  if (normalized.includes("webp")) return "webp";
  return "png";
}

export function buildSourceFrameShadows(input: SourceFrameShadowBuildInput): string[] {
  if (!input.isMatched) {
    return [];
  }

  const edgeSize = 2;
  const frameColor = input.exportMode ? "rgba(93, 167, 255, 0.72)" : SOURCE_MATCH_FRAME_COLOR;

  const shadows: string[] = [];

  if (input.includeTop) {
    shadows.push(`inset 0 ${edgeSize}px 0 ${frameColor}`);
  }
  if (input.includeBottom) {
    shadows.push(`inset 0 -${edgeSize}px 0 ${frameColor}`);
  }
  if (input.isFirst) {
    shadows.push(`inset ${edgeSize}px 0 0 ${frameColor}`);
  }
  if (input.isLast) {
    shadows.push(`inset -${edgeSize}px 0 0 ${frameColor}`);
  }

  return shadows;
}

export function __buildSourceFrameShadowsForTest(input: SourceFrameShadowBuildInput): string[] {
  return buildSourceFrameShadows(input);
}

export function buildCompareBaselineShadows(input: CompareBaselineShadowBuildInput): string[] {
  if (!input.isBaseline) {
    return [];
  }

  const edgeSize = 2;
  const frameColor = input.exportMode ? COMPARE_BASELINE_FRAME_EXPORT_COLOR : COMPARE_BASELINE_FRAME_COLOR;
  const shadows = [
    `inset ${edgeSize}px 0 0 ${frameColor}`,
    `inset -${edgeSize}px 0 0 ${frameColor}`
  ];

  if (input.includeTop) {
    shadows.push(`inset 0 ${edgeSize}px 0 ${frameColor}`);
  }
  if (input.includeBottom) {
    shadows.push(`inset 0 -${edgeSize}px 0 ${frameColor}`);
  }

  return shadows;
}

export function __buildCompareBaselineShadowsForTest(input: CompareBaselineShadowBuildInput): string[] {
  return buildCompareBaselineShadows(input);
}

export function applyExportSourceFrameFallback(root: HTMLElement, color: string, width: number): void {
  const sourceMatchedCells = root.querySelectorAll<HTMLElement>("[data-source-match='1']");

  sourceMatchedCells.forEach((cell) => {
    cell.style.boxShadow = "none";
    const computedStyle = cell.ownerDocument.defaultView?.getComputedStyle(cell);

    if (cell.dataset.sourceMatchFirst === "1") {
      cell.style.borderLeft = `${width}px solid ${color}`;
      const padding = parseFloat(cell.style.paddingLeft || computedStyle?.paddingLeft || "0");
      if (padding >= width) cell.style.paddingLeft = `${padding - width}px`;
    }
    if (cell.dataset.sourceMatchLast === "1") {
      cell.style.borderRight = `${width}px solid ${color}`;
      const padding = parseFloat(cell.style.paddingRight || computedStyle?.paddingRight || "0");
      if (padding >= width) cell.style.paddingRight = `${padding - width}px`;
    }
    if (cell.tagName === "TH") {
      cell.style.borderTop = `${width}px solid ${color}`;
      const padding = parseFloat(cell.style.paddingTop || computedStyle?.paddingTop || "0");
      if (padding >= width) cell.style.paddingTop = `${padding - width}px`;
    }
    if (cell.dataset.sourceMatchBottom === "1") {
      cell.style.borderBottom = `${width}px solid ${color}`;
      const padding = parseFloat(cell.style.paddingBottom || computedStyle?.paddingBottom || "0");
      if (padding >= width) cell.style.paddingBottom = `${padding - width}px`;
    }
  });
}

export function __applyExportSourceFrameFallbackForTest(root: HTMLElement, color = "rgba(93, 167, 255, 0.65)", width = 2): void {
  applyExportSourceFrameFallback(root, color, width);
}

export function applyExportCompareBaselineFallback(root: HTMLElement, color: string, width: number): void {
  const baselineCells = root.querySelectorAll<HTMLElement>("[data-compare-baseline='1']");

  baselineCells.forEach((cell) => {
    cell.style.boxShadow = "none";
    const computedStyle = cell.ownerDocument.defaultView?.getComputedStyle(cell);

    cell.style.borderLeft = `${width}px solid ${color}`;
    const pLeft = parseFloat(cell.style.paddingLeft || computedStyle?.paddingLeft || "0");
    if (pLeft >= width) cell.style.paddingLeft = `${pLeft - width}px`;

    cell.style.borderRight = `${width}px solid ${color}`;
    const pRight = parseFloat(cell.style.paddingRight || computedStyle?.paddingRight || "0");
    if (pRight >= width) cell.style.paddingRight = `${pRight - width}px`;

    if (cell.tagName === "TH") {
      cell.style.borderTop = `${width}px solid ${color}`;
      const pTop = parseFloat(cell.style.paddingTop || computedStyle?.paddingTop || "0");
      if (pTop >= width) cell.style.paddingTop = `${pTop - width}px`;
    }

    if (cell.dataset.compareBaselineBottom === "1") {
      cell.style.borderBottom = `${width}px solid ${color}`;
      const pBottom = parseFloat(cell.style.paddingBottom || computedStyle?.paddingBottom || "0");
      if (pBottom >= width) cell.style.paddingBottom = `${pBottom - width}px`;
    }
  });
}

export function __applyExportCompareBaselineFallbackForTest(root: HTMLElement, color = "rgba(250, 211, 106, 0.9)", width = 2): void {
  applyExportCompareBaselineFallback(root, color, width);
}

export function applyExportPresenceFilterFallback(root: HTMLElement): void {
  const activeHeaders = root.querySelectorAll<HTMLElement>("[data-presence-active='1']");

  activeHeaders.forEach((cell) => {
    cell.style.boxShadow = "none";
    const computedStyle = cell.ownerDocument.defaultView?.getComputedStyle(cell);

    // 1. Add bottom border to replicate the 2px blue underline
    cell.style.borderBottom = "2px solid rgba(166, 203, 255, 0.96)";

    // 2. Adjust padding bottom to account for the added border
    const pBottom = parseFloat(cell.style.paddingBottom || computedStyle?.paddingBottom || "0");
    if (pBottom >= 2) {
      cell.style.paddingBottom = `${pBottom - 2}px`;
    }

    // 3. Create a absolute div inside th to replicate the blue edge glowing effect
    const glowEl = cell.ownerDocument.createElement("div");
    glowEl.style.position = "absolute";
    glowEl.style.left = "0";
    glowEl.style.right = "0";
    glowEl.style.bottom = "0";
    glowEl.style.height = "12px";
    glowEl.style.background = "linear-gradient(to top, rgba(124, 177, 255, 0.28), rgba(124, 177, 255, 0))";
    glowEl.style.pointerEvents = "none";
    glowEl.style.zIndex = "1";

    // 4. Ensure existing content children render on top of the glow element without
    // disturbing positioned elements (e.g. .column-resize-handle styled via CSS).
    Array.from(cell.children).forEach((child) => {
      const childHtml = child as HTMLElement;
      if (!childHtml.style || childHtml.classList.contains("column-resize-handle")) return;

      const childComputedStyle = cell.ownerDocument.defaultView?.getComputedStyle(childHtml);
      const computedPosition = childHtml.style.position || childComputedStyle?.position || "";
      if (!computedPosition || computedPosition === "static") {
        childHtml.style.position = "relative";
      }

      const computedZIndex = Number.parseInt(childHtml.style.zIndex || childComputedStyle?.zIndex || "", 10);
      if (!Number.isFinite(computedZIndex) || computedZIndex < 2) {
        childHtml.style.zIndex = "2";
      }
    });

    cell.appendChild(glowEl);
  });
}

export function __applyExportPresenceFilterFallbackForTest(root: HTMLElement): void {
  applyExportPresenceFilterFallback(root);
}

export function applyExportStickyShadowRemoval(root: HTMLElement): void {
  // 在 Web 界面中，固定（sticky）列 Benchmark 带有右侧阴影（8px 0 12px rgba(...)）
  // 以提供水平滚动视觉提示（affordance）。
  // html2canvas-pro 2.5.2 原生修复了层叠上下文（commit 70815f7）并正确放大了 shadowBlur（commit 7e42bff），
  // 导致该阴影在导出时被真实绘制并投射到右侧第一列模型单元格上，形成明显的暗色阴影带。
  // 在导出完整图片时，表格处于全展开展现状态（无滚动交互），不需要横向滚动阴影。
  // 此函数在 onclone 中清除 sticky 列的所有滚动阴影，避免遮挡相邻数据列。
  const cells = root.querySelectorAll<HTMLElement>("th, td");
  const stickyShadowRegex = /8px\s+0(?:px)?\s+12px|rgba\(\s*2,\s*6,\s*23/;
  cells.forEach((cell) => {
    const shadow = cell.style.boxShadow;
    if (shadow && stickyShadowRegex.test(shadow)) {
      cell.style.boxShadow = "none";
    }
  });
}

export function __applyExportStickyShadowRemovalForTest(root: HTMLElement): void {
  applyExportStickyShadowRemoval(root);
}

export function applyExportOverallRowNudgeFallback(root: HTMLElement): void {
  // html2canvas-pro >= 2.4.3 (PR #240 / commit 7710c4b) 已在上游原生修复了 letter-spacing 场景下
  // CJK 字符被错误切至 ideographic 基线导致中文抬高的问题。旧版本中用于对抗上浮的 translateY(2px)、
  // paddingTop 8px 及 tooltip 56% 偏移已不再需要；在 2.5.2 下继续施加偏移会导致中文反向沉降、
  // 与同行英文 " / Ranking" 基线错位。
  //
  // 注意：不能无条件清空 overallBenchmarkLabel 的 paddingTop/paddingBottom，
  // 因为真实 DOM（benchmark-matrix.tsx）上带有内联 padding: "6px 8px"，无条件置空
  // 会在 CSSOM 中剥离上下 padding（导致垂直方向 0px 归零）、行高塌陷。
  // 此处仅针对旧版本的 8px / 4px 偏移值条件恢复至天然的 6px，保护天然 padding 不受破坏。
  const overallRow = root.querySelector<HTMLTableRowElement>("tr[data-overall-row='1']");
  if (!overallRow) return;

  const overallBenchmarkLabel = overallRow.querySelector<HTMLElement>("[data-overall-benchmark-label='1']");
  if (overallBenchmarkLabel) {
    if (overallBenchmarkLabel.style.paddingTop === "8px") {
      overallBenchmarkLabel.style.paddingTop = "6px";
    }
    if (overallBenchmarkLabel.style.paddingBottom === "4px") {
      overallBenchmarkLabel.style.paddingBottom = "6px";
    }
  }

  const overallBenchmarkCnText = overallRow.querySelector<HTMLElement>("[data-overall-benchmark-cn-text='1']");
  if (overallBenchmarkCnText) {
    if (overallBenchmarkCnText.style.transform === "translateY(2px)") {
      overallBenchmarkCnText.style.transform = "";
    }
    if (overallBenchmarkCnText.style.display === "inline-block") {
      overallBenchmarkCnText.style.display = "";
    }
  }

  overallRow.querySelectorAll<HTMLElement>("[data-overall-tooltip-trigger]").forEach((trigger) => {
    if (trigger.style.top === "56%") {
      trigger.style.top = "";
    }
  });
}

export function __applyExportOverallRowNudgeFallbackForTest(root: HTMLElement): void {
  applyExportOverallRowNudgeFallback(root);
}

export function resolveCaptureDimensions(element: HTMLElement): { width: number; height: number } {
  const table = element.querySelector("table") as HTMLElement | null;

  const widthSource = table
    ? (table.offsetWidth || table.clientWidth || table.scrollWidth || 0)
    : Math.max(element.scrollWidth || 0, element.clientWidth || 0);

  let heightSource = table
    ? (table.offsetHeight || table.clientHeight || table.scrollHeight || 0)
    : Math.max(element.scrollHeight || 0, element.clientHeight || 0);

  const footnoteEl = element.querySelector("[data-export-footnote-element]") as HTMLElement | null;
  if (footnoteEl) {
    heightSource += footnoteEl.offsetHeight || footnoteEl.scrollHeight || 0;
  }

  return {
    width: Math.max(1, Math.round(widthSource)),
    height: Math.max(1, Math.round(heightSource))
  };
}

export function __resolveCaptureDimensionsForTest(element: HTMLElement): { width: number; height: number } {
  return resolveCaptureDimensions(element);
}

let html2canvasLoaderPromise: Promise<Html2CanvasFn> | null = null;

export async function loadHtml2Canvas(): Promise<Html2CanvasFn> {
  if (typeof window === "undefined") {
    throw new Error("当前环境不支持图片导出");
  }

  if (html2canvasLoaderPromise) {
    return html2canvasLoaderPromise;
  }

  html2canvasLoaderPromise = import("html2canvas-pro")
    .then((module) => {
      const html2canvas = module.default as Html2CanvasFn | undefined;
      if (typeof html2canvas !== "function") {
        throw new Error("截图引擎加载失败");
      }
      return html2canvas;
    })
    .catch((error) => {
      html2canvasLoaderPromise = null;
      throw error instanceof Error ? error : new Error("无法加载截图引擎");
    });

  return html2canvasLoaderPromise;
}

export async function renderElementToImageBlob(
  element: HTMLElement,
  scale: number,
  mimeType: ExportMimeType
): Promise<Blob> {
  const html2canvas = await loadHtml2Canvas();

  const { width, height } = resolveCaptureDimensions(element);
  const hasTable = Boolean(element.querySelector("table"));
  const computedStyle = typeof window !== "undefined" ? window.getComputedStyle(element) : null;
  const isBorderBox = computedStyle?.boxSizing === "border-box";
  const borderX = isBorderBox
    ? (parseFloat(computedStyle?.borderLeftWidth || "0") || 0) + (parseFloat(computedStyle?.borderRightWidth || "0") || 0)
    : 0;
  const borderY = isBorderBox
    ? (parseFloat(computedStyle?.borderTopWidth || "0") || 0) + (parseFloat(computedStyle?.borderBottomWidth || "0") || 0)
    : 0;
  // 表格切换为 border-collapse: separate 后，总评行的 border-top 不再与上一行 border-bottom 折叠，
  // 预留 1px 避免末行边框被裁切，同时避免旧版 4px 在脚注/末行下方留下明显空隙。
  const captureBottomPadding = hasTable ? 1 : 4;
  const captureWidth = Math.max(1, Math.round(width + borderX));
  const captureHeight = Math.max(1, Math.round(height + borderY + captureBottomPadding));
  const captureAttr = "data-h2c-export-root";

  element.setAttribute(captureAttr, "1");

  const canvas = await (async () => {
    try {
      return await html2canvas(element, {
        backgroundColor: "#0b1020",
        scale,
        foreignObjectRendering: false,
        useCORS: true,
        allowTaint: false,
        logging: false,
        scrollX: 0,
        scrollY: 0,
        width: captureWidth,
        height: captureHeight,
        windowWidth: captureWidth,
        windowHeight: captureHeight,
        onclone: (clonedDoc: Document) => {
          const clonedRoot = clonedDoc.querySelector(`[${captureAttr}="1"]`) as HTMLElement | null;
          if (!clonedRoot) return;

          clonedRoot.style.overflow = "visible";
          clonedRoot.style.maxHeight = "none";
          clonedRoot.style.height = `${captureHeight}px`;
          clonedRoot.style.width = `${captureWidth}px`;

          const clonedTable = clonedRoot.querySelector("table") as HTMLTableElement | null;
          if (clonedTable) {
            // 保持表格自然 max-content 宽度，避免强制拉伸导致表头换行与 ::after 伪元素偏移
            clonedTable.style.borderCollapse = "separate";
            clonedTable.style.borderSpacing = "0";

            // Ensure all cells have explicit bottom borders with good contrast in the export
            const cells = clonedTable.querySelectorAll<HTMLElement>("th, td");
            cells.forEach((cell) => {
              const bg = cell.style.backgroundColor;
              const hasHeatBg = bg && bg !== "transparent" && !bg.includes("rgba(20, 27, 45") && !bg.includes("rgba(18, 31, 52");
              if (hasHeatBg) {
                // For heatmap cells, a subtle white line stands out best
                cell.style.borderBottom = "1px solid rgba(255, 255, 255, 0.16)";
              }
            });
          }

          const clonedModalityFilters = clonedRoot.querySelectorAll<HTMLElement>("[data-modality-filter='true']");
          clonedModalityFilters.forEach((filter) => {
            filter.removeAttribute("open");
            filter.querySelectorAll<HTMLElement>(".dropdown-content").forEach((panel) => {
              panel.style.display = "none";
            });
          });

          const exportSourceFrameColor = "rgba(93, 167, 255, 0.65)";
          const exportSourceFrameWidth = 2;
          const exportCompareBaselineColor = "rgba(250, 211, 106, 0.9)";
          const exportCompareBaselineWidth = 2;
          applyExportStickyShadowRemoval(clonedRoot);
          applyExportOverallRowNudgeFallback(clonedRoot);
          applyExportSourceFrameFallback(clonedRoot, exportSourceFrameColor, exportSourceFrameWidth);
          applyExportCompareBaselineFallback(clonedRoot, exportCompareBaselineColor, exportCompareBaselineWidth);
          applyExportPresenceFilterFallback(clonedRoot);
        }
      });
    } finally {
      element.removeAttribute(captureAttr);
    }
  })();

  const mimeCandidates = getMimeTypeFallbackChain(mimeType);

  let blob: Blob | null = null;
  for (const candidateMimeType of mimeCandidates) {
    const quality = getEncoderQuality(candidateMimeType);

    const blobFromCanvas = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(
        (result) => resolve(result),
        candidateMimeType,
        quality
      );
    });

    if (blobFromCanvas) {
      const actualType = blobFromCanvas.type.toLowerCase();
      if (actualType.includes(candidateMimeType.replace("image/", "")) || candidateMimeType === "image/png") {
        blob = blobFromCanvas;
        break;
      }
    }

    try {
      const dataUrl = canvas.toDataURL(candidateMimeType, quality);
      if (dataUrl.startsWith(`data:${candidateMimeType}`)) {
        blob = dataUrlToBlob(dataUrl);
        break;
      }
    } catch {
      // try next fallback type
    }
  }

  if (!blob) {
    throw new Error("图片导出失败");
  }

  return blob;
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  let timer: number | null = null;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== null) {
      window.clearTimeout(timer);
    }
  }) as Promise<T>;
}
