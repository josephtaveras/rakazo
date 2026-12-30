import type { Prisma } from "@rakazo/db";
import { loadRunSourceAttachmentMessages, storedMessageBlocks } from "@rakazo/db";

export function validHelperSelection(ids: unknown): ids is string[] | undefined {
  return (
    ids === undefined ||
    (Array.isArray(ids) && ids.every((id) => typeof id === "string" && id.trim().length > 0))
  );
}

/** Resolve only source and claimed steering messages, before any helper writes. */
export async function loadHelperAttachments(
  tx: Prisma.TransactionClient,
  source: { threadId: string; runId: string; sourceMessageId: string | null },
  ids: unknown,
) {
  if (!validHelperSelection(ids)) return null;
  const selected = ids === undefined ? undefined : new Set<string>(ids);
  if (selected?.size === 0) return [];
  const messages = await loadRunSourceAttachmentMessages(tx, source);
  const missing = new Set(selected);
  // Preserve source order and message boundaries for image selection after restart.
  const inputs = messages.map((message) =>
    storedMessageBlocks(message).filter((block) => {
      if (block.kind !== "file" && block.kind !== "image") return false;
      if (!selected) return true;
      missing.delete(block.artifactId);
      return selected.has(block.artifactId);
    }),
  );
  return missing.size ? null : inputs;
}
