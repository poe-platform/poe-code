import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test.each([[15, 10], [5, 100]].flatMap(([angle, length]) => ["", "scale(.01)", "scale(1000)", "color(\"red\") rotate([17,31,43]) scale([2,3,4])"].map(transform => ({ angle: angle!, length: length!, transform }))))("closes a rotated box on a polygon's rounded plane ($angle degrees, length $length, $transform)", async ({ angle, length, transform }) => {
  const source = `
    ${transform} union() {
    translate([-.1,2,0]) rotate([0,-${angle},0]) translate([0,0,-2]) cube([${length}/2,2,2]);
    rotate([-90,0,0]) linear_extrude(8)
      polygon([[-.1,0],[-.1+${length},-${length}*tan(${angle})],[-.1+${length},5],[-.1,5]]);
    }
  `;
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  // The box lies inside the wedge before the polygon's input-grid rounding.
  const multiplier = transform === "scale(.01)" ? 1e-6 : transform === "scale(1000)" ? 1e9 : transform ? 24 : 1;
  const volume = multiplier * 8 * (5 * length + length ** 2 * Math.tan(angle * Math.PI / 180) / 2);
  expect(Math.abs(meshVolume(mesh) - volume) / volume).toBeLessThan(1e-8);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(n => n !== 0)).toEqual([]);
});

test("preserves a positive gap between solids with uncertain crossing vertices", async () => {
  const result = await buildGeometry((await evaluateScad(`
    module shape() {
      translate([-.1,2,0]) rotate([0,-15,0]) translate([0,0,-2]) cube([5,2,2]);
      rotate([-90,0,0]) linear_extrude(8)
        polygon([[-.1,0],[9.9,-10*tan(15)],[9.9,5],[-.1,5]]);
    }
    intersection() {
      union() { shape(); translate([0,8.00001,0]) shape(); }
      translate([-1,8.0000025,-10]) cube([20,.000005,20]);
    }
  `)).scene);
  expect(result?.dimension === 3 && result.faces.length).toBe(0);
});
