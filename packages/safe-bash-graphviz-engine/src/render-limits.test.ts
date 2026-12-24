import { expect, test } from "vitest";
import { parseDot, renderGraph, settings } from "./index.js";

const source = 'digraph { a [shape=circle,URL="/a",label="é🦋"]; a -> b }';
const formats = [
  "svg",
  "canon",
  "dot",
  "gv",
  "xdot",
  "xdot1.4",
  "json",
  "json0",
  "dot_json",
  "xdot_json",
  "plain",
  "plain-ext",
  "ps",
  "pic",
  "ps2",
  "eps",
  "fig",
  "cmap",
  "cmapx",
  "cmapx_np",
  "imap",
  "imap_np",
  "ismap"
];

test.each(["svg", "canon"])("%s admits input by UTF-8 bytes before parsing", async (format) => {
  const size = new TextEncoder().encode(source).length;
  for (const maxInputBytes of [0, size - 1]) {
    await expect(
      renderGraph(source, format, "dot", {}, settings({ limits: { maxInputBytes } }))
    ).rejects.toThrow("input byte limit exceeded");
  }
  await expect(
    renderGraph("invalid DOT", format, "dot", {}, settings({ limits: { maxInputBytes: 0 } }))
  ).rejects.toThrow("input byte limit exceeded");
  expect(
    await renderGraph(source, format, "dot", {}, settings({ limits: { maxInputBytes: size } }))
  ).toEqual(await renderGraph(source, format, "dot", {}, settings({})));
});

test.each(formats)("%s enforces output bytes and accepts the exact boundary", async (format) => {
  const expected = await renderGraph(source, format, "dot", {}, settings({}));
  expect(expected.length).toBeGreaterThan(0);
  for (const maxOutputBytes of [0, expected.length - 1]) {
    await expect(
      renderGraph(parseDot(source), format, "dot", {}, settings({ limits: { maxOutputBytes } }))
    ).rejects.toThrow("output byte limit exceeded");
  }
  expect(
    await renderGraph(
      source,
      format,
      "dot",
      {},
      settings({ limits: { maxOutputBytes: expected.length } })
    )
  ).toEqual(expected);
});

test.each([...formats, "pdf", "png", "jpeg", "webp"])(
  "%s preserves an existing abort reason before parsing",
  async (format) => {
    const reason = new Error("caller cancelled graph");
    await expect(
      renderGraph("invalid DOT", format, "dot", {}, settings({}), AbortSignal.abort(reason))
    ).rejects.toBe(reason);
  }
);
