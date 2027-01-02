import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test("bounds the work for a concave profile swept against a curved kernel", async () => {
  const { scene } = await evaluateScad(`
    $fn=40;
    linear_extrude(2) difference() {
      minkowski() {
        difference() {
          circle(11);
          translate([22/1.5,0]) circle(9);
          translate([-22/1.5,0]) circle(9);
          translate([0,22/1.5]) circle(9);
          translate([0,-22/1.5]) circle(9);
        }
        circle(1);
      }
      circle(4);
      rotate(45) translate([9.5,0]) circle(1.65);
      rotate(225) translate([9.5,0]) circle(1.65);
      rotate(135) translate([8,0]) circle(1.65);
      rotate(315) translate([8,0]) circle(1.65);
    }
  `);
  const mesh = await buildGeometry(scene, { maxOperations: 1_000_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid mount");
  // Recorded native OpenSCAD result for the softmount profile with 40 facets.
  expect(meshVolume(mesh)).toBeCloseTo(347.8863808866952, 6);
});
