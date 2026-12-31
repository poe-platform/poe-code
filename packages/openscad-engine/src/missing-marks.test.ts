import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds } from "./index.js";
import fixtures from "./truetype-fixtures.json" with { type: "json" };
import native from "./missing-marks.native.json" with { type: "json" };

const fonts = new Map(fixtures.map(fixture => [fixture.name, Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0))]));

// OpenSCAD 2026.11-RC1, using the exact font bytes in truetype-fixtures.json.
test.each(native)("matches native combining marks: $font $text $direction spacing=$spacing", async row => {
  const file = row.font.startsWith("Nimbus") ? "NimbusSans-Regular.otf" : "DejaVuSans.ttf";
  const result = await evaluateScad(`use <${file}>; m=textmetrics(${JSON.stringify(row.text)},size=10,font="${row.font}",direction="${row.direction}",spacing=${row.spacing});echo([m.position,m.size,m.offset,m.advance,m.ascent,m.descent]);`, { readFile: async () => fonts.get(file)! });
  expect(result.diagnostics).toEqual([]);
  const actual = (JSON.parse(result.echoes[0]!.text.slice(6)) as (number | number[])[]).flat();
  const expected = row.expected.flat();
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, i) => expect(Math.abs(value - expected[i]!)).toBeLessThanOrEqual(2e-5 * Math.max(1, Math.abs(expected[i]!))));
});

test.each(["ltr", "rtl"])("keeps ordinary missing letters advancing in %s text", async direction => {
  const result = await evaluateScad(`use <NimbusSans-Regular.otf>;echo(textmetrics("\u4e00",size=10,font="Nimbus Sans",direction="${direction}").advance);`, { readFile: async () => fonts.get("NimbusSans-Regular.otf")! });
  expect(result.diagnostics).toEqual([]);
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: [3.8611, 0]"]);
});

test.each(["\u0301A", "A\u0323"])("keeps native text geometry undisplaced for %s", async text => {
  const result = await evaluateScad(`use <NimbusSans-Regular.otf>;linear_extrude(height=1)text(${JSON.stringify(text)},size=10,font="Nimbus Sans",$fn=16);`, { readFile: async () => fonts.get("NimbusSans-Regular.otf")! });
  expect(result.diagnostics).toEqual([]);
  const mesh = await buildGeometry(result.scene, { fonts: result.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected a text solid");
  const bounds = meshBounds(mesh);
  // Native outline rounding can differ by one coordinate-grid unit.
  [0.2361, 0, 0].forEach((value, axis) => expect(Math.abs(bounds.min[axis]! - value)).toBeLessThanOrEqual(1e-4 + 1e-10));
  [9.0695, 10.125, 1].forEach((value, axis) => expect(Math.abs(bounds.max[axis]! - value)).toBeLessThanOrEqual(1e-4 + 1e-10));
});
