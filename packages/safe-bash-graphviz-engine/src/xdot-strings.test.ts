import { expect, test } from "vitest";
import { settings } from "./common.js";
import { renderGraph } from "./render.js";
import { xdotAttributes } from "./xdot-input.js";

test.each([
  ["leading", "\uFEFFtitle", 8],
  ["doubled", "\uFEFF\uFEFFtitle", 11],
  ["interior", "a\uFEFFtitle", 9],
  ["non-ASCII", "雪😀title", 12]
])("retained strings preserve %s Unicode content and byte boundaries", async (_name, value, length) => {
  const field = `${length} -${value}`;
  const drawing = `T 1 2 0 10 ${field} F 12 ${field} S ${field} I 1 2 3 4 ${field} c ${field} C ${field} E 5 6 7 8`;
  const expected = [
    { op: "T", pt: [1, 2], align: "c", width: 10, text: value },
    { op: "F", size: 12, face: value },
    { op: "S", style: value },
    { op: "I", rect: [1, 2, 3, 4], name: value },
    { op: "c", grad: "none", color: value },
    { op: "C", grad: "none", color: value },
    { op: "E", rect: [5, 6, 7, 8] }
  ];
  expect(xdotAttributes({ _ldraw_: drawing })).toEqual({ _ldraw_: expected });
  const source = `digraph { a [_ldraw_="${drawing}"] }`;
  const decoded = JSON.parse(new TextDecoder().decode(
    await renderGraph(source, "xdot_json", "dot", {}, settings({}))
  ));
  expect(decoded.objects[0]._ldraw_).toEqual(expected);
  const retained = JSON.parse(new TextDecoder().decode(
    await renderGraph(source, "dot_json", "dot", {}, settings({}))
  ));
  expect(retained.objects[0]._ldraw_).toBe(drawing);
});

test.each([
  ["[0 0 1 1 2 0 6 -\uFEFFred 1 7 -\uFEFFblue]", "linear", [0, 0], [1, 1]],
  ["(0 0 2 1 1 3 2 0 6 -\uFEFFred 1 7 -\uFEFFblue)", "radial", [0, 0, 2], [1, 1, 3]]
])("retained gradient strings preserve leading U+FEFF: %s", async (gradient, grad, p0, p1) => {
  const drawing = `C ${new TextEncoder().encode(gradient).length} -${gradient} c 3 -red`;
  const expected = [
    { op: "C", grad, p0, p1, stops: [{ frac: 0, color: "\uFEFFred" }, { frac: 1, color: "\uFEFFblue" }] },
    { op: "c", grad: "none", color: "red" }
  ];
  expect(xdotAttributes({ _draw_: drawing })).toEqual({ _draw_: expected });
  const decoded = JSON.parse(new TextDecoder().decode(await renderGraph(
    `digraph { a [_draw_="${drawing}"] }`, "xdot_json", "dot", {}, settings({})
  )));
  expect(decoded.objects[0]._draw_).toEqual(expected);
});

test.each([
  "T 1 2 0 10 1 -é",
  "F 12 2 -\uFEFF",
  "S 2 -\uFEFF",
  "I 1 2 3 4 2 -\uFEFF",
  "c 2 -\uFEFF",
  "C 2 -\uFEFF"
])("retained strings reject truncated UTF-8: %s", async (drawing) => {
  expect(() => xdotAttributes({ _draw_: drawing })).toThrow("invalid UTF-8 xdot string");
  await expect(renderGraph(
    `digraph { a [_draw_="${drawing}"] }`, "xdot_json", "dot", {}, settings({})
  )).rejects.toThrow("invalid UTF-8 xdot string");
});

test.each(["T 1 2 0 10 5 -\uFEFFX", "F 12 5 -\uFEFFX"])(
  "retained strings reject lengths beyond the input: %s", async (drawing) => {
    expect(() => xdotAttributes({ _draw_: drawing })).toThrow("invalid xdot string");
    await expect(renderGraph(
      `digraph { a [_draw_="${drawing}"] }`, "xdot_json", "dot", {}, settings({})
    )).rejects.toThrow("invalid xdot string");
  }
);
