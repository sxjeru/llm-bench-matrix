/**
 * 公开数据端点的缓存策略。
 *
 * 这些端点（首屏快照 473 KB、4 个统计数字、单元格历史）原本是
 * `s-maxage=0, must-revalidate`：每个访客的每次访问都要打到 Serverless 函数，
 * 实测冷启动 1.4–2.4 s 会完整落在首屏上，热态也要 60–80 ms 才出首字节。
 *
 * 改成边缘短 TTL + 分层 stale-while-revalidate 后：
 *   - EdgeOne 等下游 CDN 走 `CDN-Cache-Control`（`s-maxage=30`），不叠加第二层长 SWR；
 *     过期后 EdgeOne 通过条件校验（`RefreshHit` / 预刷新）从 Vercel 拉取，
 *     不再跨多天滞留陈旧副本；
 *   - Vercel Edge 走 `Vercel-CDN-Cache-Control`（`s-maxage=30, stale-while-revalidate=86400`），
 *     即使源站冷启动（1.4–2.4 s）或 Neon 刚休眠唤醒，Vercel 也先返回旧副本再异步回源，
 *     避免请求直穿到数据库；
 *   - 浏览器端 15 s 内完全不发请求，连续刷新/切页零往返。
 *
 * 代价是后台导入后最多约 45 s（浏览器 15 s + 下游 CDN 30 s）内仍可能读到旧快照。
 * 后台写入是人工、低频操作，这个窗口可以接受；若要更紧，只改下面三个数字。
 * 正确性兜底仍是 ETag：过期后浏览器/边缘的再验证请求命中 304 即复用旧副本。
 */
export const PUBLIC_CACHE_CONTROL_BROWSER = "public, max-age=15, stale-while-revalidate=45";
// 通用下游 CDN（EdgeOne 等）：仅 30 s 强缓存，避免与 Vercel 叠加双层 86400 s SWR。
export const PUBLIC_CACHE_CONTROL_CDN = "public, s-maxage=30";
// Vercel 边缘网络：保留 86400 s SWR 兜底源站冷启动与 Neon 休眠唤醒。
export const PUBLIC_CACHE_CONTROL_VERCEL = "public, s-maxage=30, stale-while-revalidate=86400";
export const PUBLIC_NO_STORE_CACHE_CONTROL = "private, no-store, no-cache, must-revalidate, max-age=0";

/**
 * 明文逃生舱（`/api/public/dashboard/plain`）的缓存策略。
 *
 * 不进公共缓存：避免大明文在边缘滞留，也保证主端点解析失败时拿到的是
 * 未经缓存污染的当前副本。平台仍可能按 Accept-Encoding 压缩一次，
 * 那是标准的单层编码，浏览器可正常解码。
 */
export const PUBLIC_PLAIN_CACHE_CONTROL = `${PUBLIC_NO_STORE_CACHE_CONTROL}, no-transform`;
