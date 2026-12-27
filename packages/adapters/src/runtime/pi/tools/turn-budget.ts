import type { AgentTurnContext } from "@earendil-works/pi-agent-core";
import type { AgentUsage } from "@rakazo/adapter-kit";
import { automated } from "../../../messaging/automated-messages.prompt.js";
import { WRAP_UP_PROMPT } from "../../../runs/assembly/continuation.prompt.js";
import type { ToolCallBudget } from "./pi-runtime-tools.js";
import { toolCallBudgetWarningFor } from "./pi-runtime-tools.js";

/** Warn once, then give the model one chance to answer after the wrap-up request. */
export function turnBudget(
  budget: ToolCallBudget,
  wrapUpAfter: number | undefined,
  tokenLimit?: number,
) {
  let phase: "open" | "warned" | "wrapping" | "ignored" = "open";
  return {
    recordUsage(usage: AgentUsage) {
      if (!tokenLimit) return;
      budget.newTokens =
        (budget.newTokens ?? 0) +
        (usage.inputTokens ?? 0) +
        (usage.cacheWriteTokens ?? 0) +
        (usage.outputTokens ?? 0);
    },
    afterTools(
      sharedLimit = false,
    ): { action: "end" } | { action: "steer"; content: string } | undefined {
      if (phase === "wrapping" || phase === "ignored") {
        phase = "ignored";
        return { action: "end" };
      }
      if (
        sharedLimit ||
        (wrapUpAfter && budget.count >= wrapUpAfter) ||
        (tokenLimit && (budget.newTokens ?? 0) >= tokenLimit)
      ) {
        budget.wrapping = true;
        phase = "wrapping";
        return { action: "steer", content: WRAP_UP_PROMPT };
      }
      const warning = phase === "open" && toolCallBudgetWarningFor(budget);
      if (!warning) return;
      phase = "warned";
      return { action: "steer", content: automated(warning) };
    },
    get ignoredWrapUp() {
      return phase === "ignored";
    },
  };
}

// Pi completes all siblings before finishTurn. A mixed or failed batch still needs the parent.
export function handsOffBatch(turn: AgentTurnContext) {
  if (!turn.toolResults.length || turn.message?.role !== "assistant") return false;
  const calls = turn.message.content.filter((part) => part.type === "toolCall");
  return (
    calls.length === turn.toolResults.length &&
    calls.every((call) => call.name === "run_subagent") &&
    (calls.length > 1 ||
      calls[0]?.arguments.wait_for_results === true ||
      ["researcher", "planner", "verifier"].includes(String(calls[0]?.arguments.role))) &&
    !calls.some((call) => call.arguments.wait_for_results === false) &&
    turn.toolResults.every((result) => {
      const details = result.details as { ok?: unknown; id?: unknown; error?: unknown } | undefined;
      return (
        result.toolName === "run_subagent" &&
        !result.isError &&
        details?.ok === true &&
        typeof details.id === "string" &&
        details.id.length > 0 &&
        details.error == null
      );
    })
  );
}

export function isLookupBatch(turn: AgentTurnContext) {
  return turn.toolResults.every((r) =>
    ["web_fetch", "web_search", "find_tool", "search_history", "read_history"].includes(r.toolName),
  );
}
