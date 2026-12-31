import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshBounds, meshVolume } from "./index.js";
import fixtures from "./indic-fixtures.json" with { type: "json" };
import native from "./indic-half.native.json" with { type: "json" };

const fonts = new Map(fixtures.map(fixture => [fixture.family, Uint8Array.from(atob(fixture.base64), c => c.charCodeAt(0))]));

test.each(native.cases)("preserves native conjunct half forms: $font $text $direction", async row => {
  const args = `${JSON.stringify(row.text)},size=12,font=${JSON.stringify(row.font)},direction=${JSON.stringify(row.direction)},language="hi"`;
  const source = `use <indic.ttf> m=textmetrics(${args});echo([m.position,m.size,m.offset,m.advance,m.ascent,m.descent]);linear_extrude(1)text(${args},$fn=16);`;
  const evaluated = await evaluateScad(source, { readFile: async () => fonts.get(row.font)! });
  expect(evaluated.diagnostics).toEqual([]);
  const metrics = (JSON.parse(evaluated.echoes[0]!.text.slice(6)) as (number | number[])[]).flat();
  const expected = row.metrics.flat();
  expect(metrics).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) {
    expect(Math.abs(metrics[i]! - expected[i]!)).toBeLessThanOrEqual(Math.max(1e-4, Math.abs(expected[i]!) * 1e-5) + 1e-10);
  }
  if (!row.geometry) return;
  const mesh = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded glyphs");
  // Native OFF coordinates are rounded to six significant digits.
  expect(Math.abs(meshVolume(mesh) - row.geometry.volume) / row.geometry.volume).toBeLessThan(2e-5);
  const bounds = meshBounds(mesh);
  for (let i = 0; i < 3; i++) {
    expect(bounds.min[i]).toBeCloseTo(row.geometry.bounds[0]![i]!, 3);
    expect(bounds.max[i]).toBeCloseTo(row.geometry.bounds[1]![i]!, 3);
  }
});
