import { NextResponse } from "next/server";
import { logApiEvent, withApiLogging } from "@/lib/api-logging";
import { createWarningThrottle } from "@/lib/log-throttle";
import { createRateLimiter, getRateLimitKey } from "@/lib/rate-limit";
import { fetchGithubStarCount } from "@/lib/github-stars";
import {
  getLastKnownStarCount,
  GITHUB_STARS_CACHE_HEADERS,
  setLastKnownStarCount
} from "./helpers";

export const dynamic = "force-dynamic";

const shouldLogFallbackWarning = createWarningThrottle();
const limiter = createRateLimiter(60, 60_000);

export function GET(request: Request) {
  return withApiLogging(request, "api.public.github_stars", () => handleGithubStarsRequest(request));
}

async function handleGithubStarsRequest(request: Request) {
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

  const count = await fetchGithubStarCount(request.signal);

  if (count !== null) {
    setLastKnownStarCount(count);
    return NextResponse.json(
      { count, stargazers_count: count },
      { headers: GITHUB_STARS_CACHE_HEADERS }
    );
  }

  // Graceful fallback to last known star count if GitHub rate limits or fails
  const lastKnownStarCount = getLastKnownStarCount();
  const fallbackSource = lastKnownStarCount !== null ? "last_known" : "empty";
  if (shouldLogFallbackWarning("api.public.github_stars.upstream_fallback", fallbackSource)) {
    logApiEvent(request, "warn", "api.public.github_stars.upstream_fallback", {
      fallbackUsed: true,
      fallbackSource
    });
  }
  if (lastKnownStarCount !== null) {
    return NextResponse.json(
      { count: lastKnownStarCount, stargazers_count: lastKnownStarCount },
      { headers: GITHUB_STARS_CACHE_HEADERS }
    );
  }

  return NextResponse.json(
    { count: null, stargazers_count: null },
    {
      status: 503,
      headers: {
        "Cache-Control": "public, max-age=30, stale-while-revalidate=60"
      }
    }
  );
}
