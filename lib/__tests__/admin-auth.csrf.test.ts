import { describe, expect, test, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({
  db: { select: vi.fn(), insert: vi.fn(), transaction: vi.fn() }
}));

import { verifySameOriginRequest } from "@/lib/admin-auth";

describe("verifySameOriginRequest", () => {
  test("allows safe HTTP methods regardless of origin", () => {
    const req = new Request("https://llm.sxjeru.top/api/admin/settings", {
      method: "GET",
      headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" }
    });
    expect(verifySameOriginRequest(req)).toBe(true);
  });

  test("allows same-origin mutating requests and requests without origin headers", () => {
    expect(
      verifySameOriginRequest(new Request("https://llm.sxjeru.top/api/admin/settings", {
        method: "POST",
        headers: { origin: "https://llm.sxjeru.top", "sec-fetch-site": "same-origin" }
      }))
    ).toBe(true);

    expect(
      verifySameOriginRequest(new Request("http://localhost:3000/api/admin/settings", {
        method: "POST",
        headers: {
          origin: "https://llm.sxjeru.top",
          "x-forwarded-host": "llm.sxjeru.top",
          "x-forwarded-proto": "https"
        }
      }))
    ).toBe(true);

    expect(
      verifySameOriginRequest(new Request("https://llm.sxjeru.top/api/admin/settings", {
        method: "POST"
      }))
    ).toBe(true);
  });

  test("rejects cross-site, null, malformed, and mismatched origins", () => {
    expect(
      verifySameOriginRequest(new Request("https://llm.sxjeru.top/api/admin/settings", {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" }
      }))
    ).toBe(false);

    expect(
      verifySameOriginRequest(new Request("https://llm.sxjeru.top/api/admin/settings", {
        method: "POST",
        headers: { origin: "https://evil.example" }
      }))
    ).toBe(false);

    expect(
      verifySameOriginRequest(new Request("https://llm.sxjeru.top/api/admin/settings", {
        method: "POST",
        headers: { origin: "null" }
      }))
    ).toBe(false);

    expect(
      verifySameOriginRequest(new Request("https://llm.sxjeru.top/api/admin/settings", {
        method: "DELETE",
        headers: { origin: "not-a-url" }
      }))
    ).toBe(false);
  });
});
