import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import native from "./extrusion-input.native.json" with { type: "json" };

// Recorded from OpenSCAD 2026.11-RC1; no native executable is used by tests.
test.each(native)("matches native extrusion parameter defaults: $source", async row => {
  const { scene } = await evaluateScad(row.source);
  const mesh = await buildGeometry(scene);
  if (row.empty) {
    expect(mesh?.dimension === 3 ? mesh.faces.length : 0).toBe(0);
    return;
  }
  if (mesh?.dimension !== 3 || !row.bounds || row.volume === undefined) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(row.volume, 4);
  const bounds = meshBounds(mesh);
  for (const axis of [0, 1, 2]) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 4);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 4);
  }
});
