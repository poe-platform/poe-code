import { expect, test } from "vitest";
import { GlyphPositioning, type GlyphPosition } from "./gpos.js";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import fixtures from "./gpos-fixtures.json" with { type: "json" };
import native from "./gpos.native.json" with { type: "json" };

test.each(native)("matches native pair positioning: $name $letters $direction spacing=$spacing $halign", async row => {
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

test("skips GDEF marks for pair selection while preserving their placement", () => {
  const tables = fontTables("ignore-marks"), glyphs = positions([2, 1, 3]);
  expect(finish(new GlyphPositioning(tables.get("GPOS")!, tables.get("GDEF")).apply(glyphs, () => false, () => {}))).toBe(true);
  expect(glyphs.map(glyph => glyph.advanceX)).toEqual([40, 0, 0]);
});

test("keeps marks selected by the lookup's GDEF filtering set", () => {
  const tables = fontTables("mark-set"), glyphs = positions([2, 1, 3]);
  finish(new GlyphPositioning(tables.get("GPOS")!, tables.get("GDEF")).apply(glyphs, () => false, () => {}));
  expect(glyphs.map(glyph => glyph.advanceX)).toEqual([0, 0, 0]);
});

test("bounds GPOS lookup scanning, allocation and cancellation", () => {
  const tables = fontTables("pairs"), font = new GlyphPositioning(tables.get("GPOS")!);
  for (const field of ["step", "allocate"] as const) {
    const reason = new Error(`stop ${field}`);
    const step = (): boolean => { if (field === "step") throw reason; return false; };
    const allocate = (): void => { if (field === "allocate") throw reason; };
    expect(() => finish(font.apply(positions([2, 3]), step, allocate))).toThrow(reason);
  }
  const execution = font.apply(positions([2, 3]), () => true, () => {});
  expect(execution.next().done).toBe(false);
});

test("rejects out-of-table positioning offsets and unsupported extensions", () => {
  const table = fontTables("pairs").get("GPOS")!;
  for (const field of [4, 6, 8]) {
    const bytes = table.slice(); new DataView(bytes.buffer).setUint16(field, 65535);
    expect(() => finish(new GlyphPositioning(bytes).apply(positions([2, 3]), () => false, () => {}))).toThrow();
  }
  const bytes = fontTables("extension").get("GPOS")!, view = new DataView(bytes.buffer);
  const list = view.getUint16(8), lookup = list + view.getUint16(list + 2), extension = lookup + view.getUint16(lookup + 6);
  view.setUint16(extension + 2, 9);
  expect(() => finish(new GlyphPositioning(bytes).apply(positions([2, 3]), () => false, () => {}))).toThrow("extension lookup");
});

test("applies a required kerning feature even when the optional feature list is empty", () => {
  const bytes = fontTables("pairs").get("GPOS")!, view = new DataView(bytes.buffer);
  const scripts = view.getUint16(4), script = scripts + view.getUint16(scripts + 6), language = script + view.getUint16(script);
  view.setUint16(language + 2, 0); view.setUint16(language + 4, 0);
  const glyphs = positions([2, 3]);
  expect(finish(new GlyphPositioning(bytes).apply(glyphs, () => false, () => {}))).toBe(true);
  expect(glyphs[0]!.advanceX).toBe(40);
});
