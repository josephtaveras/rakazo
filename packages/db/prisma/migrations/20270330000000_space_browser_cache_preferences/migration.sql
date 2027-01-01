-- Additive. Older clients and servers can continue reviewing with per-request settings.
BEGIN;

CREATE TABLE "space_browser_cache_preferences" (
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "revision" UUID NOT NULL,
  "generation" BIGINT NOT NULL CHECK ("generation" > 0),
  "retentionDays" INTEGER NOT NULL CHECK ("retentionDays" BETWEEN 1 AND 365),
  "warningMiB" INTEGER CHECK ("warningMiB" BETWEEN 1 AND 1048576),
  PRIMARY KEY ("spaceId", "userId"),
  FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members" ("spaceId", "userId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "space_browser_cache_history" (
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "slot" INTEGER NOT NULL CHECK ("slot" BETWEEN 0 AND 19),
  "generation" BIGINT NOT NULL CHECK ("generation" > 0 AND ("generation" - 1) % 20 = "slot"),
  "revision" UUID NOT NULL,
  "retentionDays" INTEGER NOT NULL CHECK ("retentionDays" BETWEEN 1 AND 365),
  "warningMiB" INTEGER CHECK ("warningMiB" BETWEEN 1 AND 1048576),
  "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("spaceId", "userId", "slot"),
  FOREIGN KEY ("spaceId", "userId") REFERENCES "space_browser_cache_preferences" ("spaceId", "userId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "space_browser_cache_preferences" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "space_browser_cache_preferences_tenant" ON "space_browser_cache_preferences"
  USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND "userId" = NULLIF(current_setting('app.user_id', true), '')
    AND EXISTS (
      SELECT 1 FROM "space_members" AS m
      WHERE m."spaceId" = "space_browser_cache_preferences"."spaceId"
        AND m."userId" = "space_browser_cache_preferences"."userId"
        AND m."role" ~ '(^|,)[[:space:]]*owner[[:space:]]*(,|$)'
    )
  );
CREATE POLICY "space_browser_cache_preferences_system" ON "space_browser_cache_preferences"
  USING ((SELECT app_rls_bypass()));

-- The 20 slots keep storage bounded. Only the new revision's slot can be written.
-- Membership deletion cascades both tables. There is no runtime history DELETE policy.
ALTER TABLE "space_browser_cache_history" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "space_browser_cache_history_tenant" ON "space_browser_cache_history" FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM "space_browser_cache_preferences" AS p
    WHERE p."spaceId" = "space_browser_cache_history"."spaceId"
      AND p."userId" = "space_browser_cache_history"."userId"
  ));
CREATE POLICY "space_browser_cache_history_replace" ON "space_browser_cache_history" FOR UPDATE
  USING (EXISTS (
    SELECT 1 FROM "space_browser_cache_preferences" AS p
    WHERE p."spaceId" = "space_browser_cache_history"."spaceId"
      AND p."userId" = "space_browser_cache_history"."userId"
      AND (p."generation" - 1) % 20 = "space_browser_cache_history"."slot"
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "space_browser_cache_preferences" AS p
    WHERE p."spaceId" = "space_browser_cache_history"."spaceId"
      AND p."userId" = "space_browser_cache_history"."userId"
      AND p."generation" = "space_browser_cache_history"."generation"
      AND p."revision" = "space_browser_cache_history"."revision"
      AND p."retentionDays" = "space_browser_cache_history"."retentionDays"
      AND p."warningMiB" IS NOT DISTINCT FROM "space_browser_cache_history"."warningMiB"
  ));
CREATE POLICY "space_browser_cache_history_insert" ON "space_browser_cache_history" FOR INSERT
  WITH CHECK (EXISTS (
    SELECT 1 FROM "space_browser_cache_preferences" AS p
    WHERE p."spaceId" = "space_browser_cache_history"."spaceId"
      AND p."userId" = "space_browser_cache_history"."userId"
      AND p."generation" = "space_browser_cache_history"."generation"
      AND p."revision" = "space_browser_cache_history"."revision"
      AND p."retentionDays" = "space_browser_cache_history"."retentionDays"
      AND p."warningMiB" IS NOT DISTINCT FROM "space_browser_cache_history"."warningMiB"
  ));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "space_browser_cache_preferences" TO rakazo_app;
    GRANT SELECT, INSERT, UPDATE ON "space_browser_cache_history" TO rakazo_app;
  END IF;
END $$;

COMMIT;
