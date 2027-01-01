import { Plural, useLingui } from "@lingui/react/macro";
import type {
  SpaceStorageInspect,
  SpaceStoragePreferences,
  SpaceStorageReport,
} from "@rakazo/contracts";
import {
  MAX_BROWSER_CACHE_RETENTION_DAYS,
  MAX_BROWSER_CACHE_WARNING_MIB,
  SpaceStoragePreferencesSchema,
} from "@rakazo/contracts";
import { formatFileSize } from "@rakazo/core";
import { Button, FormActions, Input, OptionSelect, toast } from "@rakazo/ui-web";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState } from "react";
import { Notice } from "../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { useQueryUserId, useSave, useSpaceQueries } from "../../lib/query/query";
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
  const { t, i18n } = useLingui();
  const client = useMemo(() => createSpaceRpc(spaceId, userId ?? undefined), [spaceId, userId]);
  const queries = useSpaceQueries(spaceId).spaceSettings;
  const botsRead = useQuery(queries.storageTargets.queryOptions());
  const preferencesQuery = queries.storagePreferences.queryOptions();
  const preferencesRead = useQuery(preferencesQuery);
  const preferences = preferencesRead.isError ? undefined : preferencesRead.data;
  const [selected, setSelected] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [draft, setDraft] = useState<PreferenceDraft | null>(null);
  const historyQuery = queries.storageHistory.queryOptions();
  const history = useQuery({ ...historyQuery, enabled: historyOpen && !!preferences });
  const save = useSave({
    spaceId,
    save: (input: SpaceStoragePreferences, rpc) => rpc.spaceSettings.saveStoragePreferences(input),
    write: (saved, _input, set) => set(preferencesQuery.queryKey, () => saved),
    stale: [preferencesQuery.queryKey, historyQuery.queryKey],
    onSaved: () => {
      setDraft(null);
      toast.success(t`Preferences saved`);
    },
    onFailed: () => void preferencesRead.refetch(),
    failed: t`Could not save cache review preferences`,
  });
  const scan = useMutation({
    mutationFn: (input: SpaceStorageInspect) => client.spaceSettings.inspectStorage(input),
    onError: () => void preferencesRead.refetch(),
    gcTime: 0,
  });
  const bots = botsRead.data?.bots ?? [];
  const canReview = !botsRead.isError && bots.length > 0;
  const botId = canReview ? (bots.find(({ id }) => id === selected)?.id ?? bots[0]?.id) : undefined;
  const matchesTarget =
    !!preferences &&
    scan.variables?.botId === botId &&
    scan.variables?.preferencesRevision === preferences.revision;
  const resetScan = scan.reset;
  useEffect(() => {
    if (scan.variables && (!canReview || !matchesTarget)) resetScan();
  }, [canReview, matchesTarget, resetScan, scan.variables]);
  const pending = matchesTarget && scan.isPending;
  const canScan = !!botId && !!preferences && !pending && !save.pending;
  function inspect(mode: SpaceStorageInspect["mode"]) {
    if (canScan) scan.mutate({ botId, mode, preferencesRevision: preferences.revision });
  }

  if (preferences && draft) {
    return (
      <PreferenceEditor
        preferences={preferences}
        draft={draft}
        onChange={setDraft}
        pending={save.pending}
        onSave={save.run}
        onCancel={() => setDraft(null)}
      />
    );
  }

  if (preferences && historyOpen) {
    const date = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium", timeStyle: "short" });
    return (
      <SettingsGroup
        title={t`Review preference history`}
        action={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setHistoryOpen(false)}
          >{t`Back to review`}</Button>
        }
      >
        {history.isError ? (
          <SettingsRow
            label={t`Could not load preference history`}
            control={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void history.refetch()}
              >{t`Retry`}</Button>
            }
          />
        ) : history.isPending ? (
          <SettingsRow label={t`Loading preference history…`} />
        ) : history.data.length ? (
          history.data.map((entry) => (
            <SettingsRow
              key={entry.revision}
              label={date.format(new Date(entry.changedAt))}
              description={<PreferenceSummary preferences={entry} />}
            />
          ))
        ) : (
          <SettingsRow label={t`No preference changes yet`} />
        )}
      </SettingsGroup>
    );
  }

  return (
    <div className="space-y-4">
      <SettingsGroup
        title={t`Browser cache review`}
        action={
          <Button variant="ghost" size="sm" onClick={onClose} disabled={save.pending}>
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
                  onValueChange={(value) => {
                    setSelected(value);
                    scan.reset();
                  }}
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
                    disabled={!canScan}
                    onClick={() => inspect("preview")}
                  >
                    {t`Preview retention`}
                  </Button>
                  <Button size="sm" disabled={!canScan} onClick={() => inspect("inventory")}>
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
        {preferences ? (
          <SettingsRow
            label={t`Review preferences`}
            description={<PreferenceSummary preferences={preferences} />}
            control={
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setHistoryOpen(true);
                  }}
                  disabled={save.pending}
                >{t`Change history`}</Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setHistoryOpen(false);
                    setDraft({
                      revision: preferences.revision,
                      days: String(preferences.retentionDays),
                      warning:
                        preferences.warningMiB === null ? "" : String(preferences.warningMiB),
                    });
                  }}
                  disabled={save.pending}
                >{t`Edit preferences`}</Button>
              </>
            }
          />
        ) : (
          <SettingsRow
            label={
              preferencesRead.isError
                ? t`Could not load review preferences`
                : t`Loading review preferences…`
            }
            control={
              preferencesRead.isError ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void preferencesRead.refetch()}
                >{t`Retry preferences`}</Button>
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

type PreferenceDraft = {
  revision: SpaceStoragePreferences["revision"];
  days: string;
  warning: string;
};

function PreferenceSummary({ preferences }: { preferences: SpaceStoragePreferences }) {
  const { t } = useLingui();
  const { retentionDays, warningMiB } = preferences;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1">
      <span>
        <Plural value={retentionDays} one="# day" other="# days" />
      </span>
      <span>{warningMiB === null ? t`Warning off` : t`Warn at ${warningMiB} MiB allocated`}</span>
    </span>
  );
}

function PreferenceEditor({
  preferences,
  draft,
  pending,
  onChange,
  onSave,
  onCancel,
}: {
  preferences: SpaceStoragePreferences;
  draft: PreferenceDraft;
  pending: boolean;
  onChange: (next: PreferenceDraft) => void;
  onSave: (next: SpaceStoragePreferences) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const parsed = SpaceStoragePreferencesSchema.safeParse({
    revision: draft.revision,
    retentionDays: Number(draft.days),
    warningMiB: draft.warning === "" ? null : Number(draft.warning),
  });
  const stale = draft.revision !== preferences.revision;
  const changed =
    parsed.success &&
    (parsed.data.retentionDays !== preferences.retentionDays ||
      parsed.data.warningMiB !== preferences.warningMiB);
  return (
    <SettingsGroup title={t`Edit review preferences`}>
      <SettingsRow
        label={t`Retention preview (days)`}
        labelFor={`${id}-retention`}
        description={t`Sets the age used in previews. Saving keeps all files.`}
        control={
          <Input
            id={`${id}-retention`}
            className="w-24"
            type="number"
            min={1}
            max={MAX_BROWSER_CACHE_RETENTION_DAYS}
            step={1}
            value={draft.days}
            disabled={pending || stale}
            onChange={(event) => onChange({ ...draft, days: event.target.value })}
          />
        }
      />
      <SettingsRow
        label={t`Allocated size warning (MiB)`}
        labelFor={`${id}-threshold`}
        description={t`Leave blank to turn off the warning.`}
        control={
          <Input
            id={`${id}-threshold`}
            className="w-24"
            type="number"
            min={1}
            max={MAX_BROWSER_CACHE_WARNING_MIB}
            step={1}
            value={draft.warning}
            disabled={pending || stale}
            onChange={(event) => onChange({ ...draft, warning: event.target.value })}
          />
        }
      />
      <SettingsRow
        label={
          stale
            ? t`Preferences changed. Open the editor again to use the latest values.`
            : undefined
        }
        control={
          <FormActions>
            <Button
              variant="secondary"
              size="sm"
              disabled={pending}
              onClick={onCancel}
            >{t`Cancel`}</Button>
            <Button
              size="sm"
              disabled={!changed || stale || pending}
              onClick={() => parsed.success && onSave(parsed.data)}
            >{t`Save preferences`}</Button>
          </FormActions>
        }
      />
    </SettingsGroup>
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
