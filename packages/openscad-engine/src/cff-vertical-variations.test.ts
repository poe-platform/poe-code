import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import { OpenTypeFont } from "./opentype.js";
import reference from "./cff-vertical-variations.native.json" with { type: "json" };

for (const font of reference.fonts) test.each(font.native)(`${font.file} vertical font metrics at $style $direction`, async row => {
  const bytes = Uint8Array.from(atob(font.base64), character => character.charCodeAt(0));
  const evaluation = await evaluateScad(`use <font.otf> $fn=12;
    m=textmetrics(${row.parameters});echo([m.position,m.size,m.advance,m.offset,m.ascent,m.descent]);
    linear_extrude(2)text(${row.parameters});`, { readFile: async () => bytes });
  expect(evaluation.diagnostics).toEqual([]);
  const actual = (JSON.parse(evaluation.echoes[0]!.text.slice(6)) as (number | number[])[]).flat();
  const expected = (JSON.parse(row.echo!.slice(6)) as (number | number[])[]).flat();
  expected.forEach((value, index) => expect(Math.abs(actual[index]! - value)).toBeLessThan(0.0003));
  const mesh = await buildGeometry(evaluation.scene, { fonts: evaluation.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded vertical text");
  expect(Math.abs(meshVolume(mesh) / row.geometry.volume - 1)).toBeLessThan(2e-5);
  const bounds = meshBounds(mesh);
  for (const edge of ["min", "max"] as const) for (const axis of [0, 1, 2])
    expect(Math.abs(bounds[edge][axis]! - row.geometry.bounds[edge][axis]!)).toBeLessThan(0.0003);
});

test("requires the complete VVAR header before reading vertical advance deltas", () => {
  const bytes = Uint8Array.from(atob(reference.fonts[1]!.base64), character => character.charCodeAt(0)), view = new DataView(bytes.buffer);
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (String.fromCharCode(...bytes.subarray(record, record + 4)) === "VVAR") view.setUint32(record + 12, 20);
  }
  const font = new OpenTypeFont(bytes, 7), run = font.verticalMetrics(font.glyphId(65), () => false, () => {});
  expect(() => { while (!run.next().done) { /* Drain bounded metrics. */ } }).toThrow("invalid font advance variations");
});

test("charges vertical advance interpolation and recovers after cancellation", () => {
  const bytes = Uint8Array.from(atob(reference.fonts[1]!.base64), character => character.charCodeAt(0));
  const font = new OpenTypeFont(bytes, 7), glyph = font.glyphId(65);
  const complete = font.verticalMetrics(glyph, () => true, () => {});
  let ticks = 0, result;
  do { result = complete.next(); ticks++; } while (!result.done);
  expect(result.value.advance).toBe(208334);
  const reason = new Error("vertical advance budget"); let count = 0;
  const cancelled = font.verticalMetrics(glyph, () => { if (++count === ticks - 2) throw reason; return true; }, () => {});
  expect(() => { while (!cancelled.next().done) { /* Drain bounded metrics. */ } }).toThrow(reason);
  const recovered = font.verticalMetrics(glyph, () => false, () => {});
  expect(recovered.next()).toEqual(result);
});
