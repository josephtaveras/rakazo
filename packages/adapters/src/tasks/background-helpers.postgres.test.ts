// Modified in this fork for delegated work and verification.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { MessageBlock } from "@rakazo/contracts";
import { MCP_APP_MIME_TYPE } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";
import {
  asSystem,
  assertThreadVisible,
  createDb,
  createThreadEvents,
  createThreadMessage,
  ensureMemberThread,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
  storedMessageBlocks,
} from "@rakazo/db";
import sharp from "sharp";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fileTools } from "../runs/tools/run-tools-files.js";
import { listPiCatalog } from "../runtime/pi/models/pi-models.js";
import { createArtifactStore } from "../storage/artifact-store-factory.js";
import { storeMcpAppHtml } from "../storage/thread-artifacts.js";
import { helperBatchReady, returnHelperOutcome } from "./background-helpers.js";
import { REVIEW_REQUIRED } from "./background-helpers.prompt.js";
import { attachmentReview, delegatedTaskProgress, recordReviewedFile } from "./delegated-task.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("a helper's widgets and cards in its parent chat (PostgreSQL)", () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "rakazo-helper-widgets-"));
  const db = createDb(databaseUrl!);
  const system = asSystem(db.prisma);
  const artifacts = createArtifactStore(dataDir, db.prisma, {});
  const bots = new Set<string>();
  afterAll(async () => {
    // This fixture has no worker. Do not leave synthetic pending jobs for other tests.
    await system.run.updateMany({
      where: { botId: { in: [...bots] }, trigger: "helper_result", status: "queued" },
      data: { status: "cancelled", completedAt: new Date() },
    });
    await db.pool.end();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const provision = (name: string) =>
    runAsSystem("helper widgets fixture", () =>
      provisionMessagingIdentity(db.prisma, {
        provider: "email",
        address: `${name}-${randomUUID()}@example.test`,
      }),
    );
  type Identity = Awaited<ReturnType<typeof provision>>;

  /** A helper the bot started from `parentThreadId`, its card there and its own thread. */
  async function helper(me: Identity, parentThreadId: string, role?: "verifier") {
    bots.add(me.botId);
    return runAsSystem("helper widgets fixture", async () => {
      const card = await createThreadMessage(db.prisma, {
        threadId: parentThreadId,
        botId: me.botId,
        role: "bot",
        blocks: [
          {
            kind: "subagent",
            role,
            agentId: randomUUID(),
            name: "scout",
            task: "t",
            status: "running",
          },
        ],
      });
      const thread = await system.thread.create({
        data: { spaceId: me.spaceId, userId: me.userId, helperBotId: me.botId },
      });
      const run = await system.run.create({
        data: {
          spaceId: me.spaceId,
          botId: me.botId,
          userId: me.userId,
          threadId: thread.id,
          prompt: "t",
          status: "running",
          trigger: BACKGROUND_HELPER_TRIGGER,
          sourceMessageId: card.id,
        },
      });
      return { run, threadId: thread.id, parentThreadId };
    });
  }

  const post = (me: Identity, h: Awaited<ReturnType<typeof helper>>, blocks: MessageBlock[]) =>
    runAsSystem("helper widgets fixture", () =>
      createThreadMessage(db.prisma, {
        threadId: h.threadId,
        botId: me.botId,
        role: "bot",
        runId: h.run.id,
        blocks,
      }),
    );

  /** Ends the helper and returns what its parent chat was shown. */
  async function finish(
    h: Awaited<ReturnType<typeof helper>>,
    status: "completed" | "stopped" = "completed",
    text = "done",
  ) {
    return runAsSystem("helper widgets fixture", async () => {
      await system.run.update({
        where: { id: h.run.id },
        data: { status: status === "stopped" ? "cancelled" : "completed" },
      });
      await returnHelperOutcome(
        { prisma: db.prisma, events: { notify: vi.fn(async () => undefined) } } as never,
        { ...h.run, sourceMessageId: h.run.sourceMessageId },
        { status, text },
      );
      const wake = await system.run.findFirst({ where: { delegatedFromRunId: h.run.id } });
      if (!wake) return null;
      const messages = await system.message.findMany({
        where: { runId: wake.id },
        orderBy: { seq: "asc" },
        select: { id: true, blocks: true },
      });
      return messages.flatMap((message) => storedMessageBlocks(message));
    });
  }

  const widget = (me: Identity, runId: string, html: string, groupId?: string) =>
    runAsSystem("helper widgets fixture", () =>
      storeMcpAppHtml(
        { prisma: db.prisma, artifacts },
        {
          spaceId: me.spaceId,
          userId: me.userId,
          botId: me.botId,
          groupId,
          runId,
          server: "CRM",
          html,
          operationId: randomUUID(),
        },
      ),
    );
  const app = (artifactId: string): MessageBlock => ({
    kind: "app",
    artifactId,
    server: "CRM",
    tool: "account",
    toolArguments: {},
    toolResult: {},
  });
  const page = (
    me: Identity,
    data: { groupId?: string; botId?: string; memberUserId?: string } = {},
  ) =>
    system.page.create({
      data: {
        spaceId: me.spaceId,
        userId: me.userId,
        botId: data.botId ?? me.botId,
        groupId: data.groupId,
        memberUserId: data.memberUserId,
        title: "Plan",
      },
    });
  const products: MessageBlock = {
    kind: "products",
    items: [{ title: "Kettle", images: ["https://images.example.test/kettle.png"] }],
  };
  const chart: MessageBlock = { kind: "chart", name: "Results", spec: {}, data: [] };

  async function savedHelper(h: Awaited<ReturnType<typeof helper>>) {
    const card = await system.message.findUniqueOrThrow({ where: { id: h.run.sourceMessageId! } });
    return storedMessageBlocks(card).find((item) => item.kind === "subagent");
  }

  async function updates(h: Awaited<ReturnType<typeof helper>>) {
    return system.event.findMany({
      where: { threadId: h.parentThreadId, type: "thread.message.updated" },
      select: { payload: true },
    });
  }

  it.each(["completed", "stopped"] as const)(
    "settles %s once despite a usage read failure",
    async (status) => {
      const me = await provision("usage-failure");
      const h = await helper(me, await ensureMemberThread(system, me));
      await system.run.update({
        where: { id: h.run.id },
        data: { status: status === "stopped" ? "cancelled" : "completed" },
      });
      const fail = vi.fn(() => {
        throw new Error("test usage read failure");
      });
      const prisma = db.prisma.$extends({ query: { usageRecord: { findMany: fail } } });
      await runAsSystem("helper usage fixture", async () => {
        for (let i = 0; i < 2; i++)
          await returnHelperOutcome(
            { prisma, events: { notify: vi.fn(async () => undefined) } } as never,
            h.run,
            { status, text: "done" },
          );
      });
      expect(fail).toHaveBeenCalled();
      expect(await savedHelper(h)).toMatchObject({
        status: status === "stopped" ? "failed" : "completed",
      });
      const events = await updates(h);
      expect(events).toHaveLength(1);
      expect(JSON.stringify(events)).not.toContain("totalTokens");
      expect(await system.run.count({ where: { delegatedFromRunId: h.run.id } })).toBe(
        status === "stopped" ? 0 : 1,
      );
    },
  );

  it("omits private usage on a space-visible bot thread even for its creator", async () => {
    const me = await provision("helper-space");
    const h = await helper(me, me.threadId);
    await system.usageRecord.create({
      data: {
        spaceId: me.spaceId,
        botId: me.botId,
        userId: me.userId,
        runId: h.run.id,
        operationKind: "subagent",
        provider: "custom",
        model: "private-id",
        totalTokens: 15,
      },
    });
    await finish(h);
    const block = await savedHelper(h);
    expect(block).toBeDefined();
    expect(block).not.toHaveProperty("totalTokens");
    expect(block).not.toHaveProperty("modelLabels");
    const events = await updates(h);
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toMatch(/modelLabels|totalTokens|private-id/);
    const other = await provision("later-viewer");
    const { organizationId } = await system.space.findUniqueOrThrow({ where: { id: me.spaceId } });
    const member = { organizationId, userId: other.userId, createdAt: new Date(), role: "member" };
    await system.member.create({ data: { ...member, id: randomUUID() } });
    await system.spaceMember.upsert({
      where: { spaceId_userId: { spaceId: me.spaceId, userId: other.userId } },
      create: { ...member, id: randomUUID(), spaceId: me.spaceId },
      update: {},
    });
    for (const userId of [me.userId, other.userId]) {
      const actor = { userId, spaceId: me.spaceId };
      await runAsTenant(actor, async () => {
        await assertThreadVisible(db.prisma, actor, me.threadId);
        const card = await db.prisma.message.findUniqueOrThrow({
          where: { id: h.run.sourceMessageId! },
        });
        expect(storedMessageBlocks(card)).toEqual([block]);
        expect(
          await db.prisma.event.findMany({
            where: { threadId: me.threadId, type: "thread.message.updated" },
            select: { payload: true },
          }),
        ).toEqual(events);
      });
    }
    const privateId = await ensureMemberThread(system, me);
    await expect(
      assertThreadVisible(system, { spaceId: me.spaceId, userId: other.userId }, privateId),
    ).rejects.toThrow();
  });

  it("counts only this helper and labels actual model changes across attempts", async () => {
    const me = await provision("helper-usage");
    const h = await helper(me, await ensureMemberThread(system, me));
    const [a, b] = listPiCatalog().filter(
      (entry) => entry.label !== entry.id && entry.provider === "openai",
    );
    const base = {
      spaceId: me.spaceId,
      botId: me.botId,
      userId: me.userId,
      runId: h.run.id,
      operationKind: "subagent",
      provider: a!.provider,
      model: a!.id,
    };
    await system.usageRecord.createMany({
      data: [
        { ...base, totalTokens: 10, cacheReadTokens: 4 },
        { ...base, model: b!.id, totalTokens: 12 },
        { ...base, runId: randomUUID(), parentRunId: h.run.id, totalTokens: 90 },
        { ...base, operationKind: "answer", totalTokens: 80 },
      ],
    });
    await finish(h);
    expect(await savedHelper(h)).toMatchObject({
      modelLabels: [...new Set([a!.label, b!.label])].sort(),
      totalTokens: 22,
    });
  });

  it.each([null, 0])(
    "keeps missing and zero usage distinct without exposing private ids (%s)",
    async (value) => {
      const me = await provision("helper-unknown");
      const h = await helper(me, await ensureMemberThread(system, me));
      const base = {
        spaceId: me.spaceId,
        botId: me.botId,
        userId: me.userId,
        runId: h.run.id,
        operationKind: "subagent",
        provider: "custom",
        model: "private-id",
      };
      await system.usageRecord.createMany({
        data: [
          { ...base, totalTokens: 0 },
          { ...base, totalTokens: value },
        ],
      });
      await finish(h);
      const block = await savedHelper(h);
      expect(block).toBeDefined();
      expect(block?.totalTokens).toBe(value ?? undefined);
      expect(block?.modelLabels).toBeUndefined();
    },
  );

  it.each([null, 0, 2500, -1])(
    "settles elapsed time from start to finish for %s ms",
    async (ms) => {
      const me = await provision("elapsed");
      const h = await helper(me, me.threadId);
      const completedAt = new Date(h.run.createdAt.getTime() + 60_000);
      const startedAt = ms === null ? null : new Date(completedAt.getTime() - ms);
      await system.run.update({ where: { id: h.run.id }, data: { startedAt, completedAt } });
      await finish(h, "stopped");
      const card = await system.message.findUniqueOrThrow({
        where: { id: h.run.sourceMessageId! },
      });
      const block = storedMessageBlocks(card).find((item) => item.kind === "subagent");
      expect(block).toBeDefined();
      expect(block?.durationMs).toBe(ms === null || ms < 0 ? undefined : ms);
    },
  );

  it.each(["blocked", "completed", "completed_with_caveats"])(
    "binds %s review to the exact inspected file and originating task",
    async (outcome) => {
      const me = await provision("review");
      const h = await helper(me, me.threadId, "verifier");
      const root = randomUUID();
      h.run = await system.run.update({
        where: { id: h.run.id },
        data: { delegatedFromRunId: root, clientNonce: `background-helper-read:${root}` },
      });
      const deps = { prisma: db.prisma, events: createThreadEvents(db.prisma) };
      const bytes = Buffer.from("version one");
      const parent = {
        deps,
        run: { ...h.run, id: root, trigger: "user", delegatedFromRunId: null },
      } as never;
      await runAsSystem("review fixture", async () => {
        expect(await attachmentReview(parent, bytes)).toBe("blocked");
        expect(await delegatedTaskProgress(parent, true)).toBe("handoff");
        expect(await delegatedTaskProgress(parent, false)).toBeUndefined();
        await recordReviewedFile({ deps, run: h.run } as never, bytes, {
          startLine: 1,
          endLine: 1,
          totalLines: 1,
        });
      });
      await finish(
        h,
        "completed",
        JSON.stringify({
          outcome,
          summary: "review",
          evidence: "read file",
          changes: "",
          blockers: "",
        }),
      );
      const run = await system.run.findFirstOrThrow({ where: { delegatedFromRunId: h.run.id } });
      await runAsSystem("review fixture", async () => {
        const ctx = { deps, run } as never;
        expect(await attachmentReview(ctx, bytes)).toBe(
          outcome === "completed" ? "approved" : "blocked",
        );
        expect(await attachmentReview(ctx, Buffer.from("edited"))).not.toBe("approved");
        expect(await delegatedTaskProgress(parent)).toBe("handoff");
        const usage = {
          spaceId: me.spaceId,
          userId: me.userId,
          botId: me.botId,
          provider: "fixture",
          model: "fixture",
        };
        await system.usageRecord.create({
          data: { ...usage, runId: root, inputTokens: 150000, cacheReadTokens: 600000 },
        });
        expect(await delegatedTaskProgress(ctx)).toBeUndefined();
        await system.usageRecord.create({
          data: {
            ...usage,
            runId: h.run.id,
            inputTokens: 100000,
            outputTokens: 5000,
            cacheWriteTokens: 1000,
          },
        });
        expect(await delegatedTaskProgress(ctx)).toBe("wrap");
      });
    },
  );

  it("stores only the reviewed bytes after paginated text and vision reads", async () => {
    const me = await provision("verified-attachment");
    const h = await helper(me, me.threadId, "verifier");
    h.run = await system.run.update({
      where: { id: h.run.id },
      data: { delegatedFromRunId: randomUUID() },
    });
    const png = (background: string) =>
      sharp({ create: { width: 10, height: 10, channels: 3, background } })
        .png()
        .toBuffer();
    const text = Buffer.from("first\nlast");
    const image = await png("#fff");
    const sample = Buffer.from("sample\nmissing");
    let bytes = text;
    const context = {
      spaceId: me.spaceId,
      userId: me.userId,
      botId: me.botId,
      operationId: randomUUID(),
      traceId: randomUUID(),
      signal: new AbortController().signal,
    };
    const deps = {
      prisma: db.prisma,
      artifacts,
      events: createThreadEvents(db.prisma),
      sandbox: { readFile: async () => bytes },
    };
    const invoke = (
      run: typeof h.run,
      name: "read_file" | "attach_file",
      args: Record<string, unknown>,
    ) =>
      fileTools[name]!(
        {
          deps,
          run,
          runId: run.id,
          context,
          bot: { id: me.botId },
          thread: { id: run.threadId },
          source: {},
          secrets: [],
          verifier: run.id === h.run.id,
          computer: {
            mode: "dedicated",
            stored: { kind: "fake" },
            lazy: { ready: true },
            modelSeesImages: true,
            get: async () => ({}),
          },
        } as never,
        {
          name,
          args,
          executionId: randomUUID(),
          finish: async (result: unknown) => result,
        } as never,
      );
    await runAsSystem("verified attachment reads", async () => {
      expect(await invoke(h.run, "read_file", { path: "report.txt", limit: 1 })).toMatchObject({
        nextOffset: 2,
      });
      await invoke(h.run, "read_file", { path: "report.txt", offset: 2 });
      bytes = sample;
      await invoke(h.run, "read_file", { path: "sample.txt", limit: 1 });
      bytes = image;
      await invoke(h.run, "read_file", { path: "plot.png" });
    });
    await finish(
      h,
      "completed",
      JSON.stringify({
        outcome: "completed",
        summary: "Checked",
        evidence: "read",
        changes: "",
        blockers: "",
      }),
    );
    const run = await system.run.findFirstOrThrow({ where: { delegatedFromRunId: h.run.id } });
    await runAsSystem("verified attachment delivery", async () => {
      const attach = (path: string) => invoke(run, "attach_file", { path, review_required: true });
      const count = () => system.artifact.count({ where: { botId: me.botId } });
      const before = await count();
      for (const [path, content] of [
        ["sample.txt", sample],
        ["report.txt", Buffer.from("edited")],
        ["plot.png", await png("#000")],
      ] as const) {
        bytes = content;
        expect(await attach(path)).toMatchObject({ error: REVIEW_REQUIRED });
      }
      expect(await count()).toBe(before);
      for (const [path, content] of [
        ["report.txt", text],
        ["plot.png", image],
      ] as const) {
        bytes = content;
        const result = await attach(path);
        expect(result).toMatchObject({ ok: true });
        const { artifactId } = result as { artifactId: string };
        const row = await system.artifact.findUniqueOrThrow({ where: { id: artifactId } });
        expect(Buffer.from(await artifacts.get(row.storageKey, context))).toEqual(content);
        const messages = await system.message.findMany({
          where: { runId: run.id, threadId: me.threadId },
        });
        expect(messages.flatMap((m) => storedMessageBlocks(m))).toContainEqual(
          expect.objectContaining({ artifactId }),
        );
      }
      expect(await count()).toBe(before + 2);
    });
  });

  it("does not accept a general helper as proof of a required audit", async () => {
    const me = await provision("general-check");
    const h = await helper(me, me.threadId);
    const root = randomUUID();
    h.run = await system.run.update({
      where: { id: h.run.id },
      data: { delegatedFromRunId: root },
    });
    await finish(h);
    const run = await system.run.findFirstOrThrow({ where: { delegatedFromRunId: h.run.id } });
    const ctx = { deps: { prisma: db.prisma }, run } as never;
    await runAsSystem("review fixture", async () => {
      expect(await attachmentReview(ctx, Buffer.from("draft"), true)).toBe("blocked");
      expect(await attachmentReview(ctx, Buffer.from("draft"))).toBe("unrestricted");
    });
  });

  it("gathers concurrent sibling results into one synthesis without mixing user turns", async () => {
    const me = await provision("one-synthesis");
    const group = randomUUID();
    const helpers = await Promise.all(
      Array.from({ length: 9 }, async (_, i) => {
        const h = await helper(me, me.threadId);
        h.run = await system.run.update({
          where: { id: h.run.id },
          data: { delegatedFromRunId: i === 8 ? randomUUID() : group },
        });
        return h;
      }),
    );
    await finish(helpers[0]!);
    const first = await system.run.findFirstOrThrow({
      where: { botId: me.botId, trigger: "helper_result" },
    });
    const ready = () =>
      runAsSystem("helper widgets fixture", () =>
        db.prisma.$transaction((tx) => helperBatchReady(tx, first.id, me.threadId)),
      );
    expect(await ready()).toBe(false);
    await Promise.all(helpers.slice(1).map((h) => finish(h)));
    expect(await ready()).toBe(true);
    const wakes = await system.run.findMany({
      where: { botId: me.botId, trigger: "helper_result" },
      omit: { prompt: false },
    });
    expect(wakes).toHaveLength(2);
    const combined = wakes.find((w) => w.prompt.includes(helpers[0]!.run.sourceMessageId!));
    for (const h of helpers.slice(0, 8)) expect(combined?.prompt).toContain(h.run.sourceMessageId!);
    expect(combined?.prompt).not.toContain(helpers[8]!.run.sourceMessageId!);
  });

  it("hands a reply arriving after the last helper turn to that helper's result", async () => {
    const me = await provision("late-reply");
    const h = await helper(me, me.threadId);
    const message = await createThreadMessage(system, {
      threadId: me.threadId,
      authorUserId: me.userId,
      role: "user",
      replyToMessageId: h.run.sourceMessageId!,
      blocks: [{ kind: "text", text: "For twelve" }],
    });
    const steering = await system.steeringMessage.create({
      data: { botId: me.botId, userId: me.userId, runId: h.run.id, messageId: message.id },
    });
    await finish(h);
    const pending = await system.steeringMessage.findUniqueOrThrow({
      where: { id: steering.id },
      include: { run: true },
    });
    expect(pending.run).toMatchObject({ trigger: "helper_result", delegatedFromRunId: h.run.id });
  });

  it("shows the parent chat its widgets, cards and latest page, never its private text", async () => {
    const me = await provision("helper-widgets");
    const first = await helper(me, me.threadId);
    const html = "<html>Account</html>";
    const artifactId = await widget(me, first.run.id, html);
    const plan = await page(me);
    const v1: MessageBlock = { kind: "page", pageId: plan.id, version: 1, title: "Plan" };
    const v2: MessageBlock = { kind: "page", pageId: plan.id, version: 2, title: "Plan" };
    await post(me, first, [{ kind: "text", text: "private notes" }, app(artifactId)]);
    await post(me, first, [
      v1,
      products,
      { kind: "steps", steps: [{ label: "Searched", count: 1, note: "private details" }] },
    ]);
    await post(me, first, [chart, v2]);

    expect(await finish(first)).toEqual([app(artifactId), products, chart, v2]);

    const card = await system.message.findUniqueOrThrow({
      where: { id: first.run.sourceMessageId! },
    });
    const [block] = storedMessageBlocks(card);
    expect(block?.kind === "subagent" && block.activity).toEqual([{ label: "Searched", count: 1 }]);

    // Identical widget HTML is stored once, so a later helper shows the earlier run's artifact.
    const second = await helper(me, me.threadId);
    expect(await widget(me, second.run.id, html)).toBe(artifactId);
    await post(me, second, [app(artifactId)]);
    expect(await finish(second)).toEqual([app(artifactId)]);
  });

  it("shows a page's newest version even when an older card came after it", async () => {
    const me = await provision("helper-widgets-versions");
    const h = await helper(me, me.threadId);
    const plan = await page(me);
    const v1: MessageBlock = { kind: "page", pageId: plan.id, version: 1, title: "Plan" };
    const v2: MessageBlock = { kind: "page", pageId: plan.id, version: 2, title: "Plan" };
    await post(me, h, [v2]);
    await post(me, h, [v1]);

    expect(await finish(h)).toEqual([v2]);
  });

  it("links a helper to the file message in its parent chat", async () => {
    const me = await provision("helper-file-link");
    const h = await helper(me, me.threadId);
    const file: MessageBlock = {
      kind: "file",
      artifactId: "file-1",
      name: "notes.txt",
      mimeType: "text/plain",
      size: 12,
    };
    await post(me, h, [file]);
    await finish(h);
    const card = await system.message.findUniqueOrThrow({ where: { id: h.run.sourceMessageId! } });
    const [block] = storedMessageBlocks(card);
    if (block?.kind !== "subagent" || !block.filesMessageId) throw new Error("Missing file link");
    const linked = await system.message.findUniqueOrThrow({ where: { id: block.filesMessageId } });
    expect(linked.threadId).toBe(me.threadId);
    expect(storedMessageBlocks(linked)).toEqual([file]);
  });

  it("shows a group chat the widget a helper filed under that group", async () => {
    const me = await provision("helper-widgets-group");
    const thread = await runAsSystem("helper widgets fixture", async () => {
      const group = await system.chatGroup.create({
        data: { spaceId: me.spaceId, userId: me.userId, name: "Team" },
      });
      await system.chatGroupMember.create({ data: { groupId: group.id, botId: me.botId } });
      return system.thread.create({
        data: { spaceId: me.spaceId, userId: me.userId, groupId: group.id },
      });
    });
    const h = await helper(me, thread.id);
    await system.usageRecord.create({
      data: {
        spaceId: me.spaceId,
        botId: me.botId,
        userId: me.userId,
        runId: h.run.id,
        operationKind: "subagent",
        provider: "custom",
        model: "private-id",
        totalTokens: 15,
      },
    });
    const artifactId = await widget(me, h.run.id, "<html>Group</html>", thread.groupId!);
    await post(me, h, [app(artifactId)]);

    expect(await finish(h)).toEqual([app(artifactId)]);
    expect(await savedHelper(h)).not.toHaveProperty("totalTokens");
    await expect(
      system.artifact.findFirst({
        where: { id: artifactId, spaceId: me.spaceId, groupId: thread.groupId },
      }),
    ).resolves.not.toBeNull();
  });

  it("forwards no widget or page this bot did not make for this chat", async () => {
    const me = await provision("helper-widgets-reject");
    const stranger = await provision("helper-widgets-stranger");
    const h = await helper(me, me.threadId);
    const other = await system.bot.create({
      data: { userId: me.userId, spaceId: me.spaceId, color: "ink", name: "Other" },
    });
    const group = await system.chatGroup.create({
      data: { spaceId: me.spaceId, userId: me.userId, name: "Elsewhere" },
    });
    const file = (owner: Identity, data: { groupId?: string; botId?: string; mimeType?: string }) =>
      system.artifact.create({
        data: {
          spaceId: owner.spaceId,
          userId: owner.userId,
          botId: data.botId ?? owner.botId,
          groupId: data.groupId,
          name: "app.html",
          mimeType: data.mimeType ?? MCP_APP_MIME_TYPE,
          size: 1,
          hash: randomUUID(),
          storageKey: randomUUID(),
        },
      });
    const wrong = await Promise.all([
      file(me, { groupId: group.id }),
      file(stranger, {}),
      file(me, { botId: other.id }),
      file(me, { mimeType: "image/png" }),
    ]);
    const foreignPage = await page(stranger);
    await post(me, h, [
      ...wrong.map(({ id }) => app(id)),
      { kind: "page", pageId: foreignPage.id, version: 1, title: "Plan" },
      products,
    ]);

    expect(await finish(h)).toEqual([products]);
  });

  it("keeps a page made in a member's private chat out of the shared chat", async () => {
    const me = await provision("helper-widgets-private-page");
    const h = await helper(me, me.threadId);
    const privatePage = await page(me, { memberUserId: me.userId });
    await post(me, h, [
      { kind: "page", pageId: privatePage.id, version: 1, title: "Plan" },
      products,
    ]);

    expect(await finish(h)).toEqual([products]);
  });

  it("shows a page made in a member's private chat in that private chat", async () => {
    const me = await provision("helper-widgets-own-private-page");
    const privateChat = await system.thread.create({
      data: {
        spaceId: me.spaceId,
        userId: me.userId,
        memberBotId: me.botId,
        memberUserId: me.userId,
      },
    });
    const h = await helper(me, privateChat.id);
    const privatePage = await page(me, { memberUserId: me.userId });
    const card: MessageBlock = { kind: "page", pageId: privatePage.id, version: 1, title: "Plan" };
    await post(me, h, [card]);

    expect(await finish(h)).toEqual([card]);
  });

  it("forwards a member's widget only into its private parent chat", async () => {
    const me = await provision("helper-private-widget");
    const chat = await system.thread.create({
      data: {
        spaceId: me.spaceId,
        userId: me.userId,
        memberBotId: me.botId,
        memberUserId: me.userId,
      },
    });
    const privateHelper = await helper(me, chat.id);
    const block = app(await widget(me, privateHelper.run.id, "<html>Personal</html>"));
    await post(me, privateHelper, [block]);
    expect(await finish(privateHelper)).toEqual([block]);
    const shared = await helper(me, me.threadId);
    await post(me, shared, [block]);
    expect(await finish(shared)).toEqual([]);
  });

  it("shows nothing for a helper that was stopped", async () => {
    const me = await provision("helper-widgets-stopped");
    const h = await helper(me, me.threadId);
    await post(me, h, [app(await widget(me, h.run.id, "<html>Stopped</html>")), products]);

    expect(await finish(h, "stopped")).toBeNull();
  });
});
