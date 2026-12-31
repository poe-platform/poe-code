import { expect, test } from "vitest";
import { OpenTypeFont } from "./opentype.js";
import type { GlyphPosition } from "./gpos.js";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import fixtures from "./cursive-fixtures.json" with { type: "json" };
import native from "./cursive.native.json" with { type: "json" };

const fontBytes = new Map(fixtures.fonts.map(font => [font.name, Uint8Array.from(atob(font.base64), character => character.charCodeAt(0))]));

test.each(native)("matches native cursive positioning: $name $letters $direction", async row => {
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

test("cursive attachment yields through long chains and preserves cancellation", () => {
  const font = new OpenTypeFont(fontBytes.get("triple")!);
  const glyphs: GlyphPosition[] = Array.from({ length: 128 }, () => ({ id: font.glyphId(0x628), x: 0, y: 0, advanceX: 0, advanceY: 0 }));
  const reason = new Error("stop cursive attachment");
  let attachmentSteps = 0;
  const execution = font.position(glyphs, () => {
    if (glyphs.some(glyph => glyph.cursiveParent !== undefined) && ++attachmentSteps === 256) throw reason;
    return true;
  }, () => {}, false, 0x61726162, 0, true);
  let yields = 0;
  expect(() => { while (!execution.next().done) yields++; }).toThrow(reason);
  expect(yields).toBeGreaterThan(256);
});
