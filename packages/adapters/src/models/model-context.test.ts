import { attachmentComputerPath, MODEL_CONTEXT_TOO_SMALL_ERROR } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { selectBuiltinToolsForRun } from "../runs/tools/run-tool-selection.js";
import { helperAttachmentIndex } from "../runs/turn/run-turn-images.prompt.js";
import { selectContext } from "../runtime/context/context-selection.js";
import { resolveCompletionMaxTokens } from "../runtime/pi/pi-runtime-limits.js";
import { currentTurnFilesInstruction } from "../storage/thread-artifacts.prompt.js";

const instructions = [
  "You are a helpful assistant for a small bakery. Answer customer questions about opening hours, prices, allergens and custom cake orders. Keep replies short and friendly, and never promise a delivery time you cannot confirm.",
  "When someone asks for a custom cake, collect the date they need it, the number of guests, any dietary restrictions, and the flavor they prefer. Repeat the details back before you save the order, and ask them to confirm.",
  "Every morning, check the shared inventory sheet and tell the team which ingredients are running low. Draft a reorder message but do not send it until someone on the team approves it.",
].join("\n\n");

function typicalBotBudget(contextWindow: number) {
  const tools = selectBuiltinToolsForRun({
    historyRetrievalEnabled: true,
    graphicalToolsAllowed: false,
    groupId: null,
    trigger: "user",
    semanticMemoryEnabled: false,
    messagingChannelRun: false,
  }).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  }));
  return {
    contextWindow,
    // A reasoning model reserves the most output room.
    outputReserve: resolveCompletionMaxTokens(undefined, undefined, undefined, true, contextWindow),
    systemPrompt: instructions,
    tools,
  };
}

describe("model context budget", () => {
  it("fits a typical bot's instructions and tools in a 32k window", () => {
    const budget = typicalBotBudget(32_768);
    // A raw byte count would fill the window before any conversation.
    expect(Buffer.byteLength(JSON.stringify(budget.tools), "utf8")).toBeGreaterThan(
      budget.contextWindow - budget.outputReserve,
    );
    const selected = selectContext(
      [{ role: "user", content: "Do you have gluten-free cakes this weekend?" }],
      { budget, strategy: "current" },
    );
    expect(selected.messages).toHaveLength(1);
    expect(selected.estimatedInputTokens).toBeLessThan(budget.contextWindow - budget.outputReserve);
  });

  it.each([2, 4, 8])(
    "fits the labels for %i selectable attachments without their binary data",
    (count) => {
      const files = Array.from({ length: count }, (_, i) => ({
        kind: "image" as const,
        artifactId: `00000000-0000-4000-8000-00000000000${i}`,
        name: `photo-${i}.png`,
        mimeType: "image/png",
      }));
      const index = helperAttachmentIndex(files);
      for (const file of files) expect(index).toContain(file.artifactId);
      const budget = typicalBotBudget(32_768);
      const selected = selectContext(
        [{ role: "user", content: `Do you have gluten-free cakes this weekend?\n\n${index}` }],
        { budget, strategy: "current" },
      );
      expect(selected.estimatedInputTokens).toBeLessThan(
        budget.contextWindow - budget.outputReserve,
      );
    },
  );

  it("fits paths and helper selections together for six attachments in 32k", () => {
    const files = Array.from({ length: 6 }, (_, i) => {
      const artifactId = `00000000-0000-4000-8000-00000000000${i}`;
      return {
        kind: "image" as const,
        artifactId,
        name: `photo-${i}.png`,
        mimeType: "image/png",
        size: 12345,
        path: attachmentComputerPath(artifactId, "image/png"),
      };
    });
    const content = [
      "Do you have gluten-free cakes this weekend?",
      currentTurnFilesInstruction(files),
      helperAttachmentIndex(files, files),
    ].join("\n\n");
    const budget = typicalBotBudget(32_768);
    const selected = selectContext([{ role: "user", content }], { budget, strategy: "current" });
    expect(selected.estimatedInputTokens).toBeLessThan(budget.contextWindow - budget.outputReserve);
    for (const file of files) {
      expect(content).toContain(file.path);
      expect(content.split(file.artifactId)).toHaveLength(2);
    }
  });

  it("still refuses an 8k window the same tools cannot fit", () => {
    expect(() =>
      selectContext([{ role: "user", content: "hi" }], {
        budget: typicalBotBudget(8_192),
        strategy: "current",
      }),
    ).toThrow(MODEL_CONTEXT_TOO_SMALL_ERROR);
  });
});
