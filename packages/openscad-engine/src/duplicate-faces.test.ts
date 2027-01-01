import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import { cross, subtract, type Mesh } from "./mesh.js";
import { GeometryBudget } from "./geometry-budget.js";
import { repairWinding } from "./topology.js";
import native from "./duplicate-faces.native.json" with { type: "json" };

test("does not search for repeated faces in an already closed boundary", () => {
  const mesh: Mesh = {
    dimension: 3,
    vertices: [[0,0,0], [1,0,0], [0,1,0], [0,0,1]],
    faces: [[0,2,1], [0,1,3], [0,3,2], [1,2,3]].map(vertices => ({ vertices })),
  };
  const execution = repairWinding(mesh, new GeometryBudget({ maxOperations: 20 }));
  for (;;) {
    const step = execution.next();
    if (step.done) { expect(step.value).toBe(mesh); break; }
  }
});

test("rejects solid conversion when removing repeated faces leaves an open boundary", () => {
  const mesh: Mesh = {
    dimension: 3,
    vertices: [[0,0,0], [1,0,0], [0,1,0], [0,0,1]],
    faces: [[0,2,1], [0,2,1], [0,1,3], [0,3,2]].map(vertices => ({ vertices })),
  };
  const execution = repairWinding(mesh, new GeometryBudget({}));
  for (;;) {
    const step = execution.next();
    if (step.done) { expect(step.value).toBeUndefined(); break; }
  }
});

test.each(native.cases)("matches native repeated faces: $source", async ({ source, volume, area }) => {
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(volume, 8);
  let actualArea = 0;
  const edges = new Map<string, number>();
  for (const face of mesh.faces) {
    const a = mesh.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      const b = mesh.vertices[face.vertices[i]!]!, c = mesh.vertices[face.vertices[i + 1]!]!;
      actualArea += Math.hypot(...cross(subtract(b, a), subtract(c, a))) / 2;
    }
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  expect(actualArea).toBeCloseTo(area, 8);
  if (source.startsWith("intersection")) expect([...edges.values()].filter(n => n !== 0)).toEqual([]);
});
