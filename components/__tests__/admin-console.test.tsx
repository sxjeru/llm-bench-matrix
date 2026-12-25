import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderReady } from "@/tests/flush-microtasks";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { AdminConsole } from "@/components/admin-console";
import type { BenchmarkOption, ModelParamsRow, ModelPricingRow } from "@/components/admin-console/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn()
  }),
  useSearchParams: () => new URLSearchParams()
}));

type AdminConsoleProps = Parameters<typeof AdminConsole>[0];

type PreviewResponse = {
  format: string;
  total: number;
  skipped: number;
  warningCount: number;
  warnings?: unknown[];
  previewRows: Array<{
    rowNumber: number;
    providerName: string;
    modelName: string;
    benchmarkName: string;
    benchmarkType: string;
      benchmarkTypeProvided?: boolean;
    modalities?: string[];
    rawValue: string;
    valueNum: number | null;
    valueNum2: number | null;
    valueNote: string | null;
    source: string | null;
    valid: boolean;
  }>;
};

function createJsonResponse(payload: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => payload
  } as Response;
}

function mockFetchSequence(...payloads: unknown[]) {
  const queuedPayloads = [...payloads];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    void init;
    if (url.startsWith("/api/admin/benchmarks/value-overlap")) {
      return createJsonResponse({ conflictCount: 0, overlapCount: 0 });
    }
    return createJsonResponse(queuedPayloads.shift() ?? {});
  });

  const globalFetchWrapper = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;

    if (url === "/api/admin/benchmarks/preview-value-overlap") {
      return createJsonResponse({ stats: [] });
    }

    // 编辑后的库内重复刷新是独立的异步请求，默认短路为「未执行检查」，
    // 避免消耗按调用顺序排队的预览/导入响应，也不改变已有重复标记。
    if (url === "/api/admin/import-csv/check-duplicates") {
      return createJsonResponse({ checked: false, rows: [], duplicateCount: 0, warnings: [] });
    }

    return fetchMock(url, init);
  };

  vi.stubGlobal("fetch", globalFetchWrapper);
  return fetchMock;
}

function buildProps(): AdminConsoleProps {
  return {
    providers: [
      { id: 1, name: "OpenAI", slug: "openai" },
      { id: 2, name: "Google", slug: "google" }
    ],
    models: [
      { id: 1, providerId: 1, modelName: "Model A", canonicalKey: "model-a" },
      { id: 2, providerId: 1, modelName: "Model B", canonicalKey: "model-b" }
    ],
    benchmarks: [
      { id: 11, benchmarkName: "Bench-1", benchmarkType: "Type-A", modalities: ["Text"] },
      { id: 12, benchmarkName: "Bench-2", benchmarkType: "Type-B", modalities: ["Vision"] }
    ],
    sourceOptions: ["text:sample"],
    mergedRecords: [],
    initialSettings: {}
  };
}

function buildPropsWithDisplayName(): AdminConsoleProps {
  return {
    ...buildProps(),
    providers: [
      { id: 1, name: "OpenAI", slug: "openai", config: { displayName: "OpenAI Official" } },
      { id: 2, name: "Google", slug: "google" }
    ],
    models: [
      { id: 1, providerId: 1, modelName: "GPT-4.1", canonicalKey: "gpt-41" },
      { id: 2, providerId: 1, modelName: "Model B", canonicalKey: "model-b" }
    ]
  };
}

function buildPropsWithDisplayNameAndPrefixRule(): AdminConsoleProps {
  return {
    ...buildPropsWithDisplayName(),
    providers: [
      {
        id: 1,
        name: "OpenAI",
        slug: "openai",
        config: {
          displayName: "OpenAI Official",
          prefixRules: [{ prefix: "gpt", enabled: true }]
        }
      },
      { id: 2, name: "Google", slug: "google" }
    ]
  };
}

function buildParamsRow(overrides: Partial<ModelParamsRow> = {}): ModelParamsRow {
  return {
    modelId: 1,
    modelName: "Model A",
    providerName: "OpenAI",
    modelCreatedAt: "2026-05-26T00:00:00.000Z",
    totalParamsB: null,
    activatedParamsB: null,
    isEstimated: false,
    note: null,
    suggestion: null,
    ...overrides
  };
}

function buildPriceRow(overrides: Partial<ModelPricingRow> = {}): ModelPricingRow {
  return {
    modelId: 1,
    modelName: "Model A",
    modelCreatedAt: "2026-05-26T00:00:00.000Z",
    providerName: "OpenAI",
    source: "models.dev",
    sourceProviderId: "openai",
    sourceProviderName: "OpenAI",
    sourceModelId: "model-a",
    sourceModelName: "Model A",
    releaseDate: null,
    inputCost: 1,
    outputCost: 2,
    reasoningCost: null,
    cacheReadCost: 0.1,
    cacheWriteCost: null,
    inputAudioCost: null,
    outputAudioCost: null,
    currency: "USD",
    unit: "per_1m_tokens",
    matchConfidence: 100,
    matchStatus: "matched",
    manualOverride: false,
    note: null,
    lastSyncedAt: null,
    updatedAt: "2026-05-26T00:00:00.000Z",
    ...overrides
  };
}

async function fillCsvText(user: ReturnType<typeof userEvent.setup>, value: string) {
  const textarea = document.querySelector("textarea") as HTMLTextAreaElement | null;
  if (!textarea) {
    throw new Error("CSV textarea not found");
  }

  await user.clear(textarea);
  await user.type(textarea, value);
}

async function triggerPreview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "预览导入结果" }));
}

async function findMatrixPreviewTable() {
  const matrixHeading = await screen.findByRole("heading", { name: "矩阵预览（可编辑）" });
  const matrixContainer = matrixHeading.parentElement;
  if (!matrixContainer) {
    throw new Error("Matrix preview container not found");
  }

  const matrixTable = matrixContainer.querySelector("table") as HTMLTableElement | null;
  if (!matrixTable) {
    throw new Error("Matrix preview table not found");
  }

  return matrixTable;
}

async function openMergeTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("tab", { name: "实体去重" }));
}

function buildDuplicateDetectionResponse() {
  return {
    generatedAt: "2026-04-09T12:34:56.000Z",
    modelCandidates: [
      {
        sourceId: 1,
        sourceName: "Model A",
        sourceProviderName: "OpenAI",
        sourceValueCount: 10,
        targetId: 2,
        targetName: "Model B",
        targetProviderName: "OpenAI",
        targetValueCount: 12,
        confidence: "high",
        similarity: 0.98,
        characterRepeatScore: 0.97,
        reasons: ["normalized-name-equal"]
      }
    ],
    benchmarkCandidates: [
      {
        sourceId: 11,
        sourceName: "Bench-1",
        sourceType: "Type-A",
        sourceSourceSummary: "text:old-source",
        sourceValueCount: 8,
        targetId: 12,
        targetName: "Bench-2",
        targetType: "Type-B",
        targetSourceSummary: "text:new-source",
        targetValueCount: 13,
        confidence: "medium",
        similarity: 0.93,
        characterRepeatScore: 0.92,
        reasons: ["char-similarity-0.930"]
      }
    ]
  };
}

if (typeof Element !== "undefined") {
  const elementPrototype = Element.prototype as unknown as Record<string, unknown>;
  const hasScrollIntoView = typeof Reflect.get(elementPrototype, "scrollIntoView") === "function";

  if (!hasScrollIntoView) {
    Object.defineProperty(elementPrototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: () => {}
    });
  }
}

describe("AdminConsole text import", () => {
  test("价格管理在空结果已加载后不应因重复切换标签再次请求", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({ prices: [] });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled();
    });

    await user.click(screen.getByRole("tab", { name: "导入中心" }));
    await user.click(screen.getByRole("tab", { name: "价格管理" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  test("价格管理状态筛选应响应未保存的手动覆盖草稿", async () => {
    const user = userEvent.setup();
    mockFetchSequence({
      prices: [
        buildPriceRow({ modelId: 1, modelName: "Auto Model", sourceModelId: "auto-model", manualOverride: false, matchStatus: "matched" }),
        buildPriceRow({ modelId: 2, modelName: "Manual Model", sourceModelId: "manual-model", manualOverride: true, matchStatus: "manual" })
      ]
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));
    expect(await screen.findByText("Auto Model")).toBeInTheDocument();
    expect(screen.getByText("Manual Model")).toBeInTheDocument();

    const statusFilter = screen.getByDisplayValue("全部");
    await user.selectOptions(statusFilter, "matched");
    expect(screen.getByText("Auto Model")).toBeInTheDocument();
    expect(screen.queryByText("Manual Model")).not.toBeInTheDocument();

    const autoRow = screen.getByText("Auto Model").closest("tr");
    if (!autoRow) throw new Error("Auto Model row not found");
    await user.click(within(autoRow).getByRole("checkbox"));
    await waitFor(() => {
      expect(screen.queryByText("Auto Model")).not.toBeInTheDocument();
    });

    await user.selectOptions(statusFilter, "manual");
    expect(await screen.findByText("Auto Model")).toBeInTheDocument();
    expect(screen.getByText("Manual Model")).toBeInTheDocument();

    const manualRow = screen.getByText("Manual Model").closest("tr");
    if (!manualRow) throw new Error("Manual Model row not found");
    await user.click(within(manualRow).getByRole("checkbox"));
    await waitFor(() => {
      expect(screen.queryByText("Manual Model")).not.toBeInTheDocument();
    });

    await user.selectOptions(statusFilter, "matched");
    expect(await screen.findByText("Manual Model")).toBeInTheDocument();
    expect(screen.queryByText("Auto Model")).not.toBeInTheDocument();
  });

  test("价格管理列表前端按模型添加时间（modelCreatedAt）倒序显示", async () => {
    const user = userEvent.setup();
    mockFetchSequence({
      prices: [
        buildPriceRow({
          modelId: 1,
          modelName: "A Older Model",
          modelCreatedAt: "2026-05-01T00:00:00.000Z",
          // 注意：该模型的价格最近刚刚更新，但它仍应排在后面，因为模型本身是较早添加的
          updatedAt: "2026-06-01T00:00:00.000Z"
        }),
        buildPriceRow({
          modelId: 2,
          modelName: "B Newer Model",
          modelCreatedAt: "2026-05-03T00:00:00.000Z",
          updatedAt: "2026-05-03T00:00:00.000Z"
        })
      ]
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));
    expect(await screen.findByText("B Newer Model")).toBeInTheDocument();

    const modelCells = screen.getAllByRole("cell").filter((cell) => /Model/.test(cell.textContent ?? ""));
    expect(modelCells.map((cell) => cell.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("B Newer Model"), expect.stringContaining("A Older Model")]));
    // B Newer Model 的 modelCreatedAt 更晚，应排在第一位（即使 A Older Model 的 updatedAt 更新）
    expect(modelCells[0]).toHaveTextContent("B Newer Model");
  });

  test("价格管理修改价格后保存应自动开启手动覆盖", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({ prices: [buildPriceRow({ modelId: 1, modelName: "Model A", inputCost: 1 })] });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));
    expect(await screen.findByText("Model A")).toBeInTheDocument();

    const row = screen.getByText("Model A").closest("tr");
    if (!row) throw new Error("Model A row not found");

    const manualOverrideCheckbox = within(row).getByRole("checkbox");
    expect(manualOverrideCheckbox).not.toBeChecked();

    const inputCost = within(row).getByPlaceholderText("$1");
    await user.clear(inputCost);
    await user.type(inputCost, "1.5");

    expect(manualOverrideCheckbox).toBeChecked();

    await user.click(within(row).getByRole("button", { name: /保存/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/model-prices",
        expect.objectContaining({
          method: "PATCH",
          body: expect.any(String)
        })
      );
    });

    const patchCall = fetchMock.mock.calls.find(([input, init]) => input === "/api/admin/model-prices" && init?.method === "PATCH");
    expect(patchCall).toBeDefined();
    expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual(
      expect.objectContaining({
        modelId: 1,
        inputCost: 1.5,
        manualOverride: true,
        matchStatus: "manual"
      })
    );
  });

  test("价格管理保存时应拒绝部分数字字符串", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({ prices: [buildPriceRow({ modelId: 1, modelName: "Model A", inputCost: 1 })] });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));
    expect(await screen.findByText("Model A")).toBeInTheDocument();

    const row = screen.getByText("Model A").closest("tr");
    if (!row) throw new Error("Model A row not found");

    const inputCost = within(row).getByPlaceholderText("$1");
    await user.clear(inputCost);
    await user.type(inputCost, "1abc");
    await user.click(within(row).getByRole("button", { name: /保存/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  test("矩阵预览表头显示 Benchmark/Type 计数", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 3,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "71.2",
          valueNum: 71.2,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 3,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-2",
          benchmarkType: "Type-B",
          rawValue: "80.3",
          valueNum: 80.3,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const matrixHeaders = within(matrixTable).getAllByRole("columnheader");

    const benchmarkHeader = matrixHeaders[1];
    expect(benchmarkHeader).toHaveTextContent("Benchmark");
    expect(benchmarkHeader).toHaveTextContent("(2)");
    expect(benchmarkHeader).not.toHaveTextContent("Benchmark 2");

    const typeHeader = matrixHeaders[2];
    expect(typeHeader).toHaveTextContent("Type");
    expect(typeHeader).toHaveTextContent("(2)");
    expect(typeHeader).not.toHaveTextContent("Type 2");
  });

  test("矩阵预览表头可统一修改全部模态", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-A",
          benchmarkType: "Type-A",
          modalities: ["Text"],
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-B",
          benchmarkType: "Type-B",
          modalities: ["Text"],
          rawValue: "80.2",
          valueNum: 80.2,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 2,
      skipped: 0,
      inserted: 2,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const headerDropdown = matrixTable.querySelector(
      'thead details[data-modality-dropdown="true"]'
    ) as HTMLDetailsElement | null;
    if (!headerDropdown) {
      throw new Error("Header modality dropdown not found");
    }

    headerDropdown.setAttribute("open", "");
    const visionCheckbox = within(headerDropdown).getByRole("checkbox", { name: "Vision" });
    await user.click(visionCheckbox);

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => call[0] === "/api/admin/import-csv")).toBe(true);
    });

    const importCalls = fetchMock.mock.calls.filter((call) => call[0] === "/api/admin/import-csv");
    expect(importCalls).toHaveLength(1);
    const importPayload = JSON.parse(((importCalls[0][1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(importPayload.csvText).toContain("Bench-A,Type-A,");
    expect(importPayload.csvText).toContain("Bench-B,Type-B,");
    expect(importPayload.csvText).toMatch(/Bench-A,Type-A,[^\n]*Vision/);
    expect(importPayload.csvText).toMatch(/Bench-B,Type-B,[^\n]*Vision/);
  });

  test("首次修改非 General type 的模态只同步同 type 的 Text benchmark", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 4,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "SameType-A",
          benchmarkType: "Vision",
          modalities: ["Vision"],
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "SameType-B",
          benchmarkType: "Vision",
          modalities: ["Text"],
          rawValue: "71.2",
          valueNum: 71.2,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 3,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "SameType-C",
          benchmarkType: "Vision",
          modalities: ["Vision"],
          rawValue: "72.3",
          valueNum: 72.3,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 4,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "OtherType",
          benchmarkType: "Audio",
          modalities: ["Text"],
          rawValue: "80.3",
          valueNum: 80.3,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 4,
      skipped: 0,
      inserted: 4,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const sameTypeInput = within(matrixTable).getByDisplayValue("SameType-A") as HTMLInputElement;
    const sameTypeRow = sameTypeInput.closest("tr");
    if (!sameTypeRow) {
      throw new Error("SameType-A row not found");
    }

    const rowDropdown = sameTypeRow.querySelector(
      'details[data-modality-dropdown="true"]'
    ) as HTMLDetailsElement | null;
    if (!rowDropdown) {
      throw new Error("Row modality dropdown not found");
    }

    rowDropdown.setAttribute("open", "");
    const audioCheckbox = within(rowDropdown).getByRole("checkbox", { name: "Audio" });
    await user.click(audioCheckbox);

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => call[0] === "/api/admin/import-csv")).toBe(true);
    });

    const importCalls = fetchMock.mock.calls.filter((call) => call[0] === "/api/admin/import-csv");
    expect(importCalls).toHaveLength(1);
    const importPayload = JSON.parse(((importCalls[0][1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(importPayload.csvText).toMatch(/SameType-A,Vision,[^\n]*,"Vision,Audio",/);
    expect(importPayload.csvText).toMatch(/SameType-B,Vision,[^\n]*,"Vision,Audio",/);
    expect(importPayload.csvText).toMatch(/SameType-C,Vision,[^\n]*,,Vision,/);
    expect(importPayload.csvText).toMatch(/OtherType,Audio,[^\n]*,,Text,/);
  });

  test("首次修改 General type 的模态不会同步其他 General benchmark", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "General-A",
          benchmarkType: "General",
          modalities: ["Text"],
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "General-B",
          benchmarkType: "General",
          modalities: ["Text"],
          rawValue: "71.2",
          valueNum: 71.2,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 2,
      skipped: 0,
      inserted: 2,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const generalInput = within(matrixTable).getByDisplayValue("General-A") as HTMLInputElement;
    const generalRow = generalInput.closest("tr");
    if (!generalRow) {
      throw new Error("General-A row not found");
    }

    const rowDropdown = generalRow.querySelector(
      'details[data-modality-dropdown="true"]'
    ) as HTMLDetailsElement | null;
    if (!rowDropdown) {
      throw new Error("Row modality dropdown not found");
    }

    rowDropdown.setAttribute("open", "");
    const visionCheckbox = within(rowDropdown).getByRole("checkbox", { name: "Vision" });
    await user.click(visionCheckbox);

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => call[0] === "/api/admin/import-csv")).toBe(true);
    });

    const importCalls = fetchMock.mock.calls.filter((call) => call[0] === "/api/admin/import-csv");
    expect(importCalls).toHaveLength(1);
    const importPayload = JSON.parse(((importCalls[0][1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(importPayload.csvText).toMatch(/General-A,General,[^\n]*Vision/);
    expect(importPayload.csvText).toMatch(/General-B,General,[^\n]*Text/);
    expect(importPayload.csvText).not.toMatch(/General-B,General,[^\n]*Vision/);
  });

  test("导入 >100 数值且缺少同名 Elo benchmark 时高亮告警", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "GDPval-AA",
          benchmarkType: "General",
          rawValue: "1215",
          valueNum: 1215,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("GDPval-AA");
    const benchmarkCell = benchmarkInput.closest("th");

    expect(benchmarkCell).toHaveClass("bg-warning/15");
    expect(benchmarkCell).not.toHaveClass("text-warning-content");
    expect(benchmarkInput).toHaveClass("text-base-content");
    expect(await screen.findByText("检测到 >100 Elo 数值，但库内不存在 GDPval-AA (Elo)")).toBeInTheDocument();
  });

  test("矩阵预览的高亮告警单元格只染色背景，不给输入框文字染色", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 3,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A (Preview)",
          benchmarkName: "HLE with tools",
          benchmarkType: "General",
          rawValue: "50",
          valueNum: 50,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A (Preview)",
          benchmarkName: "GDPval-AA",
          benchmarkType: "General",
          rawValue: "1215",
          valueNum: 1215,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 3,
          providerName: "OpenAI",
          modelName: "Model A (Preview)",
          benchmarkName: "AA-Omniscience v1.1 (Accuracy)",
          benchmarkType: "General",
          rawValue: "60",
          valueNum: 60,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    const props = buildProps();
    props.benchmarks = [
      { id: 1, benchmarkName: "HLE w/ tool", benchmarkType: "General", modalities: ["Text"] }
    ];
    await renderReady(<AdminConsole {...props} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();

    const modelInput = within(matrixTable).getByDisplayValue("Model A (Preview)");
    const modelCell = modelInput.closest("th");
    expect(modelCell).toHaveClass("bg-warning/20");
    expect(modelCell).not.toHaveClass("text-warning-content");
    expect(modelInput).toHaveClass("text-base-content");

    const dangerInput = within(matrixTable).getByDisplayValue("HLE with tools");
    const dangerCell = dangerInput.closest("th");
    expect(dangerCell).toHaveClass("bg-error/15");
    expect(dangerCell).not.toHaveClass("text-error");
    expect(dangerInput).toHaveClass("text-base-content");

    const warnInput = within(matrixTable).getByDisplayValue("GDPval-AA");
    const warnCell = warnInput.closest("th");
    expect(warnCell).toHaveClass("bg-warning/15");
    expect(warnCell).not.toHaveClass("text-warning-content");
    expect(warnInput).toHaveClass("text-base-content");

    const infoInput = within(matrixTable).getByDisplayValue("AA-Omniscience v1.1 (Accuracy)");
    const infoCell = infoInput.closest("th");
    expect(infoCell).toHaveClass("bg-info/15");
    expect(infoCell).not.toHaveClass("text-info-content");
    expect(infoInput).toHaveClass("text-base-content");
  });

  test("可批量把同一注释应用到所有星号数值", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 3,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MathKangaroo",
          benchmarkType: "Math",
          rawValue: "84.4*",
          valueNum: 84.4,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "MathKangaroo",
          benchmarkType: "Math",
          rawValue: "83.1*",
          valueNum: 83.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 3,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "MathKangaroo",
          benchmarkType: "Math",
          rawValue: "82.0",
          valueNum: 82,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const globalInput = await screen.findByPlaceholderText("为全部 * 数值设置同一注释");
    await user.type(globalInput, "data.from.the.technical.report.");
    await user.click(screen.getByRole("button", { name: "应用到全部 *" }));

    const starInputs = screen.getAllByPlaceholderText("可选补充注释");
    expect(starInputs).toHaveLength(2);
    expect(starInputs[0]).toHaveValue("data.from.the.technical.report.");
    expect(starInputs[1]).toHaveValue("data.from.the.technical.report.");
  });

  test("星号注释输入支持句号并写入历史下拉", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MathKangaroo",
          benchmarkType: "Math",
          rawValue: "84.4*",
          valueNum: 84.4,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const starInput = (await screen.findAllByPlaceholderText("可选补充注释"))[0];
    await user.clear(starInput);
    await user.type(starInput, "v1.2.3.");
    await user.tab();

    expect(starInput).toHaveValue("v1.2.3.");

    const historyOption = document.querySelector(
      '#star-note-history-options option[value="v1.2.3."]'
    );
    expect(historyOption).not.toBeNull();
  });

  test("预览返回 warningCount 时展示解析警告提示", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 2,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    expect(await screen.findByText(/检测到 2 条解析警告/)).toBeInTheDocument();
  });

  test("文本预览存在非数值模型值时用错误弹窗展示详情", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "matrix-table",
      total: 2,
      skipped: 0,
      warningCount: 1,
      warnings: [
        {
          type: "non-numeric-import-value",
          rowNumber: 2,
          modelName: "M1",
          benchmarkName: "BrokenBench",
          benchmarkType: "General",
          rawValue: "text-only)",
          reason: "模型列解析到非数值内容，可能是表格分列错位或原始值格式不受支持",
          action: "请在预览表中核对该行，修正表格分隔/引号或编辑 Raw 值后再导入"
        }
      ],
      previewRows: [
        {
          rowNumber: 2,
          providerName: "Unknown",
          modelName: "M1",
          benchmarkName: "BrokenBench",
          benchmarkType: "General",
          rawValue: "text-only)",
          valueNum: null,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: false
        },
        {
          rowNumber: 2,
          providerName: "Unknown",
          modelName: "M2",
          benchmarkName: "BrokenBench",
          benchmarkType: "General",
          rawValue: "45.3",
          valueNum: 45.3,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    expect(await screen.findByText(/检测到 1 条解析警告/)).toBeInTheDocument();
    expect(await screen.findByText(/模型 M1/)).toBeInTheDocument();
    expect(screen.getByText(/模型列解析到非数值内容/)).toBeInTheDocument();
    expect(screen.getByText(/修正表格分隔\/引号或编辑 Raw 值后再导入/)).toBeInTheDocument();
  });

  test("导入返回 warningCount 时展示自动处理提示", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 1,
      warnings: [{ reason: "demo" }]
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);
    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    expect(await screen.findByText(/已自动处理 1 条解析警告/)).toBeInTheDocument();
  });

  test("预览存在 mixed-magnitude-import-value 时提示需人工核对而非自动修正", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "matrix-table",
      total: 2,
      skipped: 0,
      warningCount: 1,
      warnings: [
        {
          type: "mixed-magnitude-import-value",
          rowNumbers: [2],
          benchmarkName: "Total estimated bounty",
          benchmarkType: "general",
          source: "unit-test",
          magnitudeModels: ["M1"],
          bareModels: ["M2"],
          reason: "同一指标内既有带量级后缀的数值，也有不带后缀的裸值（带后缀：M1；裸值：M2）",
          action: "请人工核对这些行的原始单位；导入不会自动修正"
        }
      ],
      previewRows: [
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "M1",
          benchmarkName: "Total estimated bounty",
          benchmarkType: "general",
          rawValue: "$1.2M",
          valueNum: 1200000,
          valueNum2: null,
          valueNote: null,
          source: "unit-test",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "M2",
          benchmarkName: "Total estimated bounty",
          benchmarkType: "general",
          rawValue: "$1.2",
          valueNum: 1.2,
          valueNum2: null,
          valueNote: null,
          source: "unit-test",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    expect(await screen.findByText(/检测到 1 条解析警告（需人工核对，导入不会自动修正）/)).toBeInTheDocument();
    expect(screen.queryByText(/导入时会自动清洗\/修正/)).not.toBeInTheDocument();
    expect(screen.getByText(/来源 unit-test/)).toBeInTheDocument();
  });

  test("导入存在 mixed-magnitude-import-value 与自动处理警告并存时分别提示", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "matrix-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "M1",
          benchmarkName: "Total estimated bounty",
          benchmarkType: "general",
          rawValue: "$1.2M",
          valueNum: 1200000,
          valueNum2: null,
          valueNote: null,
          source: "unit-test",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 2,
      warnings: [
        {
          type: "unsupported-special-symbol",
          rowNumber: 2,
          benchmarkName: "Total estimated bounty",
          reason: "已移除特殊符号"
        },
        {
          type: "mixed-magnitude-import-value",
          rowNumbers: [2],
          benchmarkName: "Total estimated bounty",
          reason: "同一指标内既有带量级后缀的数值，也有不带后缀的裸值",
          action: "请人工核对这些行的原始单位"
        }
      ]
    };

    mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);
    await user.click(screen.getByRole("button", { name: "执行导入" }));

    expect(
      await screen.findByText(/检测到 2 条解析警告（已自动处理 1 条，另有 1 条未自动修正，请人工核对）/)
    ).toBeInTheDocument();
  });

  test("直接导入仅返回 mixed-magnitude-import-value 时不提示已自动处理", async () => {
    const user = userEvent.setup();

    const importResponse = {
      format: "matrix-table",
      total: 2,
      skipped: 0,
      inserted: 2,
      warningCount: 1,
      warnings: [
        {
          type: "mixed-magnitude-import-value",
          rowNumbers: [2],
          benchmarkName: "Total estimated bounty",
          reason: "同一指标内既有带量级后缀的数值，也有不带后缀的裸值",
          action: "请人工核对这些行的原始单位"
        }
      ]
    };

    mockFetchSequence(importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await user.type(
      screen.getByPlaceholderText("source（可选，指明该 benchmark 数据来源）"),
      "unit-test"
    );
    await fillCsvText(user, "Benchmark\tM1\tM2\nTotal estimated bounty\t$1.2M\t$1.2");
    await user.click(screen.getByRole("button", { name: "执行导入" }));
    await user.click(await screen.findByRole("button", { name: "仍然导入" }));

    expect(
      await screen.findByText(/存在 1 条需人工核对的解析警告（未自动修正，请人工核对）/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/已自动处理 1 条解析警告/)).not.toBeInTheDocument();
  });

  test("同名 benchmark 导入时保留导入 type 与 modality", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-New",
          modalities: ["Vision"],
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);
    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => input === "/api/admin/import-csv")).toBe(true);
    });

    const importCalls = fetchMock.mock.calls.filter(([input]) => input === "/api/admin/import-csv");
    expect(importCalls).toHaveLength(1);
    const importCsvCall = importCalls[0];
    const importPayload = JSON.parse(((importCsvCall[1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(importPayload.csvText).toContain("Bench-1,Type-New");
    expect(importPayload.csvText).toContain("Vision");
    expect(importPayload.csvText).not.toContain("Bench-1,Type-A");
  });

  test("未提供 type 的行会写入 benchmark_type_provided=0", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "matrix-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "General",
          benchmarkTypeProvided: false,
          modalities: ["Text"],
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);
    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => call[0] === "/api/admin/import-csv")).toBe(true);
    });

    const importCalls = fetchMock.mock.calls.filter((call) => call[0] === "/api/admin/import-csv");
    expect(importCalls).toHaveLength(1);
    const importCsvCall = importCalls[0];
    const importPayload = JSON.parse(((importCsvCall[1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(importPayload.csvText).toContain("Bench-1,General,0");
  });

  test("星号值支持 *:// 语法并自动回填注释输入", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MathKangaroo",
          benchmarkType: "Math",
          rawValue: "84.4*://https://paper.example/alpha",
          valueNum: 84.4,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const starInput = (await screen.findAllByPlaceholderText("可选补充注释"))[0];
    expect(starInput).toHaveValue("https://paper.example/alpha");
  });

  test("成对数值在同 benchmark 下可自动补齐注释", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MultiTask",
          benchmarkType: "General",
          rawValue: "70 / 80",
          valueNum: 70,
          valueNum2: 80,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "MultiTask",
          benchmarkType: "General",
          rawValue: "71/81",
          valueNum: 71,
          valueNum2: 81,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const pairInputs = Array.from(
      document.querySelectorAll('input[list="pair-note-history-options"]')
    ) as HTMLInputElement[];
    expect(pairInputs).toHaveLength(2);

    await user.clear(pairInputs[0]);
    await user.type(pairInputs[0], "paired.note.");
    await user.tab();

    await waitFor(() => {
      expect(pairInputs[1]).toHaveValue("paired.note.");
    });
  });

  test("执行导入时会把星号注释重组回 value_raw", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MathKangaroo",
          benchmarkType: "Math",
          rawValue: "84.4*",
          valueNum: 84.4,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const starInput = (await screen.findAllByPlaceholderText("可选补充注释"))[0];
    await user.clear(starInput);
    await user.type(starInput, "manual.note");

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(secondPayload.csvText).toContain("84.4* manual.note");
  });

  test("执行导入时会把成对值注释重组回 value_raw", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MultiTask",
          benchmarkType: "General",
          rawValue: "70/80",
          valueNum: 70,
          valueNum2: 80,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const pairInput = document.querySelector(
      'input[list="pair-note-history-options"]'
    ) as HTMLInputElement | null;
    if (!pairInput) {
      throw new Error("Pair note input not found");
    }

    await user.clear(pairInput);
    await user.type(pairInput, "paired.note");
    await user.tab();

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(secondPayload.csvText).toContain("70 / 80 paired.note");
  });

  test("原始成对星号标记不是注释，清空备注后导入仍保留星号", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MultiTask",
          benchmarkType: "General",
          rawValue: "70/80*",
          valueNum: 70,
          valueNum2: 80,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const pairInput = document.querySelector(
      'input[list="pair-note-history-options"]'
    ) as HTMLInputElement | null;
    if (!pairInput) {
      throw new Error("Pair note input not found");
    }

    expect(pairInput).toHaveValue("");

    await user.clear(pairInput);
    await user.tab();

    await waitFor(() => {
      expect(pairInput).toHaveValue("");
    });

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      rows?: Array<{ rawValue: string; valueNote: string | null }>;
    };

    expect(secondPayload.rows?.[0]).toMatchObject({
      rawValue: "70 / 80*",
      valueNote: null
    });
  });

  test("矩阵 Model 输入编辑时保持焦点，失焦后才提交重命名", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "71.2",
          valueNum: 71.2,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 2,
      skipped: 0,
      inserted: 2,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const modelInput = within(matrixTable).getByDisplayValue("Model A") as HTMLInputElement;

    await user.click(modelInput);
    await user.type(modelInput, " Prime");

    expect(modelInput).toHaveFocus();
    expect(modelInput).toHaveValue("Model A Prime");

    await user.tab();

    await waitFor(() => {
      expect(screen.getByDisplayValue("Model A Prime")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(secondPayload.csvText).toContain("Model A Prime");
  });

  test("矩阵 Model 输入可展开库内前缀候选并覆盖预览", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "Qwen",
          modelName: "qwen3.6-3b",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    const props = buildProps();
    props.models = [
      ...props.models,
      { id: 3, providerId: 1, modelName: "qwen3.6-3b-1b", canonicalKey: "qwen3.6-3b-1b" }
    ];

    await renderReady(<AdminConsole {...props} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const modelInput = within(matrixTable).getByDisplayValue("qwen3.6-3b") as HTMLInputElement;

    await user.click(modelInput);

    const candidate = await screen.findByRole("option", {
      name: /qwen3\.6-3b-1b \[3\]/
    });
    await user.click(candidate);

    await waitFor(() => {
      expect(screen.getByDisplayValue("qwen3.6-3b-1b")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(secondPayload.csvText).toContain("qwen3.6-3b-1b");
  });

  test("矩阵 Model 输入可匹配去掉括号后缀后的库内候选", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "Qwen",
          modelName: "Qwen3.5-4B (Thinking)",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const props = buildProps();
    props.models = [
      ...props.models,
      { id: 3, providerId: 1, modelName: "Qwen3.5-4B", canonicalKey: "qwen3.5-4b" }
    ];

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...props} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const modelInput = within(matrixTable).getByDisplayValue("Qwen3.5-4B (Thinking)");

    await user.click(modelInput);

    expect(await screen.findByRole("option", { name: /Qwen3\.5-4B \[3\]/ })).toBeInTheDocument();
  });

  test("矩阵 Benchmark 输入编辑时保持焦点，失焦后才提交重命名", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "Bench-2",
          benchmarkType: "Type-B",
          rawValue: "71.2",
          valueNum: 71.2,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 2,
      skipped: 0,
      inserted: 2,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("Bench-1") as HTMLInputElement;

    await user.click(benchmarkInput);
    await user.type(benchmarkInput, "-Renamed");

    expect(benchmarkInput).toHaveFocus();
    expect(benchmarkInput).toHaveValue("Bench-1-Renamed");

    await user.tab();

    await waitFor(() => {
      expect(screen.getByDisplayValue("Bench-1-Renamed")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(secondPayload.csvText).toContain("Bench-1-Renamed");
  });

  test("矩阵预览中的重复嫌疑 benchmark 下拉候选不应为空", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench 1",
          benchmarkType: "Type-C",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("Bench 1") as HTMLInputElement;
    const benchmarkRow = benchmarkInput.closest("tr");
    if (!benchmarkRow) {
      throw new Error("Benchmark row not found");
    }

    await user.click(benchmarkInput);

    const optionButton = screen.getByRole("option", {
      name: /Bench-1 \[Type-A\] \[11\]/
    });

    expect(optionButton).toBeInTheDocument();
  });

  test("再次导入已合并 benchmark 时矩阵预览显示绿点且下拉展示 A -> B", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "A",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(
      <AdminConsole
        {...buildProps()}
        mergedRecords={[
          {
            entityType: "benchmark",
            sourceId: 99,
            sourceName: "A",
            targetId: 12,
            targetName: "Bench-2 (Type-B)"
          }
        ]}
      />
    );

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("A") as HTMLInputElement;
    const field = benchmarkInput.closest("[data-matrix-benchmark-candidate-container='true']");
    if (!field) {
      throw new Error("Benchmark candidate field not found");
    }

    expect(within(field as HTMLElement).getByTitle("已匹配合并记录：A -> Bench-2")).toBeInTheDocument();

    await user.click(benchmarkInput);

    expect(screen.getByRole("option", {
      name: /A -> Bench-2 \[12\]/
    })).toBeInTheDocument();
  });

  test("再次导入已合并 model 时矩阵预览显示绿点且下拉展示 A -> B", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model-Old",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(
      <AdminConsole
        {...buildProps()}
        mergedRecords={[
          {
            entityType: "model",
            sourceId: 99,
            sourceName: "Model-Old",
            targetId: 2,
            targetName: "Model B (OpenAI)"
          }
        ]}
      />
    );

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const modelInput = within(matrixTable).getByDisplayValue("Model-Old") as HTMLInputElement;
    const field = modelInput.closest("[data-matrix-model-candidate-container='true']");
    if (!field) {
      throw new Error("Model candidate field not found");
    }

    expect(within(field as HTMLElement).getByTitle("已匹配合并记录：Model-Old -> Model B")).toBeInTheDocument();

    await user.click(modelInput);

    expect(screen.getByRole("option", {
      name: /Model-Old -> Model B \[2\]/
    })).toBeInTheDocument();
  });

  test("矩阵预览中的重复嫌疑 benchmark 候选显示重复率与冲突数", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench 1",
          benchmarkType: "Type-C",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "Bench 1",
          benchmarkType: "Type-C",
          rawValue: "71.2",
          valueNum: 71.2,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const queuedPayloads: unknown[] = [previewResponse];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      const url = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

      if (url === "/api/admin/benchmarks/preview-value-overlap") {
        return createJsonResponse({
          stats: [
            {
              previewBenchmarkKey: "Bench 1@@Type-C",
              candidateBenchmarkId: 11,
              previewTotal: 2,
              modelOverlapCount: 2,
              exactDuplicateCount: 1,
              conflictCount: 1,
              duplicateRate: 0.5
            }
          ]
        });
      }

      return createJsonResponse(queuedPayloads.shift() ?? {});
    });
    vi.stubGlobal("fetch", fetchMock);

    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("Bench 1") as HTMLInputElement;
    const benchmarkRow = benchmarkInput.closest("tr");
    if (!benchmarkRow) {
      throw new Error("Benchmark row not found");
    }

    await user.click(benchmarkInput);

    expect(await screen.findByText("重复 1/2 (50%) · 重叠 2 · 冲突 1")).toBeInTheDocument();
  });

  test("矩阵预览中的 benchmark 候选无统计返回时也显示默认重复率", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench 1",
          benchmarkType: "Type-C",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const queuedPayloads: unknown[] = [previewResponse];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      const url = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

      if (url === "/api/admin/benchmarks/preview-value-overlap") {
        return createJsonResponse({ stats: [] });
      }

      return createJsonResponse(queuedPayloads.shift() ?? {});
    });
    vi.stubGlobal("fetch", fetchMock);

    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("Bench 1") as HTMLInputElement;

    await user.click(benchmarkInput);

    expect(await screen.findByText("重复 0")).toBeInTheDocument();
  });

  test("在矩阵预览中修改 benchmark 名称后会重新触发重复率检查且不被阻断", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench 1",
          benchmarkType: "Type-C",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const overlapRequests: Array<{ items: unknown[] }> = [];
    const queuedPayloads: unknown[] = [previewResponse];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

      if (url === "/api/admin/benchmarks/preview-value-overlap") {
        if (init?.body) {
          overlapRequests.push(JSON.parse(String(init.body)));
        }
        return createJsonResponse({
          stats: [
            {
              previewBenchmarkKey: "Bench 1@@Type-C",
              candidateBenchmarkId: 11,
              previewTotal: 1,
              modelOverlapCount: 1,
              exactDuplicateCount: 1,
              conflictCount: 0,
              duplicateRate: 1
            },
            {
              previewBenchmarkKey: "Bench 2@@Type-C",
              candidateBenchmarkId: 12,
              previewTotal: 1,
              modelOverlapCount: 1,
              exactDuplicateCount: 1,
              conflictCount: 0,
              duplicateRate: 1
            }
          ]
        });
      }

      return createJsonResponse(queuedPayloads.shift() ?? {});
    });
    vi.stubGlobal("fetch", fetchMock);

    const baseProps = buildProps();
    const benchmark2: BenchmarkOption = {
      id: 12,
      benchmarkName: "Bench 2",
      benchmarkType: "Type-C",
      modalities: ["Text"]
    };

    await renderReady(
      <AdminConsole
        {...baseProps}
        benchmarks={[...baseProps.benchmarks, benchmark2]}
      />
    );

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("Bench 1") as HTMLInputElement;

    await user.click(benchmarkInput);
    expect(await screen.findByText("重复 1/1 (100%)")).toBeInTheDocument();

    await user.clear(benchmarkInput);
    await user.type(benchmarkInput, "Bench 2");
    fireEvent.blur(benchmarkInput);

    await waitFor(() => {
      expect(overlapRequests.length).toBeGreaterThanOrEqual(2);
      const latestPayload = overlapRequests[overlapRequests.length - 1];
      expect(JSON.stringify(latestPayload)).toContain("Bench 2");
    });
  });

  test("矩阵预览匹配到库内 benchmark 时，重复条目 >0 显示绿点，重复条目为 0 显示黄点", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-2",
          benchmarkType: "Type-B",
          rawValue: "80.5",
          valueNum: 80.5,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const queuedPayloads: unknown[] = [previewResponse];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

      if (url === "/api/admin/benchmarks/preview-value-overlap") {
        return createJsonResponse({
          stats: [
            {
              previewBenchmarkKey: "Bench-1@@Type-A",
              candidateBenchmarkId: 11,
              previewTotal: 1,
              modelOverlapCount: 1,
              exactDuplicateCount: 1,
              conflictCount: 0,
              duplicateRate: 1
            },
            {
              previewBenchmarkKey: "Bench-2@@Type-B",
              candidateBenchmarkId: 12,
              previewTotal: 1,
              modelOverlapCount: 1,
              exactDuplicateCount: 0,
              conflictCount: 1,
              duplicateRate: 0
            }
          ]
        });
      }

      if (url === "/api/admin/import-csv/check-duplicates") {
        return createJsonResponse({ checked: false, rows: [], duplicateCount: 0, warnings: [] });
      }

      return createJsonResponse(queuedPayloads.shift() ?? {});
    });
    vi.stubGlobal("fetch", fetchMock);

    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const bench1Field = within(matrixTable)
      .getByDisplayValue("Bench-1")
      .closest("[data-matrix-benchmark-candidate-container='true']") as HTMLElement;
    const bench2Field = within(matrixTable)
      .getByDisplayValue("Bench-2")
      .closest("[data-matrix-benchmark-candidate-container='true']") as HTMLElement;

    await waitFor(() => {
      const bench2Dot = within(bench2Field).getByTitle("已匹配库内同名 benchmark（重复条目为 0）");
      expect(bench2Dot).toHaveClass("bg-warning/80");
      expect(bench2Dot).not.toHaveClass("bg-success/80");
    });

    const bench1Dot = within(bench1Field).getByTitle("已匹配库内同名 benchmark");
    expect(bench1Dot).toHaveClass("bg-success/80");
    expect(bench1Dot).not.toHaveClass("bg-warning/80");
  });

  test("矩阵预览匹配到同名的不同 benchmarkType 时，按对应 benchmark 的重复条目数显示绿点或黄点", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-B",
          rawValue: "80.5",
          valueNum: 80.5,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const queuedPayloads: unknown[] = [previewResponse];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

      if (url === "/api/admin/benchmarks/preview-value-overlap") {
        return createJsonResponse({
          stats: [
            {
              previewBenchmarkKey: "Bench-1@@Type-A",
              candidateBenchmarkId: 11,
              previewTotal: 1,
              modelOverlapCount: 1,
              exactDuplicateCount: 1,
              conflictCount: 0,
              duplicateRate: 1
            },
            {
              previewBenchmarkKey: "Bench-1@@Type-A",
              candidateBenchmarkId: 13,
              previewTotal: 1,
              modelOverlapCount: 0,
              exactDuplicateCount: 0,
              conflictCount: 0,
              duplicateRate: 0
            },
            {
              previewBenchmarkKey: "Bench-1@@Type-B",
              candidateBenchmarkId: 11,
              previewTotal: 1,
              modelOverlapCount: 1,
              exactDuplicateCount: 1,
              conflictCount: 0,
              duplicateRate: 1
            }
          ]
        });
      }

      if (url === "/api/admin/import-csv/check-duplicates") {
        return createJsonResponse({ checked: false, rows: [], duplicateCount: 0, warnings: [] });
      }

      return createJsonResponse(queuedPayloads.shift() ?? {});
    });
    vi.stubGlobal("fetch", fetchMock);

    const baseProps = buildProps();
    await renderReady(
      <AdminConsole
        {...baseProps}
        benchmarks={[
          ...baseProps.benchmarks,
          { id: 13, benchmarkName: "Bench-1", benchmarkType: "Type-B", modalities: ["Text"] }
        ]}
      />
    );

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchInputs = within(matrixTable).getAllByDisplayValue("Bench-1");
    const typeAField = benchInputs[0].closest("[data-matrix-benchmark-candidate-container='true']") as HTMLElement;
    const typeBField = benchInputs[1].closest("[data-matrix-benchmark-candidate-container='true']") as HTMLElement;

    await waitFor(() => {
      const typeBDot = within(typeBField).getByTitle("已匹配库内同名 benchmark（重复条目为 0）");
      expect(typeBDot).toHaveClass("bg-warning/80");
    });

    const typeADot = within(typeAField).getByTitle("已匹配库内同名 benchmark");
    expect(typeADot).toHaveClass("bg-success/80");
  });

  test("重复率计算失败后，输入框失焦再点击会重新查询并更新重复率", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench 1",
          benchmarkType: "Type-C",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "Bench 1",
          benchmarkType: "Type-C",
          rawValue: "71.2",
          valueNum: 71.2,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    let overlapCallCount = 0;
    const queuedPayloads: unknown[] = [previewResponse];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

      if (url === "/api/admin/benchmarks/preview-value-overlap") {
        overlapCallCount += 1;
        if (overlapCallCount <= 2) {
          return createJsonResponse({ error: "临时统计失败" }, false, 500);
        }
        return createJsonResponse({
          stats: [
            {
              previewBenchmarkKey: "Bench 1@@Type-C",
              candidateBenchmarkId: 11,
              previewTotal: 2,
              modelOverlapCount: 2,
              exactDuplicateCount: 1,
              conflictCount: 1,
              duplicateRate: 0.5
            }
          ]
        });
      }

      return createJsonResponse(queuedPayloads.shift() ?? {});
    });
    vi.stubGlobal("fetch", fetchMock);

    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("Bench 1") as HTMLInputElement;

    // 首次点击展开候选列表，展示失败提示且不会提前重试
    await user.click(benchmarkInput);
    expect(await screen.findByText("重复率计算失败")).toBeInTheDocument();
    expect(overlapCallCount).toBe(1);

    // 点击外部使输入框失焦，再点击同一输入框，应重新发起查询（第 2 次仍失败）
    await user.click(document.body);
    await user.click(benchmarkInput);
    await waitFor(() => {
      expect(overlapCallCount).toBe(2);
    });
    expect(await screen.findByText("重复率计算失败")).toBeInTheDocument();

    // 再次失焦后点击，应继续重试并在第 3 次成功更新重复率
    fireEvent.blur(benchmarkInput);
    await user.click(benchmarkInput);

    expect(await screen.findByText("重复 1/2 (50%) · 重叠 2 · 冲突 1")).toBeInTheDocument();
    expect(overlapCallCount).toBe(3);

    // 已计算成功后再失焦点击，不应无意义重复请求
    await user.click(document.body);
    await user.click(benchmarkInput);
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    });
    expect(overlapCallCount).toBe(3);
  });

  test("鼠标悬停在有重叠或冲突的候选下拉项时展示明细浮层，且匹配行底色为浅绿", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 3,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench 1",
          benchmarkType: "Type-C",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "Bench 1",
          benchmarkType: "Type-C",
          rawValue: "85.5",
          valueNum: 85.5,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 3,
          providerName: "OpenAI",
          modelName: "Model New",
          benchmarkName: "Bench 1",
          benchmarkType: "Type-C",
          rawValue: "90.0",
          valueNum: 90.0,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const queuedPayloads: unknown[] = [previewResponse];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

      if (url === "/api/admin/benchmarks/preview-value-overlap") {
        return createJsonResponse({
          stats: [
            {
              previewBenchmarkKey: "Bench 1@@Type-C",
              candidateBenchmarkId: 11,
              previewTotal: 3,
              modelOverlapCount: 2,
              exactDuplicateCount: 1,
              conflictCount: 1,
              duplicateRate: 1 / 3,
              details: [
                {
                  modelName: "Model B",
                  dbModelName: "Model-B (DB)",
                  previewRawValue: "85.5",
                  status: "conflict",
                  existingValues: [
                    {
                      valueRaw: "80.0*",
                      source: "blog:2025",
                      valueNote: "5-shot"
                    }
                  ]
                },
                {
                  modelName: "Model A",
                  dbModelName: "Model A",
                  previewRawValue: "70.1",
                  status: "match",
                  existingValues: [
                    {
                      valueRaw: "70.1",
                      source: "paper:2025",
                      valueNote: null
                    }
                  ]
                }
              ]
            },
            {
              previewBenchmarkKey: "Bench 1@@Type-C",
              candidateBenchmarkId: 13,
              previewTotal: 3,
              modelOverlapCount: 0,
              exactDuplicateCount: 0,
              conflictCount: 0,
              duplicateRate: 0
            }
          ]
        });
      }

      return createJsonResponse(queuedPayloads.shift() ?? {});
    });
    vi.stubGlobal("fetch", fetchMock);

    const baseProps = buildProps();
    await renderReady(
      <AdminConsole
        {...baseProps}
        benchmarks={[
          ...baseProps.benchmarks,
          { id: 13, benchmarkName: "Bench-1 Zero", benchmarkType: "Type-C", modalities: ["Text"] }
        ]}
      />
    );

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("Bench 1") as HTMLInputElement;
    await user.click(benchmarkInput);

    const overlapOption = (await screen.findByText(/Bench-1 \[Type-A\] \[11\]/)).closest('[role="option"]') as HTMLElement | null;
    const zeroOption = (await screen.findByText(/Bench-1 Zero \[Type-C\] \[13\]/)).closest('[role="option"]') as HTMLElement | null;
    if (!overlapOption || !zeroOption) {
      throw new Error("Candidate options not found");
    }

    // 悬停在无重叠的候选项上，不应弹出明细浮层
    await user.hover(zeroOption);
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
    });
    expect(document.querySelector('[data-benchmark-overlap-detail-popover="true"]')).toBeNull();

    // 悬停在有重叠/冲突的候选项上，弹出明细浮层
    await user.hover(overlapOption);
    const popover = await screen.findByRole("tooltip", { name: /Bench-1 \[Type-A\] 重叠与冲突明细/ });
    expect(within(popover).getByText("匹配 1")).toBeInTheDocument();
    expect(within(popover).getByText("冲突 1")).toBeInTheDocument();
    expect(within(popover).queryByText(/无库内记录|待新增/)).not.toBeInTheDocument();

    const rows = Array.from(popover.querySelectorAll<HTMLTableRowElement>("tbody tr"));
    expect(rows).toHaveLength(2);
    // 冲突行优先，其次为匹配行，匹配行底色为浅绿
    expect(rows[0]).toHaveAttribute("data-overlap-detail-status", "conflict");
    expect(rows[1]).toHaveAttribute("data-overlap-detail-status", "match");
    expect(rows[1].className).toContain("bg-emerald-500/10");

    expect(within(rows[0]).getByText("Model B")).toBeInTheDocument();
    expect(within(rows[0]).getByText("库内: Model-B (DB)")).toBeInTheDocument();
    expect(within(rows[0]).getByText("85.5")).toBeInTheDocument();
    expect(within(rows[0]).getByText("80.0*")).toBeInTheDocument();
    expect(within(rows[0]).getByText("blog:2025")).toBeInTheDocument();
    expect(within(rows[0]).getByText("(5-shot)")).toBeInTheDocument();

    expect(within(rows[1]).getByText("Model A")).toBeInTheDocument();
    expect(within(rows[1]).getByText("paper:2025")).toBeInTheDocument();

    // 鼠标移入浮层内部仍保持打开；移出后关闭
    await user.hover(popover);
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 160));
    });
    expect(screen.getByRole("tooltip", { name: /Bench-1 \[Type-A\] 重叠与冲突明细/ })).toBeInTheDocument();

    await user.unhover(popover);
    await waitFor(() => {
      expect(document.querySelector('[data-benchmark-overlap-detail-popover="true"]')).toBeNull();
    });
  });

  test.each([
    { importedName: "Bench 1", targetName: "Bench-1", targetId: 11, modalities: ["Vision", "Audio"], expected: '"Vision,Audio"' },
    { importedName: "Bench 2", targetName: "Bench-2", targetId: 12, modalities: ["Text"], expected: "Text" },
    { importedName: "Bench 2", targetName: "Bench-2", targetId: 12, modalities: undefined, expected: "Vision" },
    { importedName: "ARC-AGI v1", targetName: "ARC-AGI-1", targetId: 13, modalities: ["Vision"], expected: "Vision" }
  ])("预览内 benchmark 候选 $importedName → $targetName 保留导入 type，模态为 $expected", async ({ importedName, targetName, targetId, modalities, expected }) => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: importedName,
          benchmarkType: "Professional",
          modalities,
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(
      <AdminConsole
        {...{
          ...buildProps(),
          benchmarks: [
            { id: 11, benchmarkName: "Bench-1", benchmarkType: "Type-A", modalities: ["Text"] },
            { id: 12, benchmarkName: "Bench-2", benchmarkType: "Type-B", modalities: ["Vision"] },
            { id: 14, benchmarkName: "ARC-AGI-2", benchmarkType: "Reasoning", modalities: ["Text"] },
            { id: 13, benchmarkName: "ARC-AGI-1", benchmarkType: "Reasoning", modalities: ["Text"] }
          ]
        }}
      />
    );

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue(importedName);

    await user.click(benchmarkInput);

    const [firstCandidate] = screen.getAllByRole("option");
    expect(firstCandidate).toHaveTextContent(targetName);
    expect(firstCandidate).toHaveTextContent(`[${targetId}]`);
    await user.click(firstCandidate);

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => call[0] === "/api/admin/import-csv")).toBe(true);
    });

    const importCall = fetchMock.mock.calls.find((call) => call[0] === "/api/admin/import-csv");
    const secondPayload = JSON.parse(((importCall?.[1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
    };

    expect(secondPayload.csvText).toContain(`${targetName},Professional,1,1,70.1,,${expected},text:sample`);
  });

  test("在矩阵预览里修改 type 类别（即使未失焦 blur）导入也能正确应用并入库", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench 1",
          benchmarkType: "Professional",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("Bench 1") as HTMLInputElement;
    const benchmarkRow = benchmarkInput.closest("tr");
    if (!benchmarkRow) {
      throw new Error("Benchmark row not found");
    }

    // 找到 type 输入框并修改
    const typeInput = within(benchmarkRow).getByDisplayValue("Professional") as HTMLInputElement;
    await user.clear(typeInput);
    await user.type(typeInput, "NewCategory");

    // 直接点击执行导入按钮
    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => call[0] === "/api/admin/import-csv")).toBe(true);
    });

    const importCall = fetchMock.mock.calls.find((call) => call[0] === "/api/admin/import-csv");
    const payload = JSON.parse(((importCall?.[1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
      rows?: Array<{
        benchmarkName: string;
        benchmarkType: string;
        benchmarkTypeProvided: boolean;
      }>;
    };

    // 验证 csvText 和 rows 中修改后的类别均正确存在
    expect(payload.csvText).toContain("Bench 1,NewCategory");
    expect(payload.rows?.[0]).toMatchObject({
      benchmarkName: "Bench 1",
      benchmarkType: "NewCategory",
      benchmarkTypeProvided: true
    });
  });

  test("重复嫌疑与快捷合并按原始文本顺序展示", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model.B",
          benchmarkName: "Last Exam Beta",
          benchmarkType: "Type-X",
          rawValue: "70.1",
          valueNum: 70.1,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model-A",
          benchmarkName: "Last Exam Alpha",
          benchmarkType: "Type-X",
          rawValue: "71.2",
          valueNum: 71.2,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const benchmarkHeading = await screen.findByRole("heading", { name: "重复嫌疑与快捷合并" });
    const benchmarkSection = benchmarkHeading.parentElement;
    if (!benchmarkSection) {
      throw new Error("benchmark warning section not found");
    }

    const benchmarkNames = Array.from(
      benchmarkSection.querySelectorAll("div.rounded-box.border.p-3 > div.mb-2 > span.font-semibold")
    )
      .map((node) => node.textContent?.trim())
      .filter((text): text is string => Boolean(text));

    expect(benchmarkNames.slice(0, 2)).toEqual(["Last Exam Beta", "Last Exam Alpha"]);

    const modelHeading = await screen.findByRole("heading", { name: "模型重名嫌疑与快捷合并" });
    const modelSection = modelHeading.parentElement;
    if (!modelSection) {
      throw new Error("model warning section not found");
    }

    const modelNames = Array.from(
      modelSection.querySelectorAll("div.rounded-box.border.p-3 > div.mb-2 > span.font-semibold")
    )
      .map((node) => node.textContent?.trim())
      .filter((text): text is string => Boolean(text));

    expect(modelNames.slice(0, 2)).toEqual(["Model.B", "Model-A"]);
  });

  test("XLSX 预览会同步到统一矩阵预览，保留排序方向且导入走结构化文本通道", async () => {
    const user = userEvent.setup();

    const workbookPreviewResponse = {
      sheetNames: ["Sheet1"],
      selectedSheet: "Sheet1",
      benchmarkColumn: "Benchmark",
      categoryColumn: "Category",
      modelColumns: ["Model A", "Model B"],
      parsedCount: 3,
      warningCount: 0,
      warnings: [],
      previewRows: [
        {
          rowNumber: 2,
          category: "Professional",
          benchmarkName: "GDPval",
          modelName: "Model A",
          rawValue: "83",
          valueNum: 83,
          valueNum2: null,
          valueNote: null,
          valid: true
        },
        {
          rowNumber: 3,
          category: null,
          benchmarkName: "FinanceAgent v1.1",
          modelName: "Model B",
          rawValue: "61.5",
          valueNum: 61.5,
          valueNum2: null,
          valueNote: null,
          valid: true
        },
        {
          rowNumber: 4,
          category: "Safety and Alignment",
          benchmarkName: "Covert misbehavior (Internal)",
          modelName: "Model B",
          rawValue: "8.3%",
          valueNum: 8.3,
          valueNum2: null,
          valueNote: null,
          valid: true,
          higherIsBetter: false
        }
      ]
    };

    const importResponse = {
      format: "structured-csv",
      total: 3,
      skipped: 0,
      inserted: 3,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(workbookPreviewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (!fileInput) {
      throw new Error("Workbook file input not found");
    }

    const workbookFile = new File(["dummy"], "bench.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    fireEvent.change(fileInput, { target: { files: [workbookFile] } });
    expect(fileInput.files).toHaveLength(1);

    const previewButton = screen.getByRole("button", { name: "解析并预览" });
    const workbookForm = previewButton.closest("form") as HTMLFormElement | null;
    if (!workbookForm) {
      throw new Error("Workbook preview form not found");
    }

    fireEvent.submit(workbookForm);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const matrixTable = await findMatrixPreviewTable();
    const financeBenchmarkInput = within(matrixTable).getByDisplayValue("FinanceAgent v1.1");
    const financeRow = financeBenchmarkInput.closest("tr");
    if (!financeRow) {
      throw new Error("Finance benchmark row not found");
    }

    expect(within(financeRow).getByDisplayValue("Professional")).toBeInTheDocument();

    const covertBenchmarkInput = within(matrixTable).getByDisplayValue("Covert misbehavior (Internal)");
    const covertRow = covertBenchmarkInput.closest("tr");
    if (!covertRow) {
      throw new Error("Covert misbehavior benchmark row not found");
    }
    const lowerIsBetterCheckbox = within(within(covertRow).getByTitle("以小为好")).getByRole("checkbox");
    expect(lowerIsBetterCheckbox).toBeChecked();
    await user.click(lowerIsBetterCheckbox);
    expect(lowerIsBetterCheckbox).not.toBeChecked();
    await user.click(lowerIsBetterCheckbox);
    expect(lowerIsBetterCheckbox).toBeChecked();

    await user.click(screen.getByRole("button", { name: "导入当前工作表" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    expect(secondCall[0]).toBe("/api/admin/import-csv");

    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      csvText?: string;
      rows?: Array<{ benchmarkName: string; higherIsBetter?: boolean }>;
    };

    expect(secondPayload.csvText).toContain("GDPval");
    expect(secondPayload.csvText).toContain("FinanceAgent v1.1");
    expect(secondPayload.csvText).toContain("xlsm:Sheet1");
    expect(secondPayload.rows?.find((row) => row.benchmarkName === "Covert misbehavior (Internal)"))
      .toMatchObject({ higherIsBetter: false });
  });

  test("编辑预览模型名后导入会按新模型名更新 provider 划分", async () => {
    const user = userEvent.setup();

    const previewResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      previewRows: [
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "GPT-5-mini",
          benchmarkName: "SWE-bench",
          benchmarkType: "Agent",
          benchmarkTypeProvided: true,
          higherIsBetter: true,
          modalities: ["Text"],
          rawValue: "71.2",
          valueNum: 71.2,
          valueNum2: null,
          valueNote: null,
          source: "text:paste",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-preview",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await user.type(screen.getByLabelText("粘贴 CSV / 文本"), "model,benchmark,value\nGPT-5-mini,SWE-bench,71.2");
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));

    const modelInput = await screen.findByDisplayValue("GPT-5-mini");
    await user.clear(modelInput);
    await user.type(modelInput, "Claude 3.7 Sonnet");

    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    expect(secondCall[0]).toBe("/api/admin/import-csv");

    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      rows?: Array<{ modelName: string; providerName: string }>;
    };

    expect(secondPayload.rows).toEqual([
      expect.objectContaining({
        modelName: "Claude 3.7 Sonnet",
        providerName: "Claude"
      })
    ]);
  });

  test("已有模型命中 displayName 时导入仍提交规范 provider 名", async () => {
    const user = userEvent.setup();

    const previewResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI Official",
          providerDisplayName: "OpenAI Official",
          modelName: "GPT-4.1",
          benchmarkName: "SWE-bench",
          benchmarkType: "Agent",
          benchmarkTypeProvided: true,
          higherIsBetter: true,
          modalities: ["Text"],
          rawValue: "75.1",
          valueNum: 75.1,
          valueNum2: null,
          valueNote: null,
          source: "text:paste",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-preview",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildPropsWithDisplayName()} />);

    await user.type(screen.getByLabelText("粘贴 CSV / 文本"), "model,benchmark,value\nGPT-4.1,SWE-bench,75.1");
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));

    await screen.findByDisplayValue("GPT-4.1");
    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      rows?: Array<{ modelName: string; providerName: string; providerDisplayName?: string }>;
    };

    expect(secondPayload.rows).toEqual([
      expect.objectContaining({
        modelName: "GPT-4.1",
        providerName: "OpenAI",
        providerDisplayName: "OpenAI Official"
      })
    ]);
  });

  test("编辑预览模型名命中前缀规则时导入仍提交规范 provider 名", async () => {
    const user = userEvent.setup();

    const previewResponse = {
      format: "structured-csv",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "Other",
          modelName: "OtherModel",
          benchmarkName: "SWE-bench",
          benchmarkType: "Agent",
          benchmarkTypeProvided: true,
          higherIsBetter: true,
          modalities: ["Text"],
          rawValue: "72.3",
          valueNum: 72.3,
          valueNum2: null,
          valueNote: null,
          source: "text:paste",
          valid: true
        }
      ]
    };

    const importResponse = {
      format: "structured-preview",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildPropsWithDisplayNameAndPrefixRule()} />);

    await user.type(screen.getByLabelText("粘贴 CSV / 文本"), "model,benchmark,value\nOtherModel,SWE-bench,72.3");
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));

    const modelInput = await screen.findByDisplayValue("OtherModel");
    await user.clear(modelInput);
    await user.type(modelInput, "GPT-4.1-mini");
    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      rows?: Array<{ modelName: string; providerName: string; providerDisplayName?: string }>;
    };

    expect(secondPayload.rows).toEqual([
      expect.objectContaining({
        modelName: "GPT-4.1-mini",
        providerName: "OpenAI",
        providerDisplayName: "OpenAI Official"
      })
    ]);
  });

  test("预览导入时比对现有 source 重复值并在矩阵预览中显示忽略，执行导入时不提交重复行", async () => {
    const user = userEvent.setup();

    const previewResponse = {
      format: "matrix-table",
      total: 1,
      skipped: 0,
      duplicateCount: 1,
      modelColumns: ["Model A", "Model B"],
      warningCount: 0,
      warnings: [],
      previewRows: [
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MMLU",
          benchmarkType: "general",
          rawValue: "85.0",
          originalRawValue: "85.0",
          valueNum: 85,
          valueNum2: null,
          valueNote: null,
          source: "text:existing-src",
          valid: true,
          isDuplicate: true,
          duplicateReason: "库内已存在相同模型名、benchmark 与分数值"
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "MMLU",
          benchmarkType: "general",
          rawValue: "90.0",
          originalRawValue: "90.0",
          valueNum: 90,
          valueNum2: null,
          valueNote: null,
          source: "text:existing-src",
          valid: true,
          isDuplicate: false
        }
      ]
    };

    const importResponse = {
      format: "structured-preview",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    // 输入 source
    const sourceInput = screen.getByPlaceholderText(/source（可选/i);
    await user.type(sourceInput, "existing-src");

    await user.type(screen.getByLabelText("粘贴 CSV / 文本"), "Benchmark,Model A,Model B\nMMLU,85.0,90.0");
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));

    // 检查提示信息包含重复忽略
    expect(await screen.findByText(/库内重复已忽略：1 条/)).toBeInTheDocument();
    expect(screen.getByText(/当前草稿：1 条可提交，忽略\/空值 1 条/)).toBeInTheDocument();

    // 检查矩阵预览中体现重复忽略
    const matrixTable = await findMatrixPreviewTable();
    expect(within(matrixTable).getByText("已忽略不导入")).toBeInTheDocument();

    // 点击执行导入
    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      rows?: Array<{ modelName: string; benchmarkName: string; rawValue: string }>;
    };

    // 重复行 Model A (85.0) 应当被忽略，仅提交 Model B (90.0)
    expect(secondPayload.rows).toHaveLength(1);
    expect(secondPayload.rows![0]).toMatchObject({
      modelName: "Model B",
      benchmarkName: "MMLU",
      rawValue: "90.0"
    });
  });

  test("在矩阵预览中修改重复值后，取消忽略标记并允许正常提交导入", async () => {
    const user = userEvent.setup();

    const previewResponse = {
      format: "matrix-table",
      total: 0,
      skipped: 0,
      duplicateCount: 1,
      modelColumns: ["Model A"],
      warningCount: 0,
      warnings: [],
      previewRows: [
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MMLU",
          benchmarkType: "general",
          rawValue: "85.0",
          originalRawValue: "85.0",
          valueNum: 85,
          valueNum2: null,
          valueNote: null,
          source: "text:existing-src",
          valid: true,
          isDuplicate: true
        }
      ]
    };

    const importResponse = {
      format: "structured-preview",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await user.type(screen.getByPlaceholderText(/source（可选/i), "existing-src");
    await user.type(screen.getByLabelText("粘贴 CSV / 文本"), "Benchmark,Model A\nMMLU,85.0");
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));

    const matrixTable = await findMatrixPreviewTable();
    expect(within(matrixTable).getByText("已忽略不导入")).toBeInTheDocument();
    expect(screen.getByText(/当前草稿：0 条可提交，忽略\/空值 1 条/)).toBeInTheDocument();

    // 修改分数
    const scoreInput = within(matrixTable).getByDisplayValue("85.0");
    await user.clear(scoreInput);
    await user.type(scoreInput, "88.5");

    // 忽略标签消失，可提交数变为 1
    expect(within(matrixTable).queryByText("已忽略不导入")).not.toBeInTheDocument();
    expect(screen.getByText(/当前草稿：1 条可提交，忽略\/空值 0 条/)).toBeInTheDocument();

    // 点击执行导入
    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      rows?: Array<{ modelName: string; benchmarkName: string; rawValue: string }>;
    };

    expect(secondPayload.rows).toHaveLength(1);
    expect(secondPayload.rows![0]).toMatchObject({
      modelName: "Model A",
      benchmarkName: "MMLU",
      rawValue: "88.5"
    });
  });

  test("在矩阵预览中把重复行模型修改后，取消忽略标记并允许正常提交导入", async () => {
    const user = userEvent.setup();

    const previewResponse = {
      format: "matrix-table",
      total: 0,
      skipped: 0,
      duplicateCount: 1,
      modelColumns: ["Model A"],
      warningCount: 0,
      warnings: [],
      previewRows: [
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MMLU",
          benchmarkType: "general",
          rawValue: "85.0",
          originalRawValue: "85.0",
          valueNum: 85,
          valueNum2: null,
          valueNote: null,
          source: "text:existing-src",
          valid: true,
          isDuplicate: true,
          duplicateSlotKey: "model a::mmlu"
        }
      ]
    };

    const importResponse = {
      format: "structured-preview",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await user.type(screen.getByPlaceholderText(/source（可选/i), "existing-src");
    await user.type(screen.getByLabelText("粘贴 CSV / 文本"), "Benchmark,Model A\nMMLU,85.0");
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));

    const matrixTable = await findMatrixPreviewTable();
    expect(within(matrixTable).getByText("已忽略不导入")).toBeInTheDocument();
    expect(screen.getByText(/当前草稿：0 条可提交，忽略\/空值 1 条/)).toBeInTheDocument();

    // 在矩阵列头直接改写模型名（例如改为 Model B）
    const modelHeaderInput = within(matrixTable).getByDisplayValue("Model A");
    await user.clear(modelHeaderInput);
    await user.type(modelHeaderInput, "Model B");

    // 忽略标签消失，可提交数变为 1
    expect(within(matrixTable).queryByText("已忽略不导入")).not.toBeInTheDocument();
    expect(screen.getByText(/当前草稿：1 条可提交，忽略\/空值 0 条/)).toBeInTheDocument();

    // 点击执行导入
    await user.click(screen.getByRole("button", { name: "执行导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      rows?: Array<{ modelName: string; benchmarkName: string; rawValue: string }>;
    };

    expect(secondPayload.rows).toHaveLength(1);
    expect(secondPayload.rows![0]).toMatchObject({
      modelName: "Model B",
      benchmarkName: "MMLU",
      rawValue: "85.0"
    });
  });

  test("预览后修改 source，取消旧来源重复标记，弹出来源变更确认弹窗，确认后按新来源提交", async () => {
    const user = userEvent.setup();

    const previewResponse = {
      format: "matrix-table",
      total: 0,
      skipped: 0,
      duplicateCount: 1,
      modelColumns: ["Model A"],
      warningCount: 0,
      warnings: [],
      previewRows: [
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MMLU",
          benchmarkType: "general",
          rawValue: "85.0",
          originalRawValue: "85.0",
          valueNum: 85,
          valueNum2: null,
          valueNote: null,
          source: "text:existing-src",
          valid: true,
          isDuplicate: true,
          duplicateSlotKey: "model a::mmlu::general"
        }
      ]
    };

    const importResponse = {
      format: "structured-preview",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    const sourceInput = screen.getByPlaceholderText(/source（可选/i);
    await user.type(sourceInput, "existing-src");
    await user.type(screen.getByLabelText("粘贴 CSV / 文本"), "Benchmark,Model A\nMMLU,85.0");
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));

    const matrixTable = await findMatrixPreviewTable();
    expect(within(matrixTable).getByText("已忽略不导入")).toBeInTheDocument();
    expect(screen.getByText(/当前草稿：0 条可提交，忽略\/空值 1 条/)).toBeInTheDocument();

    // 预览后修改 source
    await user.clear(sourceInput);
    await user.type(sourceInput, "new-source-b");

    // 提示来源变更警示条，旧重复标记取消，可提交行数变为 1
    expect(screen.getByText(/数据来源已变更：/)).toBeInTheDocument();
    expect(within(matrixTable).queryByText("已忽略不导入")).not.toBeInTheDocument();
    expect(screen.getByText(/当前草稿：1 条可提交，忽略\/空值 0 条/)).toBeInTheDocument();

    // 点击执行导入 -> 弹出来源变更确认弹窗
    await user.click(screen.getByRole("button", { name: "执行导入" }));
    const dialog1 = await screen.findByRole("dialog");
    expect(within(dialog1).getByText("数据来源已变更，确认导入？")).toBeInTheDocument();

    // 点击“仍然按新来源导入”
    await user.click(within(dialog1).getByRole("button", { name: "仍然按新来源导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      source?: string;
      rows?: Array<{ modelName: string; benchmarkName: string; rawValue: string; source?: string }>;
    };

    expect(secondPayload.source).toBe("new-source-b");
    expect(secondPayload.rows).toHaveLength(1);
    expect(secondPayload.rows![0]).toMatchObject({
      modelName: "Model A",
      benchmarkName: "MMLU",
      rawValue: "85.0",
      source: "new-source-b"
    });
  });

  test("预览后清空 source，取消旧来源重复标记，弹出来源变更确认弹窗，确认后以 null 来源提交", async () => {
    const user = userEvent.setup();

    const previewResponse = {
      format: "matrix-table",
      total: 0,
      skipped: 0,
      duplicateCount: 1,
      modelColumns: ["Model A"],
      warningCount: 0,
      warnings: [],
      previewRows: [
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MMLU",
          benchmarkType: "general",
          rawValue: "85.0",
          originalRawValue: "85.0",
          valueNum: 85,
          valueNum2: null,
          valueNote: null,
          source: "text:existing-src",
          valid: true,
          isDuplicate: true,
          duplicateSlotKey: "model a::mmlu::general"
        }
      ]
    };

    const importResponse = {
      format: "structured-preview",
      total: 1,
      skipped: 0,
      inserted: 1,
      warningCount: 0,
      warnings: []
    };

    const fetchMock = mockFetchSequence(previewResponse, importResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    const sourceInput = screen.getByPlaceholderText(/source（可选/i);
    await user.type(sourceInput, "existing-src");
    await user.type(screen.getByLabelText("粘贴 CSV / 文本"), "Benchmark,Model A\nMMLU,85.0");
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));

    const matrixTable = await findMatrixPreviewTable();
    expect(within(matrixTable).getByText("已忽略不导入")).toBeInTheDocument();
    expect(screen.getByText(/当前草稿：0 条可提交，忽略\/空值 1 条/)).toBeInTheDocument();

    // 预览后清空 source
    await user.clear(sourceInput);

    // 提示来源变更警示条，旧重复标记取消，可提交行数变为 1
    expect(screen.getByText(/数据来源已变更：/)).toBeInTheDocument();
    expect(within(matrixTable).queryByText("已忽略不导入")).not.toBeInTheDocument();
    expect(screen.getByText(/当前草稿：1 条可提交，忽略\/空值 0 条/)).toBeInTheDocument();

    // 点击执行导入 -> 弹出来源变更确认弹窗
    await user.click(screen.getByRole("button", { name: "执行导入" }));
    const dialog1 = await screen.findByRole("dialog");
    expect(within(dialog1).getByText("数据来源已变更，确认导入？")).toBeInTheDocument();

    // 点击“仍然按新来源导入”
    await user.click(within(dialog1).getByRole("button", { name: "仍然按新来源导入" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string) as {
      source?: string;
      rows?: Array<{ modelName: string; benchmarkName: string; rawValue: string; source?: string | null }>;
    };

    expect(secondPayload.source).toBeUndefined();
    expect(secondPayload.rows).toHaveLength(1);
    expect(secondPayload.rows![0]).toMatchObject({
      modelName: "Model A",
      benchmarkName: "MMLU",
      rawValue: "85.0",
      source: null
    });
  });

  test("预览后修改 source，弹出来源变更确认弹窗后点击重新预览，发起新来源的预览请求", async () => {
    const user = userEvent.setup();

    const previewResponse1 = {
      format: "matrix-table",
      total: 0,
      skipped: 0,
      duplicateCount: 1,
      modelColumns: ["Model A"],
      warningCount: 0,
      warnings: [],
      previewRows: [
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MMLU",
          benchmarkType: "general",
          rawValue: "85.0",
          originalRawValue: "85.0",
          valueNum: 85,
          valueNum2: null,
          valueNote: null,
          source: "text:existing-src",
          valid: true,
          isDuplicate: true,
          duplicateSlotKey: "model a::mmlu::general"
        }
      ]
    };

    const previewResponse2 = {
      format: "matrix-table",
      total: 1,
      skipped: 0,
      duplicateCount: 0,
      modelColumns: ["Model A"],
      warningCount: 0,
      warnings: [],
      previewRows: [
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "MMLU",
          benchmarkType: "general",
          rawValue: "85.0",
          originalRawValue: "85.0",
          valueNum: 85,
          valueNum2: null,
          valueNote: null,
          source: "text:new-source-b",
          valid: true,
          isDuplicate: false
        }
      ]
    };

    const fetchMock = mockFetchSequence(previewResponse1, previewResponse2);
    await renderReady(<AdminConsole {...buildProps()} />);

    const sourceInput = screen.getByPlaceholderText(/source（可选/i);
    await user.type(sourceInput, "existing-src");
    await user.type(screen.getByLabelText("粘贴 CSV / 文本"), "Benchmark,Model A\nMMLU,85.0");
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));

    // 修改 source
    await user.clear(sourceInput);
    await user.type(sourceInput, "new-source-b");

    // 点击执行导入 -> 弹出来源变更确认弹窗
    await user.click(screen.getByRole("button", { name: "执行导入" }));
    const dialog2 = await screen.findByRole("dialog");
    expect(within(dialog2).getByText("数据来源已变更，确认导入？")).toBeInTheDocument();

    // 点击“重新预览”
    await user.click(within(dialog2).getByRole("button", { name: "重新预览" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const secondCall = fetchMock.mock.calls[1];
    expect(secondCall[0]).toBe("/api/admin/import-csv/preview");
    const secondPayload = JSON.parse(((secondCall[1] as RequestInit).body ?? "{}") as string);
    expect(secondPayload.source).toBe("new-source-b");
  });
});

describe("AdminConsole data maintenance", () => {
  test("可检测混合量纲并触发同化为 1 量纲", async () => {
    const user = userEvent.setup();

    const consistencyResponse = {
      generatedAt: "2026-04-18T10:00:00.000Z",
      issues: [
        {
          issueType: "mixed-scale-0-1-vs-100",
          recommendedAction: "normalize-scale",
          benchmarkId: 11,
          benchmarkName: "Bench-1",
          benchmarkType: "Type-A",
          valueCount: 12,
          smallValueCount: 4,
          largeValueCount: 8,
          zeroToHundredCount: 12,
          overHundredCount: 0,
          minValue: 0.12,
          maxValue: 87.4,
          segments: [
            {
              key: "small",
              label: "0-1",
              count: 4,
              minValue: 0.12,
              maxValue: 0.12
            },
            {
              key: "large",
              label: ">10",
              count: 8,
              minValue: 87.4,
              maxValue: 87.4
            }
          ],
          valueDetails: [
            {
              value: 0.12,
              field: "valueNum",
              modelName: "Model A",
              source: "text:seed",
              benchTime: "2026-04-18T09:00:00.000Z"
            },
            {
              value: 87.4,
              field: "valueNum",
              modelName: "Model B",
              source: "text:seed",
              benchTime: "2026-04-18T09:05:00.000Z"
            }
          ]
        }
      ]
    };

    const normalizeResponse = {
      ok: true,
      benchmarkId: 11,
      benchmarkName: "Bench-1",
      benchmarkType: "Type-A",
      targetScale: 1,
      updatedRows: 8,
      updatedCells: 8
    };

    const consistencyAfterNormalizedResponse = {
      generatedAt: "2026-04-18T10:05:00.000Z",
      issues: []
    };

    const fetchMock = mockFetchSequence(
      consistencyResponse,
      normalizeResponse,
      consistencyAfterNormalizedResponse
    );

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "数据维护" }));
    await user.click(screen.getByRole("button", { name: "开始一致性检测" }));

    expect(await screen.findByText("Bench-1")).toBeInTheDocument();
    expect(screen.getByText("总值 12")).toBeInTheDocument();
    expect(screen.getAllByText(/text:seed/).length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "同化为 1 量纲" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    const normalizeCall = fetchMock.mock.calls[1];
    expect(normalizeCall?.[0]).toBe("/api/admin/data-maintenance/normalize-scale");

    const normalizePayload = JSON.parse(((normalizeCall?.[1] as RequestInit).body ?? "{}") as string) as {
      benchmarkId?: number;
      targetScale?: number;
    };

    expect(normalizePayload).toEqual({
      benchmarkId: 11,
      targetScale: 1
    });

    expect(await screen.findByText("最近一次检测未发现混合量纲问题。")).toBeInTheDocument();
  });

  test("混合量纲中当 <1 的值少于 3 项时默认折叠", async () => {
    const user = userEvent.setup();

    const consistencyResponse = {
      generatedAt: "2026-04-18T10:00:00.000Z",
      issues: [
        {
          issueType: "mixed-scale-0-1-vs-100",
          recommendedAction: "normalize-scale",
          benchmarkId: 12,
          benchmarkName: "Bench-Few-Small",
          benchmarkType: "Type-A",
          valueCount: 10,
          smallValueCount: 2,
          largeValueCount: 8,
          zeroToHundredCount: 10,
          overHundredCount: 0,
          minValue: 0.15,
          maxValue: 88.5,
          segments: [
            {
              key: "small",
              label: "0-1",
              count: 2,
              minValue: 0.15,
              maxValue: 0.15
            },
            {
              key: "large",
              label: ">10",
              count: 8,
              minValue: 88.5,
              maxValue: 88.5
            }
          ],
          valueDetails: [
            {
              value: 0.15,
              field: "valueNum",
              modelName: "Model A",
              source: "text:seed",
              benchTime: "2026-04-18T09:00:00.000Z"
            },
            {
              value: 0.25,
              field: "valueNum",
              modelName: "Model C",
              source: "text:seed2",
              benchTime: "2026-04-18T09:02:00.000Z"
            },
            {
              value: 88.5,
              field: "valueNum",
              modelName: "Model B",
              source: "text:seed",
              benchTime: "2026-04-18T09:05:00.000Z"
            }
          ]
        }
      ]
    };

    mockFetchSequence(consistencyResponse);

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "数据维护" }));
    await user.click(screen.getByRole("button", { name: "开始一致性检测" }));

    expect(await screen.findByText("Bench-Few-Small")).toBeInTheDocument();
    expect(screen.getByText("默认折叠")).toBeInTheDocument();
  });

  test("可检测 0-100 与 >100 的 Elo 混用并触发拆分", async () => {
    const user = userEvent.setup();

    const consistencyResponse = {
      generatedAt: "2026-04-18T10:00:00.000Z",
      issues: [
        {
          issueType: "mixed-scale-100-vs-elo",
          recommendedAction: "split-benchmark",
          benchmarkId: 21,
          benchmarkName: "Arena Hard",
          benchmarkType: "arena",
          valueCount: 6,
          smallValueCount: 0,
          largeValueCount: 6,
          zeroToHundredCount: 3,
          overHundredCount: 3,
          minValue: 72,
          maxValue: 1215,
          segments: [
            { key: "base", label: "0-100", count: 3, minValue: 72, maxValue: 92 },
            { key: "elo", label: ">100 (Elo)", count: 3, minValue: 1102, maxValue: 1215 }
          ],
          valueDetails: [
            {
              value: 87,
              field: "valueNum",
              modelName: "Model A",
              source: "text:seed",
              benchTime: "2026-04-18T09:00:00.000Z"
            },
            {
              value: 1215,
              field: "valueNum2",
              modelName: "Model A",
              source: "text:seed",
              benchTime: "2026-04-18T09:00:00.000Z"
            }
          ]
        }
      ]
    };

    const splitResponse = {
      ok: true,
      benchmarkId: 21,
      benchmarkName: "Arena Hard",
      benchmarkType: "arena",
      splitMode: "hundred-vs-elo",
      baseBenchmarkId: 21,
      baseBenchmarkName: "Arena Hard",
      baseBenchmarkType: "arena",
      eloBenchmarkId: 31,
      eloBenchmarkName: "Arena Hard (Elo)",
      eloBenchmarkType: "arena",
      movedRows: 1,
      splitRows: 1,
      createdRows: 1
    };

    const consistencyAfterSplitResponse = {
      generatedAt: "2026-04-18T10:05:00.000Z",
      issues: []
    };

    const fetchMock = mockFetchSequence(
      consistencyResponse,
      splitResponse,
      consistencyAfterSplitResponse
    );

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "数据维护" }));
    await user.click(screen.getByRole("button", { name: "开始一致性检测" }));

    expect(await screen.findByText("Arena Hard")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Arena Hard")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Arena Hard (Elo)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "拆分为原 benchmark + Elo" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    const splitCall = fetchMock.mock.calls[1];
    expect(splitCall?.[0]).toBe("/api/admin/data-maintenance/split-benchmark-scale");

    const splitPayload = JSON.parse(((splitCall?.[1] as RequestInit).body ?? "{}") as string) as {
      benchmarkId?: number;
      splitMode?: string;
      baseBenchmarkName?: string;
      eloBenchmarkName?: string;
    };

    expect(splitPayload).toEqual({
      benchmarkId: 21,
      splitMode: "hundred-vs-elo",
      baseBenchmarkName: "Arena Hard",
      eloBenchmarkName: "Arena Hard (Elo)"
    });

    expect(await screen.findByText("最近一次检测未发现混合量纲问题。")).toBeInTheDocument();
  });
});

describe("AdminConsole provider config", () => {
  async function openProviderConfigPanel(user: ReturnType<typeof userEvent.setup>, providerName: string) {
    await user.click(screen.getByRole("tab", { name: "Provider 配置" }));
    await user.click(screen.getByPlaceholderText("搜索或输入新 Provider 名称…"));

    const option = await screen.findByText(providerName);
    const optionButton = option.closest('[role="button"]') as HTMLElement | null;
    if (!optionButton) {
      throw new Error(`${providerName} provider option not found`);
    }

    await user.click(optionButton);

    const providerSlug = providerName.toLowerCase();
    const panel = await waitFor(() => {
      const slugBadge = screen.getByText(providerSlug);
      const matchedPanel = slugBadge.closest("section");
      if (!matchedPanel) {
        throw new Error(`${providerName} provider section not found`);
      }
      return matchedPanel;
    });

    if (!panel) {
      throw new Error(`${providerName} provider section not found`);
    }

    return panel;
  }

  test("删除前缀规则后其余输入值保持对应行", async () => {
    const user = userEvent.setup();

    await renderReady(
      <AdminConsole
        {...buildProps()}
        providers={[
          {
            id: 1,
            name: "OpenAI",
            slug: "openai",
            config: {
              prefixRules: [
                { prefix: "gpt-", enabled: true },
                { prefix: "o1-", enabled: true },
                { prefix: "o3-", enabled: true }
              ]
            }
          },
          { id: 2, name: "Google", slug: "google" }
        ]}
      />
    );

    const openAiSection = await openProviderConfigPanel(user, "OpenAI");

    const getPrefixInputs = () => within(openAiSection).getAllByPlaceholderText("例如 gpt-") as HTMLInputElement[];
    const getDeleteButtons = () =>
      within(openAiSection)
        .getAllByRole("button")
        .filter((button) => button.className.includes("btn-square"));

    expect(getPrefixInputs().map((input) => input.value)).toEqual(["gpt-", "o1-", "o3-"]);

    await user.click(getDeleteButtons()[0]!);

    expect(getPrefixInputs().map((input) => input.value)).toEqual(["o1-", "o3-"]);
  });

  test("清空展示名与品牌色时会发送 null，并在预览中回退默认值", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({ provider: { id: 1 } });

    await renderReady(
      <AdminConsole
        {...buildProps()}
        providers={[
          {
            id: 1,
            name: "OpenAI",
            slug: "openai",
            config: {
              displayName: "OpenAI Official",
              branding: { color: "#00d084" }
            }
          },
          { id: 2, name: "Google", slug: "google" }
        ]}
      />
    );

    const openAiSection = await openProviderConfigPanel(user, "OpenAI");

    const displayNameInput = within(openAiSection).getByDisplayValue("OpenAI Official");
    const brandingColorInput = within(openAiSection).getAllByDisplayValue("#00d084")[1] as HTMLInputElement;

    await user.clear(displayNameInput);
    await user.clear(brandingColorInput);

    const previewValue = within(openAiSection).getAllByText("OpenAI")[1] as HTMLElement;

    expect(previewValue).toHaveTextContent("OpenAI");
    expect(previewValue.getAttribute("style")).toContain("color:");

    await user.click(within(openAiSection).getByRole("button", { name: "保存配置" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const [url, requestInit] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/admin/providers");

    const payload = JSON.parse(((requestInit as RequestInit).body ?? "{}") as string) as {
      providerId?: number;
      config?: {
        displayName?: string | null;
        branding?: {
          color?: string | null;
        };
      };
    };

    expect(payload.providerId).toBe(1);
    expect(payload.config?.displayName).toBeNull();
    expect(payload.config?.branding?.color).toBeNull();
  });

  test("删除 provider 需二次确认，并携带迁移目标执行删除", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({ ok: true, providerId: 1, transferTargetProviderId: 2, transferredModelCount: 1 });

    await renderReady(
      <AdminConsole
        {...buildProps()}
        providers={[
          {
            id: 1,
            name: "OpenAI",
            slug: "openai",
            config: {
              displayName: "OpenAI Official",
              prefixRules: [{ prefix: "gpt-", enabled: true }],
              branding: { color: "#00d084" }
            }
          },
          { id: 2, name: "Google", slug: "google" }
        ]}
      />
    );

    const openAiSection = await openProviderConfigPanel(user, "OpenAI");
    const deleteButton = within(openAiSection).getByRole("button", { name: "删除 Provider" });
    const saveButton = within(openAiSection).getByRole("button", { name: "保存配置" });

    expect(deleteButton).toBeInTheDocument();
    expect(saveButton).toBeInTheDocument();

    await user.click(deleteButton);

    const confirmTitle = await screen.findByText("确认删除 Provider？");
    const confirmDialog = confirmTitle.closest("div.w-full.max-w-xl") as HTMLElement | null;
    if (!confirmDialog) {
      throw new Error("Provider delete confirm dialog not found");
    }

    const transferSelect = within(confirmDialog).getByRole("combobox") as HTMLSelectElement;
    await user.selectOptions(transferSelect, "2");

    await user.click(within(confirmDialog).getByRole("button", { name: "确认迁移并删除" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const [url, requestInit] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/admin/providers");

    const payload = JSON.parse(((requestInit as RequestInit).body ?? "{}") as string) as {
      providerId?: number;
      config?: {
        displayName?: string | null;
        displayTargetProviderId?: number | null;
        prefixRules?: Array<{ prefix: string; enabled: boolean }>;
        branding?: {
          color?: string | null;
        };
      };
    };

    expect(payload).toEqual({
      providerId: 1,
      transferTargetProviderId: 2
    });
  });

  test("保存 provider 配置时保留 prefix rule 的 priority 与 note", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({ provider: { id: 1 } });

    await renderReady(
      <AdminConsole
        {...buildProps()}
        providers={[
          {
            id: 1,
            name: "OpenAI",
            slug: "openai",
            config: {
              prefixRules: [
                { prefix: "gpt-", enabled: true, priority: 1, note: "Primary" },
                { prefix: "o1-", enabled: false, note: "Legacy" }
              ]
            }
          },
          { id: 2, name: "Google", slug: "google" }
        ]}
      />
    );

    const openAiSection = await openProviderConfigPanel(user, "OpenAI");

    await user.click(within(openAiSection).getByRole("button", { name: "保存配置" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const [url, requestInit] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/admin/providers");

    const payload = JSON.parse(((requestInit as RequestInit).body ?? "{}") as string) as {
      config?: {
        prefixRules?: Array<{
          prefix: string;
          enabled: boolean;
          priority?: number;
          note?: string;
        }>;
      };
    };

    expect(payload.config?.prefixRules).toEqual([
      { prefix: "gpt-", enabled: true, priority: 1, note: "Primary" },
      { prefix: "o1-", enabled: false, note: "Legacy" }
    ]);
  });

  test("可设置展示归并目标并正确提交 payload", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({ provider: { id: 1 } });

    await renderReady(
      <AdminConsole
        {...buildPropsWithDisplayName()}
        providers={[
          { id: 1, name: "OpenAI", slug: "openai", config: { displayName: "OpenAI Official" } },
          { id: 2, name: "Google", slug: "google", config: { displayName: "Google Labs" } }
        ]}
      />
    );

    const openAiSection = await openProviderConfigPanel(user, "OpenAI");
    const mergeSelect = within(openAiSection).getByRole("combobox") as HTMLSelectElement;

    await user.selectOptions(mergeSelect, "2");

    expect(within(openAiSection).getByText("当前将归并展示到：Google Labs")).toBeInTheDocument();

    await user.click(within(openAiSection).getByRole("button", { name: "保存配置" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const [, requestInit] = fetchMock.mock.calls[0] ?? [];
    const payload = JSON.parse(((requestInit as RequestInit).body ?? "{}") as string) as {
      config?: {
        displayTargetProviderId?: number | null;
      };
    };

    expect(payload.config?.displayTargetProviderId).toBe(2);
  });

  test("展示归并目标列表隐藏已归并的 provider", async () => {
    const user = userEvent.setup();

    await renderReady(
      <AdminConsole
        {...buildPropsWithDisplayName()}
        providers={[
          { id: 1, name: "OpenAI", slug: "openai", config: { displayName: "OpenAI Official" } },
          { id: 2, name: "Google", slug: "google", config: { displayName: "Google Labs" } },
          { id: 3, name: "Anthropic", slug: "anthropic", config: { displayName: "Claude", displayTargetProviderId: 2 } }
        ]}
      />
    );

    const openAiSection = await openProviderConfigPanel(user, "OpenAI");
    const mergeSelect = within(openAiSection).getByRole("combobox") as HTMLSelectElement;
    const optionLabels = Array.from(mergeSelect.options).map((option) => option.textContent);

    expect(optionLabels).toContain("Google Labs (google)");
    expect(optionLabels).not.toContain("Claude (anthropic)");
  });

  test("Provider 搜索支持按 displayName 过滤并展示模型列表", async () => {
    const user = userEvent.setup();

    await renderReady(<AdminConsole {...buildPropsWithDisplayName()} />);

    await user.click(screen.getByRole("tab", { name: "Provider 配置" }));

    const searchInput = screen.getByPlaceholderText("搜索或输入新 Provider 名称…");
    await user.type(searchInput, "official");

    const option = await screen.findByText("OpenAI");
    const optionButton = option.closest('[role="button"]') as HTMLElement | null;
    expect(optionButton).toBeInTheDocument();
    expect(screen.queryByText("Google")).not.toBeInTheDocument();

    if (!optionButton) {
      throw new Error("OpenAI provider option not found");
    }

    await user.click(optionButton);

    expect(await screen.findByText("包含模型 (2)")).toBeInTheDocument();
    expect(screen.getByText("GPT-4.1")).toBeInTheDocument();
    expect(screen.getByText("model-b")).toBeInTheDocument();
  });
});

describe("AdminConsole merge interactions", () => {
  test("重复候选页签显示计数，点击填充可正确写入合并输入", async () => {
    const user = userEvent.setup();

    const duplicateResult = buildDuplicateDetectionResponse();
    mockFetchSequence(duplicateResult);

    await renderReady(<AdminConsole {...buildProps()} />);

    await openMergeTab(user);
    await user.click(screen.getByRole("button", { name: "检测重复候选" }));

    expect(await screen.findByRole("button", { name: "Model 候选（1）" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Benchmark 候选（1）" })).toBeInTheDocument();

    expect(await screen.findByText(/source text:old-source → text:new-source/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Model 候选（1）" }));

    const scrollSpy = vi.spyOn(
      HTMLElement.prototype as unknown as { scrollIntoView: () => void },
      "scrollIntoView"
    );

    await user.click(screen.getByRole("button", { name: "填充到合并表单" }));

    expect(screen.getByPlaceholderText("source：输入名称或ID")).toHaveValue("Model A [1]");
    expect(screen.getByPlaceholderText("target：输入名称或ID")).toHaveValue("Model B [2]");
    await waitFor(() => {
      expect(scrollSpy).toHaveBeenCalled();
    });

    scrollSpy.mockRestore();
  });

  test("合并按钮状态变化，且成功后即时移除候选并更新合并记录", async () => {
    const user = userEvent.setup();

    const duplicateResult = buildDuplicateDetectionResponse();
    let resolveMergeResponse: (value: Response) => void = () => {
      throw new Error("merge response resolver not initialized");
    };

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createJsonResponse(duplicateResult))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveMergeResponse = resolve;
          })
      );

    vi.stubGlobal("fetch", fetchMock);

    await renderReady(<AdminConsole {...buildProps()} />);

    await openMergeTab(user);
    await user.click(screen.getByRole("button", { name: "检测重复候选" }));
    await screen.findByRole("button", { name: "Model 候选（1）" });
    await user.click(screen.getByRole("button", { name: "Model 候选（1）" }));

    await user.click(screen.getByRole("button", { name: "填充到合并表单" }));

    await user.click(screen.getByRole("button", { name: "合并实体" }));
    expect(screen.getByRole("button", { name: "合并中..." })).toBeDisabled();

    resolveMergeResponse(createJsonResponse({ ok: true }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "已合并" })).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.queryByText(/Model A \[1\]\s*→\s*Model B \[2\]/)).not.toBeInTheDocument();
    });

    const mergedRowSource = await screen.findByText("Model A [1]");
    const mergedRow = mergedRowSource.closest("tr");
    if (!mergedRow) {
      throw new Error("Merged record row not found");
    }

    expect(within(mergedRow).getByDisplayValue("Model B [2]")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("重复候选支持勾选并批量合并", async () => {
    const user = userEvent.setup();

    const duplicateResult = buildDuplicateDetectionResponse();
    duplicateResult.modelCandidates.push({
      sourceId: 3,
      sourceName: "Model C",
      sourceProviderName: "OpenAI",
      sourceValueCount: 4,
      targetId: 2,
      targetName: "Model B",
      targetProviderName: "OpenAI",
      targetValueCount: 12,
      confidence: "medium",
      similarity: 0.91,
      characterRepeatScore: 0.9,
      reasons: ["char-similarity-0.910"]
    });
    const fetchMock = mockFetchSequence(duplicateResult, { ok: true }, { ok: true });

    await renderReady(<AdminConsole {...buildProps()} />);

    await openMergeTab(user);
    await user.click(screen.getByRole("button", { name: "检测重复候选" }));
    await user.click(await screen.findByRole("button", { name: "Model 候选（2）" }));

    await user.click(screen.getByRole("checkbox", { name: "选择当前列表全部候选" }));
    expect(screen.getByText("已选 2 / 2")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "批量合并已选" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    expect(JSON.parse((fetchMock.mock.calls[1]?.[1] as RequestInit).body as string)).toMatchObject({
      entityType: "model",
      sourceId: 1,
      targetId: 2
    });
    expect(JSON.parse((fetchMock.mock.calls[2]?.[1] as RequestInit).body as string)).toMatchObject({
      entityType: "model",
      sourceId: 3,
      targetId: 2
    });

    await waitFor(() => {
      expect(screen.queryByText(/Model A \[1\]\s*→\s*Model B \[2\]/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Model C \[3\]\s*→\s*Model B \[2\]/)).not.toBeInTheDocument();
    });
    expect(await screen.findByText("批量合并完成：2 条。")).toBeInTheDocument();
  });

  test("右上通知支持并列显示多条消息", async () => {
    const user = userEvent.setup();

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createJsonResponse({ error: "重复检测失败-1" }, false, 500))
      .mockResolvedValueOnce(createJsonResponse({ error: "重复检测失败-2" }, false, 500));

    vi.stubGlobal("fetch", fetchMock);

    await renderReady(<AdminConsole {...buildProps()} />);

    await openMergeTab(user);

    await user.click(screen.getByRole("button", { name: "检测重复候选" }));
    expect(await screen.findByText("重复检测失败-1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "检测重复候选" }));
    expect(await screen.findByText("重复检测失败-2")).toBeInTheDocument();

    const errorNotices = screen.getAllByText(/重复检测失败-[12]/);
    expect(errorNotices).toHaveLength(2);
  });

  test("benchmark 合并时可同步修改 target benchmark 显示名", async () => {
    const user = userEvent.setup();

    const duplicateResult = buildDuplicateDetectionResponse();
    const fetchMock = mockFetchSequence(duplicateResult, { ok: true });

    await renderReady(<AdminConsole {...buildProps()} />);

    await openMergeTab(user);
    await user.click(screen.getByRole("button", { name: "检测重复候选" }));

    await user.click(screen.getByRole("button", { name: "Benchmark 候选（1）" }));
    await user.click(screen.getAllByRole("button", { name: "填充到合并表单" })[0]!);

    const renameInput = screen.getByPlaceholderText("可选：合并时同时修改 target benchmark 显示名称");
    await user.clear(renameInput);
    await user.type(renameInput, "Bench-2-Renamed");

    await user.click(screen.getByRole("button", { name: "合并实体" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    const mergeCall = fetchMock.mock.calls[2];
    const mergePayload = JSON.parse(((mergeCall?.[1] as RequestInit).body ?? "{}") as string) as {
      entityType?: string;
      targetBenchmarkName?: string;
    };

    expect(mergePayload.entityType).toBe("benchmark");
    expect(mergePayload.targetBenchmarkName).toBe("Bench-2-Renamed");

    const mergedRowSource = await screen.findByText(/Bench-1 \[Type-A\] \[11\]/);
    const mergedRow = mergedRowSource.closest("tr");
    if (!mergedRow) {
      throw new Error("Merged benchmark row not found");
    }

    expect(within(mergedRow).getByDisplayValue("Bench-2-Renamed [Type-B] [12]")).toBeInTheDocument();
  });

  test("已有合并记录较多（> 30 条）时默认折叠避免卡顿，并支持点击展开和折叠", async () => {
    const user = userEvent.setup();
    const records = Array.from({ length: 31 }, (_, i) => ({
      entityType: "model" as const,
      sourceId: i + 1,
      sourceName: `Source-Model-${i + 1}`,
      targetId: 100,
      targetName: "Target-Model"
    }));

    await renderReady(<AdminConsole {...buildProps()} mergedRecords={records} initialTab="merge" />);

    expect(screen.getByText("已有合并去重记录")).toBeInTheDocument();
    expect(screen.getByText("（31）")).toBeInTheDocument();
    expect(screen.getByText("默认折叠")).toBeInTheDocument();
    expect(screen.getByText("点击展开")).toBeInTheDocument();

    // Table rows should not be rendered into DOM when collapsed to avoid page stutter
    expect(screen.queryByText(/^Source-Model-1 \[1\]$/)).not.toBeInTheDocument();

    // Click to expand
    await user.click(screen.getByText("点击展开"));

    expect(screen.getByText("点击折叠")).toBeInTheDocument();
    expect(await screen.findByText(/^Source-Model-1 \[1\]$/)).toBeInTheDocument();
    expect(screen.getByText(/^Source-Model-31 \[31\]$/)).toBeInTheDocument();

    // Click again to collapse
    await user.click(screen.getByText("点击折叠"));

    expect(screen.getByText("点击展开")).toBeInTheDocument();
    expect(screen.queryByText(/^Source-Model-1 \[1\]$/)).not.toBeInTheDocument();
  });

  test("已有合并记录较少（<= 30 条）时默认展开", async () => {
    const records = Array.from({ length: 30 }, (_, i) => ({
      entityType: "model" as const,
      sourceId: i + 1,
      sourceName: `Source-Model-${i + 1}`,
      targetId: 100,
      targetName: "Target-Model"
    }));

    await renderReady(<AdminConsole {...buildProps()} mergedRecords={records} initialTab="merge" />);

    expect(screen.getByText("已有合并去重记录")).toBeInTheDocument();
    expect(screen.getByText("（30）")).toBeInTheDocument();
    expect(screen.queryByText("默认折叠")).not.toBeInTheDocument();
    expect(screen.getByText("点击折叠")).toBeInTheDocument();
    expect(screen.getByText(/^Source-Model-1 \[1\]$/)).toBeInTheDocument();
    expect(screen.getByText(/^Source-Model-30 \[30\]$/)).toBeInTheDocument();
  });

  test("无合并记录时展示暂无已合并记录提示", async () => {
    await renderReady(<AdminConsole {...buildProps()} mergedRecords={[]} initialTab="merge" />);

    expect(screen.getByText("已有合并去重记录")).toBeInTheDocument();
    expect(screen.getByText("暂无已合并记录")).toBeInTheDocument();
  });
});

describe("AdminConsole rename tab", () => {
  test("可在名称维护页签搜索并提交 model 改名", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({
      ok: true,
      entityType: "model",
      entityId: 1,
      previousName: "Model A",
      nextName: "Model A Prime",
      action: "renamed"
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "名称维护" }));

    await user.selectOptions(screen.getByDisplayValue("benchmark"), "model");

    const searchInput = screen.getByPlaceholderText("输入名称或 ID 关键字搜索实体");
    await user.clear(searchInput);
    await user.type(searchInput, "Model A");

    await user.click(await screen.findByText("Model A"));

    const renameInput = screen.getByPlaceholderText("输入新的 model 名称");
    await user.clear(renameInput);
    await user.type(renameInput, "Model A Prime");

    await user.click(screen.getByRole("button", { name: "保存名称变更" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe("/api/admin/rename-entity");

    const payload = JSON.parse(((call?.[1] as RequestInit).body ?? "{}") as string) as {
      entityType?: string;
      entityId?: number;
      nextName?: string;
      nextBenchmarkType?: string;
      mergeOnConflict?: boolean;
    };

    expect(payload).toMatchObject({
      entityType: "model",
      entityId: 1,
      nextName: "Model A Prime",
      mergeOnConflict: true
    });

    expect(await screen.findByText(/名称已更新并写入数据库/i)).toBeInTheDocument();
  });

  test("benchmark 改名时可一并维护 type", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({
      ok: true,
      entityType: "benchmark",
      entityId: 11,
      previousName: "Bench-1",
      previousBenchmarkType: "Type-A",
      nextName: "Bench-1 Prime",
      nextBenchmarkType: "Type-Z",
      action: "renamed"
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "名称维护" }));
    await user.selectOptions(screen.getByRole("combobox"), "benchmark");

    const searchInput = screen.getByPlaceholderText("输入名称或 ID 关键字搜索实体");
    await user.clear(searchInput);
    await user.type(searchInput, "Bench-1");

    await user.click(await screen.findByText("Bench-1 [Type-A]"));

    const renameInput = screen.getByPlaceholderText("输入新的 benchmark 名称");
    await user.clear(renameInput);
    await user.type(renameInput, "Bench-1 Prime");

    const renameTypeInput = screen.getByPlaceholderText("输入新的 benchmark type");
    await user.clear(renameTypeInput);
    await user.type(renameTypeInput, "Type-Z");

    await user.click(screen.getByRole("button", { name: "保存名称变更" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe("/api/admin/rename-entity");

    const payload = JSON.parse(((call?.[1] as RequestInit).body ?? "{}") as string) as {
      entityType?: string;
      entityId?: number;
      nextName?: string;
      nextBenchmarkType?: string;
      mergeOnConflict?: boolean;
    };

    expect(payload).toMatchObject({
      entityType: "benchmark",
      entityId: 11,
      nextName: "Bench-1 Prime",
      nextBenchmarkType: "Type-Z",
      mergeOnConflict: true
    });

    expect(await screen.findByText(/名称已更新并写入数据库/i)).toBeInTheDocument();
  });

  test("可在名称维护页签提交 source 改名", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({
      ok: true,
      entityType: "source",
      previousName: "text:sample",
      nextName: "text:renamed",
      action: "renamed"
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "名称维护" }));
    await user.selectOptions(screen.getByRole("combobox"), "source");

    const searchInput = screen.getByPlaceholderText("输入名称或 ID 关键字搜索实体");
    await user.clear(searchInput);
    await user.type(searchInput, "sample");

    await user.click(await screen.findByText("text:sample"));

    const renameInput = screen.getByPlaceholderText("输入新的 source 名称");
    await user.clear(renameInput);
    await user.type(renameInput, "text:renamed");

    await user.click(screen.getByRole("button", { name: "保存名称变更" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe("/api/admin/rename-entity");

    const payload = JSON.parse(((call?.[1] as RequestInit).body ?? "{}") as string) as {
      entityType?: string;
      entityId?: number;
      sourceName?: string;
      nextName?: string;
      mergeOnConflict?: boolean;
    };

    expect(payload).toMatchObject({
      entityType: "source",
      sourceName: "text:sample",
      nextName: "text:renamed",
      mergeOnConflict: true
    });
    expect(payload.entityId).toBeUndefined();

    expect(await screen.findByText(/名称已更新并写入数据库/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText("请先在上方列表选中实体")).toHaveValue("");
    expect(screen.getByPlaceholderText("输入新的 source 名称")).toHaveValue("");
  });

  test("benchmark 改名命中冲突时会提示自动合并并写入合并记录", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({
      ok: true,
      entityType: "benchmark",
      entityId: 11,
      previousName: "Bench-1",
      nextName: "Bench-2",
      action: "merged-and-renamed",
      mergedSourceId: 12,
      mergedSourceName: "Bench-2"
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "名称维护" }));
    await user.selectOptions(screen.getByRole("combobox"), "benchmark");

    const searchInput = screen.getByPlaceholderText("输入名称或 ID 关键字搜索实体");
    await user.clear(searchInput);
    await user.type(searchInput, "Bench-1");

    await user.click(await screen.findByText("Bench-1 [Type-A]"));

    const renameInput = screen.getByPlaceholderText("输入新的 benchmark 名称");
    await user.clear(renameInput);
    await user.type(renameInput, "Bench-2");

    await user.click(screen.getByRole("button", { name: "保存名称变更" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    expect(await screen.findByText(/自动合并重名实体/i)).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "实体去重" }));
    expect(await screen.findByText(/Bench-2 \[Type-B\] \[12\]/i)).toBeInTheDocument();
  });

  test("同名不同 type 的 benchmark 也会在候选中显示", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "Bench-1",
          benchmarkType: "Type-C",
          rawValue: "75.5",
          valueNum: 75.5,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    const props = buildProps();
    props.benchmarks = [
      { id: 11, benchmarkName: "Bench-1", benchmarkType: "Type-A", modalities: ["Text"] },
      { id: 12, benchmarkName: "Bench-1", benchmarkType: "Type-B", modalities: ["Vision"] }
    ];

    await renderReady(<AdminConsole {...props} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("Bench-1");
    
    await user.click(benchmarkInput);
    await waitFor(() => {
      const dropdown = document.body.querySelector('[role="listbox"]') as HTMLElement | null;
      expect(dropdown).toBeInTheDocument();
      if (dropdown) {
        expect(within(dropdown).getByText(/Bench-1 \[Type-A\] \[11\]/)).toBeInTheDocument();
        expect(within(dropdown).getByText(/Bench-1 \[Type-B\] \[12\]/)).toBeInTheDocument();
      }
    });
  });

  test("有 >100 Elo 值时会自动切换到库内 Elo 目标并显示警告", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "SomeBench",
          benchmarkType: "General",
          rawValue: "1200",
          valueNum: 1200,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    const props = buildProps();
    props.benchmarks = [
      { id: 11, benchmarkName: "SomeBench (Elo)", benchmarkType: "General", modalities: ["Text"] }
    ];

    await renderReady(<AdminConsole {...props} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("SomeBench (Elo)");
    const benchmarkCell = benchmarkInput.closest("th");

    expect(benchmarkCell).toHaveClass("bg-warning/15");
    expect(await screen.findByText("检测到 >100 Elo 数值，已按 SomeBench (Elo) 导入")).toBeInTheDocument();
    
    await user.click(benchmarkInput);
    await waitFor(() => {
      const dropdown = document.body.querySelector('[role="listbox"]') as HTMLElement | null;
      expect(dropdown).toBeInTheDocument();
      if (dropdown) {
        expect(within(dropdown).getByText(/SomeBench \(Elo\) \[General\] \[11\]/)).toBeInTheDocument();
      }
    });
  });

  test("带量级后缀的数值（$1.2M / 128K / 1.5B）不会误触发同名 (Elo) 改写与 Elo 警告", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 3,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "SomeBench",
          benchmarkType: "General",
          rawValue: "$1.2M",
          valueNum: 1_200_000,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 2,
          providerName: "OpenAI",
          modelName: "Model B",
          benchmarkName: "SomeBench",
          benchmarkType: "General",
          rawValue: "128K",
          valueNum: 128_000,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        },
        {
          rowNumber: 3,
          providerName: "OpenAI",
          modelName: "Model C",
          benchmarkName: "SomeBench",
          benchmarkType: "General",
          rawValue: "1.5B",
          valueNum: 1_500_000_000,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    const props = buildProps();
    props.benchmarks = [
      { id: 10, benchmarkName: "SomeBench", benchmarkType: "General", modalities: ["Text"] },
      { id: 11, benchmarkName: "SomeBench (Elo)", benchmarkType: "General", modalities: ["Text"] }
    ];

    await renderReady(<AdminConsole {...props} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    expect(within(matrixTable).getByDisplayValue("SomeBench")).toBeInTheDocument();
    expect(within(matrixTable).queryByDisplayValue("SomeBench (Elo)")).not.toBeInTheDocument();
    expect(screen.queryByText(/检测到 >100 Elo 数值/)).not.toBeInTheDocument();
  });

  test("文本导入预览表的 Num / Num2 列实时展示换算后的实际入库数值", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 2,
      skipped: 0,
      warningCount: 0,
      previewRows: [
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
          rawValue: "$687.25k / $317.5k",
          valueNum: 687_250,
          valueNum2: 317_500,
          valueNote: null,
          source: "GPT-6.2 Astra / Sol",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    await renderReady(<AdminConsole {...buildProps()} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const previewHeading = await screen.findByText("文本导入预览");
    const previewContainer = previewHeading.closest("div");
    expect(previewContainer).not.toBeNull();

    const previewTable = within(previewContainer!).getByRole("table");
    const initialBodyRows = within(previewTable).getAllByRole("row").slice(1);
    expect(initialBodyRows).toHaveLength(2);

    const firstRowCells = within(initialBodyRows[0]).getAllByRole("cell");
    expect(firstRowCells[5]).toHaveTextContent("$1.03825M");
    expect(firstRowCells[6]).toHaveTextContent("$1,038,250");
    expect(firstRowCells[7]).toHaveTextContent("-");

    const secondRowCells = within(initialBodyRows[1]).getAllByRole("cell");
    expect(secondRowCells[5]).toHaveTextContent("$687.25k / $317.5k");
    expect(secondRowCells[6]).toHaveTextContent("$687,250");
    expect(secondRowCells[7]).toHaveTextContent("$317,500");

    // 矩阵单元格编辑后，文本导入预览的 Num 应同步更新为新换算值
    const matrixTable = await findMatrixPreviewTable();
    const firstInput = within(matrixTable).getByDisplayValue("$1.03825M");
    await user.clear(firstInput);
    await user.type(firstInput, "$438k");

    await waitFor(() => {
      const updatedRows = within(previewTable).getAllByRole("row").slice(1);
      const updatedFirstCells = within(updatedRows[0]).getAllByRole("cell");
      expect(updatedFirstCells[5]).toHaveTextContent("$438k");
      expect(updatedFirstCells[6]).toHaveTextContent("$438,000");
    });
  });

  test("矩阵 benchmark 输入时可搜索全量库内 benchmark", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "UnknownBench",
          benchmarkType: "General",
          rawValue: "75.5",
          valueNum: 75.5,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    const props = buildProps();
    props.benchmarks = [
      { id: 11, benchmarkName: "Bench-1", benchmarkType: "Type-A", modalities: ["Text"] },
      { id: 12, benchmarkName: "Bench-2", benchmarkType: "Type-B", modalities: ["Vision"] },
      { id: 13, benchmarkName: "SearchableBench", benchmarkType: "General", modalities: ["Text"] }
    ];

    await renderReady(<AdminConsole {...props} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("UnknownBench") as HTMLInputElement;
    
    await user.clear(benchmarkInput);
    await user.type(benchmarkInput, "search");

    await waitFor(() => {
      const dropdown = document.body.querySelector('[role="listbox"]') as HTMLElement | null;
      expect(dropdown).toBeInTheDocument();
      if (dropdown) {
        expect(within(dropdown).getByText(/SearchableBench \[General\] \[13\]/)).toBeInTheDocument();
      }
    });
  });

  test("输入 benchmark 名称后会自动打开候选下拉", async () => {
    const user = userEvent.setup();

    const previewResponse: PreviewResponse = {
      format: "paper-table",
      total: 1,
      skipped: 0,
      warningCount: 0,
      previewRows: [
        {
          rowNumber: 1,
          providerName: "OpenAI",
          modelName: "Model A",
          benchmarkName: "SomeBench",
          benchmarkType: "General",
          rawValue: "75.5",
          valueNum: 75.5,
          valueNum2: null,
          valueNote: null,
          source: "text:sample",
          valid: true
        }
      ]
    };

    mockFetchSequence(previewResponse);
    const props = buildProps();
    props.benchmarks = [
      { id: 11, benchmarkName: "Bench-1", benchmarkType: "Type-A", modalities: ["Text"] }
    ];

    await renderReady(<AdminConsole {...props} />);

    await fillCsvText(user, "dummy");
    await triggerPreview(user);

    const matrixTable = await findMatrixPreviewTable();
    const benchmarkInput = within(matrixTable).getByDisplayValue("SomeBench") as HTMLInputElement;
    
    await user.clear(benchmarkInput);
    await user.type(benchmarkInput, "Bench");

    await waitFor(() => {
      const dropdown = document.body.querySelector('[role="listbox"]') as HTMLElement | null;
      expect(dropdown).toBeInTheDocument();
    });
  });
});

describe("AdminConsole 批量保存", () => {
  test("价格管理批量保存只提交改动过的行，且不受搜索筛选影响", async () => {
    const user = userEvent.setup();
    const priceRows = [
      buildPriceRow({ modelId: 1, modelName: "Alpha Model", sourceModelId: "alpha", inputCost: 1 }),
      buildPriceRow({ modelId: 2, modelName: "Beta Model", sourceModelId: "beta", inputCost: 2 }),
      buildPriceRow({ modelId: 3, modelName: "Gamma Model", sourceModelId: "gamma", inputCost: 3 })
    ];
    const fetchMock = mockFetchSequence(
      { prices: priceRows },
      { ok: true, updatedCount: 2 },
      { prices: priceRows }
    );

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));
    expect(await screen.findByText("Alpha Model")).toBeInTheDocument();

    const alphaRow = screen.getByText("Alpha Model").closest("tr");
    const gammaRow = screen.getByText("Gamma Model").closest("tr");
    if (!alphaRow || !gammaRow) throw new Error("price rows not found");

    const alphaInput = within(alphaRow).getByPlaceholderText("$1");
    await user.clear(alphaInput);
    await user.type(alphaInput, "1.5");

    const gammaInput = within(gammaRow).getByPlaceholderText("$3");
    await user.clear(gammaInput);
    await user.type(gammaInput, "3.5");

    // 把改过的两行用搜索藏起来，批量保存仍应把它们提交上去
    await user.type(screen.getByPlaceholderText("搜索模型、Provider 或 models.dev ID"), "beta");
    await waitFor(() => {
      expect(screen.queryByText("Alpha Model")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /保存全部修改（2）/ }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => input === "/api/admin/model-prices" && init?.method === "PATCH")
      ).toBe(true);
    });

    const patchCall = fetchMock.mock.calls.find(
      ([input, init]) => input === "/api/admin/model-prices" && init?.method === "PATCH"
    );
    const body = JSON.parse(String(patchCall?.[1]?.body)) as {
      updates: Array<{ modelId: number; inputCost: number | null; manualOverride: boolean; matchStatus: string }>;
    };

    expect(body.updates).toHaveLength(2);
    expect(body.updates.map((item) => item.modelId)).toEqual([1, 3]);
    expect(body.updates[0]).toEqual(
      expect.objectContaining({ modelId: 1, inputCost: 1.5, manualOverride: true, matchStatus: "manual" })
    );
    expect(body.updates[1]).toEqual(expect.objectContaining({ modelId: 3, inputCost: 3.5 }));
  });

  test("价格管理批量保存在任一行非法时整批不提交", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({
      prices: [
        buildPriceRow({ modelId: 1, modelName: "Alpha Model", sourceModelId: "alpha", inputCost: 1 }),
        buildPriceRow({ modelId: 2, modelName: "Beta Model", sourceModelId: "beta", inputCost: 2, outputCost: 20 })
      ]
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));
    expect(await screen.findByText("Alpha Model")).toBeInTheDocument();

    const alphaRow = screen.getByText("Alpha Model").closest("tr");
    const betaRow = screen.getByText("Beta Model").closest("tr");
    if (!alphaRow || !betaRow) throw new Error("price rows not found");

    const alphaInput = within(alphaRow).getByPlaceholderText("$1");
    await user.clear(alphaInput);
    await user.type(alphaInput, "1abc");

    const betaInput = within(betaRow).getByPlaceholderText("$2");
    await user.clear(betaInput);
    await user.type(betaInput, "2.5");

    await user.click(screen.getByRole("button", { name: /保存全部修改/ }));

    expect(await screen.findByText("有 1 个模型的价格填写有误，已取消保存")).toBeInTheDocument();
    expect(screen.getByText("Alpha Model：价格必须是非负数字")).toBeInTheDocument();
    // 只有最初的 GET，没有任何 PATCH
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("价格管理没有改动时批量保存按钮为禁用，改动后计数并标记未保存", async () => {
    const user = userEvent.setup();
    mockFetchSequence({ prices: [buildPriceRow({ modelId: 1, modelName: "Model A", inputCost: 1 })] });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));
    expect(await screen.findByText("Model A")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: /保存全部修改/ })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "撤销修改" })).not.toBeInTheDocument();

    const row = screen.getByText("Model A").closest("tr");
    if (!row) throw new Error("Model A row not found");

    const inputCost = within(row).getByPlaceholderText("$1");
    await user.clear(inputCost);
    await user.type(inputCost, "1.5");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /保存全部修改（1）/ })).toBeEnabled();
    });
    expect(within(row).getByText("未保存")).toBeInTheDocument();
  });

  test("价格管理仅改写数字格式不算改动", async () => {
    const user = userEvent.setup();
    // 手动覆盖已开启，改数字格式不会连带翻转 manualOverride，剩下的差异只有写法
    mockFetchSequence({
      prices: [
        buildPriceRow({ modelId: 1, modelName: "Model A", inputCost: 1.5, manualOverride: true, matchStatus: "manual" })
      ]
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));
    expect(await screen.findByText("Model A")).toBeInTheDocument();

    const row = screen.getByText("Model A").closest("tr");
    if (!row) throw new Error("Model A row not found");

    const inputCost = within(row).getByPlaceholderText("$1.5");
    await user.clear(inputCost);
    await user.type(inputCost, "1.50");

    expect(screen.getByRole("button", { name: /保存全部修改/ })).toBeDisabled();
    expect(within(row).queryByText("未保存")).not.toBeInTheDocument();
  });

  test("价格管理撤销修改在确认后恢复草稿", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    mockFetchSequence({ prices: [buildPriceRow({ modelId: 1, modelName: "Model A", inputCost: 1 })] });

    try {
      await renderReady(<AdminConsole {...buildProps()} />);

      await user.click(screen.getByRole("tab", { name: "价格管理" }));
      expect(await screen.findByText("Model A")).toBeInTheDocument();

      const row = screen.getByText("Model A").closest("tr");
      if (!row) throw new Error("Model A row not found");

      const inputCost = within(row).getByPlaceholderText("$1") as HTMLInputElement;
      await user.clear(inputCost);
      await user.type(inputCost, "9.9");

      await user.click(await screen.findByRole("button", { name: "撤销修改" }));

      await waitFor(() => {
        expect(inputCost.value).toBe("1");
      });
      expect(confirmSpy).toHaveBeenCalled();
      expect(screen.getByRole("button", { name: /保存全部修改/ })).toBeDisabled();
    } finally {
      confirmSpy.mockRestore();
    }
  });

  test("价格管理展示发布日期并支持按发布日期搜索过滤", async () => {
    const user = userEvent.setup();
    mockFetchSequence({
      prices: [
        buildPriceRow({ modelId: 1, modelName: "Model 2024", releaseDate: "2024-05-13" }),
        buildPriceRow({ modelId: 2, modelName: "Model 2023", releaseDate: "2023-11-01" })
      ]
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));
    expect(await screen.findByText("Model 2024")).toBeInTheDocument();
    expect(screen.getByText("2024-05-13")).toBeInTheDocument();
    expect(screen.getByText("2023-11-01")).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText("搜索模型、Provider 或 models.dev ID"), "2024-05");
    await waitFor(() => {
      expect(screen.getByText("Model 2024")).toBeInTheDocument();
      expect(screen.queryByText("Model 2023")).not.toBeInTheDocument();
    });
  });

  test("价格管理允许点击修改发布日期并保存", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({
      prices: [
        buildPriceRow({ modelId: 1, modelName: "Model 2024", releaseDate: "2024-05-13" }),
        buildPriceRow({ modelId: 2, modelName: "Model Empty", releaseDate: null })
      ]
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "价格管理" }));
    expect(await screen.findByText("Model 2024")).toBeInTheDocument();

    const row1 = screen.getByText("Model 2024").closest("tr")!;
    const row2 = screen.getByText("Model Empty").closest("tr")!;

    expect(within(row1).getByText("2024-05-13")).toBeInTheDocument();
    expect(within(row2).getByText("设置日期")).toBeInTheDocument();

    // 点击已存在的日期进入编辑
    await user.click(within(row1).getByRole("button", { name: "修改 Model 2024 发布日期" }));
    const dateInput = within(row1).getByRole("textbox", { name: "输入 Model 2024 发布日期" });
    expect(dateInput).toHaveValue("2024-05-13");

    await user.clear(dateInput);
    await user.type(dateInput, "2024-06-01{Enter}");

    expect(within(row1).getByText("2024-06-01")).toBeInTheDocument();
    expect(within(row1).getByText("未保存")).toBeInTheDocument();
    expect(within(row1).getByRole("checkbox")).toBeChecked();

    // 保存单条改动
    await user.click(within(row1).getByRole("button", { name: /保存/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/model-prices",
        expect.objectContaining({
          method: "PATCH",
          body: expect.any(String)
        })
      );
    });

    const patchCall = fetchMock.mock.calls.find(
      ([input, init]) => input === "/api/admin/model-prices" && init?.method === "PATCH"
    );
    expect(patchCall).toBeDefined();
    expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual(
      expect.objectContaining({
        modelId: 1,
        releaseDate: "2024-06-01",
        manualOverride: true,
        matchStatus: "manual"
      })
    );
  });

  test("模型参数批量保存把所有改动合并成一次请求", async () => {
    const user = userEvent.setup();
    const paramsRows = [
      buildParamsRow({ modelId: 1, modelName: "Alpha Model" }),
      buildParamsRow({ modelId: 2, modelName: "Beta Model", totalParamsB: 70 }),
      buildParamsRow({ modelId: 3, modelName: "Gamma Model", totalParamsB: 8 })
    ];
    const fetchMock = mockFetchSequence(
      { params: paramsRows },
      { ok: true, updatedCount: 2 },
      { params: paramsRows }
    );

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "模型参数" }));
    expect(await screen.findByText("Alpha Model")).toBeInTheDocument();

    const alphaRow = screen.getByText("Alpha Model").closest("tr");
    const betaRow = screen.getByText("Beta Model").closest("tr");
    if (!alphaRow || !betaRow) throw new Error("params rows not found");

    await user.type(within(alphaRow).getByPlaceholderText("--"), "235");
    await user.type(within(alphaRow).getByPlaceholderText("稠密"), "22");

    const betaTotal = within(betaRow).getByPlaceholderText("70B");
    await user.clear(betaTotal);
    await user.type(betaTotal, "72");

    await user.click(screen.getByRole("button", { name: /保存全部修改（2）/ }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => input === "/api/admin/model-params" && init?.method === "PATCH")
      ).toBe(true);
    });

    const patchCall = fetchMock.mock.calls.find(
      ([input, init]) => input === "/api/admin/model-params" && init?.method === "PATCH"
    );
    const body = JSON.parse(String(patchCall?.[1]?.body)) as {
      updates: Array<{ modelId: number; totalParamsB: number | null; activatedParamsB: number | null }>;
    };

    expect(body.updates).toHaveLength(2);
    expect(body.updates[0]).toEqual(
      expect.objectContaining({ modelId: 1, totalParamsB: 235, activatedParamsB: 22 })
    );
    expect(body.updates[1]).toEqual(expect.objectContaining({ modelId: 2, totalParamsB: 72 }));
  });

  test("模型参数批量保存拦下激活参数量大于总参数量的行", async () => {
    const user = userEvent.setup();
    const fetchMock = mockFetchSequence({
      params: [buildParamsRow({ modelId: 1, modelName: "Alpha Model" })]
    });

    await renderReady(<AdminConsole {...buildProps()} />);

    await user.click(screen.getByRole("tab", { name: "模型参数" }));
    expect(await screen.findByText("Alpha Model")).toBeInTheDocument();

    const alphaRow = screen.getByText("Alpha Model").closest("tr");
    if (!alphaRow) throw new Error("params row not found");

    await user.type(within(alphaRow).getByPlaceholderText("--"), "20");
    await user.type(within(alphaRow).getByPlaceholderText("稠密"), "30");

    await user.click(screen.getByRole("button", { name: /保存全部修改/ }));

    expect(await screen.findByText("有 1 个模型的参数量填写有误，已取消保存")).toBeInTheDocument();
    expect(screen.getByText("Alpha Model：激活参数量不能大于总参数量")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("AdminConsole 预览矩阵编辑后刷新库内重复", () => {
  const previewResponse = {
    format: "matrix-table",
    total: 1,
    skipped: 0,
    duplicateCount: 0,
    modelColumns: ["Model A"],
    warningCount: 0,
    warnings: [],
    previewRows: [
      {
        rowNumber: 2,
        providerName: "OpenAI",
        modelName: "Model A",
        benchmarkName: "MMLU",
        benchmarkType: "general",
        rawValue: "85.0",
        originalRawValue: "85.0",
        valueNum: 85,
        valueNum2: null,
        valueNote: null,
        source: "paper-src",
        valid: true,
        isDuplicate: false
      }
    ]
  };

  type DuplicateCheckRequest = {
    source: string;
    rows: Array<{ modelName: string; benchmarkName: string; rawValue: string }>;
  };

  function createDuplicateCheckFetchMock(options?: { failFirstCheck?: boolean }) {
    const calls: DuplicateCheckRequest[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

      if (url === "/api/admin/import-csv/preview") {
        return createJsonResponse(previewResponse);
      }

      if (url === "/api/admin/import-csv/check-duplicates") {
        const body = JSON.parse(String(init?.body ?? "{}")) as DuplicateCheckRequest;
        calls.push(body);
        if (options?.failFirstCheck && calls.length === 1) {
          return createJsonResponse({ error: "临时查重失败" }, false, 500);
        }
        // 模拟库内已有 88.0：只有编辑成 88.0 之后才应当被标记为重复
        const rows = body.rows.map((row) => row.rawValue.trim() === "88.0"
          ? { isDuplicate: true, duplicateSlotKey: "model a::mmlu" }
          : { isDuplicate: false });
        return createJsonResponse({
          checked: true,
          rows,
          duplicateCount: rows.filter((row) => row.isDuplicate).length,
          warnings: []
        });
      }

      if (url === "/api/admin/benchmarks/preview-value-overlap") {
        return createJsonResponse({ stats: [] });
      }

      if (url === "/api/admin/import-csv") {
        return createJsonResponse({
          format: "structured-csv",
          total: 1,
          skipped: 0,
          inserted: 1,
          warningCount: 0,
          warnings: []
        });
      }

      return createJsonResponse({});
    });

    vi.stubGlobal("fetch", fetchMock);
    return calls;
  }

  async function setupPreview(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByPlaceholderText(/source（可选/i), "paper-src");
    await user.type(screen.getByLabelText("粘贴 CSV / 文本"), "Benchmark,Model A\nMMLU,85.0");
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));
    return findMatrixPreviewTable();
  }

  test("输入框聚焦期间不查库，失焦后按新内容自动重查并更新忽略状态", async () => {
    const user = userEvent.setup();
    const calls = createDuplicateCheckFetchMock();
    await renderReady(<AdminConsole {...buildProps()} />);

    const matrixTable = await setupPreview(user);
    expect(screen.getByText(/当前草稿：1 条可提交，忽略\/空值 0 条/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "刷新库内重复" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("修改后自动刷新")).not.toBeInTheDocument();

    const scoreInput = within(matrixTable).getByDisplayValue("85.0");
    await user.clear(scoreInput);
    await user.type(scoreInput, "88.0");

    // 焦点还在输入框里：即使过了合并窗口，也不能拿半成品内容去查库
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
    });
    expect(scoreInput).toHaveFocus();
    expect(calls.some((call) => call.rows.some((row) => row.rawValue === "88.0"))).toBe(false);

    fireEvent.focusOut(scoreInput);

    await waitFor(() => {
      expect(within(matrixTable).getByText("已忽略不导入")).toBeInTheDocument();
    }, { timeout: 3000 });

    expect(screen.getByText(/库内重复已忽略：1 条/)).toBeInTheDocument();
    expect(screen.getByText(/当前草稿：0 条可提交，忽略\/空值 1 条/)).toBeInTheDocument();
    expect(calls.some((call) => call.rows.some((row) => row.rawValue === "88.0"))).toBe(true);
  });

  test("查重失败后，下一次失焦会自动重试，不依赖手动按钮", async () => {
    const user = userEvent.setup();
    const calls = createDuplicateCheckFetchMock({ failFirstCheck: true });
    await renderReady(<AdminConsole {...buildProps()} />);

    const matrixTable = await setupPreview(user);

    // 预览后的首次自动检查失败
    await waitFor(() => {
      expect(screen.getByText(/失焦时会自动重试/)).toBeInTheDocument();
    }, { timeout: 3000 });
    expect(calls).toHaveLength(1);

    // 再次聚焦并失焦，同一内容应自动重试
    const scoreInput = within(matrixTable).getByDisplayValue("85.0");
    await user.click(scoreInput);
    fireEvent.focusOut(scoreInput);

    await waitFor(() => {
      expect(screen.getByText(/已按当前矩阵更新/)).toBeInTheDocument();
    }, { timeout: 3000 });
    expect(calls).toHaveLength(2);
  });

  test("点击执行导入后暂停失焦自动校验，输入框失焦不再请求 check-duplicates 直到重新预览恢复", async () => {
    const user = userEvent.setup();
    const calls = createDuplicateCheckFetchMock();
    await renderReady(<AdminConsole {...buildProps()} />);

    const matrixTable = await setupPreview(user);
    expect(screen.getByText(/当前草稿：1 条可提交，忽略\/空值 0 条/)).toBeInTheDocument();

    // 点击执行导入
    const importButton = screen.getByRole("button", { name: "执行导入" });
    await user.click(importButton);

    // 提示已执行导入，失焦校验已暂停（刷新后恢复）
    expect(await screen.findByText(/已执行导入，失焦校验已暂停（刷新后恢复）/)).toBeInTheDocument();

    const callsCountBeforeBlur = calls.length;

    // 修改数值并失焦
    const scoreInput = within(matrixTable).getByDisplayValue("85.0");
    await user.clear(scoreInput);
    await user.type(scoreInput, "88.0");
    fireEvent.focusOut(scoreInput);

    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
    });

    // 查重接口不应被调用
    expect(calls.length).toBe(callsCountBeforeBlur);
    expect(within(matrixTable).queryByText("已忽略不导入")).not.toBeInTheDocument();

    // 重新点击“预览导入结果”（刷新预览）
    await user.click(screen.getByRole("button", { name: "预览导入结果" }));
    await waitFor(() => {
      expect(screen.queryByText(/已执行导入，失焦校验已暂停/)).not.toBeInTheDocument();
    });

    // 恢复后失焦触发自动校验
    const reloadedMatrixTable = await findMatrixPreviewTable();
    const reloadedScoreInput = within(reloadedMatrixTable).getByDisplayValue("85.0");
    await user.clear(reloadedScoreInput);
    await user.type(reloadedScoreInput, "88.0");
    fireEvent.focusOut(reloadedScoreInput);

    await waitFor(() => {
      expect(within(reloadedMatrixTable).getByText("已忽略不导入")).toBeInTheDocument();
    }, { timeout: 3000 });
    expect(calls.some((call) => call.rows.some((row) => row.rawValue === "88.0"))).toBe(true);
  });

  test("在输入框聚焦期间鼠标按下执行导入按钮，立即暂停失焦查库", async () => {
    const user = userEvent.setup();
    const calls = createDuplicateCheckFetchMock();
    await renderReady(<AdminConsole {...buildProps()} />);

    const matrixTable = await setupPreview(user);
    const scoreInput = within(matrixTable).getByDisplayValue("85.0");
    await user.clear(scoreInput);
    await user.type(scoreInput, "88.0");
    expect(scoreInput).toHaveFocus();

    const importButton = screen.getByRole("button", { name: "执行导入" });
    // 模拟鼠标按下执行导入（在 focusOut 触发前）
    fireEvent.mouseDown(importButton);
    fireEvent.focusOut(scoreInput);

    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
    });

    // 失焦查库被立即拦截，不会对 88.0 发送查重请求
    expect(calls.some((call) => call.rows.some((row) => row.rawValue === "88.0"))).toBe(false);
  });

  test("取消导入确认弹窗后不会残留暂停态", async () => {
    const user = userEvent.setup();
    createDuplicateCheckFetchMock();
    await renderReady(<AdminConsole {...buildProps()} />);

    await setupPreview(user);

    // 预览后修改来源，点击执行导入会先弹出来源变更确认
    const sourceInput = screen.getByPlaceholderText(/source（可选/i);
    await user.clear(sourceInput);
    await user.type(sourceInput, "another-src");

    await user.click(screen.getByRole("button", { name: "执行导入" }));
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByText(/已执行导入，失焦校验已暂停/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    // 未真正导入，取消后暂停态应被解除
    await waitFor(() => {
      expect(screen.queryByText(/已执行导入，失焦校验已暂停/)).not.toBeInTheDocument();
    });
  });
});
