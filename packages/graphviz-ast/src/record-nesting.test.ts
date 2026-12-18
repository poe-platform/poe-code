import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";
import { recordFields } from "./metrics.js";

const nested = (depth: number, text = "<p>x") => "{".repeat(depth) + text + "}".repeat(depth);

test.each([1, 16, 256])("renders records at nesting depth %i with ports", (depth) => {
  const layout = layoutGraph(
    parseDot(`digraph { a [shape=record,label="${nested(depth)}"]; a:p -> b }`)
  );
  expect(layout.nodes[0]!.ports.p).toBeDefined();
  expect(renderSvg(layout)).toContain(">x</text>");
});

test.each(["record", "Mrecord"])("rejects %s nesting beyond the structural limit", (shape) => {
  expect(() =>
    layoutGraph(parseDot(`graph { a [shape=${shape},label="${nested(257)}"] }`))
  ).toThrow(new SyntaxError("Record nesting exceeds 256"));
});

test("checks nesting before entering an unfinished group", () => {
  expect(() => recordFields("{".repeat(257))).toThrow(
    new SyntaxError("Record nesting exceeds 256")
  );
});

test("counts active groups rather than siblings, escaped braces or port text", () => {
  const fields = recordFields(nested(256, String.raw`<a{b}>\{x\}`));
  let children = fields;
  for (let depth = 0; depth < 256; depth++) children = children[0]!.children!;
  expect(children).toEqual([{ label: "{x}", port: "a{b}" }]);
  expect(recordFields(Array.from({ length: 257 }, () => "{x}").join("|"))).toHaveLength(257);
});
