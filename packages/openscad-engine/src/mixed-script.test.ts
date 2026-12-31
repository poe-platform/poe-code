import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import { textLanguage } from "./font-language.js";
import fonts from "./truetype-fixtures.json" with { type: "json" };
import bold from "./mixed-script-fixture.json" with { type: "json" };
import native from "./mixed-script.native.json" with { type: "json" };

const fontBytes = new Map([...fonts, bold].map(font => [font.name, Uint8Array.from(atob(font.base64), character => character.charCodeAt(0))]));

// OpenSCAD 2026.11-RC1 recordings with the byte-identical DejaVu Sans Book/Bold fonts.
test.each(native)("matches native mixed-script text: $name", async row => {
  const evaluated = await evaluateScad(row.source, { readFile: async () => fontBytes.get(row.font)! });
  expect(evaluated.diagnostics).toEqual([]);
  const metrics = JSON.parse(evaluated.echoes[0]!.text.slice(6)) as number[][];
  for (let i = 0; i < row.metrics.length; i++) for (let axis = 0; axis < 2; axis++) {
    const expected = row.metrics[i]![axis]!;
    // Allow one scaled font-coordinate grid unit in the native metrics.
    expect(Math.abs(metrics[i]![axis]! - expected)).toBeLessThanOrEqual(Math.max(1e-4, 1e-5 * Math.abs(expected)) + 1e-10);
  }
});

test.each(native.filter(row => row.volume !== undefined))("matches native mixed-script geometry: $name", async row => {
  const evaluated = await evaluateScad(row.source, { readFile: async () => fontBytes.get(row.font)! });
  expect(evaluated.diagnostics).toEqual([]);
  const mesh = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected a text solid");
  expect(Math.abs(meshVolume(mesh) - row.volume!) / row.volume!).toBeLessThan(1e-5);
  const bounds = meshBounds(mesh);
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds!.min[axis]!, 3);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds!.max[axis]!, 3);
  }
});

test.each([
  ["مرحبا abc", 0], ["abc مرحبا", 0], ["بaب", 0], ["aبa", 0],
  ["مرحبا", 0x61726162], ["abc", 0x6c61746e],
  [" !\u0301\u0378بَ !", 0x61726162], [" !\u0301\u0378á !", 0x6c61746e],
  ["", 0], [" !\u0301\u0378", 0],
] as const)("detects the script across %j, ignoring Common/Inherited/Unknown", (letters, expected) => {
  expect(textLanguage([...letters], "", "", () => false).next()).toEqual({ done: true, value: [expected, 0] });
});

test("script detection remains cancellable after the first recognized character", () => {
  const reason = new Error("stop detection");
  let steps = 0;
  const execution = textLanguage([..."a".repeat(100)], "", "", () => { if (++steps === 50) throw reason; return true; });
  expect(() => { while (!execution.next().done) { /* Resume cooperative work. */ } }).toThrow(reason);
});
