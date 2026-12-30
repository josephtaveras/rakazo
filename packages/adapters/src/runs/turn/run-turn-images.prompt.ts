import type { MessageBlock } from "@rakazo/contracts";
import { isModelImageBlock } from "@rakazo/contracts";
import { attachmentComputerPath } from "@rakazo/core";

export const TURN_ATTACHMENT_UNAVAILABLE =
  "An attachment in this message could not be loaded. Tell the user the attachment was unavailable and do not guess its contents.";

export const STEERING_ATTACHMENT_UNAVAILABLE = TURN_ATTACHMENT_UNAVAILABLE;

export function helperAttachmentIndex(
  blocks: MessageBlock[] | undefined,
  paths: readonly { path: string }[] = [],
) {
  const files = blocks?.filter((block) => block.kind === "file" || block.kind === "image");
  if (!files?.length) return "";
  if (
    files.every(
      (file, i) => paths[i]?.path === attachmentComputerPath(file.artifactId, file.mimeType),
    )
  )
    return "For run_subagent attachment_ids use the ID in each current path attachments/<ID>.<ext>.";
  return (
    "run_subagent attachment_ids (in order): " +
    JSON.stringify(files.map((file) => [file.artifactId, file.name || file.kind]))
  );
}

export function missingTurnImagesInstruction(
  blocks: MessageBlock[] | undefined,
  images: { length: number } | undefined,
): string {
  const expected = blocks?.filter(isModelImageBlock).length ?? 0;
  const loaded = images?.length ?? 0;
  return expected > 0 && loaded < expected ? TURN_ATTACHMENT_UNAVAILABLE : "";
}

export function unavailableImageMarker(name: string): string {
  return `[image: ${name} (unavailable)]`;
}
