import { expect, test } from "vitest";
import { GeometryBudget } from "./geometry-budget.js";
import type { Mesh } from "./mesh.js";
import { conformMesh } from "./topology.js";

test.each([16, 64, 256])("repairs one solid seam beside %i intact components within a linear work allowance", count => {
  const mesh: Mesh = {
    dimension: 3, closed: true,
    vertices: [[0,0,0], [1,0,0], [0,1,0], [0,0,1], [0.25,0,0]],
    faces: [[0,2,1], [0,4,1,3], [0,3,2], [1,2,3]].map(vertices => ({ vertices }))
  };
  for (let i = 0; i < count; i++) {
    const base = mesh.vertices.length, x = 3 * (i + 1);
    mesh.vertices.push([x,0,0], [x+1,0,0], [x,1,0], [x,0,1]);
    for (const face of [[0,2,1], [0,1,3], [0,3,2], [1,2,3]]) mesh.faces.push({ vertices: face.map(index => base + index) });
  }
  const saved = structuredClone(mesh);
  const running = conformMesh(mesh, new GeometryBudget({ maxOperations: 85 * count + 180 }));
  let result = running.next();
  while (!result.done) result = running.next();
  expect(result.value.vertices).toEqual(saved.vertices);
  expect(result.value.faces[0]!.vertices).toEqual([0,2,1,4]);
  expect(result.value.faces.slice(1)).toEqual(saved.faces.slice(1));
  const balances = new Map<string, number>();
  for (const face of result.value.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a,b)},${Math.max(a,b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].every(value => value === 0)).toBe(true);
  expect(mesh).toEqual(saved);
});
