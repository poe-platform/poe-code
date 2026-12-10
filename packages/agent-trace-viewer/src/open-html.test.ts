import { pathToFileURL } from "node:url";
import { createFs, readText } from "../../../tests/helpers/config-filesystem.js";
import { describe, expect, it, vi } from "vitest";
import { openTraceHtml } from "./open-html.js";
import type { TraceTreeNode, TraceView } from "./types.js";

function sampleTree(): TraceTreeNode {
  const view: TraceView = {
    source: "claude",
    id: "open-me",
    title: "Open me",
    turns: [{ role: "human", text: "hi" }],
    context: { tokens: 1, window: 100, percent: 1, source: "estimated" },
    breakdown: { measuredTokens: 1, categories: [], source: "exact" }
  };
  return { view, children: [] };
}

describe("openTraceHtml", () => {
  it("writes then opens a file URL", async () => {
    const fs = await createFs();
    const open = vi.fn(async () => undefined);

    const result = await openTraceHtml(sampleTree(), {
      fs,
      outPath: "/tmp/open.html",
      open
    });

    expect(result.path).toBe("/tmp/open.html");
    expect(open).toHaveBeenCalledWith(pathToFileURL("/tmp/open.html").href);
    await expect(readText(fs, "/tmp/open.html")).resolves.toContain("<!doctype html>");
  });

  it("propagates open errors after writing", async () => {
    const fs = await createFs();
    const open = vi.fn(async () => {
      throw new Error("Browser launcher exited with code 1");
    });

    await expect(
      openTraceHtml(sampleTree(), {
        fs,
        outPath: "/tmp/fail.html",
        open
      })
    ).rejects.toThrow("Browser launcher exited with code 1");

    await expect(readText(fs, "/tmp/fail.html")).resolves.toContain("<!doctype html>");
  });
});
