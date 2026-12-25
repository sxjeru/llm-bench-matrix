import { NextResponse } from "next/server";
import { withApiLogging } from "@/lib/api-logging";
import { getCellHistoryByRecordId, type CellHistoryEntry } from "@/lib/db/queries";
import { createRateLimiter, getRateLimitKey } from "@/lib/rate-limit";
import { getCacheVersions } from "@/lib/cache-versions";
import { CacheVersionChangedError } from "@/lib/cache-version-changed";
import { ifNoneMatchMatches } from "@/lib/http-etag";
import {
  PUBLIC_CACHE_CONTROL_BROWSER,
  PUBLIC_CACHE_CONTROL_CDN,
  PUBLIC_CACHE_CONTROL_VERCEL,
  PUBLIC_NO_STORE_CACHE_CONTROL
} from "../../cache-headers";

// 120 requests per IP per 60-second window for lightweight single-cell trend clicks
const limiter = createRateLimiter(120, 60_000);

const PG_INT4_MAX = 2_147_483_647;

function parseRecordId(raw: string | null): number | null {
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= PG_INT4_MAX ? parsed : null;
}

function createCellHistoryEtag(dashboardVersion: string, recordId: number) {
  return `"cell-history:${dashboardVersion}:${recordId}"`;
}

export function GET(request: Request) {
  return withApiLogging(request, "api.public.records.cell_history", () => handleCellHistoryRequest(request));
}

async function handleCellHistoryRequest(request: Request) {
  const clientKey = getRateLimitKey(request);
  const rateLimit = limiter.check(clientKey);

  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      {
        status: 429,
        headers: {
          "Cache-Control": PUBLIC_NO_STORE_CACHE_CONTROL,
          "Retry-After": String(Math.ceil(rateLimit.retryAfterMs / 1000)),
          "X-RateLimit-Remaining": "0"
        }
      }
    );
  }

  const url = new URL(request.url);
  const recordId = parseRecordId(url.searchParams.get("recordId"));
  if (!recordId) {
    return NextResponse.json(
      { error: "Invalid recordId" },
      { status: 400, headers: { "Cache-Control": PUBLIC_NO_STORE_CACHE_CONTROL } }
    );
  }

  let { dashboard: dashboardVersion } = await getCacheVersions();
  let etag = createCellHistoryEtag(dashboardVersion, recordId);

  const headers = {
    "Cache-Control": PUBLIC_CACHE_CONTROL_BROWSER,
    "CDN-Cache-Control": PUBLIC_CACHE_CONTROL_CDN,
    "Vercel-CDN-Cache-Control": PUBLIC_CACHE_CONTROL_VERCEL,
    "X-Dashboard-Version": dashboardVersion,
    ETag: etag,
    "X-RateLimit-Remaining": String(rateLimit.remaining)
  };

  if (ifNoneMatchMatches(request.headers.get("if-none-match"), etag)) {
    return new NextResponse(null, { status: 304, headers });
  }

  let entries: CellHistoryEntry[] | null;
  for (let attempt = 0; ; attempt += 1) {
    try {
      entries = await getCellHistoryByRecordId(recordId, dashboardVersion);
      break;
    } catch (error) {
      if (!(error instanceof CacheVersionChangedError) || attempt >= 2) throw error;
      dashboardVersion = error.versions.dashboard;
    }
  }

  if (!entries) {
    return NextResponse.json(
      { error: "Record not found" },
      { status: 404, headers: { "Cache-Control": PUBLIC_NO_STORE_CACHE_CONTROL } }
    );
  }

  etag = createCellHistoryEtag(dashboardVersion, recordId);
  headers.ETag = etag;
  headers["X-Dashboard-Version"] = dashboardVersion;

  return NextResponse.json({ entries }, { headers });
}
