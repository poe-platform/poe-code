import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test("bounds spatial plane selection when engraving curved letters", async () => {
  const scene = (await evaluateScad(`difference(){
    cube([80,20,3]);
    translate([1,1,2])linear_extrude(2)text("B8",size=12);
  }`)).scene;
  const mesh = await buildGeometry(scene, { maxOperations: 650_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(4705.7402018244165, 6);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(n => n !== 0)).toEqual([]);
});
