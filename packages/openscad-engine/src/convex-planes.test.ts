import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test.each(["union", "difference", "intersection"] as const)("bounds %s work for a hull with coplanar cap triangles", async operation => {
  const n = 128;
  const scene = (await evaluateScad(`$fn=${n};${operation}(){hull(){cylinder(r=10,h=4);}translate([2,0,-1])cylinder(r=8,h=6);}`)).scene;
  const geometry = await buildGeometry(scene, { maxOperations: 250_000 });
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  const polygonArea = n / 2 * Math.sin(2 * Math.PI / n);
  const expected = { union: 528, difference: 144, intersection: 256 }[operation] * polygonArea;
  expect(meshVolume(geometry)).toBeCloseTo(expected, 5);
});
