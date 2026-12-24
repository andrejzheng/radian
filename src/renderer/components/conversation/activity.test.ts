import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Step, ToolStep } from "@/agents/rows";
import { Activity, ActivityProvider } from "./activity";
import { ToolDetail } from "./tool-detail";

function command(id: string, state: ToolStep["state"]): ToolStep {
  return { kind: "tool", call: { type: "toolCall", name: "bash", id, arguments: { command: id } }, state };
}

function timeline(steps: Step[]) {
  const children = createElement(Activity, { id: "sample", steps });
  return renderToStaticMarkup(createElement(ActivityProvider, { children }));
}

describe("activity summary", () => {
  it("keeps the running command and failure count visible even with another call pending", () => {
    const html = timeline([command("first", "error"), command("second", "running"), command("third", "pending")]);
    expect(html).toContain("Running second");
    expect(html).toContain("1 failed");
    expect(html).not.toContain("Running third");
  });

  it("collapses a long history without exposing commands or thought contents", () => {
    const steps: Step[] = [];
    for (let i = 0; i < 25; i++) {
      steps.push({ kind: "thinking", text: "sample notes" }, command(`command-${i}`, i < 2 ? "error" : "done"));
    }
    const html = timeline(steps);
    expect(html).toContain("Ran 25 commands");
    expect(html).toContain("2 failed");
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
    expect(html).not.toContain("sample notes");
    expect(html).not.toContain("command-");
  });

  it("shows an actual exit code only when provided and keeps the full command in the details", () => {
    const step = command("echo one\necho two", "error");
    step.result = { content: [{ type: "text", text: "output" }] };
    const render = () => renderToStaticMarkup(createElement(ToolDetail, { step }));
    expect(render()).toContain("Failed");
    expect(render()).toContain("$ echo one\necho two");
    step.result.details = { exitCode: 2 };
    expect(render()).toContain("Exit 2");
  });

  it("limits long output until the reader expands it", () => {
    const step = command("check", "done");
    const text = Array.from({ length: 72 }, (_, i) => `sample ${i + 1}`).join("\n");
    step.result = { content: [{ type: "text", text }] };
    const preview = renderToStaticMarkup(createElement(ToolDetail, { step, onShowMore: () => {} }));
    expect(preview).toContain("32");
    expect(preview).toContain("more lines");
    expect(preview).not.toContain("sample 41");
    expect(renderToStaticMarkup(createElement(ToolDetail, { step }))).toContain("sample 72");
  });
});
