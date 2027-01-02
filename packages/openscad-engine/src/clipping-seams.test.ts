import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test("keeps a twisted profile closed when a cut grazes two adjacent vertices", async () => {
  const source = `$fn=90;
    module ring(r,w){difference(){circle(r+w/2);circle(r-w/2);}}
    linear_extrude(.9)ring(8.2,6.4);
    linear_extrude(66,twist=60,slices=15){
      ring(11.4,.8);
      intersection(){
        ring(11.4,4.2);
        for(a=[.01:120:360],o=[0,1])
          rotate(a+o*60)translate([11.4*(o+.5),0])square([11.4,1],center=true);
      }
    }`;
  const mesh = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 100_000_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(balance => balance !== 0)).toEqual([]);
  // OpenSCAD 2026.11-RC1 OFF export, recorded with this same source.
  expect(Math.abs(meshVolume(mesh) / 4731.36301327623 - 1)).toBeLessThan(1e-4);
});
