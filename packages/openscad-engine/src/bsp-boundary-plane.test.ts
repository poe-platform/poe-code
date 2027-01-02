import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";

test("does not classify an entire separated face from a vertex on an extended plane", async () => {
  const scene = await evaluateScad(`$fn=96;
    module corner(){polygon(concat([[-1.5,.01]],
      [for(a=[0:3.75:90])[-1.5+1.5*sin(a),-1.5+1.5*cos(a)]], [[.01,-1.5],[.01,.01]]));}
    module curve(a,rounded){translate([236.02730400576002,0,0])scale([1,-1,1])
      rotate_extrude(angle=a)translate([-236.02730400576002,0])difference(){
        square([40,12],center=true);
        if(rounded){translate([-20,6])mirror([1,0])corner();
          translate([-20,-6])mirror([1,1])corner();translate([20,-6])mirror([0,1])corner();}}}
    curve(17.771230910382936,true);
    translate([22.5,144.00072,0])rotate([0,0,180])curve(17.761230910382935,false);`);
  const mesh = await buildGeometry(scene.scene, { maxOperations: 1_000_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected joined curved solids");
  // Recorded OpenSCAD 2026.11-RC1 OFF volume; exact bounds follow the input.
  expect(Math.abs(meshVolume(mesh) / 70085.8835516969 - 1)).toBeLessThan(1e-5);
  expect(meshBounds(mesh)).toEqual({ min: [-20, 0, -6], max: [42.5, 144.00072, 6] });
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(count => count !== 0)).toEqual([]);
});
