import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderReady } from "@/tests/flush-microtasks";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  __applyExportCompareBaselineFallbackForTest,
  __applyExportOverallRowNudgeFallbackForTest,
  __applyExportStickyShadowRemovalForTest,
  __applyExportSourceFrameFallbackForTest,
  __buildSourceFrameShadowsForTest,
  __resolveCaptureDimensionsForTest,
  BenchmarkMatrix
} from "@/components/benchmark-matrix";
import { SOURCE_ALL } from "@/components/benchmark-matrix/constants";
import { buildCoveragePrunedRows } from "@/components/benchmark-matrix/selectors";

const mockSearchParams = new URLSearchParams();

// jsdom 31 会把 thickness/color 一并序列化进 text-decoration 简写，名次下划线改断言 line 子属性
const UNDERLINE_STYLE = "text-decoration-line: underline";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({
    replace: vi.fn()
  }),
  useSearchParams: () => mockSearchParams
}));

const baseRows = [
  {
    providerName: "OpenAI",
    modelName: "Model A",
    benchmarkName: "Bench-1",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-1:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "70",
    valueNum: 70,
    valueNote: null,
    source: "text:S1"
  },
  {
    providerName: "OpenAI",
    modelName: "Model A",
    benchmarkName: "Bench-2",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-2:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "71",
    valueNum: 71,
    valueNote: null,
    source: "text:S1"
  },
  {
    providerName: "OpenAI",
    modelName: "Model B",
    benchmarkName: "Bench-1",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-1:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "69",
    valueNum: 69,
    valueNote: null,
    source: "text:S1"
  }
] as const;

const allRows = [
  ...baseRows,
  {
    providerName: "Anthropic",
    modelName: "Model C",
    benchmarkName: "Bench-1",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-1:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "68",
    valueNum: 68,
    valueNote: null,
    source: "text:S2"
  },
  {
    providerName: "Anthropic",
    modelName: "Model D",
    benchmarkName: "Bench-3",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-3:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "67",
    valueNum: 67,
    valueNote: null,
    source: "text:S2"
  }
] as const;

const providerOrderRows = [
  {
    providerName: "Gemma",
    modelName: "Gemma 4 31B",
    benchmarkName: "Bench-1",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-1:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "80",
    valueNum: 80,
    valueNote: null,
    source: "text:Gemma 4"
  },
  {
    providerName: "Gemma",
    modelName: "Gemma 4 31B",
    benchmarkName: "Bench-2",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-2:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "81",
    valueNum: 81,
    valueNote: null,
    source: "text:Gemma 4"
  }
] as const;

const providerOrderAllRows = [
  ...providerOrderRows,
  {
    providerName: "Gemma",
    modelName: "Gemma 4 E4B",
    benchmarkName: "Bench-1",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-1:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "78",
    valueNum: 78,
    valueNote: null,
    source: "text:Gemma 4"
  },
  {
    providerName: "OpenAI",
    modelName: "GPT-4.1",
    benchmarkName: "Bench-1",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-1:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "82",
    valueNum: 82,
    valueNote: null,
    source: "text:OpenAI"
  },
  {
    providerName: "OpenAI",
    modelName: "GPT-4.1",
    benchmarkName: "Bench-2",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-2:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "83",
    valueNum: 83,
    valueNote: null,
    source: "text:OpenAI"
  },
  {
    providerName: "Anthropic",
    modelName: "Claude-3.7",
    benchmarkName: "Bench-1",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-1:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "79",
    valueNum: 79,
    valueNote: null,
    source: "text:Anthropic"
  }
] as const;

const columnSortRows = [
  {
    providerName: "Gemma",
    modelName: "Gemma 4 E4B",
    benchmarkName: "Bench-Sort",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-sort:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "74",
    valueNum: 74,
    valueNote: null,
    source: "text:Gemma 4"
  },
  {
    providerName: "Gemma",
    modelName: "Gemma 4 31B",
    benchmarkName: "Bench-Sort",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-sort:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "75",
    valueNum: 75,
    valueNote: null,
    source: "text:Gemma 4"
  }
] as const;

const qwenSortRows = [
  {
    providerName: "Qwen",
    modelName: "Qwen3.6-Plus",
    benchmarkName: "Bench-Q1",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-q1:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "78",
    valueNum: 78,
    valueNote: null,
    source: "text:Qwen"
  },
  {
    providerName: "Qwen",
    modelName: "Qwen3.5-397B-A17B",
    benchmarkName: "Bench-Q1",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-q1:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "77",
    valueNum: 77,
    valueNote: null,
    source: "text:Qwen"
  },
  {
    providerName: "Qwen",
    modelName: "Qwen3.5-122B-A10B",
    benchmarkName: "Bench-Q1",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-q1:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "76",
    valueNum: 76,
    valueNote: null,
    source: "text:Qwen"
  },
  {
    providerName: "Qwen",
    modelName: "Qwen3.5-122B-A10B",
    benchmarkName: "Bench-Q2",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-q2:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "75",
    valueNum: 75,
    valueNote: null,
    source: "text:Qwen"
  }
] as const;

const variantGroupSortRows = [
  {
    providerName: "StepFun",
    modelName: "Step 3.7 Flash",
    benchmarkName: "Bench-Step",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-step:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "78",
    valueNum: 78,
    valueNote: null,
    source: "text:Step"
  },
  {
    providerName: "StepFun",
    modelName: "Step 3.5 Pro",
    benchmarkName: "Bench-Step",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-step:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "80",
    valueNum: 80,
    valueNote: null,
    source: "text:Step"
  },
  {
    providerName: "StepFun",
    modelName: "Step 3.7 Pro",
    benchmarkName: "Bench-Step",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-step:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "82",
    valueNum: 82,
    valueNote: null,
    source: "text:Step"
  },
  {
    providerName: "StepFun",
    modelName: "Step 3.5 Flash",
    benchmarkName: "Bench-Step",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-step:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "76",
    valueNum: 76,
    valueNote: null,
    source: "text:Step"
  }
] as const;

const pairMaxSplitRows = [
  {
    providerName: "Pair",
    modelName: "Model P1",
    benchmarkName: "Bench-Pair",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-pair:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "80 / 90",
    valueNum: 80,
    valueNum2: 90,
    valueNote: null,
    source: "text:pair"
  },
  {
    providerName: "Pair",
    modelName: "Model P2",
    benchmarkName: "Bench-Pair",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-pair:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "70 / 95",
    valueNum: 70,
    valueNum2: 95,
    valueNote: null,
    source: "text:pair"
  }
] as const;

const pairCompactDisplayRows = [
  {
    providerName: "Pair",
    modelName: "Model Compact",
    benchmarkName: "Bench-Pair-Compact",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-pair-compact:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "48.2 / 46.6*",
    valueNum: 48.2,
    valueNum2: 46.6,
    valueNote: null,
    source: "text:pair"
  }
] as const;

const pairColumnSortRows = [
  {
    providerName: "Pair",
    modelName: "Model A Primary",
    benchmarkName: "Bench-Pair-Sort",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-pair-sort:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "78.5 / 78.5",
    valueNum: 78.5,
    valueNum2: 78.5,
    valueNote: null,
    source: "text:pair"
  },
  {
    providerName: "Pair",
    modelName: "Model Z Better Second",
    benchmarkName: "Bench-Pair-Sort",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-pair-sort:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "73.6 / 79.7*",
    valueNum: 73.6,
    valueNum2: 79.7,
    valueNote: null,
    source: "text:pair"
  }
] as const;

const singleRankRows = [
  {
    providerName: "Single",
    modelName: "Model S1",
    benchmarkName: "Bench-Single",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-single:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "93",
    valueNum: 93,
    valueNote: null,
    source: "text:single"
  },
  {
    providerName: "Single",
    modelName: "Model S2",
    benchmarkName: "Bench-Single",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-single:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "90",
    valueNum: 90,
    valueNote: null,
    source: "text:single"
  },
  {
    providerName: "Single",
    modelName: "Model S3",
    benchmarkName: "Bench-Single",
    benchmarkType: "General",
    benchmarkCanonicalKey: "bench-single:general",
    benchTime: "2026-04-06T00:00:00.000Z",
    valueRaw: "88",
    valueNum: 88,
    valueNote: null,
    source: "text:single"
  }
] as const;

describe("BenchmarkMatrix 跨页签模型覆盖", () => {
  beforeEach(() => {
    window.localStorage.clear();

    for (const key of Array.from(mockSearchParams.keys())) {
      mockSearchParams.delete(key);
    }
  });

  test("显示跨页签模型覆盖率并隐藏 0 覆盖模型", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:S1", "text:S2"]}
        rows={[...baseRows]}
        allRows={[...allRows]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "展开模型筛选" }));

    expect(screen.getByLabelText("Model C")).toBeInTheDocument();
    expect(screen.queryByLabelText("Model D")).not.toBeInTheDocument();

    const crossModelLabel = screen.getByText("Model C").closest("label");
    expect(crossModelLabel).not.toBeNull();
    expect(crossModelLabel).toHaveClass("border-dashed");

    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(screen.getByText(/覆盖率 50%/)).toBeInTheDocument();
  });

  test("点击模型列后按展示行重算模型筛选覆盖率", async () => {
    const scopedAllRows = [
      ...baseRows,
      {
        providerName: "Anthropic",
        modelName: "Model C",
        benchmarkName: "Bench-1",
        benchmarkType: "General",
        benchmarkCanonicalKey: "bench-1:general",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "68",
        valueNum: 68,
        valueNote: null,
        source: "text:S2"
      },
      {
        providerName: "Anthropic",
        modelName: "Model C",
        benchmarkName: "Bench-2",
        benchmarkType: "General",
        benchmarkCanonicalKey: "bench-2:general",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "--",
        valueNum: null,
        valueNote: null,
        source: "text:S2"
      }
    ] as const;

    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:S1", "text:S2"]}
        rows={[...baseRows]}
        allRows={[...scopedAllRows]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "展开模型筛选" }));

    expect(screen.getByLabelText("Model C").closest("label")).toHaveTextContent("50%");

    fireEvent.click(screen.getByRole("columnheader", { name: /Model B/ }));

    expect(screen.queryByText("Bench-2")).toBeNull();
    expect(screen.getByLabelText("Model C").closest("label")).toHaveTextContent("100%");
  });

  test("清空已选模型或显示价格/参数行不会改变模型筛选覆盖率", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:S1", "text:S2"]}
        rows={[...baseRows]}
        allRows={[...allRows]}
        modelPrices={[
          {
            modelName: "Model A",
            inputCost: 1,
            outputCost: 2,
            cacheReadCost: 0.5
          },
          {
            modelName: "Model C",
            inputCost: 3,
            outputCost: 6,
            cacheReadCost: 1
          }
        ]}
        modelParams={[
          {
            modelName: "Model A",
            totalParamsB: 100,
            activatedParamsB: 20,
            isEstimated: false,
            note: null
          }
        ]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "展开模型筛选" }));

    expect(screen.getByLabelText("Model A").closest("label")).toHaveTextContent("100%");
    expect(screen.getByLabelText("Model B").closest("label")).toHaveTextContent("50%");
    expect(screen.getByLabelText("Model C").closest("label")).toHaveTextContent("50%");

    fireEvent.click(screen.getByRole("button", { name: /显示价格/ }));
    fireEvent.click(screen.getByRole("button", { name: /显示参数量/ }));

    expect(screen.getByText("Input Price")).toBeInTheDocument();
    expect(screen.getByText("Params")).toBeInTheDocument();

    expect(screen.getByLabelText("Model A").closest("label")).toHaveTextContent("100%");
    expect(screen.getByLabelText("Model B").closest("label")).toHaveTextContent("50%");
    expect(screen.getByLabelText("Model C").closest("label")).toHaveTextContent("50%");

    fireEvent.click(screen.getByRole("button", { name: "清空模型" }));

    expect(screen.getByLabelText("Model A").closest("label")).toHaveTextContent("100%");
    expect(screen.getByLabelText("Model B").closest("label")).toHaveTextContent("50%");
    expect(screen.getByLabelText("Model C").closest("label")).toHaveTextContent("50%");
  });

  test("单 provider 超过 8 个模型时会默认折叠后续模型，并支持展开", async () => {
    const providerRows: Array<{
      providerName: string;
      modelName: string;
      benchmarkName: string;
      benchmarkType: string;
      benchmarkCanonicalKey: string;
      benchTime: string;
      valueRaw: string;
      valueNum: number;
      valueNote: null;
      source: string;
    }> = [];

    const models = Array.from({ length: 10 }, (_, index) => `Model ${index + 1}`);
    const benchmarks = ["Bench-A", "Bench-B", "Bench-C"] as const;

    models.forEach((modelName, modelIndex) => {
      const coveredBenchmarks = modelIndex < 8 ? benchmarks : [benchmarks[0]];

      coveredBenchmarks.forEach((benchmarkName, benchmarkIndex) => {
        const score = 90 - modelIndex - benchmarkIndex;

        providerRows.push({
          providerName: "MegaAI",
          modelName,
          benchmarkName,
          benchmarkType: "General",
          benchmarkCanonicalKey: `${benchmarkName.toLowerCase()}:general`,
          benchTime: "2026-04-06T00:00:00.000Z",
          valueRaw: String(score),
          valueNum: score,
          valueNote: null,
          source: "text:mega"
        });
      });
    });

    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:mega"]}
        rows={[...providerRows]}
        allRows={[...providerRows]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "展开模型筛选" }));

    expect(screen.queryByLabelText("Model 9")).toBeNull();
    expect(screen.queryByLabelText("Model 10")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /展开后续模型（2）/ }));

    expect(screen.getByLabelText("Model 9")).toBeInTheDocument();
    expect(screen.getByLabelText("Model 10")).toBeInTheDocument();
  });

  test("provider 内模型按当前覆盖率降序排序", async () => {
    const benchmarks = ["Bench-1", "Bench-2", "Bench-3", "Bench-4"] as const;
    const rows: Array<{
      providerName: string;
      modelName: string;
      benchmarkName: string;
      benchmarkType: string;
      benchmarkCanonicalKey: string;
      benchTime: string;
      valueRaw: string;
      valueNum: number;
      valueNote: null;
      source: string;
    }> = [];

    const pushRows = (modelName: string, coveredCount: number) => {
      benchmarks.slice(0, coveredCount).forEach((benchmarkName, index) => {
        rows.push({
          providerName: "SortLab",
          modelName,
          benchmarkName,
          benchmarkType: "General",
          benchmarkCanonicalKey: `${benchmarkName.toLowerCase()}:general`,
          benchTime: "2026-04-06T00:00:00.000Z",
          valueRaw: String(90 - index),
          valueNum: 90 - index,
          valueNote: null,
          source: "text:sort"
        });
      });
    };

    pushRows("Model A", 4); // 100%
    pushRows("Model B", 2); // 50%
    pushRows("Model C", 3); // 75%

    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:sort"]}
        rows={[...rows]}
        allRows={[...rows]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "展开模型筛选" }));

    const providerDetails = screen.getByText("SortLab").closest("details");
    expect(providerDetails).not.toBeNull();
    if (!providerDetails) {
      throw new Error("SortLab provider details not found");
    }

    const orderedModels = Array.from(
      providerDetails.querySelectorAll<HTMLInputElement>("input[type='checkbox'][aria-label]")
    )
      .map((input) => input.getAttribute("aria-label"))
      .filter((name): name is string => Boolean(name) && name !== "SortLab");

    expect(orderedModels.slice(0, 3)).toEqual(["Model A", "Model C", "Model B"]);
  });

  test("Category / Benchmark 表头显示唯一项计数", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:S1", "text:S2"]}
        rows={[...baseRows]}
        allRows={[...allRows]}
      />
    );

    expect(screen.getByRole("button", { name: /Category/})).toHaveTextContent("(1)");
    expect(screen.getByRole("button", { name: /Benchmark/})).toHaveTextContent("(2)");
  });

  test("列较少时表格按内容宽度展示，不强制拉伸填满", async () => {
    const { container } = await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:S1"]}
        rows={[...baseRows]}
        allRows={[...baseRows]}
      />
    );

    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    expect(table).toHaveStyle("width: max-content");
  });

  test("导出尺寸按表格内容计算，忽略右侧留白", () => {
    const container = document.createElement("div");
    const table = document.createElement("table");
    container.appendChild(table);

    Object.defineProperty(container, "scrollWidth", { value: 920, configurable: true });
    Object.defineProperty(container, "clientWidth", { value: 920, configurable: true });
    Object.defineProperty(container, "scrollHeight", { value: 420, configurable: true });
    Object.defineProperty(container, "clientHeight", { value: 420, configurable: true });

    Object.defineProperty(table, "scrollWidth", { value: 640, configurable: true });
    Object.defineProperty(table, "clientWidth", { value: 640, configurable: true });
    Object.defineProperty(table, "scrollHeight", { value: 260, configurable: true });
    Object.defineProperty(table, "clientHeight", { value: 260, configurable: true });

    expect(__resolveCaptureDimensionsForTest(container)).toEqual({ width: 640, height: 260 });
  });

  test("导出尺寸优先取表格自身布局尺寸，忽略溢出列宽拖拽柄造成的 scrollWidth 膨胀", () => {
    const container = document.createElement("div");
    const table = document.createElement("table");
    const footnote = document.createElement("div");
    footnote.setAttribute("data-export-footnote-element", "true");
    container.appendChild(table);
    container.appendChild(footnote);

    Object.defineProperty(table, "offsetWidth", { value: 910, configurable: true });
    Object.defineProperty(table, "clientWidth", { value: 910, configurable: true });
    Object.defineProperty(table, "scrollWidth", { value: 915, configurable: true });
    Object.defineProperty(table, "offsetHeight", { value: 667, configurable: true });
    Object.defineProperty(table, "clientHeight", { value: 667, configurable: true });
    Object.defineProperty(table, "scrollHeight", { value: 680, configurable: true });
    Object.defineProperty(footnote, "offsetHeight", { value: 22, configurable: true });

    expect(__resolveCaptureDimensionsForTest(container)).toEqual({ width: 910, height: 689 });
  });

  test("导出捕获模式保留边框高亮但改为无发光轻量线框", () => {
    const normal = __buildSourceFrameShadowsForTest({
      isMatched: true,
      isFirst: true,
      isLast: true,
      includeTop: true,
      includeBottom: true,
      exportMode: false
    });

    const exportMode = __buildSourceFrameShadowsForTest({
      isMatched: true,
      isFirst: true,
      isLast: true,
      includeTop: true,
      includeBottom: true,
      exportMode: true
    });

    expect(normal.length).toBeGreaterThan(0);
    expect(exportMode.length).toBeGreaterThan(0);
    expect(normal.some((item) => item.includes("2px"))).toBe(true);
    expect(exportMode.some((item) => item.includes("2px"))).toBe(true);
    expect(normal.some((item) => item.includes("rgba(93, 167, 255, 0.42)"))).toBe(true);
    expect(exportMode.some((item) => item.includes("rgba(93, 167, 255, 0.72)"))).toBe(true);
  });

  test("导出 source 边框兜底会为底部单元格写入可见底边", () => {
    const root = document.createElement("div");
    const cell = document.createElement("td");

    cell.setAttribute("data-source-match", "1");
    cell.setAttribute("data-source-match-first", "1");
    cell.setAttribute("data-source-match-last", "1");
    cell.setAttribute("data-source-match-bottom", "1");
    root.appendChild(cell);

    __applyExportSourceFrameFallbackForTest(root, "rgba(93, 167, 255, 0.65)", 2);

    expect(cell.style.borderLeft).toContain("2px");
    expect(cell.style.borderRight).toContain("2px");
    expect(cell.style.borderBottom).toContain("2px");
    expect(cell.style.boxShadow).toBe("none");
  });

  test("导出 source 边框兜底会扣减对应方向的 padding 以保持 content-box 宽度/高度一致", () => {
    const root = document.createElement("div");
    const cell = document.createElement("td");
    cell.setAttribute("data-source-match", "1");
    cell.setAttribute("data-source-match-first", "1");
    cell.setAttribute("data-source-match-last", "1");
    cell.setAttribute("data-source-match-bottom", "1");
    cell.style.paddingLeft = "8px";
    cell.style.paddingRight = "6px";
    cell.style.paddingBottom = "5px";
    root.appendChild(cell);

    const thCell = document.createElement("th");
    thCell.setAttribute("data-source-match", "1");
    thCell.style.paddingTop = "10px";
    root.appendChild(thCell);

    __applyExportSourceFrameFallbackForTest(root, "rgba(93, 167, 255, 0.65)", 2);

    expect(cell.style.paddingLeft).toBe("6px");
    expect(cell.style.paddingRight).toBe("4px");
    expect(cell.style.paddingBottom).toBe("3px");
    expect(thCell.style.paddingTop).toBe("8px");
  });

  test("导出 source 边框兜底在 padding 不足时不会扣减为负值", () => {
    const root = document.createElement("div");
    const cell = document.createElement("td");
    cell.setAttribute("data-source-match", "1");
    cell.setAttribute("data-source-match-first", "1");
    cell.style.paddingLeft = "1px";
    root.appendChild(cell);

    __applyExportSourceFrameFallbackForTest(root, "rgba(93, 167, 255, 0.65)", 2);

    expect(cell.style.paddingLeft).toBe("1px");
  });

  test("导出 source 边框兜底会从 computedStyle 读取 padding 并进行扣减", () => {
    const root = document.createElement("div");
    const cell = document.createElement("td");
    cell.setAttribute("data-source-match", "1");
    cell.setAttribute("data-source-match-first", "1");
    root.appendChild(cell);

    const defaultView = cell.ownerDocument.defaultView;
    if (defaultView) {
      vi.spyOn(defaultView, "getComputedStyle").mockImplementation((el) => {
        if (el === cell) {
          return { paddingLeft: "12px" } as CSSStyleDeclaration;
        }
        return {} as CSSStyleDeclaration;
      });
    }

    __applyExportSourceFrameFallbackForTest(root, "rgba(93, 167, 255, 0.65)", 3);

    expect(cell.style.paddingLeft).toBe("9px");
    vi.restoreAllMocks();
  });

  test("导出 compare baseline 边框兜底会扣减对应方向的 padding 以保持 content-box 宽度/高度一致", () => {
    const root = document.createElement("div");
    const cell = document.createElement("td");
    cell.setAttribute("data-compare-baseline", "1");
    cell.setAttribute("data-compare-baseline-bottom", "1");
    cell.style.paddingLeft = "8px";
    cell.style.paddingRight = "8px";
    cell.style.paddingBottom = "6px";
    root.appendChild(cell);

    const thCell = document.createElement("th");
    thCell.setAttribute("data-compare-baseline", "1");
    thCell.style.paddingTop = "10px";
    root.appendChild(thCell);

    __applyExportCompareBaselineFallbackForTest(root, "rgba(250, 211, 106, 0.9)", 2);

    expect(cell.style.boxShadow).toBe("none");
    expect(thCell.style.boxShadow).toBe("none");
    expect(cell.style.paddingLeft).toBe("6px");
    expect(cell.style.paddingRight).toBe("6px");
    expect(cell.style.paddingBottom).toBe("4px");
    expect(thCell.style.paddingTop).toBe("8px");
  });

  test("导出 compare baseline 边框兜底在 padding 不足时不会扣减为负值", () => {
    const root = document.createElement("div");
    const cell = document.createElement("td");
    cell.setAttribute("data-compare-baseline", "1");
    cell.style.paddingLeft = "1px";
    root.appendChild(cell);

    __applyExportCompareBaselineFallbackForTest(root, "rgba(250, 211, 106, 0.9)", 2);

    expect(cell.style.paddingLeft).toBe("1px");
  });

  test("导出 compare baseline 边框兜底会从 computedStyle 读取 padding 并进行扣减", () => {
    const root = document.createElement("div");
    const cell = document.createElement("td");
    cell.setAttribute("data-compare-baseline", "1");
    root.appendChild(cell);

    const defaultView = cell.ownerDocument.defaultView;
    if (defaultView) {
      vi.spyOn(defaultView, "getComputedStyle").mockImplementation((el) => {
        if (el === cell) {
          return { paddingLeft: "10px", paddingRight: "10px" } as CSSStyleDeclaration;
        }
        return {} as CSSStyleDeclaration;
      });
    }

    __applyExportCompareBaselineFallbackForTest(root, "rgba(250, 211, 106, 0.9)", 2);

    expect(cell.style.paddingLeft).toBe("8px");
    expect(cell.style.paddingRight).toBe("8px");
    vi.restoreAllMocks();
  });

  test("导出总评行处理必须保留天然 padding: 6px 8px，且结构符合真实 model cell 中的 tooltip trigger", () => {
    const root = document.createElement("div");
    const tr = document.createElement("tr");
    tr.setAttribute("data-overall-row", "1");

    // 1. 总评 label 单元格：真实 DOM (benchmark-matrix.tsx:2913) 带有内联 padding: "6px 8px"
    const labelCell = document.createElement("td");
    labelCell.setAttribute("data-overall-benchmark-label", "1");
    labelCell.style.padding = "6px 8px";

    const cnSpan = document.createElement("span");
    cnSpan.setAttribute("data-overall-benchmark-cn-text", "1");
    labelCell.appendChild(cnSpan);

    // 2. 模型得分单元格：真实 DOM (benchmark-matrix.tsx:2973) 中 trigger 位于 model cell 内而非 label 内
    const modelCell = document.createElement("td");
    const trigger = document.createElement("span");
    trigger.setAttribute("data-overall-tooltip-trigger", "model-a");
    modelCell.appendChild(trigger);

    tr.appendChild(labelCell);
    tr.appendChild(modelCell);
    root.appendChild(tr);

    __applyExportOverallRowNudgeFallbackForTest(root);

    // 核心断言：天然的 6px 上下 padding 绝不能被置空破坏
    expect(labelCell.style.paddingTop).toBe("6px");
    expect(labelCell.style.paddingBottom).toBe("6px");
    expect(labelCell.style.paddingLeft).toBe("8px");
    expect(labelCell.style.paddingRight).toBe("8px");
    expect(cnSpan.style.transform).toBe("");
    expect(trigger.style.top).toBe("");
  });

  test("导出总评行处理能安全纠正旧版遗留的 8px/4px 偏斜并回退到天然 6px", () => {
    const root = document.createElement("div");
    const tr = document.createElement("tr");
    tr.setAttribute("data-overall-row", "1");

    const labelCell = document.createElement("td");
    labelCell.setAttribute("data-overall-benchmark-label", "1");
    labelCell.style.padding = "6px 8px";
    labelCell.style.paddingTop = "8px";
    labelCell.style.paddingBottom = "4px";

    const cnSpan = document.createElement("span");
    cnSpan.setAttribute("data-overall-benchmark-cn-text", "1");
    cnSpan.style.display = "inline-block";
    cnSpan.style.transform = "translateY(2px)";
    labelCell.appendChild(cnSpan);

    const modelCell = document.createElement("td");
    const trigger = document.createElement("span");
    trigger.setAttribute("data-overall-tooltip-trigger", "model-b");
    trigger.style.top = "56%";
    modelCell.appendChild(trigger);

    tr.appendChild(labelCell);
    tr.appendChild(modelCell);
    root.appendChild(tr);

    __applyExportOverallRowNudgeFallbackForTest(root);

    // 8px/4px 被恢复为天然的 6px，且 transform 和 top 偏移被清除
    expect(labelCell.style.paddingTop).toBe("6px");
    expect(labelCell.style.paddingBottom).toBe("6px");
    expect(cnSpan.style.transform).toBe("");
    expect(cnSpan.style.display).toBe("");
    expect(trigger.style.top).toBe("");
  });

  test("导出 sticky 阴影清理能精准移除 Benchmark 列向右投射的滚动阴影，且不影响其它边框与阴影", () => {
    const root = document.createElement("div");

    // 1. 表头 Benchmark sticky 单元格
    const th = document.createElement("th");
    th.style.boxShadow = "8px 0 12px rgba(2, 6, 23, 0.35)";

    // 2. 数据行 Benchmark sticky 单元格
    const tdRow = document.createElement("td");
    tdRow.style.boxShadow = "8px 0 12px rgba(2, 6, 23, 0.28)";

    // 3. 浏览器规范化序列化格式（如 Chromium 中颜色可能在前，0 带有 px 单位）
    const tdBrowserVariant = document.createElement("td");
    tdBrowserVariant.style.boxShadow = "rgba(2, 6, 23, 0.28) 8px 0px 12px 0px";

    // 4. 其他单元格阴影（如对比模式/筛选光效），不应被误清除
    const tdOther = document.createElement("td");
    tdOther.style.boxShadow = "0 0 0 1px rgba(94, 234, 212, 0.22)";

    root.appendChild(th);
    root.appendChild(tdRow);
    root.appendChild(tdBrowserVariant);
    root.appendChild(tdOther);

    __applyExportStickyShadowRemovalForTest(root);

    // sticky 阴影应被完全置为 "none"
    expect(th.style.boxShadow).toBe("none");
    expect(tdRow.style.boxShadow).toBe("none");
    expect(tdBrowserVariant.style.boxShadow).toBe("none");

    // 无关阴影保持原样；jsdom 31 会重排 box-shadow 分量顺序，因此与同值声明的序列化结果比较
    const expectedShadow = document.createElement("td");
    expectedShadow.style.boxShadow = "0 0 0 1px rgba(94, 234, 212, 0.22)";
    expect(tdOther.style.boxShadow).toBe(expectedShadow.style.boxShadow);
  });

  test("表头 tooltip 仅显示点击动作且会随排序状态更新", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:S1", "text:S2"]}
        rows={[...baseRows]}
        allRows={[...allRows]}
      />
    );

    const benchmarkSortButton = screen.getByRole("button", { name: /Benchmark/ });

    expect(benchmarkSortButton).toHaveAttribute("title", "点击按首字母排序");

    fireEvent.click(benchmarkSortButton);

    expect(benchmarkSortButton).toHaveAttribute("title", "点击按数据量排序");
  });

  test("显示低覆盖行按钮 tooltip 标明过滤条件", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:S1", "text:S2"]}
        rows={[...baseRows]}
        allRows={[...allRows]}
      />
    );

    expect(screen.getByRole("button", { name: "显示低覆盖行" })).toHaveAttribute(
      "title",
      "隐藏时会过滤行覆盖率低于 40% 的 benchmark 行，并基于保留行过滤列覆盖率低于 40% 的模型列"
    );

  });

  test("All 默认隐藏低覆盖时不显示分类为 Performance 的行，开启后恢复", async () => {
    const performanceRows = [
      {
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Latency",
        benchmarkType: "Performance",
        benchmarkCanonicalKey: "latency:performance",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "12",
        valueNum: 12,
        valueNote: null,
        source: "text:S1"
      },
      {
        providerName: "OpenAI",
        modelName: "Model B",
        benchmarkName: "Latency",
        benchmarkType: "Performance",
        benchmarkCanonicalKey: "latency:performance",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "11",
        valueNum: 11,
        valueNote: null,
        source: "text:S1"
      },
      {
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Throughput",
        benchmarkType: "Performance2",
        benchmarkCanonicalKey: "throughput:performance2",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "100",
        valueNum: 100,
        valueNote: null,
        source: "text:S1"
      },
      {
        providerName: "OpenAI",
        modelName: "Model B",
        benchmarkName: "Throughput",
        benchmarkType: "Performance2",
        benchmarkCanonicalKey: "throughput:performance2",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "98",
        valueNum: 98,
        valueNote: null,
        source: "text:S1"
      }
    ] as const;

    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:S1"]}
        rows={[...baseRows, ...performanceRows]}
        allRows={[...baseRows, ...performanceRows]}
      />
    );

    expect(screen.queryByText("Latency")).not.toBeInTheDocument();
    expect(screen.getByText("Throughput")).toBeInTheDocument();
    expect(screen.getByText("Bench-1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "显示低覆盖行" }));

    expect(screen.getByText("Latency")).toBeInTheDocument();
    expect(screen.getByText("Throughput")).toBeInTheDocument();
  });

  test("buildCoveragePrunedRows 可按 alwaysKeepBenchmarkTypes 始终保留 Cost / Performance", () => {
    const highCoverage = ["Model A", "Model B", "Model C"].flatMap((modelName, index) =>
      ["Bench-1", "Bench-2"].map((benchmarkName, benchIndex) => ({
        providerName: "OpenAI",
        modelName,
        benchmarkName,
        benchmarkType: "General",
        benchmarkCanonicalKey: `${benchmarkName.toLowerCase()}:general`,
        valueRaw: String(70 + index + benchIndex),
        valueNum: 70 + index + benchIndex,
        source: "text:S1"
      }))
    );

    const alwaysKeepRows = [
      {
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Output Speed",
        benchmarkType: "Performance",
        benchmarkCanonicalKey: "output-speed:performance",
        valueRaw: "120",
        valueNum: 120,
        source: "text:S1"
      },
      {
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "AA Intelligence Index Cost per Task",
        benchmarkType: "Cost",
        benchmarkCanonicalKey: "cost-per-task:cost",
        valueRaw: "0.4",
        valueNum: 0.4,
        source: "text:S1"
      },
      // 仅 1/3 模型有值，覆盖率低于 40%，默认应被裁掉
      {
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Sparse Bench",
        benchmarkType: "Reasoning",
        benchmarkCanonicalKey: "sparse:reasoning",
        valueRaw: "10",
        valueNum: 10,
        source: "text:S1"
      }
    ];

    const filteredRows = [...highCoverage, ...alwaysKeepRows].map((row) => ({
      ...row,
      higherIsBetter: true,
      modalities: ["Text"],
      sourceBenchmarkType: null,
      sourceModalities: null,
      valueNum2: null,
      valueNote: null,
      benchTime: "2026-04-06T00:00:00.000Z",
      updatedAt: "2026-04-06T00:00:00.000Z"
    }));

    const defaultPruned = buildCoveragePrunedRows(SOURCE_ALL, filteredRows, false, false);
    expect(defaultPruned.some((row) => row.benchmarkType === "Performance")).toBe(false);
    expect(defaultPruned.some((row) => row.benchmarkName === "Sparse Bench")).toBe(false);

    const scatterPruned = buildCoveragePrunedRows(SOURCE_ALL, filteredRows, false, false, {
      alwaysKeepBenchmarkTypes: new Set(["Cost", "Performance"])
    });
    expect(scatterPruned.some((row) => row.benchmarkType === "Performance")).toBe(true);
    expect(scatterPruned.some((row) => row.benchmarkType === "Cost")).toBe(true);
    expect(scatterPruned.some((row) => row.benchmarkName === "Sparse Bench")).toBe(false);
  });

  test("刷新到非全部 source 页签时，默认进入 source 导入顺序模式", async () => {
    mockSearchParams.set("source", "text:S1");

    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:S1", "text:S2"]}
        rows={[...baseRows]}
        allRows={[...allRows]}
      />
    );

    const benchmarkSortButton = screen.getByRole("button", { name: /Benchmark/ });

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "S1" })).toHaveClass("tab-active");
      expect(benchmarkSortButton).toHaveAttribute("title", "点击按首字母排序");
      expect(benchmarkSortButton).not.toHaveTextContent("↓");
    });
  });

  test("同一 source 多次导入时，行默认按导入先后顺序展示（第一次在前）", async () => {
    mockSearchParams.set("source", "text:S1");

    const multiImportRows = [
      {
        recordId: 101,
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Bench-A",
        benchmarkType: "General",
        benchmarkCanonicalKey: "bench-a:general",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "81",
        valueNum: 81,
        valueNote: null,
        source: "text:S1"
      },
      {
        recordId: 102,
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Bench-B",
        benchmarkType: "General",
        benchmarkCanonicalKey: "bench-b:general",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "82",
        valueNum: 82,
        valueNote: null,
        source: "text:S1"
      },
      {
        recordId: 201,
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Bench-C",
        benchmarkType: "General",
        benchmarkCanonicalKey: "bench-c:general",
        benchTime: "2025-01-01T00:00:00.000Z",
        valueRaw: "71",
        valueNum: 71,
        valueNote: null,
        source: "text:S1"
      },
      {
        recordId: 202,
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "Bench-D",
        benchmarkType: "General",
        benchmarkCanonicalKey: "bench-d:general",
        benchTime: "2025-01-01T00:00:00.000Z",
        valueRaw: "72",
        valueNum: 72,
        valueNote: null,
        source: "text:S1"
      }
    ] as const;

    const { container } = await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:S1"]}
        rows={[...multiImportRows]}
        allRows={[...multiImportRows]}
      />
    );

    const benchmarkSortButton = screen.getByRole("button", { name: /Benchmark/ });

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "S1" })).toHaveClass("tab-active");
      expect(benchmarkSortButton).toHaveAttribute("title", "点击按首字母排序");
    });

    const benchmarkOrder = Array.from(container.querySelectorAll("tbody tr"))
      .map((row) => {
        const cellText = Array.from(row.querySelectorAll("td"))
          .map((cell) => (cell.textContent ?? "").trim())
          .find((text) => /^Bench-[ABCD]$/.test(text));

        return cellText ?? "";
      })
      .filter(Boolean);

    expect(benchmarkOrder.slice(0, 4)).toEqual(["Bench-A", "Bench-B", "Bench-C", "Bench-D"]);
  });

  test("provider 按覆盖率排序，且当前页签相关 provider 始终置顶", async () => {
    const { container } = await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:Gemma 4", "text:OpenAI", "text:Anthropic"]}
        rows={[...providerOrderRows]}
        allRows={[...providerOrderAllRows]}
      />
    );

    fireEvent.click(screen.getByRole("tab", { name: "Gemma 4" }));
    fireEvent.click(screen.getByRole("button", { name: "展开模型筛选" }));

    const providerOrder = Array.from(container.querySelectorAll("details summary span.text-sm.font-medium"))
      .map((node) => node.textContent?.replace(/\(跨页签\)/g, "").trim())
      .filter((text): text is string => Boolean(text));

    expect(providerOrder.slice(0, 3)).toEqual(["Gemma", "OpenAI", "Anthropic"]);
  });

  test("source 命中列会输出导出边框兜底所需 data 属性", async () => {
    const { container } = await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:Gemma 4", "text:OpenAI", "text:Anthropic"]}
        rows={[...providerOrderRows]}
        allRows={[...providerOrderAllRows]}
      />
    );

    fireEvent.click(screen.getByRole("tab", { name: "Gemma 4" }));

    const sourceMatchedHeaders = container.querySelectorAll('th[data-source-match="1"]');
    const sourceMatchedCells = container.querySelectorAll('td[data-source-match="1"]');

    expect(sourceMatchedHeaders.length).toBeGreaterThan(0);
    expect(sourceMatchedCells.length).toBeGreaterThan(0);
  });

  test("列排序支持同级数字+B规则：31B 在 E4B 前", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:Gemma 4"]}
        rows={[...columnSortRows]}
        allRows={[...columnSortRows]}
      />
    );

    const headerTexts = screen
      .getAllByRole("columnheader")
      .map((header) => header.textContent?.replace(/\s+/g, " ").trim() ?? "");

    const benchmarkIndex = headerTexts.findIndex((text) => text.includes("Benchmark"));
    expect(benchmarkIndex).toBeGreaterThanOrEqual(0);

    const modelHeaders = headerTexts.slice(benchmarkIndex + 1).filter((text) => text.length > 0);
    expect(modelHeaders.slice(0, 2)).toEqual(["Gemma 4 31B", "Gemma 4 E4B"]);
  });

  test("同 provider 列排序优先版本，其次参数规模：Qwen3.6 > Qwen3.5，且 397B > 122B", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:Qwen"]}
        rows={[...qwenSortRows]}
        allRows={[...qwenSortRows]}
      />
    );

    const headerTexts = screen
      .getAllByRole("columnheader")
      .map((header) => header.textContent?.replace(/\s+/g, " ").trim() ?? "");

    const benchmarkIndex = headerTexts.findIndex((text) => text.includes("Benchmark"));
    expect(benchmarkIndex).toBeGreaterThanOrEqual(0);

    const modelHeaders = headerTexts.slice(benchmarkIndex + 1).filter((text) => text.length > 0);
    expect(modelHeaders.slice(0, 3)).toEqual([
      "Qwen3.6-Plus",
      "Qwen3.5-397B-A17B",
      "Qwen3.5-122B-A10B"
    ]);
  });

  test("同 provider 列排序优先同变体分组：Pro 放一起后再是 Flash", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:Step"]}
        rows={[...variantGroupSortRows]}
        allRows={[...variantGroupSortRows]}
      />
    );

    const headerTexts = screen
      .getAllByRole("columnheader")
      .map((header) => header.textContent?.replace(/\s+/g, " ").trim() ?? "");

    const benchmarkIndex = headerTexts.findIndex((text) => text.includes("Benchmark"));
    expect(benchmarkIndex).toBeGreaterThanOrEqual(0);

    const modelHeaders = headerTexts.slice(benchmarkIndex + 1).filter((text) => text.length > 0);
    expect(modelHeaders.slice(0, 4)).toEqual([
      "Step 3.7 Pro",
      "Step 3.5 Pro",
      "Step 3.7 Flash",
      "Step 3.5 Flash"
    ]);
  });

  test("同 provider 列排序按后缀 max > pro > mini 变体分组排序", async () => {
    const rows = [
      {
        providerName: "StepFun",
        modelName: "Step 3.7 Mini",
        benchmarkName: "Bench-Step",
        benchmarkType: "General",
        benchmarkCanonicalKey: "bench-step:general",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "70",
        valueNum: 70,
        valueNote: null,
        source: "text:Step"
      },
      {
        providerName: "StepFun",
        modelName: "Step 3.7 Max",
        benchmarkName: "Bench-Step",
        benchmarkType: "General",
        benchmarkCanonicalKey: "bench-step:general",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "90",
        valueNum: 90,
        valueNote: null,
        source: "text:Step"
      },
      {
        providerName: "StepFun",
        modelName: "Step 3.7 Pro",
        benchmarkName: "Bench-Step",
        benchmarkType: "General",
        benchmarkCanonicalKey: "bench-step:general",
        benchTime: "2026-04-06T00:00:00.000Z",
        valueRaw: "82",
        valueNum: 82,
        valueNote: null,
        source: "text:Step"
      }
    ];

    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:Step"]}
        rows={rows}
        allRows={rows}
      />
    );

    const headerTexts = screen
      .getAllByRole("columnheader")
      .map((header) => header.textContent?.replace(/\s+/g, " ").trim() ?? "");

    const benchmarkIndex = headerTexts.findIndex((text) => text.includes("Benchmark"));
    expect(benchmarkIndex).toBeGreaterThanOrEqual(0);

    const modelHeaders = headerTexts.slice(benchmarkIndex + 1).filter((text) => text.length > 0);
    expect(modelHeaders.slice(0, 3)).toEqual([
      "Step 3.7 Max",
      "Step 3.7 Pro",
      "Step 3.7 Mini"
    ]);
  });

  test("双值场景下第一名加粗、第二名下划线（前后值独立排序）", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:pair"]}
        rows={[...pairMaxSplitRows]}
        allRows={[...pairMaxSplitRows]}
      />
    );

    expect(screen.getByText("80")).toHaveStyle("font-weight: 800");
    expect(screen.getByText("95")).toHaveStyle("font-weight: 800");
    expect(screen.getByText("80")).not.toHaveStyle(UNDERLINE_STYLE);
    expect(screen.getByText("95")).not.toHaveStyle(UNDERLINE_STYLE);

    expect(screen.getByText("70")).toHaveStyle(UNDERLINE_STYLE);
    expect(screen.getByText("90")).toHaveStyle(UNDERLINE_STYLE);
  });

  test("前端表格双值展示使用紧凑分隔符", async () => {
    const { container } = await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:pair"]}
        rows={[...pairCompactDisplayRows]}
        allRows={[...pairCompactDisplayRows]}
      />
    );

    const cell = container.querySelector('td[data-model-name="Model Compact"]');
    expect(cell).not.toBeNull();
    expect(cell).toHaveTextContent("48.2/46.6*");
    expect(cell).not.toHaveTextContent("48.2 / 46.6*");
  });

  test("按双值 benchmark 排列模型列时第二个值参与排序", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:pair"]}
        rows={[...pairColumnSortRows]}
        allRows={[...pairColumnSortRows]}
      />
    );

    const benchRow = screen.getByText("Bench-Pair-Sort").closest("tr");
    expect(benchRow).not.toBeNull();
    fireEvent.click(benchRow!);

    const headerTexts = screen
      .getAllByRole("columnheader")
      .map((header) => header.textContent?.replace(/\s+/g, " ").trim() ?? "");

    const benchmarkIndex = headerTexts.findIndex((text) => text.includes("Benchmark"));
    expect(benchmarkIndex).toBeGreaterThanOrEqual(0);

    const modelHeaders = headerTexts.slice(benchmarkIndex + 1).filter((text) => text.length > 0);
    expect(modelHeaders.slice(0, 2)).toEqual(["Model Z Better Second", "Model A Primary"]);
  });

  test("单值场景下第一名加粗、第二名下划线", async () => {
    await renderReady(
      <BenchmarkMatrix
        sourceOptions={["text:single"]}
        rows={[...singleRankRows]}
        allRows={[...singleRankRows]}
      />
    );

    expect(screen.getByText("93")).toHaveStyle("font-weight: 800");
    expect(screen.getByText("93")).not.toHaveStyle(UNDERLINE_STYLE);

    expect(screen.getByText("90")).toHaveStyle(UNDERLINE_STYLE);
    expect(screen.getByText("88")).not.toHaveStyle(UNDERLINE_STYLE);
  });
});
