import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import native from "./solid-winding.native.json" with { type: "json" };

// Recorded from OpenSCAD 2026.11-RC1 with its Manifold backend.
// Raw exports preserve winding; Boolean conversion repairs inconsistent shells.
test.each(native)("matches native solid winding: $source", async row => {
  const { scene } = await evaluateScad(row.source);
  const mesh = await buildGeometry(scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(row.volume, 6);
  expect(meshBounds(mesh)).toEqual(row.bounds);
});
