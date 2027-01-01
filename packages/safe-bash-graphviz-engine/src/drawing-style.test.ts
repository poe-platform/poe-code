import { expect, test, vi } from "vitest";
import { layoutGraph, parseDot, renderGraph, renderSvg, settings } from "./index.js";

// Published renderers may still have the three-argument API.
vi.mock("@poe-code/graphviz-ast", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/graphviz-ast")>();
  return {
    ...actual,
    renderSvg(layout: Parameters<typeof actual.renderSvg>[0], maxOutputBytes?: number, checkBudget?: () => void) {
      return actual.renderSvg(layout, maxOutputBytes, checkBudget);
    }
  };
});

const source = 'digraph { a [label="é & <x>",color="#aabbcc",URL="/a?x=1&y=2"]; a -> b }';
const suffix = "<!-- é🦋 -->";

test("the public SVG renderer accepts a reusable style without changing layout", () => {
  const graph = layoutGraph(parseDot(source));
  const before = structuredClone(graph);
  const original = renderSvg(graph);
  const styleSvg = vi.fn((svg: string) => svg + suffix);
  const drawingStyle = Object.freeze({ styleSvg });
  expect(renderSvg(graph, undefined, undefined, { drawingStyle })).toBe(original + suffix);
  expect(styleSvg).toHaveBeenCalledExactlyOnceWith(original);
  expect(graph).toEqual(before);
  expect(renderSvg(graph)).toBe(original);
});

test.each(["svg", "svg_inline"])("%s applies the injected style once and counts UTF-8 bytes", async format => {
  const original = await renderGraph(source, format, "dot", {}, settings({}));
  const styleSvg = vi.fn((svg: string) => svg + suffix);
  const drawingStyle = Object.freeze({ styleSvg });
  const expected = new TextEncoder().encode(new TextDecoder().decode(original) + suffix);
  expect(await renderGraph(source, format, "dot", { drawingStyle }, settings({
    limits: { maxOutputBytes: expected.length }
  }))).toEqual(expected);
  expect(styleSvg).toHaveBeenCalledTimes(1);
  await expect(renderGraph(source, format, "dot", { drawingStyle }, settings({
    limits: { maxOutputBytes: expected.length - 1 }
  }))).rejects.toThrow("output byte limit exceeded");
});

test("non-SVG output does not invoke drawing styles", async () => {
  const styleSvg = vi.fn((svg: string) => svg);
  expect(await renderGraph(source, "canon", "dot", { drawingStyle: { styleSvg } }, settings({})))
    .toEqual(await renderGraph(source, "canon", "dot", {}, settings({})));
  expect(styleSvg).not.toHaveBeenCalled();
});

test.each(["pdf", "png"])("%s styles its SVG intermediate exactly once", async format => {
  const styleSvg = vi.fn((svg: string) => svg + suffix);
  const bytes = await renderGraph(source, format, "dot", { drawingStyle: { styleSvg } }, settings({}));
  expect(bytes.length).toBeGreaterThan(0);
  expect(styleSvg).toHaveBeenCalledTimes(1);
  expect(styleSvg.mock.calls[0]![0]).toContain("<svg ");
  expect(styleSvg.mock.calls[0]![0]).toContain('stroke="#aabbcc"');
});

test("styling observes owner refusal before output publication", async () => {
  const reason = new Error("owner stopped styling");
  let styled = false;
  await expect(renderGraph(source, "svg", "dot", {
    drawingStyle: { styleSvg(svg) { styled = true; return svg; } },
    checkBudget() { if (styled) throw reason; }
  }, settings({}))).rejects.toBe(reason);
});

test("styling reserves additional storage before invoking the callback", async () => {
  let allowance = 0;
  const limits = settings({ limits: { maxOutputBytes: 4096 } });
  await renderGraph(source, "svg", "dot", {}, limits, undefined, false, 0, -1,
    bytes => { allowance += bytes; });
  const reason = new Error("owner refused style storage");
  const styleSvg = vi.fn((svg: string) => svg);
  await expect(renderGraph(source, "svg", "dot", { drawingStyle: { styleSvg } },
    limits, undefined, false, 0, -1, bytes => {
      allowance -= bytes;
      if (allowance < 0) throw reason;
    })).rejects.toBe(reason);
  expect(styleSvg).not.toHaveBeenCalled();
});

test("cancellation during styling preserves the abort reason", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled style");
  await expect(renderGraph(source, "svg", "dot", {
    drawingStyle: { styleSvg(svg) { controller.abort(reason); return svg; } }
  }, settings({}), controller.signal)).rejects.toBe(reason);
});
