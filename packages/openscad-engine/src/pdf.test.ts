import { expect, test } from "vitest";
import { exportGeometry } from "./export.js";
import type { Region } from "./mesh.js";
import native from "./pdf.native.json" with { type: "json" };
import paintNative from "./pdf-paint.native.json" with { type: "json" };
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";

const profile: Region = { dimension: 2, contours: [
  [[0,0],[40,0],[40,30],[0,30]],
  [[10,10],[10,20],[30,20],[30,10]]
] };

for (const model of paintNative.models) test.each(paintNative.cases)(`matches native PDF painting for ${model.name}: %j`, async ({ fillPaths, strokePaths, ...pdf }) => {
  const region = await buildGeometry((await evaluateScad(model.source)).scene);
  expect(region?.dimension).toBe(2);
  if (region?.dimension !== 2) throw new Error("expected a region");
  expect(region.contours).toHaveLength(2);
  const output = new TextDecoder().decode(await exportGeometry(region, { format: "pdf", pdf: {
    ...pdf, showScale: false, fillColor: "#35A1F0", strokeColor: "tomato"
  } }));
  expect(output).toContain("/Count 1");
  expect(output.match(/\nh\n/g)).toHaveLength(2);
  expect(output.match(/^(?:f\*|B\*)$/gm) ?? []).toHaveLength(fillPaths);
  expect(output.match(/^(?:S|B\*)$/gm) ?? []).toHaveLength(strokePaths);
});

test.each(native.centers)("matches native fractional page centering at $center mm", async ({ center, originX }) => {
  const region: Region = { dimension: 2, contours: [[[center - 1,-1],[center + 1,-1],[center + 1,1],[center - 1,1]]] };
  const output = new TextDecoder().decode(await exportGeometry(region, { format: "pdf", pdf: { showScale: false } }));
  const x = Number(output.match(/\n([\d.-]+) [\d.-]+ m\n/)![1]);
  expect(x).toBeCloseTo((center - 1) * 72 / 25.4 + originX, 7);
});

test.each(native.verticalCenters)("matches native vertical page centering at $center mm", async ({ center, originY }) => {
  const region: Region = { dimension: 2, contours: [[[-1,center - 1],[1,center - 1],[1,center + 1],[-1,center + 1]]] };
  const output = new TextDecoder().decode(await exportGeometry(region, { format: "pdf", pdf: { showScale: false } }));
  const y = Number(output.match(/\n[\d.-]+ ([\d.-]+) m\n/)![1]);
  expect(y).toBeCloseTo((center - 1) * 72 / 25.4 + originY, 7);
});

test.each(native.verticalBounds)("matches native asymmetric vertical bounds $min to $max", async ({ min, max, originY }) => {
  const region: Region = { dimension: 2, contours: [[[0,min],[2,min],[2,max],[0,max]]] };
  const output = new TextDecoder().decode(await exportGeometry(region, { format: "pdf", pdf: { showScale: false } }));
  const y = Number(output.match(/\n[\d.-]+ ([\d.-]+) m\n/)![1]);
  expect(y).toBeCloseTo(min * 72 / 25.4 + originY, 7);
});

test("exports a true-scale A4 vector PDF with native default stroke and rulers", async () => {
  const bytes = await exportGeometry(profile, { format: "pdf" });
  const text = new TextDecoder().decode(bytes);
  expect(text.startsWith("%PDF-1.4\n")).toBe(true);
  // Recorded OpenSCAD 2026.11-RC1: A4, 0.35 mm stroke, unscaled millimeters.
  expect(text).toContain("/MediaBox [0 0 595 842]");
  expect(text).toContain("0.99212598 w");
  expect(text).toContain("241.5 379 m");
  expect(text).toContain("354.88582677 464.03937008 l");
  expect(text).toContain("Scale is to calibrate actual printed dimension");
  expect(text).toContain("30 30 m");
  const xref = Number(text.slice(text.lastIndexOf("startxref\n") + 10).split("\n")[0]);
  expect(text.slice(xref, xref + 5)).toBe("xref\n");
  const lines = text.slice(xref).split("\n"), count = Number(lines[1]!.split(" ")[1]);
  for (let id = 1; id < count; id++) {
    const offset = Number(lines[id + 2]!.slice(0, 10));
    expect(text.slice(offset)).toMatch(new RegExp(`^${id} 0 obj\\n`));
  }
  const stream = text.indexOf("stream\n"), end = text.indexOf("endstream", stream);
  const length = Number(text.slice(0, stream).match(/\/Length (\d+)\s*>>\n$/)![1]);
  expect(end - stream - 7).toBe(length);
});

test("preserves holes, selected paper orientation, colors and Unicode metadata", async () => {
  const output = new TextDecoder().decode(await exportGeometry(profile, { format: "pdf", pdf: {
    paperSize: "a6", orientation: "auto", fill: true, fillColor: "red", stroke: false,
    showScale: false, title: "模型", author: "A (B)"
  } }));
  expect(output).toContain("/MediaBox [0 0 420 298]");
  expect(output).toContain("1 0 0 rg");
  expect(output).toContain("f*\n");
  expect(output).not.toContain("Scale is to calibrate");
  expect(output).toContain("/Title <FEFF6A21578B>");
  expect(output).toContain("/Author <FEFF00410020002800420029>");
  expect(output).not.toContain("/CreationDate");
});

test("clips oversized drawings without silently changing the print scale", async () => {
  const output = new TextDecoder().decode(await exportGeometry({ dimension: 2, contours: [[[0,0],[600,0],[600,800],[0,800]]] }, { format: "pdf", pdf: { showScale: false } }));
  expect(output).toContain("/MediaBox [0 0 595 842]");
  expect(output).toContain("1148.28740157 1555.71653543 l");
});

test("exports optional grid and filename without document metadata", async () => {
  const output = new TextDecoder().decode(await exportGeometry(profile, { format: "pdf", pdf: { showGrid: true, gridSize: 5, showFilename: true, filename: "model.scad", addMetadata: false } }));
  expect(output).toContain("(model.scad) Tj");
  expect(output).not.toContain("/Info");
  expect(output).toContain("0.85 G");
});

test("keeps ruler ticks at ten millimeters independently of grid spacing", async () => {
  const normal = await exportGeometry(profile, { format: "pdf" });
  await expect(exportGeometry(profile, { format: "pdf", pdf: { gridSize: 5 } })).resolves.toEqual(normal);
});

test("bounds PDF bytes, operations, metadata work and cancellation", async () => {
  const bytes = await exportGeometry(profile, { format: "pdf" });
  await expect(exportGeometry(profile, { format: "pdf", maxOutputBytes: bytes.length })).resolves.toEqual(bytes);
  await expect(exportGeometry(profile, { format: "pdf", maxOutputBytes: bytes.length - 1 })).rejects.toThrow("output byte limit");
  await expect(exportGeometry(profile, { format: "pdf", maxOperations: 1 })).rejects.toThrow("operation limit");
  await expect(exportGeometry(profile, { format: "pdf", pdf: { title: "a".repeat(10000) }, maxOperations: 1000 })).rejects.toThrow("operation limit");
  const controller = new AbortController(), reason = new Error("stop PDF");
  const pending = exportGeometry({ dimension: 2, contours: Array.from({ length: 10000 }, () => profile.contours[0]!) }, { format: "pdf", signal: controller.signal });
  controller.abort(reason); await expect(pending).rejects.toBe(reason);
});

test("draws non-ASCII filenames with the bundled font instead of substituting question marks", async () => {
  const output = new TextDecoder().decode(await exportGeometry(profile, { format: "pdf", pdf: { showScale: false, showFilename: true, filename: "café.scad" } }));
  expect(output).not.toContain("(caf?.scad)");
  expect(output).toContain("f*\n");
  expect(output).toContain("/Title <FEFF00630061006600E9002E0073006300610064>");
});

test.each([
  { gridSize: 0 }, { gridSize: NaN }, { strokeWidth: -1 }, { strokeWidth: Infinity },
  { fillColor: "not-a-color" }, { paperSize: "a0" }, { orientation: "diagonal" }
])("rejects invalid PDF options: %j", async pdf => {
  // Runtime callers are not necessarily TypeScript.
  await expect(exportGeometry(profile, { format: "pdf", pdf } as Parameters<typeof exportGeometry>[1])).rejects.toThrow();
});

test("rejects solid PDF exports", async () => {
  await expect(exportGeometry({ dimension: 3, vertices: [], faces: [] }, { format: "pdf" })).rejects.toThrow("pdf export requires 2D geometry");
});
