import { expect, test } from "vitest";
import { GeometryBudget } from "./geometry-budget.js";
import { triangulateFace } from "./topology.js";
import type { Face, Mesh } from "./mesh.js";

const cases: { vertices: Mesh["vertices"] }[] = [{ vertices: [
    [0.38166562882444066,9.945218953682733,-1.0452846326765346],
    [1.0452846326765346,9.945218953682733,-1.0452846326765346],
    [1.252762253343517,9.901118224010283,-1.252762253343517],
    [1.6358037153943303,9.759612291606459,-1.9184953236003666],
    [1.413425055184231,9.759612291606459,-1.9184953236003666],
    [1.2879157259738871,9.782190585595353,-1.8122728018795589],
    [0.6274885223131856,9.900997049276825,-1.2533323356430488],
    [0.6229690855058845,9.901810065915042,-1.2495073930873857]
  ] }, { vertices: [
    [9.573172319904476,-10.942149241266941,2], [9.573172319904476,-13.015572578425605,2],
    [11.07960255290906,-13.015572578425605,2], [11.049491764197573,-12.974128633231988,2],
    [11.020625041641493,-12.934396998202544,2], [10.731957816080705,-12.5370806479081,2],
    [10.717245852043476,-12.516831366592637,2], [10.570126211671187,-12.314338553437999,2],
    [10.516691188735509,-12.240791553949368,2], [9.982340959378714,-11.505321559063052,2],
    [9.977388470904874,-11.498505043466315,2], [9.927863586166476,-11.430339887498981,2]
  ] }];

test.each(cases)("triangulates faces with nearly collinear shared boundary points", ({ vertices }) => {
  const mesh: Mesh = { dimension: 3, faces: [], vertices };
  const face = { vertices: mesh.vertices.map((_,i) => i) };
  const generator = triangulateFace(mesh, face, new GeometryBudget({}));
  let triangles: Face[];
  for (;;) { const step = generator.next(); if (step.done) { triangles = step.value; break; } }
  expect(triangles).toHaveLength(vertices.length - 2);
  const edges = new Map<string, number>();
  for (const triangle of [...triangles, { vertices: [...face.vertices].reverse() }]) for (let i=0;i<triangle.vertices.length;i++) {
    const a=triangle.vertices[i]!, b=triangle.vertices[(i+1)%triangle.vertices.length]!, key=`${Math.min(a,b)},${Math.max(a,b)}`;
    edges.set(key,(edges.get(key)??0)+(a<b?1:-1));
  }
  expect([...edges.values()].every(count => count === 0)).toBe(true);
});
