import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import { OpenTypeFont } from "./opentype.js";
import reference from "./gpos-variable.native.json" with { type: "json" };

const fonts = reference.fonts.map(font => ({ ...font, bytes: Uint8Array.from(atob(font.base64), c => c.charCodeAt(0)) }));

for (const font of fonts) test.each(font.native)(`${font.name} applies variable positioning at $style`, async row => {
  const evaluation = await evaluateScad(`use <font.ttf>
    m=textmetrics(${row.parameters});echo([m.position,m.size,m.advance,m.offset]);`, { readFile: async () => font.bytes });
  expect(evaluation.diagnostics).toEqual([]);
  const actual = (JSON.parse(evaluation.echoes[0]!.text.slice(6)) as number[][]).flat();
  row.metrics.flat().forEach((value, index) => expect(Math.abs(actual[index]! - value)).toBeLessThanOrEqual(1e-5 * Math.max(1, Math.abs(value))));
});

test("cancels variable positioning and recovers with a different named instance", () => {
  const font = new OpenTypeFont(fonts[0]!.bytes, 2);
  const glyphs = () => [{ id: font.glyphId(65), x: 0, y: 0, advanceX: 0, advanceY: 0 }];
  const run = font.position(glyphs(), () => true, () => {});
  let count = 0;
  while (!run.next().done) count++;
  expect(count).toBeGreaterThan(10);
  for (const stop of [1, count - 1]) {
    let ticks = 0;
    const reason = new Error("cancel font operation");
    const cancelled = font.position(glyphs(), () => { if (++ticks === stop) throw reason; return true; }, () => {});
    expect(() => { while (!cancelled.next().done) { /* Drain bounded layout. */ } }).toThrow(reason);
  }
  const regular = new OpenTypeFont(fonts[0]!.bytes, 1), glyph = glyphs();
  const recovered = regular.position(glyph, () => false, () => {});
  while (!recovered.next().done) { /* Drain bounded layout. */ }
  expect(glyph[0]!.x).toBeCloseTo(3, 2);
});

test.each(["regions", "items", "index", "words"])("rejects malformed variable positioning %s", field => {
  const bytes = fonts[0]!.bytes.slice(), view = new DataView(bytes.buffer);
  let definitions = 0;
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (String.fromCharCode(...bytes.subarray(record, record + 4)) === "GDEF") definitions = view.getUint32(record + 8);
  }
  const store = definitions + view.getUint32(definitions + 14);
  const regions = store + view.getUint32(store + 2), data = store + view.getUint32(store + 8);
  if (field === "regions") view.setUint16(regions, 65535);
  else if (field === "items") view.setUint16(data, 65535);
  else if (field === "index") view.setUint16(data + 6, 65535);
  else view.setUint16(data + 2, 65535);
  const font = new OpenTypeFont(bytes, 2), glyphs = [{ id: font.glyphId(65), x: 0, y: 0, advanceX: 0, advanceY: 0 }];
  expect(() => { for (const ignored of font.position(glyphs, () => false, () => {})) { /* Drain bounded layout. */ } }).toThrow("font variation");
});
