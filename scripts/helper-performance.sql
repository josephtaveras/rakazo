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
), spend AS (
 SELECT root, count(*) AS records,
 CASE WHEN count(u."totalTokens") = count(*) THEN sum(u."totalTokens") END AS tokens,
 CASE WHEN count(u."costUsd") = count(*) AND bool_and(lower(u.currency)='usd') THEN round(sum(u."costUsd")::numeric,4) END AS recorded_usd,
 count(*) FILTER (WHERE u."costUsd" IS NULL) AS unpriced,
 string_agg(DISTINCT coalesce(u.billing,'unknown'), ',') AS billing
 FROM family f JOIN usage_records u ON u."runId"=f.id GROUP BY root
)
SELECT started, seconds, helpers, result_turns, failed_runs, records, tokens, recorded_usd, unpriced, billing
FROM timing LEFT JOIN spend USING(root) ORDER BY started DESC;
