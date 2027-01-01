import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds } from "./index.js";

test("closes a branching seam between independently clipped and scaled tetrahedra", async () => {
  const source = `
    module part(){polyhedron(
      [[92,26.586,25.035],[44.054,26.691,24.924],[48.804,28.116,23.144],[8,36.541,26.499]],
      [[0,1,2],[0,2,3],[1,0,3],[2,1,3]]);}
    translate([0.7999999999999998,0,0]){
      translate([8,0,0])scale([80/82,1,1])translate([-8,0,0])difference(){
        part();union(){cube([7.999,200,200]);translate([90,0,0])cube(100);}
      }
      translate([-2,0,0])difference(){part();translate([-1,-1,-1])cube([90.999,100,100]);}
    }
  `;
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshBounds(mesh).max).toEqual([90.8, 36.541, 26.499]);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(n => n !== 0)).toEqual([]);
});
