import { BACKGROUND_HELPER_TASK_CUE } from "../tasks/background-helpers.prompt.js";

// Only the new assignment can drive scripted actions. A resumed report can quote
// test commands such as "keep working" and "fail this run".
export function withoutPriorReport(prompt: string) {
  if (!prompt.startsWith(BACKGROUND_HELPER_TASK_CUE)) return prompt;
  return prompt.replace(/<prior_report>[\s\S]*?<\/prior_report>/, "");
}

/** The outcome a helper-result turn relays, from the block its prompt wraps it in. */
export function helperOutcome(
  prompt: string,
): { status: "completed" | "failed"; text: string } | undefined {
  if (prompt.startsWith(BACKGROUND_HELPER_TASK_CUE)) return undefined;
  if (prompt.includes("<helper_reports>"))
    return { status: "completed", text: "Reports combined." };
  const match =
    /<helper_result from="[^"]*" status="(completed|failed)">\n([\s\S]*?)\n<\/helper_result>/.exec(
      prompt,
    );
  return match ? { status: match[1] as "completed" | "failed", text: match[2]! } : undefined;
}
