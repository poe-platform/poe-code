import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import native from "./font-selection.native.json" with { type: "json" };

test.each(native)("selects the bundled face for $font in metrics and outlines", async row => {
  const evaluation = await evaluateScad(`f=fontmetrics(font=${JSON.stringify(row.font)});echo([f.font.family,f.font.style]);m=textmetrics(${row.parameters});echo([m.position,m.size,m.offset,m.advance,m.ascent,m.descent]);linear_extrude(1)text(${row.parameters});`);
  expect(evaluation.diagnostics).toEqual([]);
  expect(JSON.parse(evaluation.echoes[0]!.text.slice(6))).toEqual([row.family, row.style]);
  const actual = (JSON.parse(evaluation.echoes[1]!.text.slice(6)) as (number | number[])[]).flat();
  const expected = row.metrics.flat();
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < actual.length; i++) expect(actual[i]).toBeCloseTo(expected[i]!, 3);
  const geometry = await buildGeometry(evaluation.scene);
  if (geometry?.dimension !== 3) throw new Error("Expected text solid");
  expect(Math.abs(meshVolume(geometry) - row.volume) / row.volume).toBeLessThan(1e-4);
  const bounds = meshBounds(geometry);
  for (const axis of [0, 1, 2]) {
    // Native OFF output rounds these coordinates to six significant digits.
    expect(Math.abs(bounds.min[axis]! - row.bounds.min[axis]!)).toBeLessThanOrEqual(1e-4);
    expect(Math.abs(bounds.max[axis]! - row.bounds.max[axis]!)).toBeLessThanOrEqual(1e-4);
  }
});
