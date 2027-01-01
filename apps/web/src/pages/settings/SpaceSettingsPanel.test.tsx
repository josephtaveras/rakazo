// @vitest-environment ctrl-dom

import { i18n } from "@lingui/core";
import type {
  SpaceStorageInspect,
  SpaceStoragePreferences,
  SpaceStorageReport,
} from "@rakazo/contracts";
import type { Deferred } from "@rakazo/core/test-async";
import { deferred, flush } from "@rakazo/core/test-async";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spaceQueries } from "../../lib/query/query";
import { createQueryRoot as createRoot } from "../../lib/query/query-root.test-support";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@rakazo/ui-web", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Button: (props: ComponentProps<"button">) => <button type="button" {...props} />,
    Input: (props: ComponentProps<"input">) => <input {...props} />,
    Label: ({ children, htmlFor }: ComponentProps<"label">) => (
      <label htmlFor={htmlFor}>{children}</label>
    ),
    cn: (...classes: unknown[]) => classes.filter(Boolean).join(" "),
    toast: { error: toastError, success: vi.fn() },
    Field: Box,
    FormActions: Box,
    FieldLabel: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    Dialog: Box,
    DialogContent: Box,
    DialogDescription: Box,
    DialogFooter: Box,
    DialogHeader: Box,
    DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
    AlertDialog: Box,
    AlertDialogAction: (props: ComponentProps<"button">) => <button type="button" {...props} />,
    AlertDialogCancel: (props: ComponentProps<"button">) => <button type="button" {...props} />,
    AlertDialogContent: Box,
    AlertDialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
    AlertDialogFooter: Box,
    AlertDialogHeader: Box,
    AlertDialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
    SectionHeading: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
    OptionSelect: ({ options }: { options: Array<{ label: string }> }) => (
      <span>{options.map(({ label }) => label).join(", ")}</span>
    ),
    RadioGroup: Box,
    RadioGroupItem: Box,
  };
});

vi.mock("./SpaceSettingOverrides", () => ({
  SpaceSettingOverrides: () => <div data-testid="space-setting-overrides" />,
}));
vi.mock("../../components/spaces/SpaceMembersSettings", () => ({
  SpaceMembersSettings: () => <div data-testid="space-members-settings" />,
}));
vi.mock("./SpacePolicySettings", () => ({ SpacePolicySettings: () => null }));

const client = vi.hoisted(() => ({
  spaceSettings: {
    browser: vi.fn(async () => null),
    storageTargets: vi.fn(
      async (): Promise<{ bots: { id: string; name: string }[] } | null> => null,
    ),
    inspectStorage: vi.fn(
      async (_input: SpaceStorageInspect): Promise<SpaceStorageReport | null> => null,
    ),
    storagePreferences: vi.fn(
      async (): Promise<SpaceStoragePreferences> => ({
        retentionDays: 14,
        warningMiB: null,
        revision: null,
      }),
    ),
    saveStoragePreferences: vi.fn(async (input: SpaceStoragePreferences) => input),
    storageHistory: vi.fn(
      async (): Promise<Array<SpaceStoragePreferences & { changedAt: string }>> => [],
    ),
  },
  browserSync: {
    status: vi.fn(async () => ({ enabled: false, connection: null, sites: [] })),
  },
  spaces: {},
  bots: { list: async (): Promise<{ id: string; name: string }[]> => [] },
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: client,
  rpcForSpace: () => client,
  createSpaceRpc: () => client,
  selectedSpaceId: () => null,
}));

import { SpaceSettingsPanel } from "./SpaceSettingsPanel";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

type Props = ComponentProps<typeof SpaceSettingsPanel>;

async function render(props: Partial<Props>) {
  await act(async () => {
    root.render(
      <SpaceSettingsPanel
        space={{ id: "space-a", name: "Support", canRename: true, canDelete: true, botCount: 0 }}
        onRename={async () => undefined}
        onDelete={async () => undefined}
        onLeft={() => undefined}
        onClose={() => undefined}
        {...props}
      />,
    );
    await flush();
  });
}

function button(label: string) {
  return [...container.querySelectorAll("button")].find(
    (item) => item.textContent === label || item.getAttribute("aria-label") === label,
  );
}

async function click(label: string) {
  const target = button(label);
  if (!target) throw new Error(`Missing ${label}`);
  await act(async () => {
    target.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function type(value: string, selector = "input") {
  const input = container.querySelector<HTMLInputElement>(selector);
  if (!input) throw new Error("Missing name field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function commit(key?: string) {
  const input = container.querySelector("input");
  if (!input) throw new Error("Missing name field");
  if (key) {
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  }
  await act(async () => {
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  client.spaceSettings.inspectStorage.mockClear();
  client.spaceSettings.saveStoragePreferences.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("SpaceSettingsPanel", () => {
  it("measures storage only on request and shows warnings separately from the retention preview", async () => {
    client.spaceSettings.storageTargets.mockResolvedValueOnce({
      bots: [{ id: "bot-a", name: "Scout" }],
    });
    const entry = {
      relativePath: "Default/Cache" as const,
      logicalBytes: "1024",
      allocatedBytes: "4096",
    };
    client.spaceSettings.inspectStorage
      .mockResolvedValueOnce({
        entries: [{ ...entry, status: "measured" }],
        logicalBytes: "1024",
        allocatedBytes: "4096",
        warningReached: true,
      })
      .mockResolvedValueOnce({
        entries: [{ ...entry, status: "candidate" }],
        logicalBytes: "1024",
        allocatedBytes: "4096",
        warningReached: false,
      });
    await render({});
    await click("Review browser caches");
    await act(flush);
    expect(container.textContent).toContain("Scout");
    expect(client.spaceSettings.inspectStorage).not.toHaveBeenCalled();
    await click("Measure saved caches");
    await act(flush);
    expect(client.spaceSettings.inspectStorage).toHaveBeenLastCalledWith({
      botId: "bot-a",
      mode: "inventory",
      preferencesRevision: null,
    });
    expect(container.textContent).toContain("Saved cache usage reached your warning threshold.");
    await click("Preview retention");
    await act(flush);
    expect(client.spaceSettings.inspectStorage).toHaveBeenLastCalledWith({
      botId: "bot-a",
      mode: "preview",
      preferencesRevision: null,
    });
    expect(container.textContent).toContain("Eligible under this retention period");
    expect(container.textContent).not.toContain("reached your warning threshold");
  });

  it("saves cache review preferences explicitly and uses the saved revision", async () => {
    const saved = {
      retentionDays: 30,
      warningMiB: 64,
      revision: "29c5394b-143b-4728-bfd1-dd6e72510d19",
    };
    client.spaceSettings.storageTargets.mockResolvedValueOnce({
      bots: [{ id: "bot-a", name: "Scout" }],
    });
    client.spaceSettings.saveStoragePreferences.mockImplementationOnce(async () => {
      client.spaceSettings.storagePreferences.mockResolvedValueOnce(saved);
      return saved;
    });
    client.spaceSettings.storageHistory.mockResolvedValueOnce([
      { ...saved, changedAt: "2027-01-01T00:00:00Z" },
    ]);
    await render({});
    await click("Review browser caches");
    await act(flush);
    await click("Edit preferences");
    await type("30", '[id$="-retention"]');
    await type("64", '[id$="-threshold"]');
    expect(client.spaceSettings.saveStoragePreferences).not.toHaveBeenCalled();
    await click("Save preferences");
    await act(flush);
    expect(client.spaceSettings.saveStoragePreferences).toHaveBeenCalledExactlyOnceWith({
      retentionDays: 30,
      warningMiB: 64,
      revision: null,
    });
    expect(container.querySelector('[id$="-retention"]')).toBeNull();
    await click("Preview retention");
    expect(client.spaceSettings.inspectStorage).toHaveBeenLastCalledWith({
      botId: "bot-a",
      mode: "preview",
      preferencesRevision: saved.revision,
    });
    await click("Change history");
    await act(flush);
    expect(container.textContent).toContain("30 days");
    expect(container.textContent).toContain("Warn at 64 MiB allocated");
    expect(container.textContent).not.toContain(saved.revision);
  });

  it("keeps storage review out of Settings for a non-owner", async () => {
    await render({ space: { id: "space-a", name: "Support", canRename: false, canDelete: false } });
    expect(button("Review browser caches")).toBeUndefined();
  });

  it("refuses to save a draft based on preferences changed in another client", async () => {
    await render({});
    await click("Review browser caches");
    await act(flush);
    await click("Edit preferences");
    await type("30", '[id$="-retention"]');
    const { queryKey } = spaceQueries(
      null,
      "space-a",
    ).spaceSettings.storagePreferences.queryOptions();
    client.spaceSettings.storagePreferences.mockResolvedValueOnce({
      retentionDays: 60,
      warningMiB: null,
      revision: "18b50d4d-5f15-4bfd-88ee-3592ffb0c75d",
    });
    await act(() => root.queryClient.refetchQueries({ queryKey }));
    await act(flush);
    expect(button("Save preferences")?.disabled).toBe(true);
    expect(client.spaceSettings.saveStoragePreferences).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", "Checkpoints can omit browser caches.", false],
    ["empty", "Saved cache folder has no files", true],
    ["activity_unconfirmed", "Review requires an idle computer with no provider attached.", false],
  ] as const)(
    "explains a %s saved cache report without implying live usage",
    async (reason, message, zero) => {
      client.spaceSettings.storageTargets.mockResolvedValueOnce({
        bots: [{ id: "bot-a", name: "Scout" }],
      });
      client.spaceSettings.inspectStorage.mockResolvedValueOnce({
        entries: (["Default/Cache", "Default/Code Cache", "Default/GPUCache"] as const).map(
          (relativePath) => ({ relativePath, status: "protected", reason }),
        ),
        logicalBytes: "0",
        allocatedBytes: "0",
        warningReached: false,
      });
      await render({});
      await click("Review browser caches");
      await act(flush);
      expect(container.textContent).toContain(
        "Measures only browser caches in this bot’s saved local copy.",
      );
      await click("Measure saved caches");
      await act(flush);
      expect(container.textContent).toContain(message);
      expect(container.textContent?.includes("0 B")).toBe(zero);
    },
  );

  it.each(["reordered", "removed", "failed"] as const)(
    "hides the previous bot’s report when storage targets are %s",
    async (change) => {
      const first = { id: "bot-a", name: "Scout" };
      const second = { id: "bot-b", name: "Pilot" };
      client.spaceSettings.storageTargets.mockResolvedValueOnce({ bots: [first, second] });
      client.spaceSettings.inspectStorage.mockResolvedValueOnce({
        entries: [
          {
            relativePath: "Default/Cache",
            status: "measured",
            logicalBytes: "1024",
            allocatedBytes: "4096",
          },
        ],
        logicalBytes: "1024",
        allocatedBytes: "4096",
        warningReached: false,
      });
      root.queryClient.setDefaultOptions({ queries: { retry: false } });
      const { queryKey } = spaceQueries(
        null,
        "space-a",
      ).spaceSettings.storageTargets.queryOptions();
      async function refreshTargets() {
        await act(() => root.queryClient.refetchQueries({ queryKey }));
        await act(flush);
      }
      await render({});
      await click("Review browser caches");
      await act(flush);
      await click("Measure saved caches");
      await act(flush);
      expect(container.textContent).toContain("4 KB");

      if (change === "failed")
        client.spaceSettings.storageTargets.mockRejectedValueOnce(new Error("offline"));
      else
        client.spaceSettings.storageTargets.mockResolvedValueOnce({
          bots: change === "removed" ? [second] : [second, first],
        });
      await refreshTargets();

      expect(container.textContent).not.toContain("4 KB");
      if (change === "failed") expect(button("Measure saved caches")).toBeUndefined();
      client.spaceSettings.storageTargets.mockResolvedValueOnce({ bots: [first, second] });
      await refreshTargets();
      expect(container.textContent).not.toContain("4 KB");
    },
  );

  it("offers a retry when the browser setting cannot be read and hides it after an unsupported response", async () => {
    root.queryClient.setDefaultOptions({ queries: { retry: false } });
    client.spaceSettings.browser.mockRejectedValueOnce(new Error("offline"));
    await render({});
    await act(flush);
    expect(button("Retry")).toBeDefined();
    await click("Retry");
    await act(flush);
    expect(button("Retry")).toBeUndefined();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([null, "Support "])(
    "does not undo a refreshed rename on blur with draft %j",
    async (draft) => {
      const onRename = vi.fn(async () => undefined);
      await render({ onRename });
      const input = container.querySelector("input") as HTMLInputElement;
      input.focus();
      if (draft) await type(draft);
      const space = { id: "space-a", name: "Inbox", canRename: true, canDelete: true };
      await render({ space, onRename });
      await act(async () => input.blur());
      expect(onRename).not.toHaveBeenCalled();
      expect(input.value).toBe("Inbox");
    },
  );

  it("keeps an edit across a roster refresh and cancels to the latest name", async () => {
    const onRename = vi.fn(async () => undefined);
    await render({ onRename });
    await type("Draft");
    const space = { id: "space-a", name: "Inbox", canRename: true, canDelete: true };
    await render({ space, onRename });
    expect(container.querySelector("input")?.value).toBe("Draft");
    await commit("Escape");
    expect(container.querySelector("input")?.value).toBe("Inbox");
    expect(onRename).not.toHaveBeenCalled();
  });

  it("renames the space when its name field is left", async () => {
    const finish = deferred();
    const onRename = vi.fn(() => finish.promise);
    await render({ onRename });
    expect(container.querySelector("input")?.value).toBe("Support");
    await type("  Help desk  ");
    await commit();
    expect(onRename).toHaveBeenCalledWith("Help desk", client);
    // The shell applies the rename before its roster refresh finishes.
    const space = { id: "space-a", name: "Help desk", canRename: true, canDelete: true };
    await render({ space, onRename });
    await act(async () => finish.resolve());
    expect(container.querySelector("input")?.value).toBe("Help desk");
  });

  it("keeps the name without a request when the field is cleared, unchanged, or escaped", async () => {
    const onRename = vi.fn(async () => undefined);
    await render({ onRename });
    await type("   ");
    await commit();
    expect(container.querySelector("input")?.value).toBe("Support");
    await commit();
    await type("Help desk");
    await commit("Escape");
    expect(container.querySelector("input")?.value).toBe("Support");
    expect(onRename).not.toHaveBeenCalled();
  });

  it("holds the dialog busy while a rename is saving", async () => {
    let finish: Deferred | undefined;
    const onRename = vi.fn(() => {
      finish = deferred();
      return finish.promise;
    });
    const onBusyChange = vi.fn();
    await render({ onRename, onBusyChange });
    await type("Help desk");
    await commit();
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    await act(async () => finish?.resolve());
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    "neither saves nor reverts on the Enter or Escape that ends an IME composition (%o)",
    async (composition) => {
      const onRename = vi.fn(async () => undefined);
      await render({ onRename });
      await type("Help desk");
      const input = container.querySelector("input") as HTMLInputElement;
      const blur = vi.spyOn(input, "blur");
      const windowKeys: string[] = [];
      const onWindowKey = (event: KeyboardEvent) => windowKeys.push(event.key);
      window.addEventListener("keydown", onWindowKey);
      for (const key of ["Enter", "Escape"]) {
        await act(async () => {
          input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...composition }));
        });
      }
      window.removeEventListener("keydown", onWindowKey);
      expect(blur).not.toHaveBeenCalled();
      expect(input.value).toBe("Help desk");
      // The dialog's field keeps Escape from chat listeners behind it, as a plain Escape does.
      expect(windowKeys).not.toContain("Escape");
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(blur).toHaveBeenCalledOnce();
    },
  );

  it("says a rename failed in its own words when the failure message is blank", async () => {
    await render({
      onRename: async () => {
        throw new Error("   ");
      },
    });
    await type("Help desk");
    await commit();
    expect(toastError).toHaveBeenCalledExactlyOnceWith("Could not rename space");
  });

  it("shows neither rename nor delete to a space it cannot change", async () => {
    await render({
      space: { id: "space-a", name: "Personal", canRename: false, canDelete: false },
    });
    expect(container.querySelector("input")).toBeNull();
    // Every member can still customize their own settings for the space.
    expect(container.querySelector('[data-testid="space-setting-overrides"]')).not.toBeNull();
    expect(button("Delete space")).toBeUndefined();
  });

  it("names the bots that go with the space before deleting it", async () => {
    const onDelete = vi.fn(async () => undefined);
    await render({
      space: {
        id: "space-a",
        name: "Support",
        canRename: true,
        canDelete: true,
        botCount: 2,
      },
      onDelete,
    });
    await click("Delete space");
    expect(container.querySelector("h2")?.textContent).toBe("Delete Support and its 2 bots?");
    await click("Delete");
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("offers to export only when the space has an active bot, not just archived ones", async () => {
    // The server counts archived bots too, since deleting the space removes them.
    const space = { id: "space-a", name: "Support", canRename: true, canDelete: true, botCount: 2 };
    client.bots.list = async () => [];
    await render({ space });
    await act(async () => Promise.resolve());
    expect(button("Export bots")).toBeUndefined();

    client.bots.list = async () => [{ id: "bot-a", name: "Juniper" }];
    await act(async () => root.unmount());
    root = createRoot(container);
    await render({ space });
    await vi.waitFor(() => expect(button("Export bots")).toBeDefined());
  });

  it("asks plainly when the space has no bots", async () => {
    await render({});
    await click("Delete space");
    expect(container.querySelector("h2")?.textContent).toBe("Delete Support?");
  });
});
