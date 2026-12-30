import { plural, t } from "@lingui/core/macro";
import type { MessageBlock, ThreadMessage } from "@rakazo/contracts";
import { formatCompactDuration, helperCardState, toolNameFromLabel } from "@rakazo/core";

/** Calls are recorded when they start. Name the last step without claiming it succeeded. */
export function workingFallback(
  messages: readonly Pick<ThreadMessage, "id" | "blocks">[],
  routine?: string,
) {
  if (routine) return t`Running ${routine}…`;
  const live = messages.findLast((message) => message.id.startsWith("progress:"));
  const block = live?.blocks.findLast((item) => item.kind !== "thinking");
  const step = block?.kind === "steps" ? block.steps.at(-1) : undefined;
  if (!step) return t`Thinking…`;
  const name = toolNameFromLabel(step.label).toLowerCase();
  const count = step.count;
  switch (name) {
    case "web_search":
      return count > 1 ? t`Web searches · ${count}` : t`Last step · Web search`;
    case "web_fetch":
      return count > 1 ? t`Page requests · ${count}` : t`Last step · Web page request`;
    case "browser_navigate":
    case "browser_snapshot":
    case "browser_act":
    case "browser_run":
      return t`Last step · Web browsing`;
    case "read_file":
    case "write_file":
    case "list_files":
      return t`Last step · Files`;
    case "shell":
    case "user_computer_shell":
      return t`Last step · Command`;
    default:
      return t`Putting it together`;
  }
}

export function helperUsageLabel(block: Extract<MessageBlock, { kind: "subagent" }>) {
  if (block.status === "running") return "";
  const tokens = block.totalTokens;
  return [
    block.modelLabels?.join(", "),
    tokens == null ? null : plural(tokens, { one: "# token", other: "# tokens" }),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function helperStatusLabel(block: Extract<MessageBlock, { kind: "subagent" }>) {
  if (block.status === "running") return block.queued ? t`Queued` : t`Running`;
  const label = helperOutcomeLabel(block);
  const duration = formatCompactDuration(block.durationMs);
  return duration ? `${label} · ${duration}` : label;
}

function helperOutcomeLabel(block: Extract<MessageBlock, { kind: "subagent" }>) {
  if (block.status === "failed") return helperCardState(block).stopped ? t`Stopped` : t`Failed`;
  switch (block.report?.outcome) {
    case "blocked":
      return t`Blocked`;
    case "requires_work":
      return t`Needs changes`;
    case "completed_with_caveats":
      return t`Completed with caveats`;
    default:
      return t`Completed`;
  }
}
