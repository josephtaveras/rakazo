import { createHash } from "node:crypto";
import { BACKGROUND_HELPER_TRIGGER, HELPER_RESULT_TRIGGER } from "@rakazo/core";
import { readJsonColumn, storedMessageBlocks } from "@rakazo/db";
import * as z from "zod";
import type { RunContext } from "../runs/assembly/run-context.js";
import { READ_PREFIX } from "./background-helpers.js";

type TaskContext = Pick<RunContext, "deps" | "run">;

async function taskScope({ deps, run }: TaskContext) {
  const { spaceId, userId, botId } = run;
  const scope = { spaceId, userId, botId };
  let root = run.id;
  if (run.trigger === BACKGROUND_HELPER_TRIGGER && run.delegatedFromRunId)
    root = run.delegatedFromRunId;
  if (run.trigger === HELPER_RESULT_TRIGGER && run.delegatedFromRunId) {
    const source = await deps.prisma.run.findFirstOrThrow({
      where: { ...scope, id: run.delegatedFromRunId, trigger: BACKGROUND_HELPER_TRIGGER },
      select: { delegatedFromRunId: true },
    });
    if (!source.delegatedFromRunId) throw new Error("Missing helper origin");
    root = source.delegatedFromRunId;
  }
  return { scope, root };
}

// Each helper and review is a direct child. Each synthesis points at one of those children.
export async function delegatedTaskProgress(ctx: TaskContext, lookupOnly = false) {
  const { scope, root } = await taskScope(ctx);
  const { prisma } = ctx.deps;
  const children = await prisma.run.findMany({
    where: { ...scope, trigger: BACKGROUND_HELPER_TRIGGER, delegatedFromRunId: root },
    select: { id: true, botOutcomeReturnedAt: true, clientNonce: true },
  });
  if (!children.length) return;
  // A dispatch can include a catalog lookup or leave space for another assignment.
  // Once the parent switches to research itself, put the evidence in one result turn.
  const parent = ctx.run.id === root;
  const active = children.some((c) => !c.botOutcomeReturnedAt);
  if (
    parent &&
    active &&
    lookupOnly &&
    children.every((c) => c.clientNonce?.startsWith(READ_PREFIX))
  )
    return "handoff";
  const ids = children.map((c) => c.id);
  const results = await prisma.run.findMany({
    where: { ...scope, trigger: HELPER_RESULT_TRIGGER, delegatedFromRunId: { in: ids } },
    select: { id: true, status: true },
  });
  if (
    ctx.run.id === root &&
    children.every((c) => c.botOutcomeReturnedAt) &&
    results.some((r) => r.status === "queued")
  )
    return "handoff";
  const { _sum } = await prisma.usageRecord.aggregate({
    where: { ...scope, runId: { in: [root, ...ids, ...results.map((r) => r.id)] } },
    _sum: { inputTokens: true, cacheWriteTokens: true, outputTokens: true },
  });
  if ((_sum.inputTokens ?? 0) + (_sum.cacheWriteTokens ?? 0) + (_sum.outputTokens ?? 0) >= 256_000)
    return parent && active ? "handoff" : "wrap";
}

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const lineNumber = z.number().int().positive();
const pageSchema = z.object({
  startLine: lineNumber,
  endLine: lineNumber,
  totalLines: lineNumber,
});
const coverageSchema = z.union([pageSchema, z.literal("image")]);
export type FileCoverage = z.infer<typeof coverageSchema>;
// Older digest-only events cannot establish how much of the file was shown.
const inspectionSchema = z.object({ digest: z.string(), coverage: coverageSchema.optional() });

export async function recordReviewedFile(
  { deps, run }: TaskContext,
  bytes: Uint8Array,
  coverage: FileCoverage,
) {
  await deps.events.append({
    type: "agent.file.inspected",
    spaceId: run.spaceId,
    botId: run.botId,
    threadId: run.threadId,
    runId: run.id,
    payload: { digest: digest(bytes), coverage },
  });
}

// The verdict belongs to the verifier, never to the parent describing its own checks.
export async function attachmentReview(ctx: TaskContext, bytes: Uint8Array, required = false) {
  const { scope, root } = await taskScope(ctx);
  const { prisma } = ctx.deps;
  const helpers = await prisma.run.findMany({
    where: { ...scope, trigger: BACKGROUND_HELPER_TRIGGER, delegatedFromRunId: root },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, status: true, sourceMessage: { select: { id: true, blocks: true } } },
  });
  for (const helper of helpers) {
    const card =
      helper.sourceMessage &&
      storedMessageBlocks(helper.sourceMessage).find((b) => b.kind === "subagent");
    if (card?.role !== "verifier") continue;
    if (helper.status !== "completed" || card.report?.outcome !== "completed") return "blocked";
    const reads = await prisma.event.findMany({
      where: {
        spaceId: scope.spaceId,
        botId: scope.botId,
        runId: helper.id,
        type: "agent.file.inspected",
      },
      select: { id: true, payload: true },
    });
    const expected = digest(bytes);
    const pages: z.infer<typeof pageSchema>[] = [];
    for (const event of reads) {
      const { digest, coverage } = readJsonColumn(
        inspectionSchema,
        event.payload,
        { table: "events", column: "payload", id: event.id },
        "reject",
      );
      if (digest !== expected || !coverage) continue;
      if (coverage === "image") return "approved";
      pages.push(coverage);
    }
    pages.sort((a, b) => a.startLine - b.startLine);
    let through = 0;
    for (const page of pages) {
      if (page.totalLines !== pages[0]?.totalLines || page.startLine > through + 1) return "unread";
      through = Math.max(through, page.endLine);
    }
    return through === pages[0]?.totalLines ? "approved" : "unread";
  }
  return required ? "blocked" : "unrestricted";
}
