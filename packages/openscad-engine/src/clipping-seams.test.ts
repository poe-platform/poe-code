import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test.each([{
  name: "twisted profile with adjacent near-plane vertices",
  volume: 4731.36301327623,
  source: `$fn=90;
    module ring(r,w){difference(){circle(r+w/2);circle(r-w/2);}}
    linear_extrude(.9)ring(8.2,6.4);
    linear_extrude(66,twist=60,slices=15){
      ring(11.4,.8);
      intersection(){
        ring(11.4,4.2);
        for(a=[.01:120:360],o=[0,1])
          rotate(a+o*60)translate([11.4*(o+.5),0])square([11.4,1],center=true);
      }
    }`
}, {
  name: "threaded sleeve with isolated near-plane vertices",
  volume: 11826.208947376224,
  source: `$fn=100;
    profile=[[7.73,.44],[8.13,.04],[8.14,.04],[8.14,1.36],[8.13,1.36],[7.73,.96]];
    n=len(profile); rings=200;
    rotate_extrude()polygon([[8.13,.3],[8.43,0],[9.57,0],[9.87,.3],[9.87,119.7],[9.57,120],[8.43,120],[8.13,119.7]]);
    polyhedron([for(i=[0:rings],p=profile)[p.x*cos(i*360/$fn),p.x*sin(i*360/$fn),98+p.y+2*i/$fn]],
      concat([[for(k=[0:n-1]) k]],
        [for(i=[0:rings-1],k=[0:n-1])[i*n+k,(i+1)*n+k,(i+1)*n+(k+1)%n,i*n+(k+1)%n]],
        [[for(k=[n-1:-1:0]) rings*n+k]]));`
}])("keeps $name closed", async ({ source, volume }) => {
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
  expect(Math.abs(meshVolume(mesh) / volume - 1)).toBeLessThan(1e-4);
});
