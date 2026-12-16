#!/usr/bin/env node
/**
 * 清理后的表空间回收与可选备份脚本（不在 Drizzle 事务迁移中执行，避免 VACUUM / REINDEX CONCURRENTLY 报事务块错误）。
 *
 * 用法：
 *   node scripts/vacuum-benchmark-values.mjs                 # 只读检查各表膨胀、dead tuples 与待清理记录统计
 *   node scripts/vacuum-benchmark-values.mjs --backup out.json  # 导出待清理项备份 JSON
 *   node scripts/vacuum-benchmark-values.mjs --apply         # 执行 VACUUM (ANALYZE)
 *   node scripts/vacuum-benchmark-values.mjs --apply --reindex  # 同时执行 REINDEX TABLE CONCURRENTLY benchmark_values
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
      const [legacySnapshots, aimeSplitRows, duplicateAaRows] = await Promise.all([
        client.query(`SELECT key, etag, dashboard_version, pricing_version, settings_version, created_at, updated_at FROM public_dashboard_snapshots WHERE key IN ('default:v1', 'default:v2');`),
        client.query(`
          SELECT bv.*
          FROM benchmark_values bv
          JOIN benchmarks b ON b.id = bv.benchmark_id
          WHERE b.benchmark_name = 'AIME 2025 AA'
            AND b.benchmark_type = 'General'
            AND b.source_benchmark_id = 'evaluations.aime_25'
            AND b.merged_into_benchmark_id IS NULL;
        `),
        client.query(`
          WITH ordered AS (
            SELECT
              bv.*,
              LAG(bv.bench_time) OVER (PARTITION BY bv.model_id, bv.benchmark_id, bv.source ORDER BY bv.bench_time ASC, bv.id ASC) AS prev_time,
              LAG(bv.value_num) OVER (PARTITION BY bv.model_id, bv.benchmark_id, bv.source ORDER BY bv.bench_time ASC, bv.id ASC) AS prev_num,
              LAG(bv.value_num2) OVER (PARTITION BY bv.model_id, bv.benchmark_id, bv.source ORDER BY bv.bench_time ASC, bv.id ASC) AS prev_num2,
              LAG(bv.value_note) OVER (PARTITION BY bv.model_id, bv.benchmark_id, bv.source ORDER BY bv.bench_time ASC, bv.id ASC) AS prev_note
            FROM benchmark_values bv
            WHERE bv.source IN ('text:Artificial Analysis', 'Artificial Analysis')
          )
          SELECT id, model_id, benchmark_id, bench_time, value_raw, value_num, value_num2, value_note, source, created_at
          FROM ordered
          WHERE prev_time IS NOT NULL
            AND value_num IS NOT DISTINCT FROM prev_num
            AND value_num2 IS NOT DISTINCT FROM prev_num2
            AND COALESCE(NULLIF(btrim(value_note), ''), '') = COALESCE(NULLIF(btrim(prev_note), ''), '')
            AND (
              (bench_time < TIMESTAMPTZ '2026-10-28T00:00:00Z' AND prev_time < TIMESTAMPTZ '2026-10-28T00:00:00Z')
              OR (bench_time >= TIMESTAMPTZ '2026-10-28T00:00:00Z' AND prev_time >= TIMESTAMPTZ '2026-10-28T00:00:00Z')
            );
        `)
      ]);

      const resolvedBackup = resolve(backupPath);
      writeFileSync(
        resolvedBackup,
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            legacySnapshotKeys: legacySnapshots.rows,
            aimeSplitRows: aimeSplitRows.rows,
            duplicateAaRows: duplicateAaRows.rows
          },
          null,
          2
        )
      );
      console.log(
        `[vacuum] Backup written to ${resolvedBackup} (legacySnapshots=${legacySnapshots.rows.length}, aimeSplitRows=${aimeSplitRows.rows.length}, duplicateAaRows=${duplicateAaRows.rows.length})`
      );
    }

    if (!shouldApply) {
      console.log("[vacuum] Dry-run complete. Pass --apply to run VACUUM (ANALYZE) (and optional --reindex).");
      return;
    }

    console.log("[vacuum] Running VACUUM (ANALYZE)...");
    await client.query(`VACUUM (ANALYZE) "benchmark_values";`);
    await client.query(`VACUUM (ANALYZE) "public_dashboard_snapshots";`);
    await client.query(`VACUUM (ANALYZE) "benchmark_source_meta";`);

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
