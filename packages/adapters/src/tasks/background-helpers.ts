// Modified in this fork for agent delegation, reporting and memory guidance.

import type { MessageBlock } from "@rakazo/contracts";
import {
  canonicalPiProviderId,
  HelperReport,
  HelperRole,
  MCP_APP_MIME_TYPE,
  ThinkingLevelSchema,
} from "@rakazo/contracts";
import {
  BACKGROUND_HELPER_TRIGGER,
  HELPER_RESULT_TRIGGER,
  isApprovalAskBlock,
  isConversationalRun,
  QUEUE_HOLDING_RUN_STATUSES,
  STOPPED_HELPER_RESULT,
} from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import {
  appendEventInTransaction,
  assertRunCanWriteHistory,
  businessChatMember,
  changeMessageBlocks,
  createThreadMessageInTransaction,
  storedMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { withoutDeclinedModels } from "../models/model-ai-recipient.js";
import { resolveModelChoice } from "../models/model-choice.js";
import {
  PINNED_PROVIDER_NOT_CONNECTED,
  validateBotModelChange,
} from "../models/model-selection.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { chatResourceScope } from "../runs/assembly/run-context.js";
import { runLeaseFor } from "../runs/assembly/run-messages.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { fleetPrepareDeps } from "../runs/turn/run-model.js";
import { wakeRun } from "../runs/wakeups/wake-run.js";
import { listPiCatalog } from "../runtime/pi/models/pi-models.js";
import { helperResultText, maxParallelSubagents } from "../runtime/pi/tools/pi-runtime-subagent.js";
import {
  backgroundHelperLimitNote,
  combinedResultPrompt,
  EMPTY_HELPER_REPORT,
  HELPER_MODEL_DECLINED,
  HELPER_MODEL_OVERRIDE_UNAVAILABLE,
  HELPER_QUEUED,
  helperPrompt,
  resultPrompt,
  SUBAGENT_DELEGATION_UNAVAILABLE,
  startedNote,
} from "./background-helpers.prompt.js";
import { loadHelperAttachments } from "./helper-attachments.js";
import { helperSource, privateHelperThread } from "./helper-usage.js";

const RESULT_LIMIT = 12_000;

/** Keep each field independently bounded so long evidence cannot displace a blocker. */
export function helperReport(role: HelperRole | undefined, text: string): HelperReport | undefined {
  if (!role || role === "general") return;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Older runtimes can still finish in plain text.
    value = undefined;
  }
  const parsed = HelperReport.safeParse(value);
  if (!parsed.success) {
    if (role !== "verifier") return;
    return {
      outcome: "blocked",
      summary: "Verification returned no structured verdict.",
      evidence: helperResultText(text, undefined, 5000),
      changes: "",
      blockers: "Unverified result.",
    };
  }
  const { outcome, summary, evidence, changes, blockers } = parsed.data;
  const success = outcome === "completed" || outcome === "completed_with_caveats";
  const missingProof = role === "verifier" && success && !evidence.trim();
  const caveats = parsed.data.caveats?.trim();
  return {
    outcome: missingProof
      ? "blocked"
      : success && blockers.trim()
        ? "requires_work"
        : success && caveats
          ? "completed_with_caveats"
          : outcome,
    ...(caveats ? { caveats: helperResultText(caveats, undefined, 1000) } : {}),
    ...(role === "researcher" &&
    outcome === "requires_work" &&
    blockers.trim() &&
    parsed.data.retryable
      ? { retryable: true }
      : {}),
    summary: helperResultText(summary, undefined, 2000),
    evidence: helperResultText(evidence, undefined, 5000),
    changes: helperResultText(changes, undefined, 2000),
    blockers: helperResultText(
      blockers.trim() || (missingProof ? "Missing verification evidence." : ""),
      undefined,
      2500,
    ),
  };
}
/**
 * A helper works unattended through one long turn, so nothing else bounds it: no person ends it,
 * and a model with a large window would carry every tool result whole until that window fills.
 */
export const HELPER_RUN_LIMITS = {
  contextBudgetTokens: 128_000,
  wrapUpAfterToolCalls: 60,
  wrapUpAfterTokens: 192_000,
};

// Stop only settles a card, so it brings no job queue.
type HelperDeps = Pick<ExecutorDeps, "prisma"> & {
  events: Pick<ExecutorDeps["events"], "notify">;
  jobs?: ExecutorDeps["jobs"];
};
type HelperBlock = Extract<MessageBlock, { kind: "subagent" }>;

// Only the server creates a review turn. Its single verifier cannot start another review.
const MAX_QUEUED_HELPERS = 32;
const REVIEW_PREFIX = "helper-result:review:";
export function isReviewTurn(run: { trigger: string; clientNonce?: string | null }) {
  return (
    run.trigger === HELPER_RESULT_TRIGGER && Boolean(run.clientNonce?.startsWith(REVIEW_PREFIX))
  );
}

export const READ_PREFIX = "background-helper-read:";
const RECOVERY_PREFIX = "helper-result:recover:";
export function isRecoveryTurn(run: { trigger: string; clientNonce?: string | null }) {
  return (
    run.trigger === HELPER_RESULT_TRIGGER && Boolean(run.clientNonce?.startsWith(RECOVERY_PREFIX))
  );
}
export function helperRunLimits(nonce: string | null) {
  if (!nonce?.startsWith(READ_PREFIX)) return HELPER_RUN_LIMITS;
  if (nonce.startsWith(`${READ_PREFIX}recover:`))
    return { contextBudgetTokens: 32_000, wrapUpAfterToolCalls: 20, wrapUpAfterTokens: 48_000 };
  return { ...HELPER_RUN_LIMITS, contextBudgetTokens: 64_000, wrapUpAfterTokens: 96_000 };
}
const READ_TOOLS = new Set([
  "list_files",
  "read_file",
  "web_search",
  "web_fetch",
  "browser_snapshot",
  "computer_observe",
  "recall_memory",
  "ticket_get",
  "board_tickets",
]);
export function restrictedHelper(run: { trigger: string; clientNonce?: string | null }) {
  return (
    run.trigger === BACKGROUND_HELPER_TRIGGER && Boolean(run.clientNonce?.startsWith(READ_PREFIX))
  );
}
export function helperReadAllowed(name: string) {
  return READ_TOOLS.has(name);
}

export function backgroundHelpersAllowed(turn: {
  trigger: string;
  clientNonce?: string | null;
}): boolean {
  return (
    isReviewTurn(turn) ||
    isRecoveryTurn(turn) ||
    (turn.trigger !== HELPER_RESULT_TRIGGER && isConversationalRun(turn.trigger))
  );
}

/** A run that cannot start helpers is not offered them, and only one that talks can stop them. */
export function helperToolAllowed(
  tool: string,
  trigger: string,
  clientNonce?: string | null,
): boolean {
  if (restrictedHelper({ trigger, clientNonce })) return helperReadAllowed(tool);
  if (tool === "run_subagent") return backgroundHelpersAllowed({ trigger, clientNonce });
  return tool !== "stop_subagent" || isConversationalRun(trigger);
}

/** A catalog provider id, including the stored Azure alias. Display labels are not ids. */
function isCatalogProviderId(provider: string): boolean {
  const canonical = canonicalPiProviderId(provider);
  return listPiCatalog().some((entry) => entry.provider === canonical);
}

/**
 * Resolve a caller-supplied pair before a helper exists. The model id is the query, and a
 * `provider/id` string matches the catalog. The provider filter is only a catalog id: a display
 * label would match no connection and then be returned unchanged.
 */
async function resolveHelperModelPin(
  ctx: RunContext,
  modelProvider: string,
  modelId: string,
): Promise<{ provider: string; model: string } | { error: string }> {
  const prepared = await fleetPrepareDeps(ctx.deps, {
    userId: ctx.run.userId,
    spaceId: ctx.run.spaceId,
  });
  const deps = { prisma: prepared.prisma, ...prepared.modelChange };
  const scope = { userId: ctx.run.userId, spaceId: ctx.run.spaceId };
  const chosen = await resolveModelChoice(deps, scope, {
    model: modelId,
    ...(isCatalogProviderId(modelProvider) ? { provider: modelProvider } : {}),
  });
  if (!chosen.ok) return { error: chosen.error };
  const validated = await validateBotModelChange(deps, {
    ...scope,
    provider: chosen.provider,
    model: chosen.model,
  });
  if (!validated.ok) return { error: validated.error };
  if (!validated.provider || !validated.model) return { error: PINNED_PROVIDER_NOT_CONNECTED };
  const choice = { provider: validated.provider, modelId: validated.model };
  if (!(await withoutDeclinedModels(ctx.deps, scope, [choice])).length)
    return { error: HELPER_MODEL_DECLINED };
  return { provider: validated.provider, model: validated.model };
}

export async function startBackgroundHelper(
  ctx: RunContext,
  input: {
    name: string;
    task: string;
    instructions: string;
    modelProvider: string;
    modelId: string;
    role?: string;
    resumeFrom?: string;
    attachmentIds?: unknown;
    queueIfBusy?: boolean;
    thinkingLevel?: string;
    executionId: string;
    effectKey: string;
  },
) {
  const { deps, run, runId, bot, thread } = ctx;
  if (!backgroundHelpersAllowed(run)) {
    return {
      error: SUBAGENT_DELEGATION_UNAVAILABLE,
    };
  }
  if (
    ctx.source?.nonOwnerMessagingRun &&
    (input.modelProvider || input.modelId || input.thinkingLevel)
  ) {
    return { error: HELPER_MODEL_OVERRIDE_UNAVAILABLE };
  }
  const parsedRole = HelperRole.safeParse(input.role ?? "general");
  if (!parsedRole.success) return { error: "Unknown helper role" };
  const role = parsedRole.data;
  const review = isReviewTurn(run);
  const recovery = isRecoveryTurn(run);
  const followup = review || recovery;
  if (
    followup &&
    (role !== (review ? "verifier" : "researcher") ||
      !run.delegatedFromRunId ||
      input.modelProvider ||
      input.modelId ||
      input.thinkingLevel)
  )
    return { error: SUBAGENT_DELEGATION_UNAVAILABLE };
  const readOnly = role !== "general" && role !== "implementer";
  if (Boolean(input.modelProvider) !== Boolean(input.modelId)) {
    return { error: "model_provider and model_id must both be set" };
  }
  const { thinkingLevel } = input;
  if (thinkingLevel && !ThinkingLevelSchema.safeParse(thinkingLevel).success) {
    return { error: `thinking_level must be one of: ${ThinkingLevelSchema.options.join(", ")}` };
  }
  // An inherited parent pin is already stored and is not checked again.
  let modelProvider = input.modelProvider || (run.modelPinned ? run.modelProvider : "");
  let modelId = input.modelId || (run.modelPinned ? run.modelId : "");
  if (input.modelProvider && input.modelId) {
    const resolved = await resolveHelperModelPin(ctx, input.modelProvider, input.modelId);
    if ("error" in resolved) return resolved;
    modelProvider = resolved.provider;
    modelId = resolved.model;
  }
  const prefix = readOnly ? READ_PREFIX : "background-helper:";
  const clientNonce =
    prefix +
    (followup ? `${review ? "review" : "recover"}:${run.delegatedFromRunId}` : input.effectKey);
  const started = (id: string | null) => ({
    ok: true as const,
    ...(id ? { id } : {}),
    name: input.name,
    note: startedNote(input.name),
  });
  const committed = await deps.prisma.$transaction(async (tx) => {
    // Every start goes through this chat, so its lock makes the replay check and the cap exact
    // even when one turn starts several helpers at once.
    if (thread.groupId)
      await tx.$queryRaw`SELECT id FROM chat_groups WHERE id = ${thread.groupId} FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${thread.id} FOR UPDATE`;
    // The cap belongs to the bot, including starts in different conversations. A helper waiting
    // on a question does no work and may wait for days, so it takes no place.
    await tx.$queryRaw`SELECT id FROM bots WHERE id = ${bot.id} FOR UPDATE`;
    const earlier = await tx.run.findFirst({
      where: {
        spaceId: run.spaceId,
        botId: bot.id,
        trigger: BACKGROUND_HELPER_TRIGGER,
        clientNonce: followup
          ? clientNonce
          : { in: [`background-helper:${input.effectKey}`, READ_PREFIX + input.effectKey] },
      },
      select: { sourceMessageId: true },
    });
    if (earlier) return { cardId: earlier.sourceMessageId, helperRunId: undefined };
    const running = await tx.run.count({
      where: {
        botId: bot.id,
        trigger: BACKGROUND_HELPER_TRIGGER,
        status: { in: [...QUEUE_HOLDING_RUN_STATUSES] },
      },
    });
    const limit = maxParallelSubagents();
    const queued = running >= limit;
    const card: HelperBlock = {
      kind: "subagent",
      agentId: input.executionId,
      role,
      name: input.name,
      task: input.task,
      status: "running",
      ...(queued ? { queued: true } : {}),
    };

    if (queued && ((!input.queueIfBusy && !followup) || running >= limit + MAX_QUEUED_HELPERS))
      return "full" as const;
    let previous: string | undefined;
    let originId = runId;
    if (input.resumeFrom || followup) {
      const source = await tx.run.findFirst({
        where: {
          spaceId: run.spaceId,
          botId: bot.id,
          userId: run.userId,
          trigger: BACKGROUND_HELPER_TRIGGER,
          status: { in: ["completed", "failed"] },
          sourceMessage: { threadId: thread.id },
          ...(followup ? { id: run.delegatedFromRunId! } : { sourceMessageId: input.resumeFrom }),
        },
        select: {
          modelPinned: true,
          delegatedFromRunId: true,
          sourceMessage: { select: { id: true, blocks: true } },
        },
      });
      const prior =
        source?.sourceMessage &&
        storedMessageBlocks(source.sourceMessage).find((block) => block.kind === "subagent");
      if (
        !prior?.result ||
        prior.status === "running" ||
        (review && !["implementer", "verifier"].includes(prior.role ?? "")) ||
        (recovery && (prior.role !== "researcher" || !prior.report?.retryable))
      )
        return "missing" as const;
      // The verifier is a sibling of the worker. Preserve the two-hop origin check
      // for the verifier and its result without widening authorization traversal.
      if (followup) {
        if (!source?.delegatedFromRunId) return "missing" as const;
        originId = source.delegatedFromRunId;
        if (recovery) {
          // Never forward a pinned helper's work to a different provider by default.
          if (source.modelPinned) return "missing" as const;
          const origin = await tx.run.findFirst({
            where: {
              id: originId,
              threadId: thread.id,
              botId: bot.id,
              userId: run.userId,
              trigger: "user",
              status: "completed",
            },
            select: { sourceMessage: { select: { seq: true } } },
          });
          if (
            !origin?.sourceMessage ||
            (await tx.message.findFirst({
              where: { threadId: thread.id, role: "user", seq: { gt: origin.sourceMessage.seq } },
              select: { id: true },
            }))
          )
            return "missing" as const;
        }
      }
      previous = JSON.stringify({ task: prior.task, status: prior.status, report: prior.result });
    }
    const inputs = await loadHelperAttachments(
      tx,
      {
        threadId: thread.id,
        runId,
        sourceMessageId: run.sourceMessageId,
      },
      input.attachmentIds,
    );
    if (!inputs) return "invalid-attachments" as const;
    // Only this turn's live worker may start one, but the card is not part of the turn: a turn
    // ending settles its own helper cards as stopped, while this helper keeps working.
    await assertRunCanWriteHistory(tx, runId, { lease: runLeaseFor(deps, runId) });
    const message = await createThreadMessageInTransaction(tx, {
      threadId: thread.id,
      role: "bot",
      blocks: [card],
      botId: bot.id,
      markUnread: false,
    });
    const event = await appendEventInTransaction(tx, {
      spaceId: run.spaceId,
      threadId: thread.id,
      botId: bot.id,
      type: "thread.message.created",
      payload: { messageId: message.id, role: "bot", blocks: [card] },
    });
    // The helper's own thread: no chat list shows it, nothing sent to the bot waits behind the
    // helper, and it goes when the bot is deleted. A helper started from a private chat keeps that
    // member on its thread so exports, departures and row security keep its content private too.
    const helperThread = await tx.thread.create({
      data: {
        spaceId: run.spaceId,
        userId: run.userId,
        helperBotId: bot.id,
        ...(ctx.privateMemberUserId ? { memberUserId: ctx.privateMemberUserId } : {}),
      },
      select: { id: true },
    });
    const helperRun = await tx.run.create({
      data: {
        spaceId: run.spaceId,
        botId: bot.id,
        threadId: helperThread.id,
        prompt: helperPrompt({ ...input, role, previous }),
        userId: run.userId,
        status: "queued",
        trigger: BACKGROUND_HELPER_TRIGGER,
        sourceMessageId: message.id,
        delegatedFromRunId: originId,
        clientNonce,
        ...(modelProvider && modelId ? { modelProvider, modelId, modelPinned: true } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      },
      select: { id: true },
    });
    for (const attachments of inputs) {
      if (!attachments.length) continue;
      const input = await createThreadMessageInTransaction(tx, {
        threadId: helperThread.id,
        role: "user",
        authorUserId: run.userId,
        botId: bot.id,
        runId: helperRun.id,
        blocks: attachments,
        markUnread: false,
      });
      await appendEventInTransaction(tx, {
        spaceId: run.spaceId,
        threadId: helperThread.id,
        botId: bot.id,
        runId: helperRun.id,
        type: "thread.message.created",
        payload: { messageId: input.id, role: "user", blocks: attachments },
      });
    }
    return { cardId: message.id, eventSeq: event.seq, helperRunId: helperRun.id, queued };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (committed === "invalid-attachments")
    return { error: "Invalid attachment selection for this turn." };
  if (committed === "missing")
    return { error: "No finished helper report available in this chat." };
  if (committed === "full") {
    return {
      error: backgroundHelperLimitNote(maxParallelSubagents()),
    };
  }
  ctx.delegated = true;
  if (committed.helperRunId) {
    await deps.events.notify(thread.id, committed.eventSeq);
    await wakeRun(deps.jobs, committed.helperRunId);
  }
  if (committed.queued) return { ...started(committed.cardId), queued: true, note: HELPER_QUEUED };
  return started(committed.cardId);
}

type OutcomeRun = {
  id: string;
  botId: string;
  spaceId: string;
  userId: string;
  sourceMessageId?: string | null;
};

/** Thread lock serializes settlement with new assignments and the first result lease.
 * Keep a single pending turn so attachments and late steering always have a durable owner. */
async function resultBatch(
  tx: Prisma.TransactionClient,
  run: OutcomeRun,
  threadId: string,
  current: HelperBlock,
) {
  const { spaceId, botId, userId } = run;
  const scope = { spaceId, botId, userId };
  const owner = await tx.run.findUnique({
    where: { id: run.id },
    select: { delegatedFromRunId: true, clientNonce: true },
  });
  const origin = owner?.delegatedFromRunId;
  const siblings = origin
    ? await tx.run.findMany({
        where: {
          ...scope,
          trigger: BACKGROUND_HELPER_TRIGGER,
          delegatedFromRunId: origin,
          sourceMessage: { threadId },
          id: { not: run.id },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          clientNonce: true,
          botOutcomeReturnedAt: true,
          sourceMessage: { select: { id: true, blocks: true } },
        },
      })
    : [];
  const pending = siblings.length
    ? await tx.run.findFirst({
        where: {
          ...scope,
          threadId,
          trigger: HELPER_RESULT_TRIGGER,
          status: "queued",
          startedAt: null,
          leaseFence: 0,
          delegatedFromRunId: { in: siblings.map((s) => s.id) },
        },
        select: { id: true, taskId: true },
      })
    : null;
  const entries = [
    { id: run.id, cardId: run.sourceMessageId!, block: current, nonce: owner?.clientNonce },
    ...siblings.flatMap((s) => {
      const card = s.sourceMessage;
      const block = card && storedMessageBlocks(card).find((b) => b.kind === "subagent");
      return card && block?.result
        ? [{ id: s.id, cardId: card.id, block, nonce: s.clientNonce }]
        : [];
    }),
  ];
  const ready = siblings.every((s) => s.botOutcomeReturnedAt !== null);
  const reviews = entries.filter((e) => e.nonce?.startsWith(`${READ_PREFIX}review:`));
  const recovered = entries.some((e) => e.nonce?.startsWith(`${READ_PREFIX}recover:`));
  const needsFix = (e: (typeof entries)[number]) =>
    e.block.role === "verifier" && e.block.report?.outcome === "requires_work";
  // An implementation can have an initial review plus one check of a correction.
  // A verifier requested directly by the user already counts as the first review.
  const direct = entries.find(
    (e) => e.block.role === "verifier" && !e.nonce?.startsWith(`${READ_PREFIX}review:`),
  );
  const reviewer = reviews[0] ?? direct;
  const review = reviewer
    ? reviews.length + Number(Boolean(direct)) < 2 && needsFix(reviewer)
      ? reviewer
      : undefined
    : entries.find(
        (e) =>
          e.block.status === "completed" &&
          e.block.role === "implementer" &&
          e.block.report?.outcome !== "blocked",
      );
  const recover = !reviewer && !recovered && entries.find((e) => e.block.report?.retryable);
  const target = review || recover || entries[0]!;
  const action = review ? "review" : recover ? "recover" : undefined;
  const budget = Math.min(RESULT_LIMIT, Math.floor(48000 / entries.length));
  const prompt =
    entries.length === 1 &&
    !recover &&
    current.role !== "verifier" &&
    current.report?.outcome !== "requires_work"
      ? resultPrompt(
          current.name,
          current.status === "completed" ? "completed" : "failed",
          current.result!,
          run.sourceMessageId!,
          Boolean(review),
        )
      : combinedResultPrompt(
          [target, ...entries.filter((e) => e !== target)].map((e) => ({
            id: e.cardId,
            name: e.block.name,
            status: e.block.status,
            task: e.block.task.slice(0, 500),
            result: helperResultText(e.block.result!, undefined, budget),
          })),
          action,
        );
  const data = {
    // The next card settlement releases this wait immediately. Keep incomplete
    // batches out of normal dispatch and queue-delay metrics between settlements.
    prompt,
    wakeAt: ready ? null : new Date(Date.now() + 5 * 60_000),
    delegatedFromRunId: target.id,
    clientNonce:
      (review ? REVIEW_PREFIX : recover ? RECOVERY_PREFIX : "helper-result:") + target.id,
  };
  if (pending) {
    await tx.run.update({ where: { taskId: pending.taskId }, data });
    return { wake: pending, ready };
  }
  const wake = await tx.run.create({
    data: {
      ...scope,
      threadId,
      status: "queued",
      trigger: HELPER_RESULT_TRIGGER,
      ...data,
    },
    select: { id: true },
  });
  return { wake, ready };
}

/** Reconciliation can wake a pending batch early. Never lease it before the
 * dispatching turn has finished and all its cards have been settled. */
export async function helperBatchReady(tx: Prisma.TransactionClient, id: string, threadId: string) {
  const wake = await tx.run.findUnique({
    where: { id },
    select: { delegatedFromRunId: true, spaceId: true, botId: true, userId: true },
  });
  if (!wake?.delegatedFromRunId) return true;
  const { spaceId, botId, userId } = wake;
  const child = await tx.run.findUnique({
    where: { id: wake.delegatedFromRunId },
    select: { delegatedFromRunId: true },
  });
  const origin = child?.delegatedFromRunId;
  if (!origin) return true;
  return !(await tx.run.findFirst({
    where: {
      spaceId,
      botId,
      userId,
      OR: [
        { id: origin, status: { in: [...QUEUE_HOLDING_RUN_STATUSES] } },
        {
          trigger: BACKGROUND_HELPER_TRIGGER,
          delegatedFromRunId: origin,
          sourceMessage: { threadId },
          botOutcomeReturnedAt: null,
        },
      ],
    },
    select: { id: true },
  }));
}

/**
 * Settle a finished helper's card and bring its result back to the chat that started it as a
 * new turn. Each helper returns once; a helper the user stopped only settles its card.
 */
export async function returnHelperOutcome(
  deps: HelperDeps,
  run: {
    id: string;
    spaceId: string;
    botId: string;
    userId: string;
    sourceMessageId?: string | null;
  },
  outcome: { status: "completed" | "failed" | "stopped"; text: string },
) {
  // The card's chat, read first so the lock below can come before any other row.
  const source = run.sourceMessageId
    ? await helperSource(deps.prisma, run, run.sourceMessageId)
    : null;
  const committed = await deps.prisma.$transaction(async (tx) => {
    // Same lock order as clearing chat (and the cloud-agent wake): thread first.
    if (source) await tx.$queryRaw`SELECT id FROM threads WHERE id = ${source.threadId} FOR UPDATE`;
    const [claimed] = await tx.run.updateManyAndReturn({
      where: {
        id: run.id,
        trigger: BACKGROUND_HELPER_TRIGGER,
        status: { in: ["completed", "failed", "cancelled"] },
        botOutcomeReturnedAt: null,
      },
      data: { botOutcomeReturnedAt: new Date() },
      select: { startedAt: true, completedAt: true },
    });
    if (!claimed || !source || !run.sourceMessageId) return null;
    const { startedAt, completedAt } = claimed;
    const durationMs =
      startedAt && completedAt && completedAt >= startedAt
        ? completedAt.getTime() - startedAt.getTime()
        : undefined;
    const card = await tx.message.findFirst({
      where: { id: run.sourceMessageId, threadId: source.threadId },
      select: {
        id: true,
        threadId: true,
        blocks: true,
        thread: {
          select: {
            groupId: true,
            memberBotId: true,
            memberUserId: true,
            externalConversation: { select: { workspaceId: true, userId: true } },
            group: {
              select: {
                archivedAt: true,
                members: { where: { botId: run.botId }, select: { botId: true } },
              },
            },
          },
        },
      },
    });
    const blocks = card ? storedMessageBlocks(card) : [];
    const helper = blocks.find((block): block is HelperBlock => block.kind === "subagent");
    // The chat was cleared since: nothing is left to settle or answer.
    if (!card || !helper) return null;
    if (outcome.status !== "completed") {
      const requests = await tx.message.findMany({
        where: { threadId: card.threadId, runId: run.id, role: "bot" },
        select: { id: true, blocks: true },
      });
      for (const request of requests) {
        const denied = changeMessageBlocks(request, (block) =>
          block.kind === "ask" && isApprovalAskBlock(block) && block.status !== "answered"
            ? { ...block, status: "answered" as const, answer: "deny" }
            : block,
        );
        if (!denied) continue;
        await tx.message.update({
          where: { id: request.id },
          data: { blocks: denied.stored },
        });
        await appendEventInTransaction(tx, {
          spaceId: run.spaceId,
          threadId: card.threadId,
          botId: run.botId,
          type: "thread.message.updated",
          runId: run.id,
          allowCancelledRun: true,
          payload: { messageId: request.id, role: "bot", blocks: denied.blocks },
        });
      }
    }
    const report =
      outcome.status === "completed" ? helperReport(helper.role, outcome.text) : undefined;
    const result = report
      ? [
          report.outcome,
          report.summary,
          report.evidence && `Evidence: ${report.evidence}`,
          report.changes && `Changes: ${report.changes}`,
          report.caveats && `Caveats: ${report.caveats}`,
          report.blockers && `Blockers: ${report.blockers}`,
        ]
          .filter(Boolean)
          .join("\n")
      : outcome.status === "stopped"
        ? STOPPED_HELPER_RESULT
        : helperResultText(outcome.text.trim() || EMPTY_HELPER_REPORT, undefined, RESULT_LIMIT);
    const settle = async (
      detail?: Pick<HelperBlock, "activity" | "filesMessageId">,
      wakeRunId?: string,
    ) => {
      const settled: HelperBlock = {
        ...helper,
        ...(report ? { report } : {}),
        status: outcome.status === "completed" ? "completed" : "failed",
        ...detail,
        durationMs,
        ...(privateHelperThread(card.thread, run) ? source.usage : undefined),
        queued: undefined,
        progress: undefined,
        result,
      };
      const next = changeMessageBlocks(card, (block) => (block === helper ? settled : block));
      if (!next) return null;
      const nextBlocks = next.blocks;
      await tx.message.update({ where: { id: card.id }, data: { blocks: next.stored } });
      const event = await appendEventInTransaction(tx, {
        spaceId: run.spaceId,
        threadId: card.threadId,
        botId: run.botId,
        type: "thread.message.updated",
        payload: { messageId: card.id, role: "bot", blocks: nextBlocks },
      });
      return { threadId: card.threadId, eventSeq: event.seq, wakeRunId };
    };
    if (card.thread?.group && (card.thread.group.archivedAt || !card.thread.group.members.length))
      return settle();
    if (outcome.status === "stopped") {
      const stopped = await settle();
      if (!stopped) return null;
      const child = await tx.run.findUnique({
        where: { id: run.id },
        select: { delegatedFromRunId: true },
      });
      if (!child?.delegatedFromRunId) return stopped;
      const peers = await tx.run.findMany({
        where: {
          botId: run.botId,
          trigger: BACKGROUND_HELPER_TRIGGER,
          delegatedFromRunId: child.delegatedFromRunId,
        },
        select: { id: true, botOutcomeReturnedAt: true },
      });
      const waiting = await tx.run.findFirst({
        where: {
          threadId: card.threadId,
          trigger: HELPER_RESULT_TRIGGER,
          status: "queued",
          startedAt: null,
          delegatedFromRunId: { in: peers.map((p) => p.id) },
        },
        select: { id: true },
      });
      if (!waiting || peers.some((p) => p.id !== run.id && !p.botOutcomeReturnedAt)) return stopped;
      await tx.run.update({ where: { id: waiting.id }, data: { wakeAt: null } });
      return { ...stopped, wakeRunId: waiting.id };
    }
    // Like the cloud-agent wake: only for a person still in the space and a bot still active
    // there. In a shared space that bot may be another member's; the turn runs as this person.
    const [member, bot] = await Promise.all([
      tx.spaceMember.findUnique({
        where: { spaceId_userId: { spaceId: run.spaceId, userId: run.userId } },
        select: { id: true },
      }),
      tx.bot.findFirst({
        where: { id: run.botId, spaceId: run.spaceId, archivedAt: null },
        select: { id: true },
      }),
    ]);
    if (!member || !bot) return settle();
    const batch = await resultBatch(tx, run, card.threadId, {
      ...helper,
      report,
      result,
      status: outcome.status === "completed" ? "completed" : "failed",
    });
    const { wake, ready } = batch;
    // The last model turn may already have started when the user replied.
    // Let this helper's result turn take any reply the helper missed.
    await tx.steeringMessage.updateMany({
      where: {
        runId: run.id,
        message: { threadId: card.threadId, replyToMessageId: card.id },
        ...(outcome.status === "completed" ? { claimedAt: null } : {}),
      },
      data: { runId: wake.id, claimedAt: null },
    });
    // Only the helper's own thread: whatever it already posted to this chat (an ask) is there.
    const replies = await tx.message.findMany({
      where: { runId: run.id, role: "bot", threadId: { not: card.threadId } },
      orderBy: { seq: "asc" },
      select: { id: true, blocks: true },
    });
    const output = replies.flatMap((reply) => storedMessageBlocks(reply));
    // Only public action labels and counts, never notes, tool arguments or private text.
    const activity = output.flatMap((block) =>
      block.kind === "steps" ? block.steps.map(({ label, count }) => ({ label, count })) : [],
    );
    const attachments = await shownInParentChat(
      tx,
      run,
      {
        groupId: card.thread?.groupId ?? null,
        memberUserId: card.thread?.memberUserId ?? null,
        appMemberUserId:
          card.thread?.memberUserId ??
          businessChatMember(card.thread?.externalConversation) ??
          null,
      },
      output,
    );
    let filesMessageId: string | undefined;
    if (attachments.length) {
      const attached = await createThreadMessageInTransaction(tx, {
        threadId: card.threadId,
        botId: run.botId,
        role: "bot",
        runId: wake.id,
        blocks: attachments,
      });
      if (attachments.some((block) => block.kind === "file" || block.kind === "image"))
        filesMessageId = attached.id;
      await appendEventInTransaction(tx, {
        spaceId: run.spaceId,
        threadId: card.threadId,
        botId: run.botId,
        runId: wake.id,
        type: "thread.message.created",
        payload: { messageId: attached.id, role: "bot", blocks: attachments },
      });
    }
    return settle(
      { ...(activity.length ? { activity } : {}), ...(filesMessageId ? { filesMessageId } : {}) },
      ready ? wake.id : undefined,
    );
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (!committed) return;
  await deps.events.notify(committed.threadId, committed.eventSeq);
  if (committed.wakeRunId && deps.jobs) await wakeRun(deps.jobs, committed.wakeRunId);
}

type ShownBlock = Extract<
  MessageBlock,
  { kind: "file" | "image" | "app" | "products" | "chart" | "page" }
>;
const SHOWN_KINDS = new Set<MessageBlock["kind"]>([
  "file",
  "image",
  "app",
  "products",
  "chart",
  "page",
]);

/**
 * What a helper showed that its parent chat shows too: files, images, widgets, product cards,
 * charts and the latest card of each page, never its private text or steps. A widget or page is
 * forwarded only when this bot made it for this chat's group (or no group), in this Space, and a
 * page from a member's private chat only into that chat.
 */
async function shownInParentChat(
  tx: Prisma.TransactionClient,
  run: { spaceId: string; botId: string; userId: string },
  chat: { groupId: string | null; memberUserId: string | null; appMemberUserId: string | null },
  blocks: MessageBlock[],
): Promise<ShownBlock[]> {
  const { groupId, memberUserId, appMemberUserId } = chat;
  const kept = blocks.filter((block): block is ShownBlock => SHOWN_KINDS.has(block.kind));
  // Each page keeps only its newest version's card, where that card came.
  const latest = new Map<string, ShownBlock & { kind: "page" }>();
  for (const block of kept) {
    if (block.kind !== "page") continue;
    const shown = latest.get(block.pageId);
    if (!shown || block.version >= shown.version) latest.set(block.pageId, block);
  }
  const candidates = kept.filter(
    (block) => block.kind !== "page" || latest.get(block.pageId) === block,
  );
  const appIds = candidates.flatMap((block) => (block.kind === "app" ? [block.artifactId] : []));
  const pageIds = candidates.flatMap((block) => (block.kind === "page" ? [block.pageId] : []));
  // Not by run: identical widget HTML is stored once and reused by later runs.
  const apps = appIds.length
    ? await tx.artifact.findMany({
        where: {
          id: { in: appIds },
          spaceId: run.spaceId,
          botId: run.botId,
          groupId,
          memberUserId: appMemberUserId,
          mimeType: MCP_APP_MIME_TYPE,
        },
        select: { id: true },
      })
    : [];
  const ownPages = pageIds.length
    ? await tx.page.findMany({
        where: {
          id: { in: pageIds },
          ...chatResourceScope({ ...run, groupId, memberUserId }),
        },
        select: { id: true },
      })
    : [];
  const appOk = new Set(apps.map(({ id }) => id));
  const pageOk = new Set(ownPages.map(({ id }) => id));
  return candidates.filter(
    (block) =>
      (block.kind !== "app" || appOk.has(block.artifactId)) &&
      (block.kind !== "page" || pageOk.has(block.pageId)),
  );
}
