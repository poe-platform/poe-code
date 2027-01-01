import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, exportGeometry, renderImage } from "./index.js";
import type { Mesh } from "./mesh.js";

test("generated Boolean boundaries survive structured cloning and JSON serialization", async () => {
  const source = `
    $fn=36;
    module ring(r) { rotate_extrude() translate([r,0]) circle(3.5); }
    color("#8caaff80") union() {
      rotate(90) translate([27,0,0]) hull() ring(12.5);
      intersection() {
        linear_extrude(7,center=true)
          polygon([for(a=[30:60:330])27*[cos(a),sin(a)]]);
        for(a=[30,-90]) rotate(a) translate([27,0,0]) ring(14.499999999999996);
      }
    }
  `;
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  const stl = await exportGeometry(mesh, { format: "stl" });
  const image = await renderImage(mesh, { width: 32, height: 32 });
  for (const copy of [structuredClone(mesh), JSON.parse(JSON.stringify(mesh)) as Mesh]) {
    expect(await exportGeometry(copy, { format: "stl" })).toEqual(stl);
    expect((await renderImage(copy, { width: 32, height: 32 })).pixels).toEqual(image.pixels);
  }
});
