import { canonicalPiProviderId } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { listPiCatalog } from "../runtime/pi/models/pi-models.js";

type Run = { id: string; spaceId: string; botId: string; userId: string };

export function privateHelperThread(
  thread: { memberBotId: string | null; memberUserId: string | null },
  run: Run,
) {
  return thread.memberBotId === run.botId && thread.memberUserId === run.userId;
}

// A shared bot thread has a creator too. Never persist usage there, even before sharing.
export async function helperSource(prisma: PrismaClient, run: Run, messageId: string) {
  const source = await prisma.message.findUnique({
    where: { id: messageId },
    select: {
      threadId: true,
      createdAt: true,
      thread: { select: { memberBotId: true, memberUserId: true } },
    },
  });
  if (!source) return null;
  // Optional telemetry cannot abort settlement or hold its thread lock.
  const usage = privateHelperThread(source.thread, run)
    ? await bestEffort("read helper usage", helperUsage(prisma, run, source.createdAt))
    : undefined;
  return { threadId: source.threadId, usage };
}

async function helperUsage(prisma: PrismaClient, run: Run, createdAt: Date) {
  const calls = await prisma.usageRecord.findMany({
    where: {
      spaceId: run.spaceId,
      userId: run.userId,
      botId: run.botId,
      runId: run.id,
      operationKind: "subagent",
      createdAt: { gte: createdAt },
    },
    select: { provider: true, model: true, totalTokens: true },
  });
  if (!calls.length) return;
  // A missing measurement must not turn a subtotal into a reported total.
  let total: number | undefined = 0;
  const labels = new Set<string>();
  const catalog = listPiCatalog();
  let known = true;
  for (const { provider, model, totalTokens } of calls) {
    if (totalTokens === null || totalTokens < 0) total = undefined;
    else if (total !== undefined) total += totalTokens;
    const canonical = canonicalPiProviderId(provider);
    const entry = catalog.find((item) => item.provider === canonical && item.id === model);
    if (entry?.label && entry.label !== model) labels.add(entry.label);
    else known = false;
  }
  return {
    modelLabels: known ? [...labels].sort() : undefined,
    totalTokens: Number.isSafeInteger(total) ? total : undefined,
  };
}
