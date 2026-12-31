import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test.each([0, 0.5, 1, 2])("retains convexity for a straight extrusion with uniform scale %s", async scale => {
  const scene = (await evaluateScad(`linear_extrude(height=4,scale=${scale},v=[1,0,2])translate([3,1])square([2,3]);`)).scene;
  const geometry = await buildGeometry(scene);
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  expect(geometry.convex).toBe(true);
  expect(meshVolume(geometry)).toBeCloseTo(24 * (1 + scale + scale * scale) / 3 * 2 / Math.sqrt(5), 8);
});

test.each([
  "linear_extrude(4,twist=30,slices=2)square([2,3]);",
  "linear_extrude(4,scale=[1,2])circle(3,$fn=12);",
  "linear_extrude(4)difference(){square(3);translate([1,1])square(1);}",
  "linear_extrude(4)union(){square(1);translate([2,0])square(1);}",
  "linear_extrude(4)polygon([[0,0],[3,0],[3,1],[1,1],[1,3],[0,3]]);"
])("keeps general extrusion classification for %s", async source => {
  const geometry = await buildGeometry((await evaluateScad(source)).scene);
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  expect(geometry.convex).not.toBe(true);
});

test("clips a finely sampled straight extrusion within bounded work", async () => {
  const n = 64;
  const scene = (await evaluateScad(`difference(){linear_extrude(4)circle(10,$fn=${n});translate([2,0,-1])cylinder(r=8,h=6,$fn=${n});}`)).scene;
  const geometry = await buildGeometry(scene, { maxOperations: 210_000 });
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(geometry)).toBeCloseTo(144 * n / 2 * Math.sin(2 * Math.PI / n), 5);
});
