-- 运维提示：本迁移包含清理 DELETE 与普通 DDL 建/删索引（Drizzle 迁移在单事务内执行，无法使用 CONCURRENTLY）。
-- 在 6.6 万行规模下耗时在毫秒至秒级，但 CREATE INDEX 期间会短暂阻塞 benchmark_values 写入；
-- 建议在低峰部署窗口执行，且执行前先做数据库快照或运行 `node scripts/vacuum-benchmark-values.mjs --backup <file>` 留存备份。

-- 1. 清理公网快照表遗留的旧格式版本行（v1/v2/v3，当前代码仅读写 default:v4）
DELETE FROM "public_dashboard_snapshots"
WHERE "key" ~ '^default:v\d+$'
  AND "key" <> 'default:v4';
--> statement-breakpoint

-- 2. 归一化存量 AA source 写法（'Artificial Analysis' -> 'text:Artificial Analysis'），避免收敛与趋势接口双轨分裂
DELETE FROM "benchmark_source_meta" meta
WHERE meta."source" = 'Artificial Analysis'
  AND EXISTS (
    SELECT 1
    FROM "benchmark_source_meta" existing_meta
    WHERE existing_meta."benchmark_id" = meta."benchmark_id"
      AND existing_meta."source" = 'text:Artificial Analysis'
  );
--> statement-breakpoint

UPDATE "benchmark_source_meta"
SET "source" = 'text:Artificial Analysis', "updated_at" = now()
WHERE "source" = 'Artificial Analysis';
--> statement-breakpoint

UPDATE "benchmark_values"
SET "source" = 'text:Artificial Analysis'
WHERE "source" = 'Artificial Analysis';
--> statement-breakpoint

-- 3. 合并历史分裂的 AIME 2025 AA（General -> Math），严格比对原始文本、备注与时间，绝不误删较新或不同备注记录（幂等）
DO $$
DECLARE
  src_id integer;
  dst_id integer;
BEGIN
  SELECT id INTO src_id
  FROM benchmarks
  WHERE benchmark_name = 'AIME 2025 AA'
    AND benchmark_type = 'General'
    AND source_benchmark_id = 'evaluations.aime_25'
    AND merged_into_benchmark_id IS NULL
  ORDER BY id ASC
  LIMIT 1;

  SELECT id INTO dst_id
  FROM benchmarks
  WHERE benchmark_name = 'AIME 2025 AA'
    AND benchmark_type = 'Math'
    AND source_benchmark_id = 'evaluations.aime_25'
    AND merged_into_benchmark_id IS NULL
  ORDER BY id ASC
  LIMIT 1;

  IF src_id IS NOT NULL AND dst_id IS NOT NULL AND src_id <> dst_id THEN
    -- 仅当目标 benchmark 上已有同模型、同源、同数值、同原始文本、规范化同备注，且时间不早于来源行时才删除；
    -- 其余行通过下一步 UPDATE 迁移到目标 benchmark。
    DELETE FROM benchmark_values bv
    WHERE bv.benchmark_id = src_id
      AND EXISTS (
        SELECT 1
        FROM benchmark_values existing
        WHERE existing.benchmark_id = dst_id
          AND existing.model_id = bv.model_id
          AND COALESCE(NULLIF(btrim(existing.source), ''), '') = COALESCE(NULLIF(btrim(bv.source), ''), '')
          AND existing.value_num IS NOT DISTINCT FROM bv.value_num
          AND existing.value_num2 IS NOT DISTINCT FROM bv.value_num2
          AND existing.value_raw = bv.value_raw
          AND COALESCE(NULLIF(btrim(existing.value_note), ''), '') = COALESCE(NULLIF(btrim(bv.value_note), ''), '')
          AND existing.bench_time >= bv.bench_time
      );

    UPDATE benchmark_values
    SET benchmark_id = dst_id
    WHERE benchmark_id = src_id;

    DELETE FROM benchmark_source_meta meta
    WHERE meta.benchmark_id = src_id
      AND EXISTS (
        SELECT 1
        FROM benchmark_source_meta existing_meta
        WHERE existing_meta.benchmark_id = dst_id
          AND existing_meta.source = meta.source
      );

    UPDATE benchmark_source_meta
    SET benchmark_id = dst_id, updated_at = now()
    WHERE benchmark_id = src_id;

    UPDATE benchmarks
    SET merged_into_benchmark_id = dst_id
    WHERE id = src_id OR merged_into_benchmark_id = src_id;
  END IF;
END $$;
--> statement-breakpoint

-- 4. 清理 AA 同槽位相邻完全同值同备注冗余行：动态读取 settings 版本断代点（缺失时回退 2026-10-28T00:00:00Z），不跨任何版本断代点删行
DO $$
DECLARE
  cutoff_list timestamptz[] := ARRAY[]::timestamptz[];
  elem jsonb;
  parsed_ts timestamptz;
BEGIN
  FOR elem IN
    SELECT value
    FROM settings s,
    LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(s.value_json -> 'intelligenceIndexVersionHistory') = 'array'
          THEN s.value_json -> 'intelligenceIndexVersionHistory'
        ELSE '[]'::jsonb
      END
    )
    WHERE s.key = 'external_import:artificial-analysis'
  LOOP
    BEGIN
      IF COALESCE(elem ->> 'effectiveFrom', '') <> '' THEN
        parsed_ts := (elem ->> 'effectiveFrom')::timestamptz;
        cutoff_list := array_append(cutoff_list, parsed_ts);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END LOOP;

  IF cardinality(cutoff_list) = 0 THEN
    cutoff_list := ARRAY[TIMESTAMPTZ '2026-10-28T00:00:00Z'];
  END IF;

  WITH ordered AS (
    SELECT
      bv.id,
      bv.bench_time,
      bv.value_raw,
      bv.value_num,
      bv.value_num2,
      bv.value_note,
      LAG(bv.bench_time) OVER (
        PARTITION BY bv.model_id, bv.benchmark_id, bv.source
        ORDER BY bv.bench_time ASC, bv.id ASC
      ) AS prev_time,
      LAG(bv.value_raw) OVER (
        PARTITION BY bv.model_id, bv.benchmark_id, bv.source
        ORDER BY bv.bench_time ASC, bv.id ASC
      ) AS prev_raw,
      LAG(bv.value_num) OVER (
        PARTITION BY bv.model_id, bv.benchmark_id, bv.source
        ORDER BY bv.bench_time ASC, bv.id ASC
      ) AS prev_num,
      LAG(bv.value_num2) OVER (
        PARTITION BY bv.model_id, bv.benchmark_id, bv.source
        ORDER BY bv.bench_time ASC, bv.id ASC
      ) AS prev_num2,
      LAG(bv.value_note) OVER (
        PARTITION BY bv.model_id, bv.benchmark_id, bv.source
        ORDER BY bv.bench_time ASC, bv.id ASC
      ) AS prev_note
    FROM benchmark_values bv
    WHERE bv.source = 'text:Artificial Analysis'
  )
  DELETE FROM benchmark_values bv
  USING ordered o
  WHERE bv.id = o.id
    AND o.prev_time IS NOT NULL
    AND o.value_raw IS NOT DISTINCT FROM o.prev_raw
    AND o.value_num IS NOT DISTINCT FROM o.prev_num
    AND o.value_num2 IS NOT DISTINCT FROM o.prev_num2
    AND COALESCE(NULLIF(btrim(o.value_note), ''), '') = COALESCE(NULLIF(btrim(o.prev_note), ''), '')
    AND NOT EXISTS (
      SELECT 1
      FROM unnest(cutoff_list) AS cutoff_at
      WHERE o.prev_time < cutoff_at
        AND o.bench_time >= cutoff_at
    );
END $$;
--> statement-breakpoint

-- 5. 索引优化：新增支持 DISTINCT ON 与单槽位时序查询的复合索引，并移除被左前缀覆盖的冗余单列索引
CREATE INDEX IF NOT EXISTS "benchmark_values_source_model_bench_time_id_desc_idx"
  ON "benchmark_values" ("source", "model_id", "benchmark_id", "bench_time" DESC, "id" DESC);
--> statement-breakpoint

DROP INDEX IF EXISTS "benchmark_values_source_idx";
--> statement-breakpoint

-- 6. 推进缓存版本，确保迁移生效后公开快照与后台实体缓存自动刷新
INSERT INTO "settings" ("key", "value_json", "updated_at", "updated_by", "note")
VALUES
  (
    'cache_version:dashboard',
    jsonb_build_object('version', (floor(extract(epoch from clock_timestamp()) * 1000)::bigint)::text || ':' || gen_random_uuid()::text),
    now(),
    'migration',
    'Cache version bumped by 0012_aa_cleanup_and_indexes'
  ),
  (
    'cache_version:admin_entities',
    jsonb_build_object('version', (floor(extract(epoch from clock_timestamp()) * 1000)::bigint)::text || ':' || gen_random_uuid()::text),
    now(),
    'migration',
    'Cache version bumped by 0012_aa_cleanup_and_indexes'
  )
ON CONFLICT ("key") DO UPDATE SET
  "value_json" = EXCLUDED."value_json",
  "updated_at" = EXCLUDED."updated_at",
  "updated_by" = EXCLUDED."updated_by",
  "note" = EXCLUDED."note";
