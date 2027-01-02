import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import native from "./svg-selection.native.json" with { type: "json" };

test.each(native.cases)("matches native SVG selection: $name", async row => {
  const bytes = new TextEncoder().encode(row.svg);
  const evaluated = await evaluateScad(row.source);
  const mesh = await buildGeometry(evaluated.scene, { readFile: async () => bytes });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded drawing");
  expect(meshVolume(mesh)).toBeCloseTo(row.reference.empty ? 0 : row.reference.volume!, 6);
});
