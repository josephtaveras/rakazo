// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MissionControl } from "./mission-control";

it("reflects roster changes and opens the selected bot in its organization", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const bot = { id: "a", spaceId: "one", name: "First", status: "queued", error: false };
  const render = (status: string, pending = false) =>
    act(() =>
      root.render(
        <MissionControl
          openSpaceChat={open}
          bots={[
            bot,
            {
              ...bot,
              id: "b",
              spaceId: "two",
              name: "Second",
              status,
              pendingRequestCount: pending ? 2 : undefined,
              group: pending,
              error: pending && status === "failed",
            },
          ]}
        />,
      ),
    );
  try {
    render("waiting_input");
    await act(async () => host.querySelector("button")!.click());
    const rows = () => Array.from(document.querySelectorAll("section button"));
    expect(rows().map((row) => row.textContent)).toEqual([
      "SecondNeeds an answer",
      "FirstWaiting in line…",
    ]);
    render("queued", true);
    expect(rows()[0]?.textContent).toBe("SecondNeeds an answer (2)");
    render("failed", true);
    expect(rows()[0]?.textContent).toContain("ErrorNeeds an answer (2)");
    render("waiting_takeover", true);
    expect(rows()[0]?.textContent).toContain("Needs youNeeds an answer (2)");
    await act(async () => (rows()[0] as HTMLButtonElement).click());
    expect(open).toHaveBeenCalledWith("two", "/app/g/b");
    await act(async () => host.querySelector("button")!.click());
    render("running");
    expect(rows().map((row) => row.textContent)).toEqual([
      "FirstWaiting in line…",
      "SecondWorking…",
    ]);
    await act(async () => (rows()[1] as HTMLButtonElement).click());
    expect(open).toHaveBeenCalledWith("two", "/app/b");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("routes a shared wait to the viewer's actionable chat without a duplicate bot prompt", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const bot = { id: "a", spaceId: "one", name: "First", status: "waiting_input", error: false };
  const render = (ask: "group" | "direct" | null, threadStatus: string) =>
    act(() =>
      root.render(
        <MissionControl
          openSpaceChat={open}
          bots={[
            {
              ...bot,
              threadStatus,
              pendingRequestCount: ask === "direct" ? 1 : 0,
              pendingRequestMessageId: ask === "direct" ? "direct-old" : undefined,
            },
            { ...bot, id: "b", name: "Second", status: "queued" },
            ...(ask === "group"
              ? [
                  {
                    ...bot,
                    id: "g",
                    name: "Team",
                    status: "idle",
                    group: true,
                    pendingRequestCount: 2,
                    pendingRequestMessageId: "oldest",
                  },
                ]
              : []),
          ]}
        />,
      ),
    );
  const prompts = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("section button")).filter((row) =>
      row.textContent?.includes("Needs an answer"),
    );
  try {
    render("group", "running");
    await act(async () => host.querySelector("button")!.click());
    expect(prompts().map((row) => row.textContent)).toEqual(["TeamNeeds an answer (2)"]);
    expect(document.body.textContent).toContain("FirstWorking…");
    await act(async () => prompts()[0]!.click());
    expect(open).toHaveBeenCalledWith("one", "/app/g/g?m=oldest");
    render(null, "idle");
    await act(async () => host.querySelector("button")!.click());
    expect(prompts()).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Needs attention");
    // The same direct run is waiting, but only its requester can answer.
    render(null, "waiting_input");
    expect(prompts()).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Needs attention");
    render("direct", "waiting_input");
    expect(prompts()).toHaveLength(1);
    await act(async () => prompts()[0]!.click());
    expect(open).toHaveBeenLastCalledWith("one", "/app/a?m=direct-old");
    await act(async () => host.querySelector("button")!.click());
    // The ask expires or is dismissed before the run status updates.
    render(null, "waiting_input");
    expect(prompts()).toHaveLength(0);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("puts the oldest actionable target first across spaces and preserves ties", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const row = { spaceId: "one", status: "idle", error: false };
  const ask = {
    ...row,
    pendingRequestCount: 1,
    pendingRequestMessageId: "new",
    pendingRequestAt: 200,
  };
  const render = (oldest: boolean) =>
    act(() =>
      root.render(
        <MissionControl
          openSpaceChat={open}
          bots={[
            { ...row, id: "e", name: "Error bot", error: true },
            { ...ask, id: "a", name: "First" },
            { ...ask, id: "b", name: "Second", pendingRequestMessageId: "tie" },
            {
              ...ask,
              id: "c",
              name: "Legacy",
              pendingRequestAt: undefined,
              pendingRequestMessageId: "legacy",
            },
            {
              ...ask,
              id: "d",
              name: "Team",
              group: true,
              spaceId: "two",
              pendingRequestMessageId: oldest ? "old/id" : "later",
              pendingRequestAt: oldest ? 100 : 300,
            },
          ]}
        />,
      ),
    );
  try {
    render(true);
    await act(async () => host.querySelector("button")!.click());
    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>("section button"));
    expect(rows.map((item) => item.firstElementChild?.textContent)).toEqual([
      "Team",
      "First",
      "Second",
      "Legacy",
      "Error bot",
    ]);
    await act(async () => rows[0]!.click());
    expect(open).toHaveBeenCalledWith("two", "/app/g/d?m=old%2Fid");
    render(false);
    await act(async () => host.querySelector("button")!.click());
    await act(async () => document.querySelector<HTMLButtonElement>("section button")!.click());
    expect(open).toHaveBeenLastCalledWith("one", "/app/a?m=new");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
