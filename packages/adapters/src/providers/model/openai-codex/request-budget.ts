import { reducedContextWindow } from "../../../models/endpoints/request-window.js";

// Codex can reject the input without disclosing a numeric window. Shrink from the
// rejected request itself so a large catalog default cannot replay the same prompt.
export function codexRequestContextWindow(
  status: number | undefined,
  diagnostic: string | undefined,
  currentWindow: number,
  estimateInput: () => number,
): number | undefined {
  if (status !== undefined && status !== 400) return;
  if (
    !diagnostic ||
    diagnostic.length > 16_384 ||
    !/\bcontext_length_exceeded\b|your input exceeds the context window of this model/i.test(
      diagnostic,
    )
  )
    return;
  return reducedContextWindow(Math.min(currentWindow, estimateInput()), currentWindow);
}
