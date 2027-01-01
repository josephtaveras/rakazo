import * as z from "zod";
import { Id } from "../ids.js";

export const StorageCacheDirectorySchema = z.enum(["Cache", "Code Cache", "GPUCache"]);
const cachePath = z.templateLiteral(["Default/", StorageCacheDirectorySchema]);
const bytes = z.string().regex(/^(0|[1-9][0-9]*)$/);

export const DEFAULT_BROWSER_CACHE_RETENTION_DAYS = 14;
export const MAX_BROWSER_CACHE_RETENTION_DAYS = 365;
export const MAX_BROWSER_CACHE_WARNING_MIB = 1_048_576;
const retentionDays = z.int().min(1).max(MAX_BROWSER_CACHE_RETENTION_DAYS);
const warningMiB = z.int().min(1).max(MAX_BROWSER_CACHE_WARNING_MIB);
const revision = z.uuid().nullable();

export const SpaceStoragePreferencesSchema = z.strictObject({
  retentionDays,
  warningMiB: warningMiB.nullable(),
  revision,
});
export const SpaceStorageHistorySchema = z.array(
  SpaceStoragePreferencesSchema.extend({ revision: z.uuid(), changedAt: z.iso.datetime() }),
);

export const SpaceStorageTargetsSchema = z.object({
  bots: z.array(z.object({ id: Id, name: z.string() })),
});

export const SpaceStorageInspectSchema = z.object({
  botId: Id,
  mode: z.enum(["inventory", "preview"]),
  retentionDays: retentionDays.optional(),
  warningMiB: warningMiB.optional(),
  preferencesRevision: revision.optional(),
});

const SpaceStorageEntrySchema = z.discriminatedUnion("status", [
  z.object({
    relativePath: cachePath,
    status: z.enum(["measured", "candidate"]),
    logicalBytes: bytes,
    allocatedBytes: bytes,
  }),
  z.object({
    relativePath: cachePath,
    status: z.literal("protected"),
    reason: z.enum([
      "opt_in_required",
      "owner_required",
      "unsupported_scope",
      "activity_unconfirmed",
      "invalid_retention",
      "missing",
      "empty",
      "inspection_failed",
      "recent",
      "unsafe_path",
      "external_links",
    ]),
  }),
]);

export const SpaceStorageReportSchema = z.object({
  entries: z.array(SpaceStorageEntrySchema),
  logicalBytes: bytes,
  allocatedBytes: bytes,
  warningReached: z.boolean(),
});

export type SpaceStorageInspect = z.output<typeof SpaceStorageInspectSchema>;
export type SpaceStorageReport = z.output<typeof SpaceStorageReportSchema>;
export type SpaceStoragePreferences = z.infer<typeof SpaceStoragePreferencesSchema>;
