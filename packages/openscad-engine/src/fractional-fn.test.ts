import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import native from "./fractional-fn.native.json" with { type: "json" };

test.each(native)("tessellates $shape with fractional $fn", async row => {
  const result = await buildGeometry((await evaluateScad(row.source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(Math.abs(meshVolume(result) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(result);
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 4);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 4);
  }
});
