import { useLingui } from "@lingui/react/macro";
import type { SpaceStorageInspect, SpaceStorageReport } from "@rakazo/contracts";
import { SpaceStorageInspectSchema } from "@rakazo/contracts";
import { formatFileSize } from "@rakazo/core";
import { Button, Input, OptionSelect } from "@rakazo/ui-web";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState } from "react";
import { Notice } from "../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { useQueryUserId, useSpaceQueries } from "../../lib/query/query";
import { createSpaceRpc } from "../../lib/query/rpc";

export function SpaceStorageSettings({ spaceId }: { spaceId: string }) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const [open, setOpen] = useState(false);
  if (open)
    return (
      <StorageReview
        key={JSON.stringify([userId, spaceId])}
        userId={userId}
        spaceId={spaceId}
        onClose={() => setOpen(false)}
      />
    );
  return (
    <SettingsGroup>
      <SettingsRow
        label={t`Browser caches`}
        control={
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
            {t`Review browser caches`}
          </Button>
        }
      />
    </SettingsGroup>
  );
}

function StorageReview({
  onClose,
  userId,
  spaceId,
}: {
  onClose: () => void;
  userId: string | null;
  spaceId: string;
}) {
  const { t } = useLingui();
  const client = useMemo(() => createSpaceRpc(spaceId, userId ?? undefined), [spaceId, userId]);
  const botsRead = useQuery(useSpaceQueries(spaceId).spaceSettings.storageTargets.queryOptions());
  const [selected, setSelected] = useState("");
  const [days, setDays] = useState("14");
  const [warning, setWarning] = useState("1024");
  const id = useId();
  const scan = useMutation({
    mutationFn: (input: SpaceStorageInspect) => client.spaceSettings.inspectStorage(input),
    gcTime: 0,
  });
  const bots = botsRead.data?.bots ?? [];
  const canReview = !botsRead.isError && bots.length > 0;
  const botId = canReview ? (bots.find(({ id }) => id === selected)?.id ?? bots[0]?.id) : undefined;
  const matchesTarget = scan.variables?.botId === botId;
  const resetScan = scan.reset;
  useEffect(() => {
    if (scan.variables && (!canReview || !matchesTarget)) resetScan();
  }, [canReview, matchesTarget, resetScan, scan.variables]);
  const inventory = SpaceStorageInspectSchema.safeParse({
    botId,
    mode: "inventory",
    warningMiB: warning === "" ? undefined : Number(warning),
  });
  const preview = SpaceStorageInspectSchema.safeParse({
    botId,
    mode: "preview",
    retentionDays: Number(days),
  });
  const pending = matchesTarget && scan.isPending;

  function clearResult(update: (value: string) => void, value: string) {
    update(value);
    scan.reset();
  }

  return (
    <div className="space-y-4">
      <SettingsGroup
        title={t`Browser cache review`}
        action={
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t`Hide`}
          </Button>
        }
      >
        {canReview ? (
          <>
            <SettingsRow
              label={t`Bot`}
              description={t`Measures only browser caches in this bot’s saved local copy.`}
              control={
                <OptionSelect
                  aria-label={t`Bot`}
                  className="w-48 max-w-full"
                  disabled={pending}
                  value={botId ?? null}
                  options={bots.map(({ id, name }) => ({ value: id, label: name }))}
                  onValueChange={(value) => clearResult(setSelected, value)}
                />
              }
            />
            <SettingsRow
              label={t`Cache size warning (MiB)`}
              labelFor={`${id}-threshold`}
              description={t`For this review only. Leave blank to turn off the warning.`}
              control={
                <Input
                  id={`${id}-threshold`}
                  className="w-24"
                  type="number"
                  min={1}
                  max={1_048_576}
                  step={1}
                  value={warning}
                  disabled={pending}
                  onChange={(event) => clearResult(setWarning, event.target.value)}
                />
              }
            />
            <SettingsRow
              label={t`Keep caches for (days)`}
              labelFor={`${id}-retention`}
              description={t`Applies to this preview only. Browser sessions stay protected.`}
              control={
                <Input
                  id={`${id}-retention`}
                  className="w-24"
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  value={days}
                  disabled={pending}
                  onChange={(event) => clearResult(setDays, event.target.value)}
                />
              }
            />
            <SettingsRow
              label={t`Read-only review`}
              control={
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={pending || !preview.success}
                    onClick={() => preview.success && scan.mutate(preview.data)}
                  >
                    {t`Preview retention`}
                  </Button>
                  <Button
                    size="sm"
                    disabled={pending || !inventory.success}
                    onClick={() => inventory.success && scan.mutate(inventory.data)}
                  >
                    {t`Measure saved caches`}
                  </Button>
                </>
              }
            />
          </>
        ) : (
          <SettingsRow
            label={
              botsRead.isPending
                ? t`Loading available bots…`
                : botsRead.isError
                  ? t`Could not load bots for cache review`
                  : t`No bots with supported saved local copies`
            }
            control={
              botsRead.isError ? (
                <Button variant="secondary" size="sm" onClick={() => void botsRead.refetch()}>
                  {t`Retry`}
                </Button>
              ) : null
            }
          />
        )}
      </SettingsGroup>
      {pending ? (
        <div role="status" className="text-body-sm text-muted-foreground">
          {t`Checking saved browser caches…`}
        </div>
      ) : null}
      {matchesTarget && (scan.isError || scan.data === null) ? (
        <Notice tone="error">{t`Could not review saved browser caches. Try again.`}</Notice>
      ) : null}
      {scan.data && canReview && matchesTarget ? (
        <StorageReport report={scan.data} preview={scan.variables?.mode === "preview"} />
      ) : null}
    </div>
  );
}

function StorageReport({ report, preview }: { report: SpaceStorageReport; preview: boolean }) {
  const { t, i18n } = useLingui();
  const amount = (bytes: string) => formatFileSize(Number(bytes), i18n.locale);
  const title = preview ? t`Retention preview` : t`Saved cache usage`;
  const allMissing =
    report.entries.length > 0 &&
    report.entries.every((entry) => entry.status === "protected" && entry.reason === "missing");
  const allActivityUnconfirmed =
    report.entries.length > 0 &&
    report.entries.every(
      (entry) => entry.status === "protected" && entry.reason === "activity_unconfirmed",
    );
  if (allMissing)
    return (
      <SettingsGroup title={title}>
        <SettingsRow
          label={t`No saved cache folders found`}
          description={t`Checkpoints can omit browser caches.`}
        />
      </SettingsGroup>
    );
  if (allActivityUnconfirmed)
    return (
      <SettingsGroup title={title}>
        <SettingsRow
          label={t`Saved caches unavailable`}
          description={t`Review requires an idle computer with no provider attached.`}
        />
      </SettingsGroup>
    );
  const protectedText = {
    opt_in_required: t`Preview required`,
    owner_required: t`Owner access required`,
    unsupported_scope: t`Storage unavailable`,
    activity_unconfirmed: t`Review requires an idle computer with no provider attached.`,
    invalid_retention: t`Retention is invalid`,
    missing: t`Absent from the saved copy`,
    empty: t`Saved cache folder has no files`,
    inspection_failed: t`Could not verify cache`,
    recent: t`Within retention period`,
    unsafe_path: t`Cache path is linked or changed`,
    external_links: t`Files are shared outside this folder`,
  };
  return (
    <>
      {report.warningReached ? (
        <Notice tone="warning">{t`Saved cache usage reached your warning threshold.`}</Notice>
      ) : null}
      <SettingsGroup title={title}>
        {report.entries.some((entry) => entry.status !== "protected") ? (
          <SettingsRow
            label={preview ? t`Estimated space from eligible caches` : t`Measured allocation`}
            description={t`File size: ${amount(report.logicalBytes)}`}
            control={amount(report.allocatedBytes)}
          />
        ) : null}
        {report.entries.map((entry) => (
          <SettingsRow
            key={entry.relativePath}
            label={entry.relativePath}
            description={
              entry.status === "protected"
                ? protectedText[entry.reason]
                : entry.status === "candidate"
                  ? t`Eligible under this retention period`
                  : undefined
            }
            control={
              entry.status !== "protected"
                ? amount(entry.allocatedBytes)
                : !preview && entry.reason === "empty"
                  ? amount("0")
                  : undefined
            }
          />
        ))}
      </SettingsGroup>
    </>
  );
}
