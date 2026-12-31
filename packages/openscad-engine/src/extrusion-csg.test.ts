import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume } from "./index.js";

test.each(["[0,0,0]", "[17,31,43]"])("clips collinear cap boundaries after rotation %s", async rotation => {
  const scene = (await evaluateScad(`difference(){rotate(${rotation})cylinder(h=0.9,d=15,$fn=20);rotate(${rotation})linear_extrude(3.6,center=true)text("10",size=8,halign="center",valign="center");}`)).scene;
  const result = await buildGeometry(scene, { maxOperations: 1_000_000 });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  // Native OpenSCAD OFF export of the unrotated model.
  expect(meshVolume(result)).toBeCloseTo(130.12346739046515, 3);
  const edges = new Map<string, number[]>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = a < b ? `${a},${b}` : `${b},${a}`;
    const directions = edges.get(key) ?? []; directions.push(a < b ? 1 : -1); edges.set(key, directions);
  }
  for (const directions of edges.values()) expect(directions.sort()).toEqual([-1, 1]);
});
