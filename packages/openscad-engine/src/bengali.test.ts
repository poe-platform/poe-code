import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshBounds, meshVolume } from "./index.js";
import fixtures from "./bengali-fixtures.json" with { type: "json" };
import native from "./bengali.native.json" with { type: "json" };
import { OpenTypeFont } from "./opentype.js";
import { layoutText } from "./text-layout.js";
import glyphNative from "./bengali-glyphs.native.json" with { type: "json" };

const fonts = new Map(fixtures.map(fixture => [fixture.family, Uint8Array.from(atob(fixture.base64), c => c.charCodeAt(0))]));
const fixture = fixtures[0]!, font = fonts.get(fixture.family)!;

test.each(glyphNative.cases)("orders Bengali post-base forms: $family $text", row => {
  const selected = new OpenTypeFont(fonts.get(row.family)!);
  const execution = layoutText({ text: row.text, font: row.family, size: 12, spacing: 1,
    direction: "ltr", halign: "left", valign: "baseline", script: "beng", language: "bn" }, selected,
  () => false, () => {});
  let result = execution.next();
  while (!result.done) result = execution.next();
  expect(result.value.glyphs.map(glyph => glyph.id)).toEqual(row.ids);
});

test.each(native.cases)("matches native Bengali shaping: $family $text $direction", async row => {
  const evaluated = await evaluateScad(row.source, { readFile: async () => fonts.get(row.family)! });
  expect(evaluated.diagnostics).toEqual([]);
  const metrics = JSON.parse("[" + evaluated.echoes[0]!.text.slice(6) + "]") as number[][];
  for (let i = 0; i < row.metrics.length; i++) for (let j = 0; j < 2; j++) {
    const expected = row.metrics[i]![j]!;
    expect(Math.abs(metrics[i]![j]! - expected)).toBeLessThanOrEqual(Math.max(1e-4, Math.abs(expected) * 1e-5) + 1e-10);
  }
  const mesh = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded glyphs");
  // Outline coordinates round on different grids before scaling to size 12.
  // Use the corpus's geometry tolerance; text metrics above remain stricter.
  expect(Math.abs(meshVolume(mesh) - row.volume) / row.volume).toBeLessThan(1e-4);
  const bounds = meshBounds(mesh);
  for (let i = 0; i < 3; i++) {
    expect(bounds.min[i]).toBeCloseTo(row.bounds.min[i]!, 3);
    expect(bounds.max[i]).toBeCloseTo(row.bounds.max[i]!, 3);
  }
});

test.each(["step", "allocate"] as const)("bounds Bengali %s work during shaping", field => {
  const selected = new OpenTypeFont(font), reason = new Error(`stop Bengali ${field}`);
  let operations = 0, values = 0;
  const execution = layoutText({ text: "র্কো কে ক্‌ক ".repeat(20), font: fixture.family, size: 12, spacing: 1,
    direction: "ltr", halign: "left", valign: "baseline", script: "beng", language: "bn" }, selected,
  () => { if (field === "step" && ++operations > 2000) throw reason; return true; },
  count => { values += count; if (field === "allocate" && values > 4000) throw reason; });
  expect(execution.next().done).toBe(false);
  expect(() => { while (!execution.next().done) { /* advance to the budget boundary */ } }).toThrow(reason);
});

test("Bengali text metrics preserve asynchronous cancellation", async () => {
  const controller = new AbortController(), reason = new Error("stop Bengali metrics");
  const source = `use <bengali.ttf> echo(textmetrics("${"র্কো ".repeat(1024)}",font="${fixture.family}"));`;
  const running = evaluateScad(source, { readFile: async () => font, signal: controller.signal });
  setTimeout(() => controller.abort(reason), 0);
  await expect(running).rejects.toBe(reason);
});
