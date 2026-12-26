import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";
import cases from "./fixtures/eps-bounds.json" with { type: "json" };
import opacityCases from "./fixtures/eps-opacity.json" with { type: "json" };

// librsvg 2.58.0 / Cairo 1.18.0 headers and independent Ghostscript 10.02.1
// png16m -r96 -dEPSCrop dimensions. No native subprocess is needed in this suite.
test.each(opacityCases)("keeps native EPS opacity bounds and import size: $name", async ({ svg, options, bounds, crop }) => {
  const output = new TextDecoder().decode(await renderSvgDocument(svg, "eps", options));
  const headers = output.split("\n").filter(line => line.startsWith("%%BoundingBox:") || line.startsWith("%%PageBoundingBox:"));
  expect(headers).toEqual([`%%BoundingBox: ${bounds.join(" ")}`, `%%PageBoundingBox: ${bounds.join(" ")}`]);
  if (crop) {
    const actual = headers[0]!.split(" ").slice(1).map(Number);
    expect([Math.round((actual[2]! - actual[0]!) * 96 / 72), Math.round((actual[3]! - actual[1]!) * 96 / 72)]).toEqual(crop);
  }
  expect(output).toMatch(/^%!PS-Adobe-3.0 EPSF-3.0\n/);
  expect(output).toContain("grestore\nshowpage\n");
});

test.each([
  '<g opacity="0.5"/>',
  '<rect width="20" height="20" fill="none" opacity="0.5"/>',
  '<rect width="20" height="20" visibility="hidden" opacity="0.5"/>',
  '<g opacity="0"><rect width="20" height="20" opacity="0.5"/></g>',
  '<defs><rect width="20" height="20" opacity="0.5"/></defs>',
  '<rect x="90" width="20" height="20" opacity="0.5"/>'
])("ignores unpainted opacity beside opaque artwork: %s", async body => {
  const svg = `<svg width="80" height="60">${body}<rect x="10" y="10" width="60" height="40"/></svg>`;
  const output = new TextDecoder().decode(await renderSvgDocument(svg, "eps"));
  expect(output.split("\n").find(line => line.startsWith("%%BoundingBox:"))).toBe("%%BoundingBox: 7 7 53 38");
});

test("resolves CSS opacity and preserves positioned PS/SVG pixels", async () => {
  const svg = '<svg width="80" height="60"><style>.translucent { opacity:0.5 }</style><g class="translucent"><rect x="10" y="10" width="60" height="40" fill="red"/></g></svg>';
  const options = { pageWidth: "120", pageHeight: "100", left: "20", top: "10" };
  const eps = new TextDecoder().decode(await renderSvgDocument(svg, "eps", options));
  expect(eps).toContain("%%BoundingBox: 15 22 76 68\n");
  const ps = new TextDecoder().decode(await renderSvgDocument(svg, "ps", options));
  expect(ps).toContain("%%BoundingBox: 0 0 90 75\n");
  expect(ps).toContain("<< /PageSize [90 75] >> setpagedevice");
  // Bounds must not translate or resize the actual PostScript image.
  expect(eps.slice(eps.indexOf("gsave\n"))).toBe(ps.slice(ps.indexOf("gsave\n")));
  const exported = new TextDecoder().decode(await renderSvgDocument(svg, "svg", options));
  const png = decodePng(await renderSvgDocument(exported, "png"));
  expect([png.width, png.height]).toEqual([120, 100]);
  expect([...png.data.slice((20 * 120 + 30) * 4, (20 * 120 + 30) * 4 + 4)]).toEqual([255, 0, 0, 128]);
  expect([...png.data.slice(0, 4)]).toEqual([0, 0, 0, 0]);
});

test("keeps opacity bounds subject to byte, pixel, allocation and cancellation limits", async () => {
  const svg = opacityCases[1]!.svg;
  await expect(renderSvgDocument(svg, "eps", { maxInputBytes: 1 })).rejects.toThrow("input byte limit");
  await expect(renderSvgDocument(svg, "eps", { maxPixels: 1 })).rejects.toThrow("pixel limit");
  const reason = new Error("allocation denied");
  await expect(renderSvgDocument(svg, "eps", { onAllocation() { throw reason; } })).rejects.toBe(reason);
  await expect(renderSvgDocument(svg, "eps", { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
});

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
