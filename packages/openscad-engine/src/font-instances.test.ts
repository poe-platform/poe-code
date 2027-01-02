import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import { OpenTypeFont } from "./opentype.js";
import reference from "./font-instances.native.json" with { type: "json" };

const bytes = Uint8Array.from(atob(reference.base64), character => character.charCodeAt(0));

// Recorded with OpenSCAD 2026.11-RC1 and this subset of Roboto's variable font.
test.each(reference.native)("selects a named variable-font face: $font", async ({ font, echo, geometry }) => {
  const evaluation = await evaluateScad(`use <Roboto-subset.ttf>
    echo(textmetrics("Hamburg", font=${JSON.stringify(font)}, size=10));
    linear_extrude(2)text("Hamburg", font=${JSON.stringify(font)}, size=10, $fn=12);`, { readFile: async () => bytes });
  expect(evaluation.diagnostics).toEqual([]);
  expect(evaluation.echoes.map(value => value.text)).toEqual([echo]);
  const mesh = await buildGeometry(evaluation.scene, { fonts: evaluation.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded named font instance");
  expect(Math.abs(meshVolume(mesh) / geometry.volume - 1)).toBeLessThan(2e-5);
  const bounds = meshBounds(mesh);
  for (const edge of ["min", "max"] as const) for (const axis of [0, 1, 2])
    expect(Math.abs(bounds[edge][axis]! - geometry.bounds[edge][axis]!)).toBeLessThan(0.0001);
});

test("rejects truncated named-instance tables before entering the font runtime", () => {
  const broken = bytes.slice(), view = new DataView(broken.buffer);
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (String.fromCharCode(...broken.subarray(record, record + 4)) !== "fvar") continue;
    view.setUint16(view.getUint32(record + 8) + 12, 0x7fff);
  }
  expect(() => new OpenTypeFont(broken)).toThrow("invalid named font instance table");
  expect(() => new OpenTypeFont(bytes, 19)).toThrow("invalid named font instance");
});

test.each(reference.kerning)("positions variable-font kerning pairs: $font $direction", async ({ font, direction, echo }) => {
  const evaluation = await evaluateScad(`use <Roboto-subset.ttf>
    echo(textmetrics("AVTo", font=${JSON.stringify(font)}, size=10, direction=${JSON.stringify(direction)}));`, { readFile: async () => bytes });
  expect(evaluation.diagnostics).toEqual([]);
  expect(evaluation.echoes.map(value => value.text)).toEqual([echo]);
});

test("keeps concurrent text layouts on their selected instance of the same font bytes", async () => {
  const rows = [reference.kerning[0]!, reference.kerning[10]!, reference.kerning[0]!, reference.kerning[20]!];
  const results = await Promise.all(rows.map(row => evaluateScad(`use <Roboto-subset.ttf>
    echo(textmetrics("AVTo", font=${JSON.stringify(row.font)}, size=10, direction=${JSON.stringify(row.direction)}));`, { readFile: async () => bytes })));
  expect(results.flatMap(result => result.diagnostics)).toEqual([]);
  expect(results.map(result => result.echoes[0]!.text)).toEqual(rows.map(row => row.echo));
});
