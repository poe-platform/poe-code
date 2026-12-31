import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import fixtures from "./marks-fixtures.json" with { type: "json" };
import native from "./marks.native.json" with { type: "json" };
import vertical from "./vertical-marks.native.json" with { type: "json" };
import { GlyphPositioning, type GlyphPosition } from "./gpos.js";

test.each([...native, ...vertical])("matches native mark positioning: $name $letters $direction spacing=$spacing", async row => {
  const fixture = fixtures.fonts.find(font => font.name === row.name);
  const bytes = fixture && Uint8Array.from(atob(fixture.base64), character => character.charCodeAt(0));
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
  expect(Math.abs(meshVolume(mesh) - row.volume) / row.volume).toBeLessThan(fixture ? 1e-5 : 1e-4);
  const bounds = meshBounds(mesh);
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

test.each(["base", "stacked", "ligature"])("bounds mark positioning and preserves cancellation: %s", name => {
  const tables = fontTables(name), font = new GlyphPositioning(tables.get("GPOS")!, tables.get("GDEF"));
  for (const field of ["step", "allocate"] as const) {
    const reason = new Error(`stop ${field}`);
    const step = (): boolean => { if (field === "step") throw reason; return false; };
    const allocate = (): void => { if (field === "allocate") throw reason; };
    expect(() => finish(font.apply(positions([3, 2, 2]), step, allocate))).toThrow(reason);
  }
  const execution = font.apply(positions([3, 2, 2]), () => true, () => {});
  expect(execution.next().done).toBe(false);
});

test.each(["base", "stacked", "ligature"])("rejects malformed mark classes, arrays and anchors: %s", name => {
  for (const mutation of ["class", "array", "anchor"] as const) {
    const tables = fontTables(name), bytes = tables.get("GPOS")!, v = new DataView(bytes.buffer);
    const list = v.getUint16(8), lookup = list + v.getUint16(list + 2), subtable = lookup + v.getUint16(lookup + 6);
    const marks = subtable + v.getUint16(subtable + 8);
    if (mutation === "class") v.setUint16(marks + 2, v.getUint16(subtable + 6));
    else if (mutation === "array") v.setUint16(marks, 65535);
    else v.setUint16(marks + v.getUint16(marks + 4), 4);
    const font = new GlyphPositioning(bytes, tables.get("GDEF"));
    expect(() => finish(font.apply(positions([3, 2]), () => false, () => {}))).toThrow();
  }
});

test.each([2, 3])("rejects truncated anchor format %s", format => {
  const tables = fontTables("base"), bytes = tables.get("GPOS")!, v = new DataView(bytes.buffer);
  const list = v.getUint16(8), lookup = list + v.getUint16(list + 2), subtable = lookup + v.getUint16(lookup + 6);
  const marks = subtable + v.getUint16(subtable + 8), anchor = bytes.length - 6;
  v.setUint16(marks + 4, anchor - marks); v.setUint16(anchor, format);
  const font = new GlyphPositioning(bytes, tables.get("GDEF"));
  expect(() => finish(font.apply(positions([3, 2]), () => false, () => {}))).toThrow("truncated GPOS anchor");
});
