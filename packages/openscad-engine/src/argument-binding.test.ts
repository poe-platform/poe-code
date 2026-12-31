import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import native from "./argument-binding.native.json" with { type: "json" };

// Recorded with OpenSCAD 2026.11-RC1, independently of this implementation.
test.each(native)("binds geometry arguments like OpenSCAD: $source", async row => {
  const mesh = await buildGeometry((await evaluateScad(row.source)).scene);
  if (row.empty) {
    expect(mesh?.dimension === 3 ? mesh.faces.length : 0).toBe(0);
    return;
  }
  if (mesh?.dimension !== 3 || !row.bounds || row.volume === undefined) throw new Error("Expected a solid");
  expect(Math.abs(meshVolume(mesh) - row.volume)).toBeLessThan(Math.max(1, Math.abs(row.volume)) * 1e-6);
  const bounds = meshBounds(mesh);
  for (const axis of [0, 1, 2]) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 4);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 4);
  }
});

test.each([
  ["a=5,20", "[5, 20]"],
  ["20,a=5", "[5, undef]"],
  ["a=5,a=20", "[20, undef]"],
  ["a=5,20,30", "[5, 20]"],
  ["b=5,20", "[20, 5]"],
  ["a=undef,20", "[undef, 20]"],
  ["unknown=10,20", "[20, undef]"]
])("binds user function and module arguments: %s", async (args, expected) => {
  const result = await evaluateScad(`function f(a,b)=[a,b]; module m(a,b){echo([a,b]);} echo(f(${args})); m(${args});`);
  expect(result.echoes.map(echo => echo.text)).toEqual([`ECHO: ${expected}`, `ECHO: ${expected}`]);
});
