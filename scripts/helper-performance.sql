-- Run with a read-only local database account. No prompts, names or document contents.
WITH roots AS (
 SELECT id, "createdAt" FROM runs WHERE trigger = 'user'
 ORDER BY "createdAt" DESC LIMIT 25
), family AS (
 SELECT id AS root, id FROM roots
 UNION ALL
 SELECT o.id, h.id FROM roots o JOIN runs h ON h."delegatedFromRunId" = o.id AND h.trigger = 'helper'
 UNION ALL
 SELECT o.id, w.id FROM roots o JOIN runs h ON h."delegatedFromRunId" = o.id AND h.trigger = 'helper'
 JOIN runs w ON w."delegatedFromRunId" = h.id AND w.trigger = 'helper_result'
), timing AS (
 SELECT root, min(r."createdAt") AS started,
 CASE WHEN bool_and(r."completedAt" IS NOT NULL) THEN round(extract(epoch FROM max(r."completedAt") - min(r."createdAt"))::numeric, 1) END AS seconds,
 count(*) FILTER (WHERE r.trigger='helper') AS helpers,
 count(*) FILTER (WHERE r.trigger='helper_result') AS result_turns,
 count(*) FILTER (WHERE r.status='failed') AS failed_runs
 FROM family f JOIN runs r ON r.id=f.id GROUP BY root
), handoff AS (
 -- A completion is a timeline marker. Later parent calls can include legitimate independent work.
 SELECT o.id, max(e."createdAt") AS dispatched
 FROM roots o JOIN events e ON e."runId"=o.id
 WHERE e.type='agent.tool.completed' AND e.payload->>'name'='run_subagent'
   AND e.payload->>'outcome'='succeeded'
 GROUP BY o.id
), tools AS (
 SELECT f.root,
 count(*) FILTER (WHERE e.payload->>'name'='web_search') AS searches,
 count(*) FILTER (WHERE e.payload->>'name'='web_search' AND e.payload->>'outcome'='error') AS search_errors,
 count(*) FILTER (WHERE e.payload->>'name'='web_fetch') AS fetches,
 count(*) FILTER (WHERE e.payload->>'name'='web_fetch' AND e.payload->>'outcome'='error') AS fetch_errors,
 count(*) FILTER (WHERE e.payload->>'name'='save_page') AS page_saves
 FROM family f LEFT JOIN events e ON e."runId"=f.id AND e.type='agent.tool.completed'
 GROUP BY f.root
), spend AS (
 SELECT root, count(*) AS records,
 CASE WHEN count(u."totalTokens") = count(*) THEN sum(u."totalTokens") END AS tokens,
 CASE WHEN count(u."inputTokens") = count(*) THEN sum(u."inputTokens") END AS input_tokens,
 CASE WHEN count(u."cacheReadTokens") = count(*) THEN sum(u."cacheReadTokens") END AS cache_reads,
 CASE WHEN count(u."cacheWriteTokens") = count(*) THEN sum(u."cacheWriteTokens") END AS cache_writes,
 CASE WHEN count(u."outputTokens") = count(*) THEN sum(u."outputTokens") END AS output_tokens,
 max(u."totalTokens") AS largest_call,
 count(*) FILTER (WHERE f.id=f.root AND u."operationKind" IN ('answer','retrieval')) AS parent_calls,
 count(*) FILTER (WHERE f.id=f.root AND u."operationKind" IN ('answer','retrieval')
                  AND u."createdAt">h.dispatched) AS post_dispatch_calls,
 sum(u."totalTokens") FILTER (WHERE f.id=f.root AND u."operationKind" IN ('answer','retrieval')
                  AND u."createdAt">h.dispatched) AS post_dispatch_tokens,
 sum(u."totalTokens") FILTER (WHERE r.trigger='user') AS parent_tokens,
 sum(u."totalTokens") FILTER (WHERE r.trigger='helper') AS helper_tokens,
 sum(u."totalTokens") FILTER (WHERE r.trigger='helper_result') AS result_tokens,
 sum(u."totalTokens") FILTER (WHERE u."operationKind"='retrieval') AS retrieval_call_tokens,
 count(*) FILTER (WHERE u."operationKind"='compaction') AS compaction_calls,
 CASE WHEN count(u."costUsd") = count(*) AND bool_and(lower(u.currency)='usd') THEN round(sum(u."costUsd")::numeric,4) END AS recorded_usd,
 count(*) FILTER (WHERE u."costUsd" IS NULL) AS unpriced,
 string_agg(DISTINCT coalesce(u.billing,'unknown'), ',') AS billing
 FROM family f JOIN usage_records u ON u."runId"=f.id JOIN runs r ON r.id=f.id
 LEFT JOIN handoff h ON h.id=f.root GROUP BY root
)
SELECT started, seconds, helpers, result_turns, failed_runs, records, tokens, recorded_usd, unpriced, billing,
 input_tokens, cache_reads, cache_writes, output_tokens, largest_call,
 parent_calls, post_dispatch_calls, post_dispatch_tokens, parent_tokens, helper_tokens, result_tokens,
 retrieval_call_tokens, compaction_calls, searches, search_errors, fetches, fetch_errors, page_saves
FROM timing LEFT JOIN spend USING(root) JOIN tools USING(root) ORDER BY started DESC;
