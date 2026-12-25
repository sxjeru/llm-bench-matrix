import { afterEach, describe, expect, test, vi } from "vitest";
import { createRateLimiter, getRateLimitKey } from "@/lib/rate-limit";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("createRateLimiter", () => {
  test("enforces maxEntries bound by evicting expired then oldest entries", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T00:00:00.000Z"));
    const limiter = createRateLimiter(2, 1000, { maxEntries: 2 });

    expect(limiter.check("a").allowed).toBe(true);
    expect(limiter.check("b").allowed).toBe(true);
    // "a" is oldest active entry; adding "c" evicts "a" so "a" gets a fresh window
    expect(limiter.check("c").allowed).toBe(true);
    expect(limiter.check("a")).toEqual({ allowed: true, remaining: 1, retryAfterMs: 0 });
    expect(limiter.check("a")).toEqual({ allowed: true, remaining: 0, retryAfterMs: 0 });
    expect(limiter.check("a").allowed).toBe(false);
  });

  test("purges expired entries before evicting active entries", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-25T00:00:00.000Z"));
    const limiter = createRateLimiter(1, 1000, { maxEntries: 2 });

    expect(limiter.check("expired").allowed).toBe(true);
    vi.advanceTimersByTime(500);
    expect(limiter.check("active").allowed).toBe(true);
    expect(limiter.check("active").allowed).toBe(false);

    vi.advanceTimersByTime(600);
    // "expired" is past windowMs; inserting "new" should purge it without evicting "active"
    expect(limiter.check("new").allowed).toBe(true);
    expect(limiter.check("active").allowed).toBe(false);
  });
});

describe("getRateLimitKey", () => {
  test("uses rightmost x-forwarded-for hop instead of client-spoofable leftmost hop", () => {
    vi.stubEnv("VERCEL", "");
    const req = new Request("https://example.test/api/public/dashboard", {
      headers: { "x-forwarded-for": "1.1.1.1, 2.2.2.2, 198.51.100.7" }
    });
    expect(getRateLimitKey(req)).toBe("198.51.100.7");
  });

  test("prefers x-real-ip over x-forwarded-for", () => {
    vi.stubEnv("VERCEL", "");
    const req = new Request("https://example.test/api/public/dashboard", {
      headers: {
        "x-real-ip": "203.0.113.10",
        "x-forwarded-for": "1.1.1.1, 198.51.100.7"
      }
    });
    expect(getRateLimitKey(req)).toBe("203.0.113.10");
  });

  test("prefers x-vercel-forwarded-for when running on Vercel", () => {
    vi.stubEnv("VERCEL", "1");
    const req = new Request("https://example.test/api/public/dashboard", {
      headers: {
        "x-vercel-forwarded-for": "192.0.2.55",
        "x-real-ip": "203.0.113.10",
        "x-forwarded-for": "1.1.1.1"
      }
    });
    expect(getRateLimitKey(req)).toBe("192.0.2.55");
  });

  test("falls back to global when no IP headers are present", () => {
    vi.stubEnv("VERCEL", "");
    const req = new Request("https://example.test/api/public/dashboard");
    expect(getRateLimitKey(req)).toBe("global");
  });
});
