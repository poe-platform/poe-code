import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import { GlyphPositioning, type GlyphPosition } from "./gpos.js";
import fixtures from "./gpos-context-fixtures.json" with { type: "json" };
import native from "./gpos-context.native.json" with { type: "json" };

test.each(native)("matches native contextual positioning: $name $letters", async row => {
  const fixture = fixtures.fonts.find(font => font.name === row.name)!;
  const bytes = Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0));
  const evaluated = await evaluateScad(row.source, { readFile: async () => bytes });
  expect(evaluated.diagnostics).toEqual([]);
  const metrics = JSON.parse("[" + evaluated.echoes[0]!.text.slice(6) + "]") as number[][];
  for (let i = 0; i < row.metrics.length; i++) for (let axis = 0; axis < 2; axis++) {
    const expected = row.metrics[i]![axis]!;
    expect(Math.abs(metrics[i]![axis]! - expected)).toBeLessThanOrEqual(1e-5 * Math.max(1, Math.abs(expected)));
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

function contextTable(): Uint8Array {
  const fixture = fixtures.fonts.find(font => font.name === "context")!;
  const bytes = Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0)), view = new DataView(bytes.buffer);
  for (let i = 0; i < view.getUint16(4); i++) {
    const entry = 12 + i * 16;
    if (view.getUint32(entry) === 0x47504f53) return bytes.slice(view.getUint32(entry + 8), view.getUint32(entry + 8) + view.getUint32(entry + 12));
  }
  throw new Error("Missing positioning table");
}

test("bounds recursive contextual lookups and validates sequence targets", () => {
  for (const field of ["lookup", "sequence"] as const) {
    const bytes = contextTable(), view = new DataView(bytes.buffer);
    const list = view.getUint16(8), lookup = list + view.getUint16(list + 2), context = lookup + view.getUint16(lookup + 6);
    let cursor = context + 2;
    for (let i = 0; i < 3; i++) cursor += 2 + view.getUint16(cursor) * 2;
    cursor += 2;
    view.setUint16(cursor + (field === "lookup" ? 2 : 0), field === "lookup" ? 0 : 65535);
    const glyphs: GlyphPosition[] = [2, 3, 2].map(id => ({ id, x: 0, y: 0, advanceX: 0, advanceY: 0 }));
    const run = (): void => {
      const execution = new GlyphPositioning(bytes).apply(glyphs, () => false, () => {});
      while (!execution.next().done) { /* Consume budget yields. */ }
    };
    expect(run).toThrow(field === "lookup" ? "lookup depth limit" : "sequence index");
  }
});

test("preserves cancellation while matching a positioning context", () => {
  const glyphs: GlyphPosition[] = [2, 3, 2].map(id => ({ id, x: 0, y: 0, advanceX: 0, advanceY: 0 }));
  const reason = new Error("stop context matching"); let steps = 0;
  const run = (): void => {
    const execution = new GlyphPositioning(contextTable()).apply(glyphs, () => { if (++steps === 12) throw reason; return true; }, () => {});
    while (!execution.next().done) { /* Consume budget yields. */ }
  };
  expect(run).toThrow(reason);
});
