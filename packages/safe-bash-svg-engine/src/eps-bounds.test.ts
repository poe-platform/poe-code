import { expect, test } from "vitest";
import { renderSvgDocument } from "./index.js";
import cases from "./fixtures/eps-bounds.json" with { type: "json" };

// Recorded with rsvg-convert 2.58.0. EPS consumers use these integer point
// bounds, including their nonzero origin, rather than the SVG viewport.
test.each(cases)("keeps native EPS painted bounds: $name", async ({ svg, options, bounds }) => {
  const output = new TextDecoder().decode(await renderSvgDocument(svg, "eps", options));
  expect(output.split("\n").filter(line => line.startsWith("%%BoundingBox:") || line.startsWith("%%PageBoundingBox:")))
    .toEqual([`%%BoundingBox: ${bounds.join(" ")}`, `%%PageBoundingBox: ${bounds.join(" ")}`]);
});

test("preserves PS page sizing for inset artwork", async () => {
  const output = new TextDecoder().decode(await renderSvgDocument(cases[0]!.svg, "ps"));
  expect(output).toContain("%%BoundingBox: 0 0 36 18\n");
  expect(output).toContain("%%PageBoundingBox: 0 0 36 18\n");
  expect(output).toContain("<< /PageSize [36 18] >> setpagedevice");
});

test("unions painted page bounds without adding an empty page origin", async () => {
  const inset = cases.find(item => item.name === "inset")!;
  const shifted = cases.find(item => item.name === "positioned")!;
  const empty = cases.find(item => item.name === "empty")!;
  const output = new TextDecoder().decode(await renderSvgDocument([inset.svg, empty.svg, shifted.svg], "eps"));
  expect(output.split("\n").filter(line => line.startsWith("%%BoundingBox:") || line.startsWith("%%PageBoundingBox:")))
    .toEqual(["%%BoundingBox: 2 2 34 17", "%%PageBoundingBox: 2 2 34 16", "%%PageBoundingBox: 0 18 0 18", "%%PageBoundingBox: 3 12 12 17"]);
});
