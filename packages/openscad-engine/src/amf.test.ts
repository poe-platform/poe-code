import { expect, test, vi } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { exportGeometry } from "./export.js";
import { meshBounds, meshVolume } from "./mesh.js";
import { GeometryBudget } from "./geometry-budget.js";
import { writeZip } from "./zip.js";
import fixtures from "./amf.native.json" with { type: "json" };
import encodings from "./amf-encoding.native.json" with { type: "json" };

const encoder = new TextEncoder();
const cube = fixtures.cases[0]!.xml!;

function archive(parts: Record<string, string>): Uint8Array {
  const generator = writeZip(new Map(Object.entries(parts).map(([name, xml]) => [name, encoder.encode(xml)])), 100_000, new GeometryBudget({}));
  for (;;) { const next = generator.next(); if (next.done) return next.value; }
}

test.each(fixtures.cases)("imports legacy AMF geometry: $name", async fixture => {
  const bytes = fixture.archive ? Uint8Array.from(atob(fixture.archive), c => c.charCodeAt(0)) : encoder.encode(fixture.xml);
  const scene = (await evaluateScad('import("model.amf");')).scene;
  const diagnostics: unknown[] = [];
  const model = await buildGeometry(scene, { readFile: async () => bytes, onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  expect(diagnostics).toEqual([]);
  if (model?.dimension !== 3) throw new Error("Expected AMF solid");
  expect(meshBounds(model)).toEqual(fixture.bounds);
  expect(meshVolume(model)).toBeCloseTo(fixture.volume, 8);
  expect(model.faces).toHaveLength(fixture.faces);
  expect(model.faces.every(face => face.color === undefined)).toBe(true);
});

test.each(encodings.cases)("decodes AMF geometry: $name", async fixture => {
  const bytes = Uint8Array.from(atob(fixture.bytes), c => c.charCodeAt(0));
  const original = bytes.slice();
  const scene = (await evaluateScad(fixture.source)).scene;
  const model = await buildGeometry(scene, { readFile: async () => bytes });
  if (model?.dimension !== 3) throw new Error("Expected AMF solid");
  expect(meshBounds(model)).toEqual(fixture.bounds);
  expect(meshVolume(model)).toBeCloseTo(fixture.volume, 8);
  expect(model.vertices).toHaveLength(4);
  expect(model.faces).toHaveLength(4);
  const edges = model.faces.flatMap(face => face.vertices.map((a, i) => [a, face.vertices[(i + 1) % face.vertices.length]!]));
  for (const [a, b] of edges) expect(edges.filter(([c, d]) => c === b && d === a)).toHaveLength(1);
  expect(bytes).toEqual(original);
});

test("round trips the engine's AMF export", async () => {
  const original = await buildGeometry((await evaluateScad('difference(){cube([10,8,6]);translate([2,2,-1])cube([6,4,8]);}')).scene);
  if (!original) throw new Error("Expected solid");
  const bytes = await exportGeometry(original, { format: "amf" });
  const model = await buildGeometry((await evaluateScad('import("part.AMF");')).scene, { readFile: async () => bytes });
  if (model?.dimension !== 3) throw new Error("Expected AMF solid");
  expect(meshBounds(model)).toEqual({ min: [0,0,0], max: [10,8,6] });
  expect(meshVolume(model)).toBeCloseTo(336, 8);
});

test("selects an AMF archive member by the input basename", async () => {
  const readFile = vi.fn(async () => archive({ "part.amf": cube, "other.xml": "<amf/>" }));
  const scene = (await evaluateScad('import("assets/part.amf");', { filename: "/models/main.scad" })).scene;
  const model = await buildGeometry(scene, { readFile });
  expect(readFile).toHaveBeenCalledWith("/models/assets/part.amf");
  if (model?.dimension !== 3) throw new Error("Expected AMF solid");
  expect(meshVolume(model)).toBeCloseTo(1000, 8);
});

test.each([
  { parts: {}, name: "empty" },
  { parts: { "one.amf": cube, "two.amf": cube }, name: "ambiguous" }
])("rejects $name AMF archives", async ({ parts }) => {
  const scene = (await evaluateScad('import("part.amf");')).scene;
  await expect(buildGeometry(scene, { readFile: async () => archive(parts) })).rejects.toThrow("AMF archive");
});

test("shares AMF archive reads and cumulative decompressed byte accounting", async () => {
  const bytes = archive({ "model.amf": cube });
  const readFile = vi.fn(async () => bytes);
  const scene = (await evaluateScad('import("model.amf");translate([20,0,0])import("model.amf");')).scene;
  const model = await buildGeometry(scene, { readFile, maxAssetBytes: bytes.length + encoder.encode(cube).length, maxAssetFiles: 1 });
  expect(readFile).toHaveBeenCalledTimes(1);
  if (model?.dimension !== 3) throw new Error("Expected AMF solid");
  expect(meshVolume(model)).toBeCloseTo(2000, 8);
  await expect(buildGeometry(scene, { readFile, maxAssetBytes: bytes.length + encoder.encode(cube).length - 1 })).rejects.toThrow("asset byte limit");
});

test.each([
  { xml: '<model/>', message: "invalid AMF document" },
  { xml: '<amf><object></amf>', message: "Mismatched XML" },
  { xml: cube.replace('<x>-5</x>', '<x>Infinity</x>'), message: "invalid numeric AMF" },
  { xml: cube.replace('<v1>0</v1>', '<v1>900</v1>'), message: "AMF triangle index" },
  { xml: cube.replace('<v1>0</v1>', '<v1>-1</v1>'), message: "AMF triangle index" },
  { xml: cube.replace('<v1>0</v1>', '<v1>1.5</v1>'), message: "AMF triangle index" },
  { xml: cube.replace('<v1>0</v1>', ''), message: "AMF triangle index" },
  { xml: cube.replace('<v1>0</v1>', '<v1/>'), message: "AMF triangle index" }
])("rejects malformed AMF data: $message", async ({ xml, message }) => {
  const scene = (await evaluateScad('import("model.amf");')).scene;
  await expect(buildGeometry(scene, { readFile: async () => encoder.encode(xml) })).rejects.toThrow(message);
});

test.each([
  { maxOperations: 100, message: "operation limit" },
  { maxVertices: 5, message: "vertex limit" },
  { maxFaces: 5, message: "face limit" }
])("bounds AMF geometry: $message", async ({ message, ...limits }) => {
  const scene = (await evaluateScad('import("model.amf");')).scene;
  await expect(buildGeometry(scene, { readFile: async () => encoder.encode(cube), ...limits })).rejects.toThrow(message);
});

test("cancels AMF parsing cooperatively with the original reason", async () => {
  const scene = (await evaluateScad('import("model.amf");')).scene;
  const controller = new AbortController(), reason = new Error("AMF cancelled");
  const bytes = encoder.encode(cube.replace('</amf>', '<metadata>' + 'x'.repeat(20_000) + '</metadata></amf>'));
  const pending = buildGeometry(scene, { readFile: async () => bytes, signal: controller.signal });
  setTimeout(() => controller.abort(reason), 0);
  await expect(pending).rejects.toBe(reason);
});
