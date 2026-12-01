import { expect, it } from "vitest";
import { getStandardFontOutlines } from "./standard-outlines.js";

it.each(["Arial", "Arial-BoldItalicMT", "TimesNewRoman", "Times-Bold", "CourierNew", "Courier-Oblique", "Tahoma"])("renders Czech carons using the %s font's own outlines", name => {
  const font = getStandardFontOutlines(name);
  for (const letter of "čěřČĚŘ") {
    const base = font.getGlyphOutline(letter.normalize("NFD").codePointAt(0)!);
    const composed = font.getGlyphOutline(letter.codePointAt(0)!);
    expect(composed.length).toBeGreaterThan(base.length);
    expect(composed.slice(0, base.length)).toEqual(base);
  }
  expect(font.getGlyphOutline(32)).toEqual([]);
});

it("admits composed outlines even when their component glyphs are cached", () => {
  let reject = false;
  const font = getStandardFontOutlines("Helvetica", { onAllocation() {
    if (reject) throw new Error("composition refused");
  } });
  expect(font.getGlyphOutline(0x10d).length).toBeGreaterThan(0);
  reject = true;
  expect(() => font.getGlyphOutline(0x10d)).toThrow("composition refused");
});

it.each(["ArialMT", "Helvetica", "Times-Roman", "Courier"])("paints explicit soft hyphens with the %s fallback hyphen", name => {
  const font = getStandardFontOutlines(name);
  const hyphen = font.getGlyphOutline(0x2d);
  expect(hyphen.length).toBeGreaterThan(0);
  expect(font.getGlyphOutline(0xad)).toEqual(hyphen);
  expect(font.getGlyphOutline(0x20)).toEqual([]);
});

it("supports canonical Unicode equivalents of Adobe glyph names", () => {
  const font = getStandardFontOutlines("Symbol");
  expect(font.getGlyphOutline(0x03a9)).toEqual(font.getGlyphOutline(0x2126));
  expect(font.getGlyphOutline(0x03bc)).toEqual(font.getGlyphOutline(0x00b5));
  expect(font.getGlyphOutline(0x0394).length).toBeGreaterThan(0);
});
it("falls back to bundled Symbol and Dingbats outlines for missing Unicode characters", () => {
  const font = getStandardFontOutlines("Helvetica");
  expect(font.getGlyphOutline(0x03b1)).toEqual(getStandardFontOutlines("Symbol").getGlyphOutline(0x03b1));
  expect(font.getGlyphOutline(0x2708)).toEqual(getStandardFontOutlines("ZapfDingbats").getGlyphOutline(0x2708));
  expect(font.getGlyphOutline(0x03b1).length).toBeGreaterThan(0);
});

it("does not replace ordinary Latin glyphs with compatibility forms", () => {
  const segments = getStandardFontOutlines("Helvetica").getGlyphOutline(0x61);
  const yValues = segments.flatMap(segment => segment.kind === "cubic" ? [segment.y1, segment.y2, segment.y] : segment.kind === "move" || segment.kind === "line" ? [segment.y] : []);
  // Lowercase a reaches the baseline; the feminine ordinal U+00AA does not.
  expect(Math.min(...yValues)).toBeLessThan(0.05);
});

it("avoids per-byte callback allocations when decoding standard CFF font outlines", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./standard-outlines.ts", import.meta.url), "utf8");
  expect(source).not.toContain("Uint8Array.from(atob");
});

it("admits owned fonts even when the unowned font cache is warm", () => {
  getStandardFontOutlines("Helvetica");
  const failure = new Error("font owner refused allocation");
  expect(() => getStandardFontOutlines("Helvetica", { onAllocation() { throw failure; } })).toThrow(failure);
});

it("keeps outline and fallback admission with each font owner", () => {
  const baseline = getStandardFontOutlines("Helvetica");
  let reject = false;
  const failure = new Error("outline owner refused allocation");
  const owned = getStandardFontOutlines("Helvetica", { onAllocation() { if (reject) throw failure; } });
  expect(owned.getGlyphOutline(65)).toEqual(baseline.getGlyphOutline(65));
  reject = true;
  expect(() => owned.getGlyphOutline(66)).toThrow(failure);
  expect(() => owned.getGlyphOutline(0x03b1)).toThrow(failure);
  const independent = getStandardFontOutlines("Helvetica", { onAllocation() {} });
  expect(independent.getGlyphOutline(66)).toEqual(baseline.getGlyphOutline(66));
});

it("uses portable CJK outlines without allocating the entire fallback font", () => {
  let bytes = 0;
  const font = getStandardFontOutlines("UnembeddedJapanese", { onAllocation(size) { bytes += size; } });
  font.getGlyphOutline(0x2708); // Exclude the existing Symbol and Dingbats setup.
  const before = bytes;
  const hiragana = font.getGlyphOutline(0x3042);
  expect(hiragana.length).toBeGreaterThan(10);
  expect(font.getGlyphOutline(0x301c).length).toBeGreaterThan(0);
  expect(font.getGlyphOutline(0x30fc).length).toBeGreaterThan(0);
  expect(font.getGlyphOutline(0x2015).length).toBeGreaterThan(0);
  expect(bytes - before).toBeLessThan(2 * 1024 * 1024);
  expect(font.getGlyphOutline(0x65e5).length).toBeGreaterThan(0);
  expect(font.getGlyphOutline(0x672c).length).toBeGreaterThan(0);
  expect(font.getGlyphOutline(0x4e2d).length).toBeGreaterThan(0);
  expect(font.getGlyphOutline(0x3000)).toEqual([]); // Ideographic space.
  expect(font.getGlyphOutline(0x10ffff)).toEqual([]);
});

it("admits CJK fallback parsing and outlines to each font owner", () => {
  expect(getStandardFontOutlines("Helvetica").getGlyphOutline(0x3042).length).toBeGreaterThan(0);
  let reject = false;
  const failure = new Error("CJK font owner refused allocation");
  const font = getStandardFontOutlines("Helvetica", { onAllocation() { if (reject) throw failure; } });
  font.getGlyphOutline(0x2708); // Warm the preceding Symbol and Dingbats fallbacks.
  reject = true;
  expect(() => font.getGlyphOutline(0x3042)).toThrow(failure);
  reject = false;
  font.getGlyphOutline(0x3042);
  reject = true;
  expect(() => font.getGlyphOutline(0x3044)).toThrow(failure);
});

it("selects vertical CJK punctuation forms without rotating horizontal text", () => {
  const font = getStandardFontOutlines("UnembeddedJapanese");
  function bounds(segments: ReturnType<typeof font.getGlyphOutline>) {
    const points = segments.flatMap(segment => segment.kind === "close" ? [] : [[segment.x, segment.y]]);
    return [Math.max(...points.map(p => p[0]!)) - Math.min(...points.map(p => p[0]!)),
      Math.max(...points.map(p => p[1]!)) - Math.min(...points.map(p => p[1]!))];
  }
  for (const cp of [0x301c, 0x30fc, 0x2015]) {
    const [width, height] = bounds(font.getGlyphOutline(cp));
    const [verticalWidth, verticalHeight] = bounds(font.getGlyphOutline(cp, true));
    expect(width!).toBeGreaterThan(height! * 2);
    expect(verticalHeight!).toBeGreaterThan(verticalWidth! * 2);
  }
});
