import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearMmdcFontCaches,
  getEmbeddedFont,
  getEmbeddedFontBytes,
  getGlyphOutline
} from "./font.js";

test("Gallery Ink exposes the bundled TTF and every mapped advance", () => {
  const bytes = getEmbeddedFontBytes("gallery");
  const font = getEmbeddedFont("gallery");
  assert.equal(font.unitsPerEm, 1000);
  assert.equal(font.numGlyphs, 668);
  assert.equal(font.cmap.size, 667);
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const tables = new Map<string, number>();
  for (let i = 12; i < 12 + view.getUint16(4) * 16; i += 16) {
    tables.set(new TextDecoder().decode(bytes.subarray(i, i + 4)), view.getUint32(i + 8));
  }
  const metrics = view.getUint16(tables.get("hhea")! + 34);
  for (const [cp, gid] of font.cmap) {
    const glyph = getGlyphOutline(cp, "gallery")!;
    assert.equal(glyph.advanceWidth, view.getUint16(tables.get("hmtx")! + 4 * Math.min(gid, metrics - 1)));
    const offset = tables.get("glyf")! + view.getUint32(tables.get("loca")! + gid * 4);
    if (cp === 32 || cp === 160) {
      assert.equal(glyph.contours.length, 0);
    } else {
      assert.equal(glyph.contours.length, view.getInt16(offset));
      assert.ok(glyph.contours.length > 0);
    }
  }
});

test("Gallery uses unshifted outlines and space at all weights", () => {
  for (const weight of [400, 500, 600, 700] as const) {
    const a = getGlyphOutline(65, "gallery", weight)!;
    assert.deepEqual([a.advanceWidth, a.xMin, a.yMin, a.xMax, a.yMax], [784, 40, -3, 741, 703]);
    assert.deepEqual(
      a.contours.map((c) => c.length),
      [107, 21]
    );
    assert.equal(getGlyphOutline(32, "gallery", weight)!.advanceWidth, 300);
  }
});

test("Gallery falls back to weighted UI and mono in the same units", () => {
  for (const weight of [400, 700] as const) {
    for (const cp of [0x394, 0x2243]) {
      const fallback = getGlyphOutline(cp, "ui", weight);
      assert.ok(fallback);
      assert.deepEqual(getGlyphOutline(cp, "gallery", weight), fallback);
    }
  }
  assert.equal(getGlyphOutline(0xe000, "gallery"), undefined);
  assert.deepEqual(
    [
      getGlyphOutline(65)?.advanceWidth,
      getGlyphOutline(65, "ui", 700)?.advanceWidth,
      getGlyphOutline(65, "mono")?.advanceWidth
    ],
    [675, 768, 635]
  );
});

test("render cleanup retains private decoded fonts only until eviction", async (t) => {
  await new Promise((resolve) => setTimeout(resolve, 30));
  const decode = t.mock.method(globalThis, "atob");
  const font = getEmbeddedFont();
  const gid = font.cmap.get(65);
  (font.cmap as Map<number, number>).clear();
  const glyph = getGlyphOutline(65)!;
  Reflect.set(glyph.contours[0]![0]!, "x", -999);
  clearMmdcFontCaches();
  assert.equal(getEmbeddedFont().cmap.get(65), gid);
  assert.notEqual(getGlyphOutline(65)!.contours[0]![0]!.x, -999);
  assert.equal(decode.mock.callCount(), 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  getEmbeddedFont();
  assert.equal(decode.mock.callCount(), 2);
});
