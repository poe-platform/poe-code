import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import native from "./svg-pixels.native.json" with { type: "json" };

test.each(native.cases)("matches native SVG page units: $name", async row => {
  const bytes = new TextEncoder().encode(row.svg);
  const evaluated = await evaluateScad(row.source);
  const mesh = await buildGeometry(evaluated.scene, { readFile: async () => bytes });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded SVG");
  // OFF coordinates retain six significant digits.
  expect(Math.abs(meshVolume(mesh) / row.reference.volume - 1)).toBeLessThan(1e-5);
  const bounds = meshBounds(mesh);
  for (const side of ["min", "max"] as const) for (let axis = 0; axis < 3; axis++)
    expect(Math.abs(bounds[side][axis]! - row.reference.bounds[side][axis]!)).toBeLessThan(5e-5);
});
