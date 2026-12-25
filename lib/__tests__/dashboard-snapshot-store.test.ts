import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_SNAPSHOT_KEY,
  getOrBuildPublicDashboardSnapshotRecord,
  isSnapshotVersionsMatch,
  rebuildAndPersistPublicDashboardSnapshotRecord,
  _getInMemoryRecordForTest,
  _resetInMemoryRecordForTest,
  type PublicDashboardSnapshotRecord
} from "@/lib/dashboard-snapshot-store";
import { invalidateLocalCaches } from "@/lib/db/queries";
import * as snapshotModule from "@/lib/dashboard-snapshot";
import * as cacheModule from "@/lib/dashboard-snapshot-cache";
import type { PublicDashboardSnapshot } from "@/lib/dashboard-snapshot-cache";
import { db } from "@/lib/db/client";
import { CacheVersionChangedError } from "@/lib/cache-version-changed";

vi.mock("@/lib/db/client", () => ({
  db: { select: vi.fn(), insert: vi.fn() }
}));

vi.mock("@/lib/dashboard-snapshot", () => ({
  getPublicDashboardSnapshotVersions: vi.fn(),
  loadPublicDashboardSnapshot: vi.fn()
}));

const VERSIONS = { dashboard: "d-v1", pricing: "p-v1", settings: "s-v1" };

function createSnapshot(versions = VERSIONS, value = 88): PublicDashboardSnapshot {
  return {
    versions,
    rows: [{
      providerName: "openai",
      modelName: "model",
      benchmarkName: "MMLU",
      benchmarkType: "General",
      benchTime: "2026-09-14T00:00:00.000Z",
      valueRaw: String(value),
      valueNum: value
    }],
    sourceOptions: [],
    stats: { providerCount: 1, modelCount: 1, benchmarkCount: 1, totalRecords: 1 },
    modelPrices: [],
    modelParams: [],
    exportFootnoteAlign: "center"
  };
}

function createRecord(overrides: Partial<PublicDashboardSnapshotRecord> = {}): PublicDashboardSnapshotRecord {
  const payloadJson = overrides.payloadJson
    ?? JSON.stringify(cacheModule.encodePublicDashboardSnapshot(createSnapshot()));

  return {
    key: DEFAULT_SNAPSHOT_KEY,
    etag: cacheModule.createPublicDashboardSnapshotEtag(VERSIONS),
    dashboardVersion: VERSIONS.dashboard,
    pricingVersion: VERSIONS.pricing,
    settingsVersion: VERSIONS.settings,
    payloadBr: new Uint8Array(brotliCompressSync(Buffer.from(payloadJson, "utf8"))),
    payloadJson,
    updatedAt: new Date(),
    ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function invalidateSnapshotCache() {
  invalidateLocalCaches();
}

const readRows = vi.fn<() => Promise<PublicDashboardSnapshotRecord[]>>();
const where = vi.fn<(condition: SQL | undefined) => { limit: typeof readRows }>();
const persist = vi.fn<() => Promise<void>>();
const values = vi.fn<(record: PublicDashboardSnapshotRecord) => { onConflictDoUpdate: typeof persist }>();

describe("dashboard-snapshot-store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetInMemoryRecordForTest();
    readRows.mockReset().mockResolvedValue([]);
    where.mockReset().mockReturnValue({ limit: readRows });
    persist.mockReset().mockResolvedValue(undefined);
    values.mockReset().mockReturnValue({ onConflictDoUpdate: persist });
    vi.mocked(db.select).mockReset().mockReturnValue({ from: () => ({ where }) } as never);
    vi.mocked(db.insert).mockReset().mockReturnValue({ values } as never);
    vi.mocked(snapshotModule.getPublicDashboardSnapshotVersions).mockReset().mockResolvedValue(VERSIONS);
    vi.mocked(snapshotModule.loadPublicDashboardSnapshot).mockReset().mockImplementation(
      async (versions) => createSnapshot(versions)
    );
  });

  test("逐一校验三个数据版本域", () => {
    const record = createRecord();
    expect(isSnapshotVersionsMatch(record, VERSIONS)).toBe(true);
    for (const domain of ["dashboard", "pricing", "settings"] as const) {
      expect(isSnapshotVersionsMatch(record, { ...VERSIONS, [domain]: "changed" })).toBe(false);
    }
  });

  test("读取持久化快照后，后续请求命中内存且不重新构建", async () => {
    const saved = createRecord();
    readRows.mockResolvedValue([saved]);

    const first = await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    const second = await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);

    expect(first).toEqual(saved);
    expect(second).toBe(first);
    expect(db.select).toHaveBeenCalledTimes(1);
    expect(snapshotModule.loadPublicDashboardSnapshot).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  test("旧行只有未压缩 JSON 时就地压缩并回填", async () => {
    const legacyJson = JSON.stringify(cacheModule.encodePublicDashboardSnapshot(createSnapshot()));
    readRows.mockResolvedValue([{
      key: DEFAULT_SNAPSHOT_KEY,
      etag: cacheModule.createPublicDashboardSnapshotEtag(VERSIONS),
      dashboardVersion: VERSIONS.dashboard,
      pricingVersion: VERSIONS.pricing,
      settingsVersion: VERSIONS.settings,
      payloadBr: null,
      payloadJson: legacyJson,
      updatedAt: new Date()
    } as unknown as PublicDashboardSnapshotRecord]);

    const record = await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);

    expect(record.payloadJson).toBe(legacyJson);
    expect(brotliDecompressSync(record.payloadBr).toString("utf8")).toBe(legacyJson);
    expect(snapshotModule.loadPublicDashboardSnapshot).not.toHaveBeenCalled();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith(expect.objectContaining({
      payloadJson: null,
      payloadBr: record.payloadBr
    }));
    expect(_getInMemoryRecordForTest()).toBe(record);
  });

  test("20 个同版本冷请求只读取、编码和持久化一次", async () => {
    const read = deferred<PublicDashboardSnapshotRecord[]>();
    readRows.mockReturnValue(read.promise);
    const encode = vi.spyOn(cacheModule, "encodePublicDashboardSnapshot");

    const requests = Array.from({ length: 20 }, () => getOrBuildPublicDashboardSnapshotRecord({ ...VERSIONS }));
    expect(db.select).toHaveBeenCalledTimes(1);
    read.resolve([]);
    const records = await Promise.all(requests);

    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(records.every((record) => record === records[0])).toBe(true);
    expect(cacheModule.decodePublicDashboardSnapshot(JSON.parse(records[0].payloadJson))).toEqual(createSnapshot());
    // 落库只写压缩字节，未压缩 JSON 置空
    expect(values).toHaveBeenCalledWith(expect.objectContaining({
      key: DEFAULT_SNAPSHOT_KEY,
      etag: cacheModule.createPublicDashboardSnapshotEtag(VERSIONS),
      payloadJson: null,
      payloadBr: records[0].payloadBr
    }));
    expect(JSON.parse(brotliDecompressSync(records[0].payloadBr).toString("utf8")).rowCount).toBe(1);
  });

  test("并发读取已有快照也只查询一次数据库", async () => {
    const saved = createRecord();
    const read = deferred<PublicDashboardSnapshotRecord[]>();
    readRows.mockReturnValue(read.promise);
    const requests = Array.from({ length: 20 }, () => getOrBuildPublicDashboardSnapshotRecord(VERSIONS));

    read.resolve([saved]);
    const records = await Promise.all(requests);

    expect(records.every((record) => record.payloadJson === saved.payloadJson)).toBe(true);
    expect(db.select).toHaveBeenCalledTimes(1);
    expect(snapshotModule.loadPublicDashboardSnapshot).not.toHaveBeenCalled();
  });

  test("数据版本不匹配时重建快照", async () => {
    readRows.mockResolvedValue([createRecord({ dashboardVersion: "old" })]);

    const record = await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);

    expect(record.dashboardVersion).toBe(VERSIONS.dashboard);
    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenCalledWith(VERSIONS);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  test.each([
    "default",
    `default:v${cacheModule.PUBLIC_DASHBOARD_SNAPSHOT_FORMAT_VERSION - 1}`
  ])("数据版本相同时也不会查询或覆盖旧格式命名空间 %s", async (oldKey) => {
    const oldRecord = createRecord({ key: oldKey, payloadJson: '{"oldFormat":true}' });
    const stored = new Map([[oldKey, oldRecord]]);
    where.mockImplementation((condition) => {
      if (!condition) throw new Error("Snapshot query must specify a key");
      const query = new PgDialect().sqlToQuery(condition);
      const row = stored.get(String(query.params[0]));
      readRows.mockResolvedValue(row ? [row] : []);
      return { limit: readRows };
    });

    const record = await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);

    expect(record.key).toBe(`default:v${cacheModule.PUBLIC_DASHBOARD_SNAPSHOT_FORMAT_VERSION}`);
    expect(record.payloadJson).not.toBe(oldRecord.payloadJson);
    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenCalledTimes(1);
    expect(values.mock.calls[0][0].key).not.toBe(oldKey);
  });

  test("同一键下的旧格式 ETag 也不能命中", async () => {
    readRows.mockResolvedValue([createRecord({ etag: '"dashboard:d-v1:p-v1:s-v1"' })]);

    await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);

    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  test("并发强制重建和公开读取共享同一个构建任务", async () => {
    const build = deferred<PublicDashboardSnapshot>();
    vi.mocked(snapshotModule.loadPublicDashboardSnapshot).mockReturnValue(build.promise);

    const first = rebuildAndPersistPublicDashboardSnapshotRecord(VERSIONS);
    const second = rebuildAndPersistPublicDashboardSnapshotRecord(VERSIONS);
    const read = getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    build.resolve(createSnapshot());
    const records = await Promise.all([first, second, read]);

    expect(records[0]).toBe(records[1]);
    expect(records[0]).toBe(records[2]);
    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(db.select).not.toHaveBeenCalled();
  });

  test("查询期间发生强制重建时，读取复用新构建而非覆盖它", async () => {
    const saved = createRecord();
    const query = deferred<PublicDashboardSnapshotRecord[]>();
    const build = deferred<PublicDashboardSnapshot>();
    readRows.mockReturnValue(query.promise);
    vi.mocked(snapshotModule.loadPublicDashboardSnapshot).mockReturnValue(build.promise);

    const read = getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    const rebuild = rebuildAndPersistPublicDashboardSnapshotRecord(VERSIONS);
    query.resolve([saved]);
    build.resolve(createSnapshot(VERSIONS, 99));
    const [readRecord, rebuiltRecord] = await Promise.all([read, rebuild]);

    expect(readRecord).toBe(rebuiltRecord);
    expect(readRecord.payloadJson).not.toBe(saved.payloadJson);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  test("不同版本并发重建时，旧任务必须重试当前版本", async () => {
    const newerVersions = { ...VERSIONS, dashboard: "d-v2" };
    const olderBuild = deferred<PublicDashboardSnapshot>();
    const newerBuild = deferred<PublicDashboardSnapshot>();
    const olderStarted = deferred<void>();
    const newerStarted = deferred<void>();
    vi.mocked(snapshotModule.loadPublicDashboardSnapshot).mockImplementation((versions) => {
      if (versions?.dashboard === VERSIONS.dashboard) {
        olderStarted.resolve();
        return olderBuild.promise;
      }
      newerStarted.resolve();
      return newerBuild.promise;
    });

    const olderRequest = getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    const newerRequest = getOrBuildPublicDashboardSnapshotRecord(newerVersions);
    await Promise.all([olderStarted.promise, newerStarted.promise]);
    vi.mocked(snapshotModule.getPublicDashboardSnapshotVersions).mockResolvedValue(newerVersions);
    newerBuild.resolve(createSnapshot(newerVersions, 99));
    const newerRecord = await newerRequest;
    olderBuild.resolve(createSnapshot());
    const olderRecord = await olderRequest;

    expect(olderRecord.dashboardVersion).toBe(newerVersions.dashboard);
    expect(newerRecord.dashboardVersion).toBe(newerVersions.dashboard);
    expect(_getInMemoryRecordForTest()).toBe(newerRecord);
    expect(olderRecord).toBe(newerRecord);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(values.mock.calls[0][0].dashboardVersion).toBe(newerVersions.dashboard);
  });

  test("行数据加载报告版本漂移时重试完整快照，持久化新版本一次", async () => {
    const current = { ...VERSIONS, dashboard: "new-dashboard", admin_entities: "admin" };
    vi.mocked(snapshotModule.loadPublicDashboardSnapshot)
      .mockRejectedValueOnce(new CacheVersionChangedError(current))
      .mockResolvedValueOnce(createSnapshot(current, 99));
    vi.mocked(snapshotModule.getPublicDashboardSnapshotVersions).mockResolvedValue(current);
    const record = await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    expect(record.dashboardVersion).toBe("new-dashboard");
    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenNthCalledWith(1, VERSIONS);
    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenNthCalledWith(2, current);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(values.mock.calls[0][0].dashboardVersion).toBe("new-dashboard");
  });

  test("重建期间版本持续变化时停止重试，不持久化错误版本", async () => {
    let version = 0;
    vi.mocked(snapshotModule.getPublicDashboardSnapshotVersions).mockImplementation(async () => ({ ...VERSIONS, dashboard: `changed-${++version}` }));
    await expect(getOrBuildPublicDashboardSnapshotRecord(VERSIONS)).rejects.toThrow("changed repeatedly");
    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenCalledTimes(3);
    expect(persist).not.toHaveBeenCalled();
    expect(_getInMemoryRecordForTest()).toBeNull();
  });

  test("失效前的构建完成后不能回填缓存或清掉同版本的新任务", async () => {
    const oldBuild = deferred<PublicDashboardSnapshot>();
    const newBuild = deferred<PublicDashboardSnapshot>();
    const oldStarted = deferred<void>();
    const newStarted = deferred<void>();
    vi.mocked(snapshotModule.loadPublicDashboardSnapshot)
      .mockImplementationOnce(() => { oldStarted.resolve(); return oldBuild.promise; })
      .mockImplementationOnce(() => { newStarted.resolve(); return newBuild.promise; });

    const oldRequest = getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    await oldStarted.promise;
    await invalidateSnapshotCache();
    const newRequest = getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    await newStarted.promise;
    oldBuild.resolve(createSnapshot());
    await oldRequest;

    expect(_getInMemoryRecordForTest()).toBeNull();
    expect(persist).not.toHaveBeenCalled();
    const concurrentRequest = getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    newBuild.resolve(createSnapshot(VERSIONS, 99));
    const [fresh, concurrent] = await Promise.all([newRequest, concurrentRequest]);

    expect(concurrent).toBe(fresh);
    expect(_getInMemoryRecordForTest()).toBe(fresh);
    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenCalledTimes(2);
    expect(db.select).toHaveBeenCalledTimes(2);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  test("失效前的慢查询回退重建时仍属于旧代，不能覆盖已刷新的快照", async () => {
    const oldQuery = deferred<PublicDashboardSnapshotRecord[]>();
    readRows.mockReturnValueOnce(oldQuery.promise);
    vi.mocked(snapshotModule.loadPublicDashboardSnapshot)
      .mockResolvedValueOnce(createSnapshot(VERSIONS, 99))
      .mockResolvedValueOnce(createSnapshot());

    const oldRequest = getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    await invalidateSnapshotCache();
    const fresh = await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    oldQuery.resolve([]);
    const oldRecord = await oldRequest;

    expect(oldRecord.payloadJson).not.toBe(fresh.payloadJson);
    expect(_getInMemoryRecordForTest()).toBe(fresh);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(await getOrBuildPublicDashboardSnapshotRecord(VERSIONS)).toBe(fresh);
  });

  test("已发出的旧写入结束后才持久化刷新结果，避免落库顺序反转", async () => {
    const oldWrite = deferred<void>();
    const oldWriteStarted = deferred<void>();
    const newBuildStarted = deferred<void>();
    const newBuild = deferred<PublicDashboardSnapshot>();
    persist.mockImplementationOnce(() => {
      oldWriteStarted.resolve();
      return oldWrite.promise;
    });
    const oldRequest = getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    await oldWriteStarted.promise;
    await invalidateSnapshotCache();
    vi.mocked(snapshotModule.loadPublicDashboardSnapshot).mockImplementationOnce(() => {
      newBuildStarted.resolve();
      return newBuild.promise;
    });
    const newRequest = getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    await newBuildStarted.promise;
    newBuild.resolve(createSnapshot(VERSIONS, 99));
    await newBuild.promise;

    expect(persist).toHaveBeenCalledTimes(1);
    oldWrite.resolve();
    const [oldRecord, newRecord] = await Promise.all([oldRequest, newRequest]);

    expect(values.mock.calls.map(([row]) => Array.from(row.payloadBr as Uint8Array))).toEqual([
      Array.from(oldRecord.payloadBr),
      Array.from(newRecord.payloadBr)
    ]);
    expect(_getInMemoryRecordForTest()).toBe(newRecord);
    expect(persist).toHaveBeenCalledTimes(2);
  });

  test("重建失败时并发请求共享错误，后续请求可以重试", async () => {
    const error = new Error("snapshot load failed");
    vi.mocked(snapshotModule.loadPublicDashboardSnapshot).mockRejectedValueOnce(error);

    const results = await Promise.allSettled([
      getOrBuildPublicDashboardSnapshotRecord(VERSIONS),
      getOrBuildPublicDashboardSnapshotRecord(VERSIONS)
    ]);

    expect(results).toEqual([
      { status: "rejected", reason: error },
      { status: "rejected", reason: error }
    ]);
    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenCalledTimes(1);
    expect(_getInMemoryRecordForTest()).toBeNull();

    const record = await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    expect(record.dashboardVersion).toBe(VERSIONS.dashboard);
    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenCalledTimes(2);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  test("快照表读写失败时仍返回构建结果并保留内存缓存", async () => {
    const error = new Error("relation public_dashboard_snapshots does not exist");
    readRows.mockRejectedValueOnce(error);
    persist.mockRejectedValueOnce(error);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const record = await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);

    expect(cacheModule.decodePublicDashboardSnapshot(JSON.parse(record.payloadJson))).toEqual(createSnapshot());
    expect(await getOrBuildPublicDashboardSnapshotRecord(VERSIONS)).toBe(record);
    expect(db.select).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledTimes(2);
  });

  test("强制重建跳过已有缓存，省略版本参数时主动读取版本", async () => {
    const saved = createRecord();
    readRows.mockResolvedValue([saved]);
    await getOrBuildPublicDashboardSnapshotRecord(VERSIONS);
    vi.mocked(snapshotModule.loadPublicDashboardSnapshot).mockResolvedValue(createSnapshot(VERSIONS, 99));

    const record = await rebuildAndPersistPublicDashboardSnapshotRecord();

    expect(snapshotModule.getPublicDashboardSnapshotVersions).toHaveBeenCalledWith({ fresh: true });
    expect(snapshotModule.loadPublicDashboardSnapshot).toHaveBeenCalledWith(VERSIONS);
    expect(record.payloadJson).not.toBe(saved.payloadJson);
    expect(_getInMemoryRecordForTest()).toBe(record);
    expect(persist).toHaveBeenCalledTimes(1);
    await invalidateSnapshotCache();
    expect(_getInMemoryRecordForTest()).toBeNull();
  });

  test("并发到达的旧时间戳版本不会覆盖 latestVersionsKey", async () => {
    const older = { dashboard: "1000:a", pricing: "1000:a", settings: "1000:a" };
    const newer = { dashboard: "2000:b", pricing: "2000:b", settings: "2000:b" };
    const newerBuild = deferred<PublicDashboardSnapshot>();
    const olderBuild = deferred<PublicDashboardSnapshot>();
    const newerStarted = deferred<void>();
    const olderStarted = deferred<void>();

    vi.mocked(snapshotModule.loadPublicDashboardSnapshot).mockImplementation((versions) => {
      if (versions?.dashboard === newer.dashboard) {
        newerStarted.resolve();
        return newerBuild.promise;
      }
      olderStarted.resolve();
      return olderBuild.promise;
    });

    const newerReq = getOrBuildPublicDashboardSnapshotRecord(newer);
    await newerStarted.promise;
    const olderReq = getOrBuildPublicDashboardSnapshotRecord(older);
    await olderStarted.promise;

    vi.mocked(snapshotModule.getPublicDashboardSnapshotVersions).mockResolvedValue(newer);
    newerBuild.resolve(createSnapshot(newer, 99));
    const newerRecord = await newerReq;

    olderBuild.resolve(createSnapshot(older, 1));
    await olderReq;

    expect(_getInMemoryRecordForTest()).toBe(newerRecord);
    expect(newerRecord.dashboardVersion).toBe(newer.dashboard);
    expect(persist).toHaveBeenCalledTimes(1);
  });
});
