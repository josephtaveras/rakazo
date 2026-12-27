import type { Context } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools, normalizeContext } from "@earendil-works/pi-ai";
import type { AgentRunRequest, AgentUsage } from "@rakazo/adapter-kit";
import { getLogger } from "@rakazo/logging";
import {
  estimateContextTokens,
  estimateTextTokens,
  providerContextPrefix,
} from "../../context/context-selection.js";
import type { RuntimeContextDecision } from "../../context/runtime-context.js";
import { turnHistorySignals } from "../../context/turn-cache.js";
import { estimatePiImageTokens } from "../pi-image-context.js";
import type { RuntimeModelTarget } from "../pi-runtime-models.js";
import type { Upstream } from "./pi-cache-observation.js";
import { cacheObservation } from "./pi-cache-observation.js";

export function logContextUsage(
  request: AgentRunRequest,
  decision: RuntimeContextDecision,
  context: Context | undefined,
  model: RuntimeModelTarget["model"],
  usage: AgentUsage,
  upstream?: Upstream,
) {
  if (context) {
    const { messages } = normalizeContext(context);
    const tools = getCurrentTools(messages);
    const history = [];
    const results = [];
    for (const message of messages) {
      if ("rakazoHistory" in message && message.rakazoHistory) history.push(message);
      else if (message.role === "toolResult") results.push(message);
    }
    const estimateMessages = (items: Context["messages"]) =>
      items.length
        ? estimateContextTokens(
            providerContextPrefix("", [], items).messages,
            estimatePiImageTokens,
          )
        : 0;
    getLogger().info("model.context_usage", {
      runId: request.runId,
      strategy: decision.strategy,
      operation: request.usageOperationKind ?? "answer",
      estimates: {
        total: decision.estimatedInputTokens,
        instructions: estimateTextTokens(getCurrentSystemPrompt(messages)),
        schemas: tools?.length ? estimateContextTokens(tools) : 0,
        history: estimateMessages(history),
        toolResults: estimateMessages(results),
        memoryInPrompt: request.memoryPromptTokens ?? 0,
      },
      measured: {
        uncached: usage.inputTokens,
        read: usage.cacheReadTokens,
        write: usage.cacheWriteTokens,
        generated: usage.outputTokens,
      },
    });
  }
  if (decision.turnReuse) {
    const { previousInputTokens, previousUpstream, ...diagnostic } = decision.turnReuse;
    getLogger().info("model.turn_cache", {
      ...diagnostic,
      userTriggered: request.userTriggered,
      operation: request.usageOperationKind ?? "answer",
      api: model.api,
      strategy: decision.strategy,
      ...turnHistorySignals(request.history),
      droppedMessages: decision.droppedMessages,
      truncatedToolResults: decision.truncatedToolResults,
      // Log numeric buckets together. Keys containing "token" are secret-redacted.
      ...cacheObservation(model, usage, previousInputTokens, previousUpstream, upstream),
    });
  }
}
