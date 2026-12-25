let lastKnownActiveCount: number | null = null;

export const ACTIVE_VISITORS_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
  "CDN-Cache-Control": "public, s-maxage=30",
  "Vercel-CDN-Cache-Control": "public, s-maxage=30, stale-while-revalidate=60"
};

export const DISABLED_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300, stale-while-revalidate=86400",
  "CDN-Cache-Control": "public, s-maxage=300",
  "Vercel-CDN-Cache-Control": "public, s-maxage=300, stale-while-revalidate=86400"
};

export function getLastKnownActiveCount(): number | null {
  return lastKnownActiveCount;
}

export function setLastKnownActiveCount(count: number | null): void {
  lastKnownActiveCount = count;
}

export function _resetLastKnownActiveCountForTest(): void {
  lastKnownActiveCount = null;
}
