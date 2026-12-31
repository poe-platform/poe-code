import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { exportGeometry } from "./export.js";
import { meshBounds, meshVolume, type Mesh, type Vec3 } from "./mesh.js";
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
