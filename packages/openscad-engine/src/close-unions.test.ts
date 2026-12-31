import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

for (const operation of ["union", "difference", "intersection"] as const) {
  test.each([[3, 8], [4, 12], [6, 63]] as const)(`${operation} preserves cavities in %i nearly touching cells with %i sides`, async (count, sides) => {
    const end = 2 + (count - 0.5) * 0.1;
    const row = (stud: boolean): string => `for(x=[2:0.1:${end}])translate([200*(x-2),${stud ? 20 : 0},0])${stud ? "union" : "difference"}(){cube([20,20,1]);translate([10,10,0])cylinder(r=x/2,h=${stud ? 10 : 1},$fn=${sides});}`;
    const body = `union(){${row(true)}${row(false)}}`;
    const source = operation === "union" ? body : `${operation}(){${body}translate([-1,-1,${operation === "intersection" ? 0.5 : -1}])cube([200,100,1.5]);}`;
    const mesh = await buildGeometry((await evaluateScad(source)).scene);
    if (mesh?.dimension !== 3) throw new Error("Expected a solid");
    let area = 0;
    for (let i = 0; i < count; i++) area += ((2 + 0.1 * i) / 2) ** 2 * sides * Math.sin(2 * Math.PI / sides) / 2;
    // Two slabs per cell, with nine units of stud above the slab and one
    // unit of matching hole removed. Tiny gaps cannot change their volume.
    const expected = operation === "union" ? 800 * count + 8 * area
      : 400 * count + (operation === "difference" ? 8.5 : 0.5) * area;
    expect(meshVolume(mesh)).toBeCloseTo(expected, 5);
    const edges = new Map<string, number>();
    for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
    expect([...edges.values()].every(balance => balance === 0)).toBe(true);
  });
}
