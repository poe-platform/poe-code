import { expect, test } from "vitest";
import { exportGeometry } from "./export.js";
import type { Mesh } from "./mesh.js";

test("omits triangles collapsed by binary STL precision before admitting output bytes", async () => {
  const mesh: Mesh = { dimension: 3, vertices: [[1,1,0],[2,1,0],[1,1+1e-9,0],[1,2,0]], faces: [{ vertices: [0,1,2] },{ vertices: [0,1,3] }] };
  const bytes = await exportGeometry(mesh, { format: "stl", maxOutputBytes: 134 });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(bytes).toHaveLength(134); expect(view.getUint32(80, true)).toBe(1);
  expect([0,1,2].map(axis => view.getFloat32(84 + axis * 4, true))).toEqual([0,0,1]);
  expect(view.getFloat32(84 + 12 + 24 + 4, true)).toBe(2);
  expect(mesh.vertices[2]![1]).toBe(1+1e-9);
  const ascii = new TextDecoder().decode(await exportGeometry(mesh, { format: "asciistl" }));
  expect(ascii.split("facet normal")).toHaveLength(3);
  expect(ascii).toContain("1.000000001");
});

test("calculates binary STL normals from the coordinates actually written", async () => {
  const mesh: Mesh = { dimension: 3, vertices: [[1,1,1],[1+1e-7,1,1],[1,1+1e-7,1+1.4e-7]], faces: [{ vertices: [0,1,2] }] };
  const bytes = await exportGeometry(mesh, { format: "stl" }), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(80, true)).toBe(1);
  expect(view.getFloat32(84, true)).toBe(0);
  expect(view.getFloat32(88, true)).toBeCloseTo(-Math.SQRT1_2, 7);
  expect(view.getFloat32(92, true)).toBeCloseTo(Math.SQRT1_2, 7);
});

test.each([Infinity, NaN, 1e100, -1e100])("rejects a coordinate outside finite binary STL precision: %s", coordinate => {
  const mesh: Mesh = { dimension: 3, vertices: [[0,0,0],[coordinate,0,0],[0,1,0]], faces: [{ vertices: [0,1,2] }] };
  return expect(exportGeometry(mesh, { format: "stl" })).rejects.toThrow("non-finite binary STL coordinate");
});

test("charges binary STL coordinate storage against the vertex budget", () => {
  const mesh: Mesh = { dimension: 3, vertices: [[0,0,0],[1,0,0],[0,1,0]], faces: [{ vertices: [0,1,2] }] };
  return expect(exportGeometry(mesh, { format: "stl", maxVertices: 2 })).rejects.toThrow("geometry vertex limit exceeded");
});
