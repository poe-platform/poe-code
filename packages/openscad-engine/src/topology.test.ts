import { expect, test } from "vitest";
import { GeometryBudget } from "./geometry-budget.js";
import { triangulateFace } from "./topology.js";
import type { Face, Mesh } from "./mesh.js";

test("triangulates faces with nearly collinear shared boundary points", () => {
  const mesh: Mesh = { dimension: 3, faces: [], vertices: [
    [0.38166562882444066,9.945218953682733,-1.0452846326765346],
    [1.0452846326765346,9.945218953682733,-1.0452846326765346],
    [1.252762253343517,9.901118224010283,-1.252762253343517],
    [1.6358037153943303,9.759612291606459,-1.9184953236003666],
    [1.413425055184231,9.759612291606459,-1.9184953236003666],
    [1.2879157259738871,9.782190585595353,-1.8122728018795589],
    [0.6274885223131856,9.900997049276825,-1.2533323356430488],
    [0.6229690855058845,9.901810065915042,-1.2495073930873857]
  ] };
  const face = { vertices: mesh.vertices.map((_,i) => i) };
  const generator = triangulateFace(mesh, face, new GeometryBudget({}));
  let triangles: Face[];
  for (;;) { const step = generator.next(); if (step.done) { triangles = step.value; break; } }
  expect(triangles).toHaveLength(6);
  const edges = new Map<string, number>();
  for (const triangle of [...triangles, { vertices: [...face.vertices].reverse() }]) for (let i=0;i<triangle.vertices.length;i++) {
    const a=triangle.vertices[i]!, b=triangle.vertices[(i+1)%triangle.vertices.length]!, key=`${Math.min(a,b)},${Math.max(a,b)}`;
    edges.set(key,(edges.get(key)??0)+(a<b?1:-1));
  }
  expect([...edges.values()].every(count => count === 0)).toBe(true);
});
