import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import fixture from "./lao-fixture.json" with { type: "json" };
import native from "./lao.native.json" with { type: "json" };

// Recorded with OpenSCAD 2026.11-RC1 and the original synthetic fixture font.
test.each(native)("positions Lao Sara Am: $letters $direction", async ({ letters, direction, metrics }) => {
  const bytes = Uint8Array.from(atob(fixture.base64), c => c.charCodeAt(0));
  const result = await evaluateScad(`use <fixture.otf> m=textmetrics(${JSON.stringify(letters)},font="SCAD Lao Fixture",size=10,direction="${direction}");echo(m.position,m.size,m.offset,m.advance);`, { readFile: async () => bytes });
  expect(result.diagnostics).toEqual([]);
  const actual = JSON.parse("[" + result.echoes[0]!.text.slice(6) + "]") as number[][];
  for (let i = 0; i < metrics.length; i++) for (let axis = 0; axis < 2; axis++) {
    expect(actual[i]![axis]).toBeCloseTo(metrics[i]![axis]!, 3);
  }
});
