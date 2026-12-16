-- 1. 清理公网快照表遗留的旧格式版本行（v1/v2 各自保留了 ~3.5 MB 未压缩 JSON，当前代码仅读写最新格式）
DELETE FROM "public_dashboard_snapshots"
WHERE "key" IN ('default:v1', 'default:v2');
--> statement-breakpoint

-- 2. 合并历史分裂的 AIME 2025 AA（General -> Math），并清理重复行与孤儿 source_meta（幂等）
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
    -- 目标 benchmark 上已有同模型、同源、同数值的记录时，直接删除来源上的重复行
    DELETE FROM benchmark_values bv
    WHERE bv.benchmark_id = src_id
      AND EXISTS (
        SELECT 1
        FROM benchmark_values existing
        WHERE existing.benchmark_id = dst_id
          AND existing.model_id = bv.model_id
          AND COALESCE(existing.source, '') = COALESCE(bv.source, '')
          AND existing.value_num IS NOT DISTINCT FROM bv.value_num
          AND existing.value_num2 IS NOT DISTINCT FROM bv.value_num2
      );

    -- 若还有未重复的记录，迁移到目标 benchmark
    UPDATE benchmark_values
    SET benchmark_id = dst_id
    WHERE benchmark_id = src_id;

    -- 清理与目标冲突的 benchmark_source_meta，并迁移其余元数据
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

    -- 级联更新可能指向 src_id 的已合并链路
    UPDATE benchmarks
    SET merged_into_benchmark_id = dst_id
    WHERE id = src_id OR merged_into_benchmark_id = src_id;
  END IF;
END $$;
--> statement-breakpoint

-- 3. 清理 AA 同槽位同版本区间内相邻完全同值同注释的历史冗余行（不跨 v5 断代点 2026-10-28）
WITH ordered AS (
  SELECT
    bv.id,
    bv.bench_time,
    bv.value_num,
    bv.value_num2,
    bv.value_note,
    LAG(bv.bench_time) OVER (
      PARTITION BY bv.model_id, bv.benchmark_id, bv.source
      ORDER BY bv.bench_time ASC, bv.id ASC
    ) AS prev_time,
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
  WHERE bv.source IN ('text:Artificial Analysis', 'Artificial Analysis')
)
DELETE FROM benchmark_values bv
USING ordered o
WHERE bv.id = o.id
  AND o.prev_time IS NOT NULL
  AND o.value_num IS NOT DISTINCT FROM o.prev_num
  AND o.value_num2 IS NOT DISTINCT FROM o.prev_num2
  AND COALESCE(NULLIF(btrim(o.value_note), ''), '') = COALESCE(NULLIF(btrim(o.prev_note), ''), '')
  AND (
    (o.bench_time < TIMESTAMPTZ '2026-10-28T00:00:00Z' AND o.prev_time < TIMESTAMPTZ '2026-10-28T00:00:00Z')
    OR (o.bench_time >= TIMESTAMPTZ '2026-10-28T00:00:00Z' AND o.prev_time >= TIMESTAMPTZ '2026-10-28T00:00:00Z')
  );
--> statement-breakpoint

-- 4. 索引优化：新增支持 DISTINCT ON 与单槽位时序查询的复合索引，并移除被左前缀覆盖的冗余单列索引
CREATE INDEX IF NOT EXISTS "benchmark_values_source_model_bench_time_id_desc_idx"
  ON "benchmark_values" ("source", "model_id", "benchmark_id", "bench_time" DESC, "id" DESC);
--> statement-breakpoint

DROP INDEX IF EXISTS "benchmark_values_source_idx";
--> statement-breakpoint

-- 5. 推进缓存版本，确保迁移生效后公开快照与后台实体缓存自动刷新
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
