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
