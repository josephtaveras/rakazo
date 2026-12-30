// @vitest-environment ctrl-dom

import type { ThreadMessage } from "@rakazo/contracts";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { helperRowKey, selectedHelper } from "../../pages/shell/chat/helper-details";

import { SubagentCard } from "./SubagentCard";

function mountCard(
  block: Parameters<typeof SubagentCard>[0]["block"],
  onStop?: () => Promise<unknown>,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => root.render(<SubagentCard block={block} onStop={onStop} />));
  const get = (id: string) => container.querySelector(`[data-testid="${id}"]`);
  const toggle = () => container.querySelector<HTMLButtonElement>("button[aria-expanded]");
  const click = () => flushSync(() => toggle()?.click());
  return {
    get,
    toggle,
    click,
    unmount: () => {
      root.unmount();
      container.remove();
    },
  };
}

const finished = {
  kind: "subagent" as const,
  agentId: "agent-1",
  name: "writer",
  task: "A long brief",
  status: "completed" as const,
  result: "A long report",
};

describe("SubagentCard", () => {
  it("distinguishes a measured zero from missing elapsed time", () => {
    const card = mountCard({ ...finished, durationMs: 0 });
    expect(card.toggle()?.textContent).toBe("writerCompleted · 0ms");
    card.unmount();
  });

  it("keeps a queued helper stoppable without showing active work", () => {
    const card = mountCard({ ...finished, status: "running", queued: true }, async () => {});
    expect(card.toggle()?.textContent).toBe("writerQueued");
    expect(card.toggle()?.querySelector(".animate-spin")).toBeNull();
    expect(card.get("subagent-card")?.querySelectorAll("button")).toHaveLength(2);
    card.unmount();
  });
  it.each([
    ["completed", "Completed"],
    ["blocked", "Blocked"],
    ["requires_work", "Needs changes"],
    ["completed_with_caveats", "Completed with caveats"],
  ] as const)("shows the %s verdict before expansion", (outcome, label) => {
    const report = { outcome, summary: "Review", evidence: "", changes: "", blockers: "" };
    const card = mountCard({ ...finished, report });
    expect(card.toggle()?.textContent).toBe(`writer${label}`);
    expect(card.get("subagent-body")).toBeNull();
    card.unmount();
    const failed = mountCard({ ...finished, status: "failed", report });
    expect(failed.toggle()?.textContent).toBe("writerFailed");
    failed.unmount();
  });
  it.each(["running", "completed", "failed"] as const)(
    "labels %s helpers and respects reduced motion",
    (status) => {
      const card = mountCard({ ...finished, agentId: `label-${status}`, status });
      const label =
        status === "running" ? "Running" : status === "completed" ? "Completed" : "Failed";
      expect(card.toggle()?.textContent).toContain(label);
      const pill = [...(card.toggle()?.querySelectorAll("span") ?? [])].find(
        (span) => span.textContent === label,
      );
      expect(pill?.getAttribute("style")).toBeNull();
      card.unmount();
    },
  );
  it("starts folded to a single quiet line, without the task or result", () => {
    const card = mountCard({ ...finished, agentId: "agent-folded" });
    expect(card.toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(card.get("subagent-task")).toBeNull();
    expect(card.get("subagent-body")).toBeNull();
    card.unmount();
  });

  it("opens to the full task and result, and folds again", async () => {
    const card = mountCard({
      ...finished,
      agentId: "agent-toggle",
      modelLabels: ["Alpha", "Beta"],
      totalTokens: 0,
    });
    expect(card.get("subagent-card")?.textContent).not.toContain("tokens");
    card.click();
    expect(card.toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(card.get("subagent-card")?.textContent).toContain("Alpha, Beta · 0 tokens");
    expect(card.get("subagent-task")?.textContent).toBe("A long brief");
    expect(card.get("subagent-body")?.textContent).toBe("A long report");

    card.click();
    expect(card.toggle()?.getAttribute("aria-expanded")).toBe("false");
    await vi.waitFor(() => expect(card.get("subagent-body")).toBeNull());
    card.unmount();
  });

  it("shows progress when opened while the helper runs", () => {
    const card = mountCard({
      ...finished,
      agentId: "agent-progress",
      status: "running",
      result: undefined,
      progress: "Reading files",
    });
    expect(card.get("subagent-card")?.textContent).toContain("Running");
    expect(card.get("subagent-body")).toBeNull();
    card.click();
    expect(card.get("subagent-body")?.textContent).toBe("Reading files");
    card.unmount();
  });

  it("has no body before the helper reports anything", () => {
    const card = mountCard({
      ...finished,
      agentId: "agent-silent",
      status: "running",
      result: undefined,
    });
    card.click();
    expect(card.toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(card.get("subagent-body")).toBeNull();
    card.unmount();
  });

  it("follows the saved helper only within its original turn and thread", () => {
    const selected = {
      id: "subagent:agent-1",
      agentId: finished.agentId,
      threadId: "chat",
      runId: "turn",
    };
    const saved = {
      id: "saved",
      threadId: "chat",
      runId: "turn",
      blocks: [finished],
    } as ThreadMessage;
    const others = [
      { ...saved, runId: "earlier" },
      { ...saved, threadId: "other" },
    ];
    expect(helperRowKey({ ...saved, id: selected.id })).toBe(helperRowKey(saved));
    expect(others.map(helperRowKey)).not.toContain(helperRowKey(saved));
    expect(selectedHelper(others, selected)).toBeUndefined();
    expect(selectedHelper([...others, saved], selected)).toBe(finished);
  });

  it("offers Stop only while a background helper runs", () => {
    const onStop = vi.fn(async () => ({ ok: true }));
    const stopButton = () =>
      [...document.querySelectorAll("button")].find(
        (button) => button.getAttribute("aria-label") === "Stop",
      );
    const running = mountCard({ ...finished, agentId: "bg-1", status: "running" }, onStop);
    flushSync(() => stopButton()?.click());
    expect(onStop).toHaveBeenCalledOnce();
    expect(stopButton()?.disabled).toBe(true);
    running.unmount();
    for (const [block, stop] of [
      [{ ...finished, agentId: "bg-2", status: "running" as const }, undefined],
      [{ ...finished, agentId: "bg-3" }, onStop],
    ] as const) {
      const card = mountCard(block, stop);
      expect(stopButton()).toBeUndefined();
      card.unmount();
    }
  });

  it("shows a stopped helper as stopped, not failed", () => {
    const card = mountCard({ ...finished, agentId: "bg-4", status: "failed", result: "stopped" });
    expect(card.toggle()?.textContent).toContain("Stopped");
    expect(card.toggle()?.textContent).not.toContain("Failed");
    expect(card.get("subagent-body")).toBeNull();
    card.unmount();
  });
});
