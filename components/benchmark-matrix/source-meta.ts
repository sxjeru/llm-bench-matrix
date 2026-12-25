import { isValidHexColor, resolveProviderBrandColorForDarkTheme } from "@/lib/provider-config";
import { SOURCE_ALL, SOURCE_EMPTY, SOURCE_GROUP_AUTO_COLLAPSE_LIMIT } from "./constants";
import { compareSourceTabKeysByVersion, getModelFamilyMatchKey } from "./model-matching";
import { createSearchMatcher } from "./search-match";
import type { SourceOption } from "./selectors";
import type { MatrixInputRow } from "./types";
import {
  getSourceKey,
  isArtificialAnalysisSource,
  normalizeMatchToken,
  parseTimestampMs,
  sourceTabDisplayLabel
} from "./utils";

export type SourcePickerSortMode = "provider" | "recent" | "alpha";
export type SourceGroupSortMode = "count" | "alpha";
export type SourcePickerScope = "all" | "pinned" | "recent" | "new";

export type SourceMeta = {
  key: string;
  label: string;
  displayText: string;
  isAll: boolean;
  isAggregator: boolean;
  isEmpty: boolean;
  providerName: string;
  groupKey: string;
  groupLabel: string;
  /** 仅在匹配到明确品牌色或已知厂商时提供圆点颜色；All / 未标注保持 null */
  brandDotColor: string | null;
  /** 仅在 DB 配置了有效 providerBrandColor 时存在 */
  configuredBrandColor: string | null;
  familyKey: string;
  earliestAddedAtMs: number | null;
  latestUpdatedAtMs: number | null;
  isNew: boolean;
};

export type SourceMetaGroup = {
  key: string;
  label: string;
  brandDotColor: string | null;
  isPinnedGroup?: boolean;
  isOtherGroup?: boolean;
  items: SourceMeta[];
};

type SourceProviderMatch = {
  rank: number;
  sourceDistance: number;
  providerName: string;
  providerBrandColor: string | null;
};

type SourceColorCandidate = {
  modelName: string;
  providerName: string;
  providerBrandColor: string | null;
  sourceKey: string;
};

export const SOURCE_GROUP_SPECIAL_KEY = "__SPECIAL__";
export const SOURCE_GROUP_OTHER_KEY = "__OTHER__";
export const SOURCE_GROUP_COLLAPSE_THRESHOLD = SOURCE_GROUP_AUTO_COLLAPSE_LIMIT;
export const SOURCE_NEW_FILTER_MIN_NON_AA_COUNT = 3;

export type SourceTimeBucket = {
  key: string;
  label: string;
  items: SourceMeta[];
};

function getRowProviderDisplayName(row: MatrixInputRow): string {
  return row.providerDisplayName?.trim() || row.providerName || "Unknown";
}

function getSourceProviderMatchRank(
  sourceToken: string,
  sourceFamilyKey: string,
  candidate: SourceColorCandidate
): number | null {
  const modelToken = normalizeMatchToken(candidate.modelName);
  if (modelToken === sourceToken) return 0;
  if (modelToken.startsWith(sourceToken)) return 1;
  if (modelToken.includes(sourceToken)) return 2;

  if (sourceFamilyKey && getModelFamilyMatchKey(candidate.modelName) === sourceFamilyKey) {
    return 3;
  }

  const providerToken = normalizeMatchToken(candidate.providerName);
  if (providerToken && sourceToken.includes(providerToken)) return 4;
  if (sourceFamilyKey && getModelFamilyMatchKey(candidate.providerName) === sourceFamilyKey) {
    return 4;
  }

  return null;
}

/**
 * 配色与厂商归属只取决于 (modelName, provider, brandColor, sourceKey)，
 * 两万行里这样的组合只有几百个，先去重并保留首次出现的顺序以保证确定性。
 */
function buildSourceProviderCandidates(allRows: MatrixInputRow[]): SourceColorCandidate[] {
  const candidateByKey = new Map<string, SourceColorCandidate>();

  for (const row of allRows) {
    const providerName = getRowProviderDisplayName(row);
    const providerBrandColor = row.providerBrandColor ?? null;
    const sourceKey = getSourceKey(row.source);
    const dedupKey = `${row.modelName}\0${providerName}\0${providerBrandColor ?? ""}\0${sourceKey}`;

    if (candidateByKey.has(dedupKey)) continue;
    candidateByKey.set(dedupKey, { modelName: row.modelName, providerName, providerBrandColor, sourceKey });
  }

  return Array.from(candidateByKey.values());
}

function buildEarliestAddedAtBySource(allRows: MatrixInputRow[]): Map<string, number> {
  const earliestBySource = new Map<string, number>();

  for (const row of allRows) {
    const sourceKey = getSourceKey(row.source);
    if (sourceKey === SOURCE_ALL) continue;

    const timeStr = row.updatedAt || row.benchTime;
    if (!timeStr) continue;

    const parsed = parseTimestampMs(timeStr);
    if (parsed === null) continue;

    const prev = earliestBySource.get(sourceKey);
    if (prev === undefined || parsed < prev) {
      earliestBySource.set(sourceKey, parsed);
    }
  }

  return earliestBySource;
}

/** 归一化家族展示名（在无法匹配 provider 时用于兜底分组） */
function formatFallbackFamilyLabel(familyKey: string, sampleDisplayText: string): string {
  const firstWord = sampleDisplayText.trim().split(/[\s\-_/]+/)[0] ?? "";
  if (firstWord && normalizeMatchToken(firstWord).startsWith(familyKey)) {
    return firstWord;
  }
  if (!familyKey) return "其他来源";
  return familyKey.charAt(0).toUpperCase() + familyKey.slice(1);
}

/**
 * 构建每个 source 的元数据索引（一次聚合，供顶栏圆点与选择面板共用）。
 */
export function buildSourceMetaList(
  allRows: MatrixInputRow[],
  sourceOptions: SourceOption[],
  sourceNewStateByKey: Map<string, { updatedAtMs: number; isNew: boolean }>
): SourceMeta[] {
  const candidates = buildSourceProviderCandidates(allRows);
  const earliestBySource = buildEarliestAddedAtBySource(allRows);

  const rawItems = sourceOptions.map((source) => {
    const isAll = source.key === SOURCE_ALL;
    const isEmpty = source.key === SOURCE_EMPTY;
    const isAggregator = !isAll && isArtificialAnalysisSource(source.key);
    const displayText = isAll ? source.label : sourceTabDisplayLabel(source.key);
    const trimmedDisplay = displayText.trim();
    const familyKey = isAll || isEmpty || isAggregator ? "" : getModelFamilyMatchKey(trimmedDisplay);
    const newState = sourceNewStateByKey.get(source.key);

    let bestMatch: SourceProviderMatch | null = null;
    if (!isAll && !isEmpty && !isAggregator) {
      const sourceToken = normalizeMatchToken(trimmedDisplay);
      if (sourceToken) {
        for (const candidate of candidates) {
          const rank = getSourceProviderMatchRank(sourceToken, familyKey, candidate);
          if (rank === null) continue;

          const sourceDistance = candidate.sourceKey === source.key ? 0 : 1;
          if (
            !bestMatch
            || rank < bestMatch.rank
            || (rank === bestMatch.rank && sourceDistance < bestMatch.sourceDistance)
          ) {
            bestMatch = {
              rank,
              sourceDistance,
              providerName: candidate.providerName,
              providerBrandColor: candidate.providerBrandColor
            };
          }
        }
      }
    }

    const configuredBrandColor =
      bestMatch?.providerBrandColor && isValidHexColor(bestMatch.providerBrandColor)
        ? resolveProviderBrandColorForDarkTheme(bestMatch.providerName, bestMatch.providerBrandColor)
        : null;

    const matchedProviderName =
      bestMatch && bestMatch.providerName !== "Unknown"
        ? bestMatch.providerName
        : "";

    const brandDotColor = isAll
      ? null
      : isAggregator
        ? "#38bdf8"
        : configuredBrandColor
          ?? (matchedProviderName
            ? resolveProviderBrandColorForDarkTheme(matchedProviderName, null)
            : null);

    return {
      key: source.key,
      label: source.label,
      displayText,
      isAll,
      isAggregator,
      isEmpty,
      providerName: isAggregator ? "聚合榜单" : isEmpty ? "未标注" : matchedProviderName,
      familyKey,
      brandDotColor,
      configuredBrandColor,
      earliestAddedAtMs: earliestBySource.get(source.key) ?? null,
      latestUpdatedAtMs: newState?.updatedAtMs ?? null,
      isNew: Boolean(newState?.isNew)
    };
  });

  // 统计未匹配到 provider 的项按 familyKey 出现次数，>= 2 个时合并为家族组
  const unmatchedFamilyCount = new Map<string, number>();
  const unmatchedFamilySample = new Map<string, string>();
  const providerCount = new Map<string, number>();

  for (const item of rawItems) {
    if (item.isAll || item.isAggregator || item.isEmpty) continue;
    if (item.providerName) {
      providerCount.set(item.providerName, (providerCount.get(item.providerName) ?? 0) + 1);
    } else if (item.familyKey) {
      unmatchedFamilyCount.set(item.familyKey, (unmatchedFamilyCount.get(item.familyKey) ?? 0) + 1);
      if (!unmatchedFamilySample.has(item.familyKey)) {
        unmatchedFamilySample.set(item.familyKey, item.displayText);
      }
    }
  }

  return rawItems.map((item) => {
    if (item.isAll || item.isAggregator) {
      return {
        ...item,
        groupKey: SOURCE_GROUP_SPECIAL_KEY,
        groupLabel: "总览"
      };
    }

    if (item.isEmpty) {
      return {
        ...item,
        groupKey: SOURCE_GROUP_OTHER_KEY,
        groupLabel: "其他来源"
      };
    }

    if (item.providerName && (providerCount.get(item.providerName) ?? 0) >= 2) {
      return {
        ...item,
        groupKey: `provider:${item.providerName.toLowerCase()}`,
        groupLabel: item.providerName
      };
    }

    if (!item.providerName && item.familyKey && (unmatchedFamilyCount.get(item.familyKey) ?? 0) >= 2) {
      const familyLabel = formatFallbackFamilyLabel(
        item.familyKey,
        unmatchedFamilySample.get(item.familyKey) ?? item.displayText
      );
      return {
        ...item,
        groupKey: `family:${item.familyKey}`,
        groupLabel: familyLabel
      };
    }

    return {
      ...item,
      groupKey: SOURCE_GROUP_OTHER_KEY,
      groupLabel: "其他来源"
    };
  });
}

function getSearchRelevanceScore(item: SourceMeta, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 0;

  const display = item.displayText.toLowerCase();
  const provider = item.providerName.toLowerCase();
  const compactQuery = normalizeMatchToken(q);
  const compactDisplay = normalizeMatchToken(display);

  if (display === q || (compactQuery && compactDisplay === compactQuery)) return 0;
  if (display.startsWith(q)) return 1;
  if (compactQuery && compactDisplay.startsWith(compactQuery)) return 2;
  if (display.includes(q)) return 3;
  if (compactQuery && compactDisplay.includes(compactQuery)) return 4;
  if (provider && provider.includes(q)) return 5;
  return 6;
}

export function filterAndSortSourceMeta(
  items: readonly SourceMeta[],
  query: string,
  sortMode: SourcePickerSortMode
): SourceMeta[] {
  const trimmedQuery = query.trim();
  const matcher = trimmedQuery ? createSearchMatcher(trimmedQuery) : null;

  const filtered = matcher
    ? items.filter((item) => matcher([item.displayText, item.providerName, item.key]))
    : [...items];

  if (matcher) {
    return filtered.sort((left, right) => {
      const scoreDiff = getSearchRelevanceScore(left, trimmedQuery) - getSearchRelevanceScore(right, trimmedQuery);
      if (scoreDiff !== 0) return scoreDiff;
      if (left.isAll !== right.isAll) return left.isAll ? -1 : 1;
      if (left.isAggregator !== right.isAggregator) return left.isAggregator ? -1 : 1;
      return compareSourceTabKeysByVersion(left.key, right.key);
    });
  }

  if (sortMode === "recent") {
    return filtered.sort((left, right) => {
      if (left.isAll !== right.isAll) return left.isAll ? -1 : 1;
      if (left.isAggregator !== right.isAggregator) return left.isAggregator ? -1 : 1;

      const timeLeft = left.latestUpdatedAtMs ?? left.earliestAddedAtMs;
      const timeRight = right.latestUpdatedAtMs ?? right.earliestAddedAtMs;
      if (timeLeft !== null && timeRight !== null && timeLeft !== timeRight) {
        return timeRight - timeLeft;
      }
      if (timeLeft !== null) return -1;
      if (timeRight !== null) return 1;

      return compareSourceTabKeysByVersion(left.key, right.key);
    });
  }

  return filtered.sort((left, right) => {
    if (left.isAll !== right.isAll) return left.isAll ? -1 : 1;
    if (left.isAggregator !== right.isAggregator) return left.isAggregator ? -1 : 1;
    return compareSourceTabKeysByVersion(left.key, right.key);
  });
}

export function buildSourceMetaGroups(
  items: readonly SourceMeta[],
  groupSortMode: SourceGroupSortMode = "count"
): SourceMetaGroup[] {
  const groupMap = new Map<string, SourceMetaGroup>();

  for (const item of items) {
    let group = groupMap.get(item.groupKey);
    if (!group) {
      group = {
        key: item.groupKey,
        label: item.groupLabel,
        brandDotColor:
          item.groupKey === SOURCE_GROUP_SPECIAL_KEY || item.groupKey === SOURCE_GROUP_OTHER_KEY
            ? null
            : item.brandDotColor,
        isPinnedGroup: item.groupKey === SOURCE_GROUP_SPECIAL_KEY,
        isOtherGroup: item.groupKey === SOURCE_GROUP_OTHER_KEY,
        items: []
      };
      groupMap.set(item.groupKey, group);
    } else if (!group.brandDotColor && item.configuredBrandColor) {
      group.brandDotColor = item.configuredBrandColor;
    }

    group.items.push(item);
  }

  return Array.from(groupMap.values())
    .map((group) => ({
      ...group,
      items: [...group.items].sort((left, right) => {
        if (left.isAll !== right.isAll) return left.isAll ? -1 : 1;
        if (left.isAggregator !== right.isAggregator) return left.isAggregator ? -1 : 1;
        return compareSourceTabKeysByVersion(left.key, right.key);
      })
    }))
    .sort((left, right) => {
      if (left.isPinnedGroup !== right.isPinnedGroup) return left.isPinnedGroup ? -1 : 1;
      if (left.isOtherGroup !== right.isOtherGroup) return left.isOtherGroup ? 1 : -1;
      if (groupSortMode === "count" && right.items.length !== left.items.length) {
        return right.items.length - left.items.length;
      }
      return left.label.localeCompare(right.label, "zh-Hans-CN", { numeric: true, sensitivity: "base" });
    });
}

export function formatSourceShortTime(
  timestampMs: number | null,
  referenceTimeMs: number | null
): string {
  if (timestampMs === null) return "";

  if (referenceTimeMs !== null) {
    const diffMs = referenceTimeMs - timestampMs;
    if (diffMs >= 0) {
      const minutes = Math.floor(diffMs / 60_000);
      if (minutes < 1) return "刚刚";
      if (minutes < 60) return `${minutes}分钟前`;
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return `${hours}小时前`;
      const days = Math.floor(hours / 24);
      if (days <= 14) return `${days}天前`;
    }
  }

  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const currentYear = referenceTimeMs !== null ? new Date(referenceTimeMs).getFullYear() : new Date().getFullYear();
  if (date.getFullYear() !== currentYear) {
    return `${date.getFullYear()}-${month}-${day}`;
  }
  return `${month}-${day}`;
}

/**
 * 「最近更新」筛选列表：
 * - 保留所有满足绿点 isNew 规则的来源（含 AA）；
 * - 额外保底纳入除 All 与 Artificial Analysis 外最新更新的前 N 个来源（默认 3 个），
 *   不影响顶栏/标签上绿点 isNew 的原规则。
 */
export function buildRecentUpdatedSourceItems(
  items: readonly SourceMeta[],
  minNonAaCount: number = SOURCE_NEW_FILTER_MIN_NON_AA_COUNT
): SourceMeta[] {
  const includedKeys = new Set<string>();

  for (const item of items) {
    if (!item.isAll && item.isNew) {
      includedKeys.add(item.key);
    }
  }

  const nonAaWithTime = items
    .filter((item) => !item.isAll && !item.isAggregator && item.latestUpdatedAtMs !== null)
    .sort((left, right) => (
      (right.latestUpdatedAtMs ?? 0) - (left.latestUpdatedAtMs ?? 0)
      || left.key.localeCompare(right.key)
    ));

  for (const item of nonAaWithTime.slice(0, minNonAaCount)) {
    includedKeys.add(item.key);
  }

  return items
    .filter((item) => includedKeys.has(item.key))
    .sort((left, right) => {
      const timeLeft = left.latestUpdatedAtMs ?? left.earliestAddedAtMs ?? -Infinity;
      const timeRight = right.latestUpdatedAtMs ?? right.earliestAddedAtMs ?? -Infinity;
      if (timeLeft !== timeRight) return timeRight - timeLeft;
      return compareSourceTabKeysByVersion(left.key, right.key);
    });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 将「最近更新」排序模式下的来源按时间段分桶，避免多厂商混排成无序彩点墙。
 * 空桶自动隐藏；All 不参与时间分桶（单独过滤掉）。
 */
export function buildSourceTimeBuckets(
  items: readonly SourceMeta[],
  referenceTimeMs: number | null
): SourceTimeBucket[] {
  const buckets: SourceTimeBucket[] = [
    { key: "today", label: "今天", items: [] },
    { key: "3d", label: "近 3 天", items: [] },
    { key: "7d", label: "近 7 天", items: [] },
    { key: "30d", label: "近 30 天", items: [] },
    { key: "older", label: "更早", items: [] },
    { key: "unknown", label: "无时间记录", items: [] }
  ];

  const byKey = new Map(buckets.map((bucket) => [bucket.key, bucket]));
  const ref = referenceTimeMs ?? Date.now();

  for (const item of items) {
    if (item.isAll) continue;

    const ts = item.latestUpdatedAtMs ?? item.earliestAddedAtMs;
    if (ts === null) {
      byKey.get("unknown")!.items.push(item);
      continue;
    }

    const ageMs = ref - ts;
    if (ageMs <= DAY_MS) {
      byKey.get("today")!.items.push(item);
    } else if (ageMs <= 3 * DAY_MS) {
      byKey.get("3d")!.items.push(item);
    } else if (ageMs <= 7 * DAY_MS) {
      byKey.get("7d")!.items.push(item);
    } else if (ageMs <= 30 * DAY_MS) {
      byKey.get("30d")!.items.push(item);
    } else {
      byKey.get("older")!.items.push(item);
    }
  }

  for (const bucket of buckets) {
    bucket.items.sort((left, right) => {
      const timeLeft = left.latestUpdatedAtMs ?? left.earliestAddedAtMs ?? -Infinity;
      const timeRight = right.latestUpdatedAtMs ?? right.earliestAddedAtMs ?? -Infinity;
      if (timeLeft !== timeRight) return timeRight - timeLeft;
      return compareSourceTabKeysByVersion(left.key, right.key);
    });
  }

  return buckets.filter((bucket) => bucket.items.length > 0);
}
