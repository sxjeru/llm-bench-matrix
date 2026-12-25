import { NextResponse } from "next/server";
import { logApiEvent, withApiLogging } from "@/lib/api-logging";
import { createWarningThrottle } from "@/lib/log-throttle";
import { createRateLimiter, getRateLimitKey } from "@/lib/rate-limit";
import { fetchUmamiActiveVisitors, getUmamiActiveConfig } from "@/lib/umami-active-server";
import {
  ACTIVE_VISITORS_CACHE_HEADERS,
  DISABLED_CACHE_HEADERS,
  getLastKnownActiveCount,
  setLastKnownActiveCount
} from "./helpers";

export const dynamic = "force-dynamic";

const shouldLogFallbackWarning = createWarningThrottle();
const limiter = createRateLimiter(60, 60_000);

export function GET(request: Request) {
  return withApiLogging(request, "api.public.active_visitors", () => handleActiveVisitorsRequest(request));
}

async function handleActiveVisitorsRequest(request: Request) {
  const rateLimit = limiter.check(getRateLimitKey(request));
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(Math.ceil(rateLimit.retryAfterMs / 1000))
        }
      }
    );
  }

  // If env not provided, return null without errors
  if (!getUmamiActiveConfig()) {
    return NextResponse.json(
      { active: null, enabled: false },
      { headers: DISABLED_CACHE_HEADERS }
    );
  }

  const count = await fetchUmamiActiveVisitors(request.signal);

  if (count !== null) {
    setLastKnownActiveCount(count);
    return NextResponse.json(
      { active: count, enabled: true },
      { headers: ACTIVE_VISITORS_CACHE_HEADERS }
    );
  }

  // Graceful fallback to last known count if transient failure
  const lastKnownActiveCount = getLastKnownActiveCount();
  const fallbackSource = lastKnownActiveCount !== null ? "last_known" : "empty";
  if (shouldLogFallbackWarning("api.public.active_visitors.upstream_fallback", fallbackSource)) {
    logApiEvent(request, "warn", "api.public.active_visitors.upstream_fallback", {
      fallbackUsed: true,
      fallbackSource
    });
  }
  if (lastKnownActiveCount !== null) {
    return NextResponse.json(
      { active: lastKnownActiveCount, enabled: true },
      { headers: ACTIVE_VISITORS_CACHE_HEADERS }
    );
  }

  return NextResponse.json(
    { active: null, enabled: true },
    {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=15, stale-while-revalidate=30"
      }
    }
  );
}
