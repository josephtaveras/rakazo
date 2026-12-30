import { Trans } from "@lingui/react/macro";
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
  threadStatus?: string;
  error: boolean;
  group?: boolean;
  pendingRequestCount?: number;
  pendingRequestAt?: number;
  pendingRequestMessageId?: string;
};

function requestPriority(bot: Row) {
  if (!bot.pendingRequestCount || !bot.pendingRequestMessageId) return Number.MAX_SAFE_INTEGER;
  return bot.pendingRequestAt ?? Number.MAX_SAFE_INTEGER - 1;
}

function legacyWait(bot: Row) {
  return bot.status === "waiting_input" && bot.pendingRequestCount === undefined;
}

export function MissionControl({
  bots,
  openSpaceChat,
}: {
  bots: Row[];
  openSpaceChat: (spaceId: string, path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (bots.length < 2 && !bots[0]?.pendingRequestCount) return null;
  const attention: Row[] = [],
    working: Row[] = [],
    other: Row[] = [];
  for (const row of bots) {
    // A group wait can override the bot's direct thread in the aggregate status.
    const bot =
      row.status === "waiting_input" && row.threadStatus !== undefined
        ? { ...row, status: row.threadStatus }
        : row;
    if (
      bot.pendingRequestCount ||
      bot.error ||
      bot.status === "failed" ||
      legacyWait(bot) ||
      bot.status === "waiting_takeover"
    )
      attention.push(bot);
    else if (rosterWorkStatusLabel(bot.status)) working.push(bot);
    else other.push(bot);
  }
  attention.sort((a, b) => requestPriority(a) - requestPriority(b));
  const section = (rows: Row[], title: React.ReactNode) =>
    rows.length ? (
      <section>
        <SectionHeading variant="label" className="flex items-center gap-2 px-3 py-1">
          {title} <span className="text-muted-foreground">{rows.length}</span>
        </SectionHeading>
        {rows.map((bot) => (
          <Button
            key={`${bot.spaceId}:${bot.group ? "group" : "bot"}:${bot.id}`}
            variant="ghost"
            className="h-auto min-h-8 w-full justify-between gap-3 py-1"
            onClick={() => {
              setOpen(false);
              const path = bot.group ? `/app/g/${bot.id}` : `/app/${bot.id}`;
              const target = bot.pendingRequestCount && bot.pendingRequestMessageId;
              openSpaceChat(bot.spaceId, target ? `${path}?m=${encodeURIComponent(target)}` : path);
            }}
          >
            <span className="truncate">
              {bot.name}
              {bot.origin && <span className="ml-2 text-muted-foreground">{bot.origin}</span>}
            </span>
            <span className="flex shrink-0 flex-col items-end text-xs text-muted-foreground">
              {bot.error || bot.status === "failed" ? (
                <Trans>Error</Trans>
              ) : bot.status === "waiting_takeover" ? (
                compactRosterStatusLabel(bot.status)
              ) : null}
              {bot.pendingRequestCount ? (
                <span>
                  {compactRosterStatusLabel("waiting_input")}
                  {bot.pendingRequestCount > 1 && ` (${bot.pendingRequestCount})`}
                </span>
              ) : (
                !bot.error &&
                (rosterWorkStatusLabel(bot.status) ??
                  (legacyWait(bot) ? (
                    compactRosterStatusLabel(bot.status)
                  ) : bot.status === "idle" ? (
                    <Trans>Idle</Trans>
                  ) : null))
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
