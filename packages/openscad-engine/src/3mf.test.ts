import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { meshBounds, meshVolume } from "./mesh.js";
import { exportGeometry } from "./export.js";
import { readZip, writeZip } from "./zip.js";
import { parseXml, type XmlElement } from "./xml.js";
import { GeometryBudget } from "./geometry-budget.js";
import fixtures from "./3mf.native.json" with { type: "json" };

test.each(fixtures.cases)("imports native 3MF geometry: $name", async fixture => {
  const bytes = Uint8Array.from(atob(fixture.archive), c => c.charCodeAt(0));
  const scene = (await evaluateScad('import("model.3mf");')).scene;
  const model = await buildGeometry(scene, { readFile: async () => bytes });
  if (model?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshBounds(model)).toEqual(fixture.bounds);
  expect(meshVolume(model)).toBeCloseTo(fixture.volume, 8);
  expect(model.faces.every(face => face.color?.join() === "1,0,0,1")).toBe(true);
});

test("bounds decompressed 3MF data before allocating its declared size", async () => {
  const bytes = Uint8Array.from(atob(fixtures.cases[0]!.archive), c => c.charCodeAt(0));
  const scene = (await evaluateScad('import("model.3mf");')).scene;
  await expect(buildGeometry(scene, { readFile: async () => bytes, maxAssetBytes: bytes.length + 100 })).rejects.toThrow("asset byte limit");
});

test("rejects damaged 3MF checksums and truncated containers", async () => {
  const bytes = Uint8Array.from(atob(fixtures.cases[0]!.archive), c => c.charCodeAt(0));
  const scene = (await evaluateScad('import("model.3mf");')).scene;
  const damaged = bytes.slice(), view = new DataView(damaged.buffer);
  for (let offset = 0; offset + 46 <= damaged.length; offset++) {
    if (view.getUint32(offset, true) !== 0x02014b50) continue;
    view.setUint32(offset + 16, 0, true); break;
  }
  await expect(buildGeometry(scene, { readFile: async () => damaged })).rejects.toThrow("checksum mismatch");
  await expect(buildGeometry(scene, { readFile: async () => bytes.slice(0, -12) })).rejects.toThrow("ZIP directory");
});

test("exports a self-contained 3MF package with colored geometry", async () => {
  const original = await buildGeometry((await evaluateScad('color("red")cube([2,3,4]);')).scene);
  if (!original) throw new Error("Expected a model");
  const bytes = await exportGeometry(original, { format: "3mf" });
  expect([...bytes.slice(0, 4)]).toEqual([80,75,3,4]);
  const model = await buildGeometry((await evaluateScad('import("model.3mf");')).scene, { readFile: async () => bytes });
  if (model?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshBounds(model)).toEqual({ min: [0,0,0], max: [2,3,4] });
  expect(meshVolume(model)).toBeCloseTo(24, 8);
  expect(model.faces.every(face => face.color?.join() === "1,0,0,1")).toBe(true);
  await expect(exportGeometry(original, { format: "3mf", maxOutputBytes: bytes.length - 1 })).rejects.toThrow("output byte limit");
});

test.each([
  { name: "uniform red", source: 'color("red") cube([2,3,4]);', colors: ["#ff0000ff"] },
  { name: "red and blue", source: 'color("red") cube([2,3,4]); translate([5,0,0]) color("blue") cube([2,3,4]);', colors: ["#ff0000ff", "#0000ffff"] }
])("exports object material defaults and triangle colors: $name", async ({ source, colors }) => {
  const original = await buildGeometry((await evaluateScad(source)).scene);
  if (!original) throw new Error("Expected a model");
  const bytes = await exportGeometry(original, { format: "3mf" });
  const budget = new GeometryBudget({});
  const archive = await readZip(bytes, 100_000, budget);
  const xml = parseXml(new TextDecoder().decode(archive.get("3D/3dmodel.model")!), budget);
  let document: XmlElement;
  for (;;) { const step = xml.next(); if (step.done) { document = step.value; break; } }
  const resources = document.children.find(element => element.name === "resources")!;
  const object = resources.children.find(element => element.name === "object")!;
  const materials = resources.children.find(element => element.name === "basematerials")!;
  expect(object.attributes.pid).toBe(materials.attributes.id);
  expect(object.attributes.pindex).toBe("0");
  expect(materials.children[Number(object.attributes.pindex)]!.attributes.displaycolor).toBe("#ff0000ff");
  expect(materials.children.map(element => element.attributes.displaycolor)).toEqual(colors);
  const mesh = object.children.find(element => element.name === "mesh")!;
  const vertices = mesh.children.find(element => element.name === "vertices")!.children;
  const triangles = mesh.children.find(element => element.name === "triangles")!.children;
  expect(triangles).toHaveLength(12 * colors.length);
  const counts = new Map<string, number>();
  for (const { attributes } of triangles) {
    expect(attributes.pid).toBe(materials.attributes.id);
    const color = materials.children[Number(attributes.p1)]!.attributes.displaycolor!;
    const x = [attributes.v1, attributes.v2, attributes.v3]
      .reduce((sum, vertex) => sum + Number(vertices[Number(vertex)]!.attributes.x), 0) / 3;
    expect(color).toBe(x < 5 ? "#ff0000ff" : "#0000ffff");
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  expect([...counts]).toEqual(colors.map(color => [color, 12]));
});

test.each([
  { resource: '<object id="1"><components><component objectid="1"/></components></object>', message: "recursive 3MF" },
  { resource: '<object id="1"><components><component objectid="2"/></components></object>', message: "reference is missing" },
  { resource: '<object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>', message: "index out of bounds" }
])("rejects malformed 3MF geometry: $message", async ({ resource, message }) => {
  const encoder = new TextEncoder(), files = new Map([
    ["_rels/.rels", encoder.encode('<Relationships><Relationship Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" Target="/3D/part.model"/></Relationships>')],
    ["3D/part.model", encoder.encode(`<model><resources>${resource}</resources><build><item objectid="1"/></build></model>`)]
  ]);
  const archive = writeZip(files, 10000, new GeometryBudget({})); let bytes: Uint8Array;
  for (;;) { const step = archive.next(); if (step.done) { bytes = step.value; break; } }
  const scene = (await evaluateScad('import("model.3mf");')).scene;
  await expect(buildGeometry(scene, { readFile: async () => bytes })).rejects.toThrow(message);
});
