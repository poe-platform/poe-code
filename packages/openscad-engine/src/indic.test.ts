import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshBounds, meshVolume } from "./index.js";
import fixtures from "./indic-fixtures.json" with { type: "json" };
import native from "./indic.native.json" with { type: "json" };
import { OpenTypeFont } from "./opentype.js";
import { layoutText } from "./text-layout.js";
import { shapeDevanagari } from "./text-devanagari.js";
import type { GlyphPosition } from "./gpos.js";

const fonts = new Map(fixtures.map(fixture => [fixture.family, Uint8Array.from(atob(fixture.base64), c => c.charCodeAt(0))]));

test.each(native.cases)("matches native Devanagari shaping: $family $text $direction", async row => {
  const evaluated = await evaluateScad(row.source, { readFile: async () => fonts.get(row.family)! });
  expect(evaluated.diagnostics).toEqual([]);
  const metrics = JSON.parse("[" + evaluated.echoes[0]!.text.slice(6) + "]") as number[][];
  for (let i = 0; i < row.metrics.length; i++) for (let j = 0; j < 2; j++) {
    const expected = row.metrics[i]![j]!;
    expect(Math.abs(metrics[i]![j]! - expected)).toBeLessThanOrEqual(Math.max(1e-4, Math.abs(expected) * 1e-5) + 1e-10);
  }
  const mesh = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded glyphs");
  expect(Math.abs(meshVolume(mesh) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(mesh);
  for (let i = 0; i < 3; i++) {
    expect(bounds.min[i]).toBeCloseTo(row.bounds.min[i]!, 3);
    expect(bounds.max[i]).toBeCloseTo(row.bounds.max[i]!, 3);
  }
});

test("reorders Devanagari without font substitution tables", () => {
  const glyphs: GlyphPosition[] = [..."कि ि"].map(character => ({ id: character.codePointAt(0)!, x: 0, y: 0, advanceX: 0, advanceY: 0, indic: { code: character.codePointAt(0)! } }));
  const execution = shapeDevanagari(glyphs, undefined, code => code, false, 0, () => true, () => {});
  let yields = 0;
  while (!execution.next().done) yields++;
  expect(yields).toBeGreaterThan(0);
  expect(glyphs.map(glyph => String.fromCodePoint(glyph.id)).join("")).toBe("िक ि◌");
});

test.each(["step", "allocate"] as const)("bounds Devanagari %s work during shaping", field => {
  const font = new OpenTypeFont(fonts.get("SCAD Devanagari Fixture")!);
  const reason = new Error(`stop Indic ${field}`);
  let operations = 0, values = 0;
  const execution = layoutText({ text: "र्कि क्‌र्क ".repeat(20), font: font.family, size: 12, spacing: 1, direction: "ltr", halign: "left", valign: "baseline", script: "deva", language: "hi" }, font,
    () => { if (field === "step" && ++operations > 2000) throw reason; return true; },
    count => { values += count; if (field === "allocate" && values > 4000) throw reason; });
  expect(execution.next().done).toBe(false);
  expect(() => { while (!execution.next().done) { /* advance to the budget boundary */ } }).toThrow(reason);
});

test("Devanagari text metrics preserve asynchronous cancellation", async () => {
  const controller = new AbortController(), reason = new Error("stop Indic metrics");
  const source = `use <indic.ttf> echo(textmetrics("${"र्कि ".repeat(1024)}",font="SCAD Devanagari Fixture"));`;
  const running = evaluateScad(source, { readFile: async () => fonts.get("SCAD Devanagari Fixture")!, signal: controller.signal });
  setTimeout(() => controller.abort(reason), 0);
  await expect(running).rejects.toBe(reason);
});
