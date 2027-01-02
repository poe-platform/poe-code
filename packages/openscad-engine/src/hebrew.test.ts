import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import native from "./hebrew.native.json" with { type: "json" };

// Recorded with OpenSCAD 2026.11-RC1 and Liberation Sans Regular.
test.each(native)("positions Hebrew text: $letters $direction", async ({ letters, direction, metrics, geometry }) => {
  const parameters = `${JSON.stringify(letters)},font="Liberation Sans",size=10,direction="${direction}"`;
  const result = await evaluateScad(`m=textmetrics(${parameters});echo(m.position,m.size,m.offset,m.advance);${geometry ? `linear_extrude(1) text(${parameters});` : ""}`);
  expect(result.diagnostics).toEqual([]);
  const actual = JSON.parse("[" + result.echoes[0]!.text.slice(6) + "]") as number[][];
  for (let i = 0; i < metrics.length; i++) for (let axis = 0; axis < 2; axis++) {
    expect(actual[i]![axis]).toBeCloseTo(metrics[i]![axis]!, 3);
  }
  if (geometry) {
    const mesh = await buildGeometry(result.scene);
    if (mesh?.dimension !== 3) throw new Error("Expected Hebrew text solid");
    expect(Math.abs(meshVolume(mesh) - geometry.volume) / geometry.volume).toBeLessThan(1e-5);
    const bounds = meshBounds(mesh);
    for (const axis of [0, 1, 2]) {
      expect(bounds.min[axis]).toBeCloseTo(geometry.bounds.min[axis]!, 3);
      expect(bounds.max[axis]).toBeCloseTo(geometry.bounds.max[axis]!, 3);
    }
  }
});
