import { expect, it, vi } from "vitest";
import { CFFParser } from "../vendor/pdfjs-fonts.mjs";
import { getStandardFontOutlines } from "./standard-outlines.js";

it.each(["Helvetica", "Symbol", "ZapfDingbats"])("reads %s text encoding without parsing its outline program", name => {
  const parse = vi.spyOn(CFFParser.prototype, "parse");
  try {
    const font = getStandardFontOutlines(name, { onAllocation() {} });
    expect(font.encoding[32]).toBe("space");
    expect(font.defaultUnicode.get(32)).toBe(" ");
    expect(font.defaultUnicode.get(0)).toBe("");
    expect(parse).not.toHaveBeenCalled();
    expect(font.getAdvanceWidth1000(32)).toBeGreaterThan(0);
    expect(parse).toHaveBeenCalledOnce();
    expect(font.getGlyphOutline(32)).toEqual([]);
    expect(parse).toHaveBeenCalledOnce();
  } finally { parse.mockRestore(); }
});

it("admits a deferred outline program to its owner before parsing and retries a refused load", () => {
  const parse = vi.spyOn(CFFParser.prototype, "parse");
  let reject = false;
  const failure = new Error("outline memory refused");
  try {
    const font = getStandardFontOutlines("Helvetica", { onAllocation() { if (reject) throw failure; } });
    reject = true;
    expect(() => font.getAdvanceWidth1000(65)).toThrow(failure);
    expect(() => font.getGlyphOutline(65)).toThrow(failure);
    expect(parse).not.toHaveBeenCalled();
    reject = false;
    expect(font.getAdvanceWidth1000(65)).toBe(667);
    expect(font.getGlyphOutline(65).length).toBeGreaterThan(0);
    expect(parse).toHaveBeenCalledOnce();
  } finally { parse.mockRestore(); }
});
