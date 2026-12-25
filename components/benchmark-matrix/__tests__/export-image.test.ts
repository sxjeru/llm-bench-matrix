import { afterEach, describe, expect, test, vi } from "vitest";

const html2canvasMock = vi.fn();

vi.mock("html2canvas-pro", () => ({
  default: html2canvasMock
}));

import { renderElementToImageBlob } from "@/components/benchmark-matrix/export-image";

function createCanvasStub(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.toBlob = (callback) => {
    callback(new Blob(["ok"], { type: "image/png" }));
  };
  return canvas;
}

describe("renderElementToImageBlob", () => {
  afterEach(() => {
    html2canvasMock.mockReset();
    document.body.innerHTML = "";
  });

  test("表格导出按 border-box 补齐外框、保留自然列宽并收紧底部留白", async () => {
    const container = document.createElement("div");
    container.style.boxSizing = "border-box";
    container.style.border = "1px solid rgba(53, 73, 116, 0.35)";

    const table = document.createElement("table");
    table.style.width = "max-content";
    const footnote = document.createElement("div");
    footnote.setAttribute("data-export-footnote-element", "true");
    container.appendChild(table);
    container.appendChild(footnote);
    document.body.appendChild(container);

    Object.defineProperty(table, "offsetWidth", { value: 910, configurable: true });
    Object.defineProperty(table, "clientWidth", { value: 910, configurable: true });
    Object.defineProperty(table, "scrollWidth", { value: 915, configurable: true });
    Object.defineProperty(table, "offsetHeight", { value: 667, configurable: true });
    Object.defineProperty(table, "clientHeight", { value: 667, configurable: true });
    Object.defineProperty(table, "scrollHeight", { value: 667, configurable: true });
    Object.defineProperty(footnote, "offsetHeight", { value: 22, configurable: true });

    let capturedOptions: Record<string, unknown> | undefined;
    html2canvasMock.mockImplementation(async (_el: HTMLElement, options: Record<string, unknown>) => {
      capturedOptions = options;
      const onclone = options.onclone as ((doc: Document) => void) | undefined;
      onclone?.(document);
      return createCanvasStub();
    });

    await renderElementToImageBlob(container, 2, "image/png");

    expect(capturedOptions).toMatchObject({
      width: 912,
      height: 692,
      windowWidth: 912,
      windowHeight: 692,
      scale: 2
    });
    expect(container.style.width).toBe("912px");
    expect(container.style.height).toBe("692px");
    expect(container.style.overflow).toBe("visible");
    expect(container.style.maxHeight).toBe("none");
    expect(table.style.minWidth).toBe("");
    expect(table.style.borderCollapse).toBe("separate");
    expect(table.style.borderSpacing).toBe("0px");
    expect(container.hasAttribute("data-h2c-export-root")).toBe(false);
  });

  test("非表格元素导出维持原有 4px 底部缓冲", async () => {
    const container = document.createElement("div");
    container.style.boxSizing = "border-box";
    document.body.appendChild(container);

    Object.defineProperty(container, "scrollWidth", { value: 600, configurable: true });
    Object.defineProperty(container, "clientWidth", { value: 600, configurable: true });
    Object.defineProperty(container, "scrollHeight", { value: 400, configurable: true });
    Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });

    let capturedOptions: Record<string, unknown> | undefined;
    html2canvasMock.mockImplementation(async (_el: HTMLElement, options: Record<string, unknown>) => {
      capturedOptions = options;
      const onclone = options.onclone as ((doc: Document) => void) | undefined;
      onclone?.(document);
      return createCanvasStub();
    });

    await renderElementToImageBlob(container, 2, "image/png");

    expect(capturedOptions).toMatchObject({
      width: 600,
      height: 404,
      windowWidth: 600,
      windowHeight: 404
    });
  });
});
