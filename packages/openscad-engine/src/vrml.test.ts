import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { exportGeometry } from "./export.js";
import { cross, subtract, meshBounds, meshVolume, type Mesh, type Vec3 } from "./mesh.js";
import fixtures from "./vrml.native.json" with { type: "json" };

// Read the numeric IndexedFaceSet fields in recorded native exports.
function field(source: string, name: string): number[] {
  const start = source.indexOf(name);
  if (start < 0) return [];
  const open = source.indexOf("[", start), close = source.indexOf("]", open);
  return source.slice(open + 1, close).replace(/#[^\n]*/g, "").trim().split(/[\s,]+/).filter(Boolean).map(Number);
}

function readMesh(source: string): Mesh {
  const points = field(source, "point"), vertices: Vec3[] = [], faces: Mesh["faces"] = [];
  for (let i = 0; i < points.length; i += 3) vertices.push([points[i]!, points[i + 1]!, points[i + 2]!]);
  let face: number[] = [];
  for (const index of field(source, "coordIndex")) {
    if (index === -1) { faces.push({ vertices: face }); face = []; }
    else face.push(index);
  }
  return { dimension: 3, vertices, faces };
}

test.each(fixtures.cases)("exports native VRML bounds, volume and face colors: $name", async fixture => {
  const geometry = await buildGeometry((await evaluateScad(fixture.source)).scene);
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  const output = new TextDecoder().decode(await exportGeometry(geometry, { format: "wrl" }));
  expect(output.startsWith("#VRML V2.0 utf8\n")).toBe(true);
  expect(output).toContain("geometry IndexedFaceSet");
  expect(output).toContain("diffuseColor 0.97647 0.843137 0.172549");
  expect(output).not.toContain("transparency");
  const mesh = readMesh(output), reference = readMesh(fixture.wrl);
  expect(meshBounds(mesh)).toEqual(meshBounds(reference));
  expect(meshVolume(mesh)).toBeCloseTo(meshVolume(reference), 10);
  expect(mesh.faces).toHaveLength(12 * (fixture.name === "colors" ? 2 : 1));
  const colors = field(output, "color Color"), indexes = field(output, "colorIndex");
  if (fixture.name === "colors") {
    expect(output).toContain("colorPerVertex FALSE");
    expect(indexes).toHaveLength(mesh.faces.length);
    for (const [i, face] of mesh.faces.entries()) {
      const x = face.vertices.reduce((sum, vertex) => sum + mesh.vertices[vertex]![0], 0) / 3;
      expect(colors.slice(indexes[i]! * 3, indexes[i]! * 3 + 3)).toEqual(x < 3 ? [1, 0, 0] : [0, 0, 1]);
    }
  } else expect(indexes).toEqual([]);
});

test("retains the default color beside colored faces and ignores alpha", async () => {
  const geometry: Mesh = { dimension: 3, vertices: [[0,0,0],[1,0,0],[0,1,0]], faces: [
    { vertices: [0,1,2], color: [1,0,0,0.2] },
    { vertices: [0,1,2] },
    { vertices: [0,1,2], color: [1,0,0,0.8] }
  ] };
  const output = new TextDecoder().decode(await exportGeometry(geometry, { format: "wrl" }));
  const colors = field(output, "color Color"), indexes = field(output, "colorIndex");
  expect(indexes[0]).toBe(indexes[2]);
  expect(colors.slice(indexes[1]! * 3, indexes[1]! * 3 + 3)).toEqual([0.976471, 0.843137, 0.172549]);
});

function coloredAreas(source: string): Record<string, number> {
  const mesh = readMesh(source), colors = field(source, "color Color"), indexes = field(source, "colorIndex");
  const areas: Record<string, number> = {};
  for (const [i, face] of mesh.faces.entries()) {
    const color = indexes.length ? colors.slice(indexes[i]! * 3, indexes[i]! * 3 + 3) : [249 / 255, 215 / 255, 44 / 255];
    const key = color.map(value => Math.round(value * 255)).join(",");
    const origin = mesh.vertices[face.vertices[0]!]!;
    for (let j = 1; j + 1 < face.vertices.length; j++) {
      const area = Math.hypot(...cross(subtract(mesh.vertices[face.vertices[j]!]!, origin), subtract(mesh.vertices[face.vertices[j + 1]!]!, origin))) / 2;
      areas[key] = (areas[key] ?? 0) + area;
    }
  }
  return areas;
}

test.each(fixtures.differences)("preserves native Cornfield cut surfaces and explicit colors: $name", async fixture => {
  const expected = coloredAreas(fixture.wrl);
  // The through-hole contributes 60 square units; the original surface contributes 136.
  expect(expected).toEqual(fixture.name === "outer" ? { "51,102,153": 196 } : {
    [fixture.name === "solid" || fixture.name === "both" ? "0,0,255" : "249,215,44"]: 136,
    [fixture.name === "cutter" || fixture.name === "both" ? "255,0,0" : "157,203,81"]: 60
  });
  for (const prefix of ["", "render()", "translate([1,-2,3])", "intersection(){translate([-1,-1,-1])cube(10);"]) {
    const geometry = await buildGeometry((await evaluateScad(prefix + fixture.source + (prefix.startsWith("intersection") ? "}" : ""))).scene);
    if (geometry?.dimension !== 3) throw new Error("Expected a solid");
    const original = structuredClone(geometry);
    const output = new TextDecoder().decode(await exportGeometry(geometry, { format: "wrl" }));
    expect(geometry).toEqual(original);
    const mesh = readMesh(output);
    expect(meshVolume(mesh)).toBeCloseTo(84, 10);
    expect(meshBounds(mesh)).toEqual(prefix.startsWith("translate") ? { min: [1,-2,3], max: [5,3,9] } : { min: [0,0,0], max: [4,5,6] });
    const areas = coloredAreas(output);
    expect(Object.keys(areas).sort()).toEqual(Object.keys(expected).sort());
    for (const [color, area] of Object.entries(expected)) expect(areas[color]).toBeCloseTo(area, 10);
  }
});

test("bounds VRML bytes, operations and cancellation", async () => {
  const mesh: Mesh = { dimension: 3, vertices: [[0,0,0],[1,0,0],[0,1,0]], faces: [{ vertices: [0,1,2] }] };
  const output = await exportGeometry(mesh, { format: "wrl" });
  await expect(exportGeometry(mesh, { format: "wrl", maxOutputBytes: output.length })).resolves.toEqual(output);
  await expect(exportGeometry(mesh, { format: "wrl", maxOutputBytes: output.length - 1 })).rejects.toThrow("output byte limit");
  await expect(exportGeometry(mesh, { format: "wrl", maxOperations: 0 })).rejects.toThrow("operation limit");
  const controller = new AbortController(), reason = new Error("Stop VRML export");
  const pending = exportGeometry({ ...mesh, faces: Array.from({ length: 10_000 }, () => mesh.faces[0]!) }, { format: "wrl", signal: controller.signal });
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
});

test("rejects planar VRML exports", async () => {
  await expect(exportGeometry({ dimension: 2, contours: [] }, { format: "wrl" })).rejects.toThrow("wrl export requires 3D geometry");
});
