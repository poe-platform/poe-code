import { expect, test } from "vitest";
import fixtures from "./gujarati-fixtures.json" with { type: "json" };
import native from "./gujarati-glyphs.native.json" with { type: "json" };
import { OpenTypeFont } from "./opentype.js";
import { layoutText } from "./text-layout.js";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import geometryNative from "./gujarati.native.json" with { type: "json" };

const fonts = new Map(fixtures.map(fixture => [fixture.family, new OpenTypeFont(Uint8Array.from(atob(fixture.base64), c => c.charCodeAt(0)))]));

test.each(native.cases)("matches Gujarati syllable shaping: $family $text", row => {
  const execution = layoutText({ text: row.text, font: row.family, size: 12, spacing: 1,
    direction: "ltr", halign: "left", valign: "baseline", script: "gujr", language: "gu" }, fonts.get(row.family)!,
  () => false, () => {});
  let result = execution.next();
  while (!result.done) result = execution.next();
  expect(result.value.glyphs.map(glyph => glyph.id)).toEqual(row.ids);
});

test.each(geometryNative.cases)("matches native Gujarati metrics and outlines: $family $text $direction", async row => {
  const fixture = fixtures.find(fixture => fixture.family === row.family)!;
  const bytes = Uint8Array.from(atob(fixture.base64), c => c.charCodeAt(0));
  const evaluated = await evaluateScad(row.source, { readFile: async () => bytes });
  expect(evaluated.diagnostics).toEqual([]);
  const metrics = JSON.parse("[" + evaluated.echoes[0]!.text.slice(6) + "]") as number[][];
  for (let i = 0; i < row.metrics.length; i++) for (let j = 0; j < 2; j++) {
    const expected = row.metrics[i]![j]!;
    expect(Math.abs(metrics[i]![j]! - expected)).toBeLessThanOrEqual(Math.max(1e-4, Math.abs(expected) * 1e-5) + 1e-10);
  }
  const mesh = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded glyphs");
  expect(Math.abs(meshVolume(mesh) - row.volume) / row.volume).toBeLessThan(1e-4);
  const bounds = meshBounds(mesh);
  for (let i = 0; i < 3; i++) {
    expect(bounds.min[i]).toBeCloseTo(row.bounds.min[i]!, 3);
    expect(bounds.max[i]).toBeCloseTo(row.bounds.max[i]!, 3);
  }
});

test.each(["step", "allocate"] as const)("bounds Gujarati %s work during shaping", field => {
  const fixture = fixtures[0]!, reason = new Error(`stop Gujarati ${field}`);
  let operations = 0, values = 0;
  const execution = layoutText({ text: "ર્કિ ક્‌ક ".repeat(20), font: fixture.family, size: 12, spacing: 1,
    direction: "ltr", halign: "left", valign: "baseline", script: "gujr", language: "gu" }, fonts.get(fixture.family)!,
  () => { if (field === "step" && ++operations > 2000) throw reason; return true; },
  count => { values += count; if (field === "allocate" && values > 4000) throw reason; });
  expect(execution.next().done).toBe(false);
  expect(() => { while (!execution.next().done) { /* advance to the budget boundary */ } }).toThrow(reason);
});

test("Gujarati text metrics preserve asynchronous cancellation", async () => {
  const fixture = fixtures[0]!, bytes = Uint8Array.from(atob(fixture.base64), c => c.charCodeAt(0));
  const controller = new AbortController(), reason = new Error("stop Gujarati metrics");
  const source = `use <gujarati.ttf> echo(textmetrics("${"ર્કિ ".repeat(1024)}",font="${fixture.family}"));`;
  const running = evaluateScad(source, { readFile: async () => bytes, signal: controller.signal });
  setTimeout(() => controller.abort(reason), 0);
  await expect(running).rejects.toBe(reason);
});
