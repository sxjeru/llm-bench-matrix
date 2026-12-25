let lastKnownStarCount: number | null = null;

export const GITHUB_STARS_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300, stale-while-revalidate=86400",
  "CDN-Cache-Control": "public, s-maxage=1800",
  "Vercel-CDN-Cache-Control": "public, s-maxage=1800, stale-while-revalidate=86400"
};

export function getLastKnownStarCount(): number | null {
  return lastKnownStarCount;
}

export function setLastKnownStarCount(count: number | null): void {
  lastKnownStarCount = count;
}

export function _resetLastKnownStarCountForTest(): void {
  lastKnownStarCount = null;
}

export function _setLastKnownStarCountForTest(count: number | null): void {
  lastKnownStarCount = count;
}
