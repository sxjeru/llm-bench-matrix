import { beforeEach, describe, expect, test, vi } from "vitest";

import { GET } from "@/app/api/public/records/cell-history/route";
import {
  PUBLIC_CACHE_CONTROL_BROWSER,
  PUBLIC_CACHE_CONTROL_CDN,
  PUBLIC_CACHE_CONTROL_VERCEL,
  PUBLIC_NO_STORE_CACHE_CONTROL
} from "@/app/api/public/cache-headers";
import { getCellHistoryByRecordId } from "@/lib/db/queries";
import { getCacheVersions } from "@/lib/cache-versions";
import { CacheVersionChangedError } from "@/lib/cache-version-changed";

vi.mock("@/lib/db/queries", () => ({
  getCellHistoryByRecordId: vi.fn()
}));

vi.mock("@/lib/cache-versions", () => ({
  getCacheVersions: vi.fn()
}));

describe("GET /api/public/records/cell-history", () => {
  beforeEach(() => {
    vi.mocked(getCellHistoryByRecordId).mockReset();
    vi.mocked(getCacheVersions).mockReset();
    vi.mocked(getCacheVersions).mockResolvedValue({
      dashboard: "dash-v1",
      pricing: "price-v1",
      settings: "settings-v1",
      admin_entities: "admin-v1"
    });
  });

  test("缺少或非法 recordId 返回 400", async () => {
    const res1 = await GET(new Request("https://example.com/api/public/records/cell-history"));
    const res2 = await GET(new Request("https://example.com/api/public/records/cell-history?recordId=abc"));
    const res3 = await GET(new Request("https://example.com/api/public/records/cell-history?recordId=0"));

    expect(res1.status).toBe(400);
    expect(res2.status).toBe(400);
    expect(res3.status).toBe(400);
    expect(res1.headers.get("Cache-Control")).toBe(PUBLIC_NO_STORE_CACHE_CONTROL);
    expect(getCellHistoryByRecordId).not.toHaveBeenCalled();
  });

  test("命中有效 recordId 返回时序列表与公共缓存头", async () => {
    vi.mocked(getCellHistoryByRecordId).mockResolvedValue([
      {
        recordId: 10,
        valueRaw: "10.1",
        valueNum: 10.1,
        valueNum2: null,
        valueNote: null,
        source: "text:Artificial Analysis",
        benchTime: "2026-11-01T00:00:00.000Z"
      },
      {
        recordId: 20,
        valueRaw: "10.5",
        valueNum: 10.5,
        valueNum2: null,
        valueNote: null,
        source: "text:Artificial Analysis",
        benchTime: "2026-11-02T00:00:00.000Z"
      }
    ]);

    const response = await GET(new Request("https://example.com/api/public/records/cell-history?recordId=20"));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(getCellHistoryByRecordId).toHaveBeenCalledWith(20, "dash-v1");
    expect(payload.entries).toHaveLength(2);
    expect(response.headers.get("Cache-Control")).toBe(PUBLIC_CACHE_CONTROL_BROWSER);
    expect(response.headers.get("CDN-Cache-Control")).toBe(PUBLIC_CACHE_CONTROL_CDN);
    expect(response.headers.get("Vercel-CDN-Cache-Control")).toBe(PUBLIC_CACHE_CONTROL_VERCEL);
    expect(response.headers.get("ETag")).toBe('"cell-history:dash-v1:20"');
  });

  test("If-None-Match 命中 304 时跳过数据库查询", async () => {
    const response = await GET(
      new Request("https://example.com/api/public/records/cell-history?recordId=20", {
        headers: { "If-None-Match": '"cell-history:dash-v1:20"' }
      })
    );

    expect(response.status).toBe(304);
    expect(getCellHistoryByRecordId).not.toHaveBeenCalled();
  });

  test("记录不存在返回 404 且不进公共缓存", async () => {
    vi.mocked(getCellHistoryByRecordId).mockResolvedValue(null);

    const response = await GET(new Request("https://example.com/api/public/records/cell-history?recordId=999"));

    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe(PUBLIC_NO_STORE_CACHE_CONTROL);
  });

  test("查询期间版本变化时自动重试并使用新版本 ETag", async () => {
    const newer = {
      dashboard: "dash-v2",
      pricing: "price-v1",
      settings: "settings-v1",
      admin_entities: "admin-v1"
    };
    vi.mocked(getCellHistoryByRecordId)
      .mockRejectedValueOnce(new CacheVersionChangedError(newer))
      .mockResolvedValueOnce([
        {
          recordId: 20,
          valueRaw: "10.5",
          valueNum: 10.5,
          valueNum2: null,
          valueNote: null,
          source: "text:Artificial Analysis",
          benchTime: "2026-11-02T00:00:00.000Z"
        }
      ]);

    const response = await GET(new Request("https://example.com/api/public/records/cell-history?recordId=20"));

    expect(response.status).toBe(200);
    expect(getCellHistoryByRecordId).toHaveBeenNthCalledWith(1, 20, "dash-v1");
    expect(getCellHistoryByRecordId).toHaveBeenNthCalledWith(2, 20, "dash-v2");
    expect(response.headers.get("ETag")).toBe('"cell-history:dash-v2:20"');
    expect(response.headers.get("X-Dashboard-Version")).toBe("dash-v2");
  });

  test("recordId 超出 Postgres int4 范围时返回 400", async () => {
    const response = await GET(
      new Request("https://example.com/api/public/records/cell-history?recordId=2147483648")
    );
    expect(response.status).toBe(400);
    expect(getCellHistoryByRecordId).not.toHaveBeenCalled();
  });
});
