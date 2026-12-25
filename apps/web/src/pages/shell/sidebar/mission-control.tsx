import { Trans } from "@lingui/react/macro";
import type { ThreadSnapshot } from "@rakazo/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  SectionHeading,
} from "@rakazo/ui-web";
import { Activity } from "lucide-react";
import { useState } from "react";
import { compactRosterStatusLabel, rosterWorkStatusLabel } from "../../../lib/chat/roster-status";

type Row = {
  id: string;
  spaceId: string;
  name: string;
  origin?: string | null;
  status: string;
  error: boolean;
};

export function MissionControl({
  bots,
  openSpaceChat,
  snapshot,
}: {
  bots: Row[];
  snapshot?: Pick<ThreadSnapshot, "botId" | "groupId" | "messages"> | null;
  openSpaceChat: (spaceId: string, path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (bots.length < 2) return null;
  const attention: Row[] = [],
    working: Row[] = [],
    other: Row[] = [];
  // Helper approvals live on parent message cards outside the foreground run status.
  const pendingBot =
    open &&
    snapshot &&
    !snapshot.groupId &&
    snapshot.messages.some((message) =>
      message.blocks.some(
        (block) =>
          block.kind === "ask" && block.status !== "answered" && !block.expired && !block.dismissed,
      ),
    )
      ? snapshot.botId
      : undefined;
  for (const row of bots) {
    const bot = row.id === pendingBot ? { ...row, status: "waiting_input", error: false } : row;
    if (
      bot.error ||
      bot.status === "failed" ||
      bot.status === "waiting_input" ||
      bot.status === "waiting_takeover"
    )
      attention.push(bot);
    else if (rosterWorkStatusLabel(bot.status)) working.push(bot);
    else other.push(bot);
  }
  const section = (rows: Row[], title: React.ReactNode) =>
    rows.length ? (
      <section>
        <SectionHeading variant="label" className="flex items-center gap-2 px-3 py-1">
          {title} <span className="text-muted-foreground">{rows.length}</span>
        </SectionHeading>
        {rows.map((bot) => (
          <Button
            key={`${bot.spaceId}:${bot.id}`}
            variant="ghost"
            className="w-full justify-between gap-3"
            onClick={() => {
              setOpen(false);
              openSpaceChat(bot.spaceId, `/app/${bot.id}`);
            }}
          >
            <span className="truncate">
              {bot.name}
              {bot.origin && <span className="ml-2 text-muted-foreground">{bot.origin}</span>}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {bot.error ? (
                <Trans>Error</Trans>
              ) : (
                (rosterWorkStatusLabel(bot.status) ??
                compactRosterStatusLabel(bot.status) ??
                (bot.status === "idle" ? <Trans>Idle</Trans> : null))
              )}
            </span>
          </Button>
        ))}
      </section>
    ) : null;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="w-full justify-start"
        onClick={() => setOpen(true)}
      >
        <Activity />
        <Trans>Mission control</Trans>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>Mission control</Trans>
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-[60dvh] space-y-3 overflow-y-auto">
            {section(attention, <Trans>Needs attention</Trans>)}
            {section(working, <Trans>In progress</Trans>)}
            {section(other, <Trans>Other bots</Trans>)}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
