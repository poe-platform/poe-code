import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import reference from "./text-curves.native.json" with { type: "json" };
import fixture from "./cff-fixture.json" with { type: "json" };

const bytes = Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0));

test.each(reference)("matches native $kind text curves at fn=$fn", async row => {
  const evaluation = await evaluateScad(row.source, { readFile: async () => bytes });
  const mesh = await buildGeometry(evaluation.scene, { fonts: evaluation.fonts });
  if (mesh?.dimension !== 2) throw new Error("Expected text profile");
  const vertices = mesh.contours.flat();
  expect(vertices).toHaveLength(row.vertices);
  let area = 0;
  for (const contour of mesh.contours) for (let i = 0; i < contour.length; i++) {
    const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
    area += (a[0] * b[1] - a[1] * b[0]) / 2;
  }
  expect(Math.abs(Math.abs(area) - row.area) / row.area).toBeLessThan(1e-5);
  for (const axis of [0, 1]) {
    expect(Math.min(...vertices.map(p => p[axis]!))).toBeCloseTo(row.bounds.min[axis]!, 4);
    expect(Math.max(...vertices.map(p => p[axis]!))).toBeCloseTo(row.bounds.max[axis]!, 4);
  }
});
