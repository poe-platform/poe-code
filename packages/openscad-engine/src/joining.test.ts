import { expect, test } from "vitest";
import { joinArabic } from "./text-joining.js";
import type { GlyphPosition } from "./gpos.js";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import fixtures from "./joining-fixtures.json" with { type: "json" };
import realFonts from "./truetype-fixtures.json" with { type: "json" };
import realNative from "./joining-real.native.json" with { type: "json" };
import native from "./joining.native.json" with { type: "json" };

const fontBytes = new Map([...fixtures.fonts, ...realFonts].map(font => [font.name, Uint8Array.from(atob(font.base64), character => character.charCodeAt(0))]));

test.each([...native, ...realNative])("matches native Arabic shaping: $name $letters $direction spacing=$spacing", async row => {
  const bytes = fontBytes.get(row.name);
  const evaluated = await evaluateScad(row.source, { readFile: async () => { if (!bytes) throw new Error("Unknown fixture font"); return bytes; } });
  expect(evaluated.diagnostics).toEqual([]);
  const metrics = JSON.parse("[" + evaluated.echoes[0]!.text.slice(6) + "]") as number[][];
  for (let i = 0; i < row.metrics.length; i++) for (let axis = 0; axis < 2; axis++) {
    const expected = row.metrics[i]![axis]!;
    // Allow one scaled font-coordinate grid unit in the native metrics.
    expect(Math.abs(metrics[i]![axis]! - expected)).toBeLessThanOrEqual(Math.max(1e-4, 1e-5 * Math.abs(expected)) + 1e-10);
  }
  const mesh = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected a text solid");
  expect(Math.abs(meshVolume(mesh) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(mesh);
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 3);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 3);
  }
});


test("joining yields cooperatively and preserves cancellation reasons", () => {
  const characters = [..."بَّب"], glyphs: GlyphPosition[] = characters.map(() => ({ id: 2, x: 0, y: 0, advanceX: 0, advanceY: 0 }));
  const reason = new Error("stop joining");
  let steps = 0;
  const execution = joinArabic(characters, glyphs, () => { if (++steps === 3) throw reason; return true; });
  expect(execution.next().done).toBe(false);
  expect(execution.next().done).toBe(false);
  expect(() => execution.next()).toThrow(reason);
});
