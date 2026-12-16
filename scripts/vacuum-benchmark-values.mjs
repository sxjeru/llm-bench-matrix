#!/usr/bin/env node
/**
 * 清理后的表空间回收与迁移前完整受影响数据备份脚本（不在 Drizzle 事务迁移中执行，避免 VACUUM / REINDEX CONCURRENTLY 报事务块错误）。
 * 生产/正式库执行不可逆清理迁移前，仍建议同时配合数据库级快照（如 Neon Branch / pg_dump）。
 *
 * 用法：
 *   node scripts/vacuum-benchmark-values.mjs                    # 只读检查各表膨胀与 dead tuples
 *   node scripts/vacuum-benchmark-values.mjs --backup out.json  # 导出受 0012 迁移影响的完整备份 JSON（含 snapshots payload、benchmarks、source_meta、values）
 *   node scripts/vacuum-benchmark-values.mjs --apply            # 执行 VACUUM (ANALYZE)
 *   node scripts/vacuum-benchmark-values.mjs --reindex          # 执行 REINDEX TABLE CONCURRENTLY benchmark_values
 *   node scripts/vacuum-benchmark-values.mjs --apply --reindex  # 先 VACUUM (ANALYZE) 再 REINDEX CONCURRENTLY
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL || "";

const useNeon =
  process.env.DATABASE_DRIVER === "neon" ||
  (process.env.DATABASE_DRIVER !== "pg" && /\.neon\.tech/.test(connectionString));

const rawArgs = process.argv.slice(2);
const args = new Set(rawArgs);
const shouldApply = args.has("--apply");
const shouldReindex = args.has("--reindex");

function getArgValue(flag) {
  const idx = rawArgs.indexOf(flag);
  if (idx === -1) return null;
  const val = rawArgs[idx + 1];
  return val && !val.startsWith("--") ? val : null;
}

const backupPath = getArgValue("--backup");
const DEFAULT_AA_VERSION_CUTOFF = "2026-10-28T00:00:00Z";

const PG_SSL_QUERY_KEYS = [
  "ssl", "sslmode", "sslcert", "sslkey",
  "sslrootcert", "sslpassword", "sslaccept", "uselibpqcompat"
];

function normalizeEnvMultiline(value) {
  let normalized = value.trim();
  if (
    (normalized.startsWith('"') && normalized.endsWith('"')) ||
    (normalized.startsWith("'") && normalized.endsWith("'"))
  ) {
    normalized = normalized.slice(1, -1);
  }
  return normalized.replace(/\\n/g, "\n");
}

function stripPgSslParams(urlString) {
  try {
    const url = new URL(urlString);
    for (const key of PG_SSL_QUERY_KEYS) {
      url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return urlString;
  }
}

function getSSLOptions() {
  const ca = process.env.DATABASE_CA;
  if (!ca) return undefined;

  const normalized = normalizeEnvMultiline(ca);
  if (normalized.includes("-----BEGIN CERTIFICATE-----")) {
    return { ca: normalized, rejectUnauthorized: true };
  }

  const decoded = Buffer.from(normalized, "base64").toString("utf8").trim();
  const pem = normalizeEnvMultiline(decoded);
  return { ca: pem, rejectUnauthorized: true };
}

function parseIntEnv(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  if (Number.isNaN(value) || value < 0) return fallback;
  return value;
}

function resolveAaCutoffTimestamps(rawSetting) {
  if (!rawSetting || typeof rawSetting !== "object") {
    return [DEFAULT_AA_VERSION_CUTOFF];
  }
  const history = rawSetting.intelligenceIndexVersionHistory;
  if (!Array.isArray(history)) {
    return [DEFAULT_AA_VERSION_CUTOFF];
  }
  const parsed = history
    .map((item) => (item && typeof item.effectiveFrom === "string" ? item.effectiveFrom.trim() : ""))
    .filter((ts) => ts.length > 0 && !Number.isNaN(Date.parse(ts)));
  return parsed.length > 0 ? parsed : [DEFAULT_AA_VERSION_CUTOFF];
}

if (!connectionString) {
  console.error("[vacuum] Missing DATABASE_URL / POSTGRES_URL.");
  process.exit(1);
}

async function createPool() {
  if (useNeon) {
    const { Pool, neonConfig } = await import("@neondatabase/serverless");
    const { WebSocket } = await import("ws");
    neonConfig.webSocketConstructor = WebSocket;
    return new Pool({ connectionString });
  }

  const pg = await import("pg");
  const sslOptions = getSSLOptions();
  const pgConnectionString = sslOptions ? stripPgSslParams(connectionString) : connectionString;

  return new pg.default.Pool({
    connectionString: pgConnectionString,
    ssl: sslOptions,
    max: parseIntEnv("DATABASE_POOL_MAX", 2),
    idleTimeoutMillis: parseIntEnv("DATABASE_POOL_IDLE_TIMEOUT_MS", 10000),
    connectionTimeoutMillis: parseIntEnv("DATABASE_POOL_CONNECTION_TIMEOUT_MS", 10000)
  });
}

async function run() {
  const pool = await createPool();
  const client = await pool.connect();

  try {
    const { rows: tableStats } = await client.query(`
      SELECT
        s.relname AS table_name,
        s.n_live_tup::bigint AS live_rows,
        s.n_dead_tup::bigint AS dead_rows,
        pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size,
        pg_size_pretty(pg_relation_size(c.oid)) AS heap_size,
        pg_size_pretty(pg_indexes_size(c.oid)) AS index_size
      FROM pg_stat_user_tables s
      JOIN pg_class c ON c.oid = s.relid
      WHERE s.relname IN ('benchmark_values', 'public_dashboard_snapshots', 'benchmark_source_meta', 'benchmarks')
      ORDER BY pg_total_relation_size(c.oid) DESC;
    `);
    console.log("[vacuum] Current table & index sizes:");
    console.table(tableStats);

    if (backupPath) {
      const settingResult = await client.query(
        `SELECT value_json FROM settings WHERE key = 'external_import:artificial-analysis' LIMIT 1;`
      );
      const aaCutoffs = resolveAaCutoffTimestamps(settingResult.rows[0]?.value_json);

      const legacySnapshots = await client.query(`
          SELECT
            key,
            etag,
            dashboard_version,
            pricing_version,
            settings_version,
            payload_json,
            encode(payload_br, 'base64') AS payload_br_base64,
            created_at,
            updated_at
          FROM public_dashboard_snapshots
          WHERE key ~ '^default:v\\d+$' AND key <> 'default:v4';
        `);
      const affectedBenchmarks = await client.query(`
          SELECT *
          FROM benchmarks
          WHERE (benchmark_name = 'AIME 2025 AA' AND source_benchmark_id = 'evaluations.aime_25')
             OR merged_into_benchmark_id IN (
               SELECT id FROM benchmarks WHERE benchmark_name = 'AIME 2025 AA' AND source_benchmark_id = 'evaluations.aime_25'
             );
        `);
      const affectedSourceMeta = await client.query(`
          SELECT m.*
          FROM benchmark_source_meta m
          WHERE m.source = 'Artificial Analysis'
             OR m.benchmark_id IN (
               SELECT id FROM benchmarks WHERE benchmark_name = 'AIME 2025 AA' AND source_benchmark_id = 'evaluations.aime_25'
             );
        `);
      const unprefixedAaValues = await client.query(`
          SELECT *
          FROM benchmark_values
          WHERE source = 'Artificial Analysis';
        `);
      const aimeSplitValues = await client.query(`
          SELECT bv.*
          FROM benchmark_values bv
          JOIN benchmarks b ON b.id = bv.benchmark_id
          WHERE b.benchmark_name = 'AIME 2025 AA'
            AND b.benchmark_type = 'General'
            AND b.source_benchmark_id = 'evaluations.aime_25'
            AND b.merged_into_benchmark_id IS NULL;
        `);
      const duplicateAaValues = await client.query(
        `
          WITH ordered AS (
            SELECT
              bv.*,
              LAG(bv.bench_time) OVER (
                PARTITION BY bv.model_id, bv.benchmark_id,
                  CASE WHEN bv.source IN ('text:Artificial Analysis', 'Artificial Analysis') THEN 'text:Artificial Analysis' ELSE bv.source END
                ORDER BY bv.bench_time ASC, bv.id ASC
              ) AS prev_time,
              LAG(bv.value_raw) OVER (
                PARTITION BY bv.model_id, bv.benchmark_id,
                  CASE WHEN bv.source IN ('text:Artificial Analysis', 'Artificial Analysis') THEN 'text:Artificial Analysis' ELSE bv.source END
                ORDER BY bv.bench_time ASC, bv.id ASC
              ) AS prev_raw,
              LAG(bv.value_num) OVER (
                PARTITION BY bv.model_id, bv.benchmark_id,
                  CASE WHEN bv.source IN ('text:Artificial Analysis', 'Artificial Analysis') THEN 'text:Artificial Analysis' ELSE bv.source END
                ORDER BY bv.bench_time ASC, bv.id ASC
              ) AS prev_num,
              LAG(bv.value_num2) OVER (
                PARTITION BY bv.model_id, bv.benchmark_id,
                  CASE WHEN bv.source IN ('text:Artificial Analysis', 'Artificial Analysis') THEN 'text:Artificial Analysis' ELSE bv.source END
                ORDER BY bv.bench_time ASC, bv.id ASC
              ) AS prev_num2,
              LAG(bv.value_note) OVER (
                PARTITION BY bv.model_id, bv.benchmark_id,
                  CASE WHEN bv.source IN ('text:Artificial Analysis', 'Artificial Analysis') THEN 'text:Artificial Analysis' ELSE bv.source END
                ORDER BY bv.bench_time ASC, bv.id ASC
              ) AS prev_note
            FROM benchmark_values bv
            WHERE bv.source IN ('text:Artificial Analysis', 'Artificial Analysis')
          )
          SELECT id, model_id, benchmark_id, bench_time, value_raw, value_num, value_num2, value_note, source, created_at
          FROM ordered o
          WHERE o.prev_time IS NOT NULL
            AND o.value_raw IS NOT DISTINCT FROM o.prev_raw
            AND o.value_num IS NOT DISTINCT FROM o.prev_num
            AND o.value_num2 IS NOT DISTINCT FROM o.prev_num2
            AND COALESCE(NULLIF(btrim(o.value_note), ''), '') = COALESCE(NULLIF(btrim(o.prev_note), ''), '')
            AND NOT EXISTS (
              SELECT 1
              FROM unnest($1::timestamptz[]) AS cutoff_at
              WHERE o.prev_time < cutoff_at
                AND o.bench_time >= cutoff_at
            );
        `,
        [aaCutoffs]
      );

      const resolvedBackup = resolve(backupPath);
      writeFileSync(
        resolvedBackup,
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            aaCutoffs,
            legacySnapshots: legacySnapshots.rows,
            affectedBenchmarks: affectedBenchmarks.rows,
            affectedSourceMeta: affectedSourceMeta.rows,
            unprefixedAaValues: unprefixedAaValues.rows,
            aimeSplitValues: aimeSplitValues.rows,
            duplicateAaValues: duplicateAaValues.rows
          },
          null,
          2
        )
      );
      console.log(
        `[vacuum] Backup written to ${resolvedBackup} (legacySnapshots=${legacySnapshots.rows.length}, affectedBenchmarks=${affectedBenchmarks.rows.length}, affectedSourceMeta=${affectedSourceMeta.rows.length}, unprefixedAaValues=${unprefixedAaValues.rows.length}, aimeSplitValues=${aimeSplitValues.rows.length}, duplicateAaValues=${duplicateAaValues.rows.length})`
      );
      console.log("[vacuum] Note: for full disaster recovery before running irreversible migrations, also take a DB-level snapshot / pg_dump.");
    }

    if (!shouldApply && !shouldReindex) {
      console.log("[vacuum] Dry-run complete. Pass --apply to run VACUUM (ANALYZE) and/or --reindex to run REINDEX TABLE CONCURRENTLY.");
      return;
    }

    if (shouldApply) {
      console.log("[vacuum] Running VACUUM (ANALYZE)...");
      await client.query(`VACUUM (ANALYZE) "benchmark_values";`);
      await client.query(`VACUUM (ANALYZE) "public_dashboard_snapshots";`);
      await client.query(`VACUUM (ANALYZE) "benchmark_source_meta";`);
      await client.query(`VACUUM (ANALYZE) "benchmarks";`);
    }

    if (shouldReindex) {
      console.log("[vacuum] Running REINDEX TABLE CONCURRENTLY benchmark_values...");
      await client.query(`REINDEX TABLE CONCURRENTLY "benchmark_values";`);
    }

    console.log("[vacuum] Done.");
  } finally {
    client.release();
    await pool.end();
  }
}

run().catch((error) => {
  console.error("[vacuum] Failed:", error);
  process.exit(1);
});
