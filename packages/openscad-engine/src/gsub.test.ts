import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import fixtures from "./gsub-fixtures.json" with { type: "json" };
import native from "./gsub.native.json" with { type: "json" };
import { GlyphSubstitution } from "./gsub.js";
import type { GlyphPosition } from "./gpos.js";
import { GeometryBudget } from "./geometry-budget.js";

test.each(native)("matches native glyph substitution: $name $letters $direction spacing=$spacing $halign", async row => {
  const fixture = fixtures.fonts.find(font => font.name === row.name)!;
  const bytes = Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0));
  const result = await evaluateScad(`use <font.otf> linear_extrude(2)text("${row.letters}",font="SCAD CFF Fixture",direction="${row.direction}",spacing=${row.spacing},halign="${row.halign}",$fn=32);m=textmetrics("${row.letters}",font="SCAD CFF Fixture",direction="${row.direction}",spacing=${row.spacing},halign="${row.halign}");echo(m.position,m.size,m.advance,m.offset);`, { readFile: async () => bytes });
  const metrics = JSON.parse("[" + result.echoes[0]!.text.slice(6) + "]") as number[][];
  [row.metrics.position, row.metrics.size, row.metrics.advance, row.metrics.offset].forEach((expected, i) => {
    expected.forEach((value, axis) => expect(Math.abs(metrics[i]![axis]! - value)).toBeLessThanOrEqual(1e-5 * Math.max(1, Math.abs(value))));
  });
  const solid = await buildGeometry(result.scene, { fonts: result.fonts });
  if (solid?.dimension !== 3) throw new Error("Expected extruded text");
  expect(Math.abs(meshVolume(solid) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(solid);
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 3);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 3);
  }
});


function fontTables(name: string): Map<string, Uint8Array> {
  const bytes = Uint8Array.from(atob(fixtures.fonts.find(font => font.name === name)!.base64), character => character.charCodeAt(0));
  const view = new DataView(bytes.buffer), tables = new Map<string, Uint8Array>();
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16, offset = view.getUint32(record + 8), length = view.getUint32(record + 12);
    tables.set(String.fromCharCode(...bytes.subarray(record, record + 4)), bytes.slice(offset, offset + length));
  }
  return tables;
}
function finish<T>(execution: Generator<void, T>): T { for (;;) { const step = execution.next(); if (step.done) return step.value; } }
const positions = (ids: number[]): GlyphPosition[] => ids.map(id => ({ id, x: 0, y: 0, advanceX: 0, advanceY: 0 }));

test("retains ignored marks when replacing ligature components", () => {
  const tables = fontTables("ignore-marks"), glyphs = positions([2, 1, 3, 2, 3]);
  finish(new GlyphSubstitution(tables.get("GSUB")!, tables.get("GDEF")).apply(glyphs, false, () => false, () => {}));
  expect(glyphs.map(glyph => glyph.id)).toEqual([3, 1, 3]);
});

test.each([false, true])("retains a consumed non-base half request with first-component half=%s", half => {
  const glyphs = positions([2, 3]);
  glyphs[0]!.indic = { code: 0x924, base: true, half };
  glyphs[1]!.indic = { code: 0x930, half: true };
  finish(new GlyphSubstitution(fontTables("ligature").get("GSUB")!).apply(glyphs, false, () => false, () => {}));
  expect(glyphs).toHaveLength(1);
  expect(glyphs[0]!.indic).toMatchObject({ base: true, half: true });
});

test("bounds substitution work and allocation, yielding and preserving cancellation", () => {
  const font = new GlyphSubstitution(fontTables("multiple").get("GSUB")!);
  for (const field of ["step", "allocate"] as const) {
    const reason = new Error(`stop ${field}`);
    const step = (): boolean => { if (field === "step") throw reason; return false; };
    const allocate = (): void => { if (field === "allocate") throw reason; };
    expect(() => finish(font.apply(positions([2]), false, step, allocate))).toThrow(reason);
  }
  expect(font.apply(positions([2]), false, () => true, () => {}).next().done).toBe(false);
  const budget = new GeometryBudget({ maxOperations: 10_000, maxVertices: 20_000 }), glyphs = positions(Array.from({ length: 1024 }, () => 2));
  finish(font.apply(glyphs, false, () => budget.step(), count => budget.allocate(count, 0)));
  expect(glyphs).toHaveLength(2048); expect(glyphs.every(glyph => glyph.id === 3)).toBe(true);
  const limited = new GeometryBudget({ maxVertices: 10 });
  expect(() => finish(font.apply(positions([2, 2]), false, () => limited.step(), count => limited.allocate(count, 0)))).toThrow("vertex limit");
});

test("rejects invalid table offsets and cyclic extension lookups", () => {
  const table = fontTables("ligature").get("GSUB")!;
  for (const field of [4, 6, 8]) {
    const bytes = table.slice(); new DataView(bytes.buffer).setUint16(field, 65535);
    expect(() => finish(new GlyphSubstitution(bytes).apply(positions([2, 3]), false, () => false, () => {}))).toThrow();
  }
  const bytes = fontTables("extension").get("GSUB")!, view = new DataView(bytes.buffer);
  const list = view.getUint16(8), lookup = list + view.getUint16(list + 2), extension = lookup + view.getUint16(lookup + 6);
  view.setUint16(extension + 2, 7);
  expect(() => finish(new GlyphSubstitution(bytes).apply(positions([2, 3]), false, () => false, () => {}))).toThrow("extension lookup");
});

test("applies required substitutions independently of their feature tag", () => {
  const bytes = fontTables("ligature").get("GSUB")!, view = new DataView(bytes.buffer);
  const scripts = view.getUint16(4), script = scripts + view.getUint16(scripts + 6), language = script + view.getUint16(script);
  view.setUint16(language + 2, 0); view.setUint16(language + 4, 0);
  view.setUint32(view.getUint16(6) + 2, 0x54455354); // TEST
  const glyphs = positions([2, 3]);
  finish(new GlyphSubstitution(bytes).apply(glyphs, false, () => false, () => {}));
  expect(glyphs.map(glyph => glyph.id)).toEqual([3]);
});


test("applies reverse chaining from the end without reordering the output", () => {
  const tables = fontTables("reverse"), glyphs = positions([2,2,2]);
  finish(new GlyphSubstitution(tables.get("GSUB")!).apply(glyphs, false, () => false, () => {}));
  expect(glyphs.map(glyph => glyph.id)).toEqual([2,3,2]);
});

test("retains ignored marks while matching reverse context", () => {
  const tables = fontTables("reverse-marks"), glyphs = positions([2,1,2,2]);
  finish(new GlyphSubstitution(tables.get("GSUB")!, tables.get("GDEF")).apply(glyphs, false, () => false, () => {}));
  expect(glyphs.map(glyph => glyph.id)).toEqual([2,1,3,2]);
});

test.each([
  ["context-multiple", [2, 3, 2, 3], [3, 2, 3, 3, 2, 3]],
  ["context-ligature", [2, 3, 3], [2, 3]],
  ["context-ligature-shift", [2, 3, 3], [2, 2]],
  ["context-marks", [2, 1, 3, 2, 1, 3], [3, 1, 3, 3, 1, 3]],
] as const)("uses the updated input sequence for %s", (name, input, expected) => {
  const tables = fontTables(name), glyphs = positions([...input]);
  finish(new GlyphSubstitution(tables.get("GSUB")!, tables.get("GDEF")).apply(glyphs, false, () => false, () => {}));
  expect(glyphs.map(glyph => glyph.id)).toEqual(expected);
});

test("bounds nested contextual lookups and rejects invalid nested references", () => {
  for (const index of [1, 65535]) {
    const bytes = fontTables("context").get("GSUB")!, view = new DataView(bytes.buffer);
    const list = view.getUint16(8), lookup = list + view.getUint16(list + 4), context = lookup + view.getUint16(lookup + 6);
    const records = context + 6 + 2 * view.getUint16(context + 2);
    view.setUint16(records + 2, index);
    expect(() => finish(new GlyphSubstitution(bytes).apply(positions([2, 3]), false, () => false, () => {})))
      .toThrow(index === 1 ? "nesting limit" : "lookup index");
    const reason = new Error("cancel nested context"); let steps = 0;
    if (index === 1) expect(() => finish(new GlyphSubstitution(bytes).apply(positions([2, 3]), false, () => {
      if (++steps === 100) throw reason;
      return true;
    }, () => {}))).toThrow(reason);
  }
});

test("bounds long contextual insertion runs without quadratic sequence copying", () => {
  const budget = new GeometryBudget({ maxOperations: 30_000, maxVertices: 30_000 });
  const glyphs = positions(Array.from({ length: 2048 }, (_, i) => i % 2 ? 3 : 2));
  finish(new GlyphSubstitution(fontTables("context-multiple").get("GSUB")!).apply(glyphs, false, () => budget.step(), count => budget.allocate(count, 0)));
  expect(glyphs.map(glyph => glyph.id)).toEqual(Array.from({ length: 3072 }, (_, i) => i % 3 === 1 ? 2 : 3));
});
