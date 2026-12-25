/**
 * Simple in-memory fixed-window rate limiter with bounded storage.
 *
 * Designed for serverless / single-instance deployments.
 * For multi-instance deployments behind a load balancer, consider
 * using a shared store like Redis (e.g. @upstash/ratelimit).
 */

type RateLimitEntry = {
  count: number;
  windowStart: number;
};

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
};

export type RateLimiterOptions = {
  maxEntries?: number;
};

export type RateLimiter = {
  check: (key: string) => RateLimitResult;
};

const DEFAULT_MAX_ENTRIES = 10_000;

/**
 * Create a rate limiter with a fixed window and capped entry count.
 *
 * @param limit    Maximum number of requests allowed in `windowMs`.
 * @param windowMs Window duration in milliseconds.
 * @param options  Optional bounds configuration (`maxEntries`, defaults to 10,000).
 */
export function createRateLimiter(
  limit: number,
  windowMs: number,
  options?: RateLimiterOptions
): RateLimiter {
  const maxEntries = Math.max(1, Math.floor(options?.maxEntries ?? DEFAULT_MAX_ENTRIES));
  const store = new Map<string, RateLimitEntry>();
  let lastCleanup = Date.now();

  function purgeExpired(now: number) {
    for (const [key, entry] of store.entries()) {
      if (now - entry.windowStart >= windowMs) {
        store.delete(key);
      }
    }
  }

  function cleanup(now: number) {
    // Only run periodic cleanup at most once every 60 seconds
    if (now - lastCleanup < 60_000) return;
    lastCleanup = now;
    purgeExpired(now);
  }

  function ensureCapacity(now: number) {
    if (store.size < maxEntries) return;
    purgeExpired(now);
    while (store.size >= maxEntries) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
    }
  }

  return {
    check(key: string): RateLimitResult {
      const now = Date.now();
      cleanup(now);

      const entry = store.get(key);

      // No entry or window expired – start fresh
      if (!entry || now - entry.windowStart >= windowMs) {
        if (!entry) {
          ensureCapacity(now);
        }
        store.set(key, { count: 1, windowStart: now });
        return { allowed: limit > 0, remaining: Math.max(0, limit - 1), retryAfterMs: 0 };
      }

      // Within window and under limit
      if (entry.count < limit) {
        entry.count += 1;
        return { allowed: true, remaining: limit - entry.count, retryAfterMs: 0 };
      }

      // Over limit
      const retryAfterMs = Math.max(0, windowMs - (now - entry.windowStart));
      return { allowed: false, remaining: 0, retryAfterMs };
    }
  };
}

/**
 * Extract a client identifier from request headers for rate limiting / login guard.
 *
 * Priority:
 * 1. `x-vercel-forwarded-for` when running on Vercel (overwritten by Vercel edge).
 * 2. `x-real-ip` (commonly overwritten by reverse proxies).
 * 3. Rightmost hop of `x-forwarded-for` (appended by standard proxies; leftmost is client-spoofable).
 *
 * Falls back to "global" if no identifiable IP is present.
 */
export function getRateLimitKey(request: Request): string {
  if (process.env.VERCEL === "1") {
    const vercelForwarded = request.headers.get("x-vercel-forwarded-for") || "";
    const vercelIp = vercelForwarded.split(",")[0]?.trim();
    if (vercelIp) return vercelIp.slice(0, 128);
  }

  const realIp = request.headers.get("x-real-ip")?.trim() || "";
  if (realIp) return realIp.slice(0, 128);

  const forwarded = request.headers.get("x-forwarded-for") || "";
  const hops = forwarded
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const rightmostHop = hops.length > 0 ? hops[hops.length - 1] : "";

  return (rightmostHop || "global").slice(0, 128);
}
