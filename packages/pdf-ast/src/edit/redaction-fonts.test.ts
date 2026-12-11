import { describe, expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet } from "../index.js";
import type { PdfContentNode, PdfCosDict, PdfPlacedGlyph } from "../ast.js";

function documentWithText(content: string, fonts: PdfCosDict): PdfDocument {
  const doc = PdfDocument.create();
  const page = doc.addPage([400, 300]);
  dictSet(page.getResourcesDict(), "Font", fonts);
  page.setRawContentStream(new TextEncoder().encode(content));
  return PdfDocument.load(doc.save());
}

function simpleFont(encoding = cosName("WinAnsiEncoding")): PdfCosDict {
  return cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), Encoding: encoding });
}

function fontKeys(nodes: readonly PdfContentNode[]): string[] {
  return nodes.flatMap(node => node.kind === "text-object"
    ? node.commands.flatMap(command => command.kind === "font" ? [command.fontName] : [])
    : node.kind === "graphics-group" ? fontKeys(node.ops)
      : node.kind === "marked-content" ? fontKeys(node.children) : []);
}

function redactGlyph(doc: PdfDocument, glyph: PdfPlacedGlyph): PdfDocument {
  const [x0, y0, x1, y1] = glyph.bbox;
  const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
  doc.getPage(0).redact([x - 0.01, y - 0.01, x + 0.01, y + 0.01]);
  return PdfDocument.load(doc.save());
}

function expectSameGlyphs(actual: readonly PdfPlacedGlyph[], expected: readonly PdfPlacedGlyph[]): void {
  expect(actual).toHaveLength(expected.length);
  for (const [index, glyph] of actual.entries()) {
    const original = expected[index]!;
    expect(glyph.charCode).toBe(original.charCode);
    expect(glyph.unicode).toBe(original.unicode);
    expect(glyph.fontName).toBe(original.fontName);
    expect(glyph.color).toEqual(original.color);
    expect(glyph.fontSize).toBeCloseTo(original.fontSize, 5);
    glyph.matrix.forEach((value, at) => expect(value).toBeCloseTo(original.matrix[at]!, 5));
    glyph.bbox.forEach((value, at) => expect(value).toBeCloseTo(original.bbox[at]!, 5));
  }
}

describe("partial redaction font preservation", () => {
  it.each(["F1", "Helvetica"])("keeps the original %s resource binding after save", key => {
    const doc = documentWithText(`BT /${key} 18 Tf 20 80 Td (PUBLIC SYNTH-4821 VISIBLE) Tj ET`, cosDict({ [key]: simpleFont() }));
    doc.getPage(0).redact([90.02, 76, 197.048, 99]);
    const saved = PdfDocument.load(doc.save());
    const page = saved.getPage(0);
    const fonts = saved.cos.resolveDict(dictGet(page.getResourcesDict(), "Font"))!;
    expect(new Set(fontKeys(page.getContentAst()))).toEqual(new Set([key]));
    for (const name of fontKeys(page.getContentAst())) expect(dictGet(fonts, name)).toBeDefined();
    expect(saved.extractText()).toContain("PUBLIC");
    expect(saved.extractText()).toContain("VISIBLE");
    expect(saved.extractText()).not.toContain("SYNTH");
  });

  it("retains source bytes when ToUnicode differs from the painted encoding", () => {
    const font = simpleFont();
    dictSet(font, "ToUnicode", cosStream(new TextEncoder().encode("1 begincodespacerange <00> <FF> endcodespacerange 3 beginbfchar <41> <0058> <42> <0059> <43> <005A> endbfchar")));
    const doc = documentWithText("BT /Custom 18 Tf 20 80 Td (ABC) Tj ET", cosDict({ Custom: font }));
    const before = doc.getPage(0).evaluateDisplayList().glyphs;
    expect(before.map(g => g.unicode).join("")).toBe("XYZ");
    const saved = redactGlyph(doc, before[1]!);
    expectSameGlyphs(saved.getPage(0).evaluateDisplayList().glyphs, [before[0]!, before[2]!]);
    expect(fontKeys(saved.getPage(0).getContentAst())).toEqual(["Custom"]);
  });

  it.each(["Identity-H", "Identity-V"])("retains multibyte %s glyph codes and advances", encoding => {
    const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type0"), BaseFont: cosName("SubsetFont"), Encoding: cosName(encoding),
      ToUnicode: cosStream(new TextEncoder().encode("1 begincodespacerange <0000> <FFFF> endcodespacerange 3 beginbfchar <0001> <0041> <0002> <0042> <0003> <0043> endbfchar")),
      DescendantFonts: cosArray([cosDict({ Type: cosName("Font"), Subtype: cosName("CIDFontType2"), BaseFont: cosName("SubsetFont"), DW: cosNumber(1000) })]),
    });
    const doc = documentWithText("BT /Subset 18 Tf 100 180 Td <000100020003> Tj ET", cosDict({ Subset: font }));
    const before = doc.getPage(0).evaluateDisplayList().glyphs;
    expect(before.map(g => g.unicode).join("")).toBe("ABC");
    const saved = redactGlyph(doc, before[1]!);
    expectSameGlyphs(saved.getPage(0).evaluateDisplayList().glyphs, [before[0]!, before[2]!]);
  });

  it.each(["1 0 0 1", "0 1 -1 0", "1 0.3 0.2 1"])("keeps text state and TJ spacing with matrix %s", matrix => {
    const doc = documentWithText(`q 1.5 0 0 1.5 5 10 cm 0.2 0.4 0.6 rg BT /F1 18 Tf 2 Tc 4 Tw 70 Tz 3 Ts 24 TL ${matrix} 40 80 Tm [(A ) 120 (B) -40 (C)] TJ T* (D) Tj ET Q`, cosDict({ F1: simpleFont() }));
    const before = doc.getPage(0).evaluateDisplayList().glyphs;
    const saved = redactGlyph(doc, before.find(g => g.unicode === "B")!);
    expectSameGlyphs(saved.getPage(0).evaluateDisplayList().glyphs, before.filter(g => g.unicode !== "B"));
  });

  it("keeps font changes and inherited text state across text objects", () => {
    const doc = documentWithText("BT /First 18 Tf 20 80 Td (AB) Tj /Second 24 Tf (CD) Tj ET BT 20 150 Td (EFG) Tj ET", cosDict({ First: simpleFont(), Second: simpleFont() }));
    const before = doc.getPage(0).evaluateDisplayList().glyphs;
    const saved = redactGlyph(doc, before.find(g => g.unicode === "F")!);
    expectSameGlyphs(saved.getPage(0).evaluateDisplayList().glyphs, before.filter(g => g.unicode !== "F"));
    expect(fontKeys(saved.getPage(0).getContentAst())).toEqual(["First", "Second"]);
  });

  it("keeps distinct bindings for fonts with the same BaseFont and different encodings", () => {
    const custom = simpleFont();
    dictSet(custom, "Encoding", cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(67), cosName("Z"), cosName("Euro")]) }));
    const doc = documentWithText("BT /First 18 Tf 20 80 Td (AB) Tj /Second 24 Tf (CD) Tj ET", cosDict({ First: simpleFont(), Second: custom }));
    const before = doc.getPage(0).evaluateDisplayList().glyphs;
    expect(before.map(g => g.unicode).join("")).toBe("ABZ€");
    const saved = redactGlyph(doc, before[1]!);
    expectSameGlyphs(saved.getPage(0).evaluateDisplayList().glyphs, before.filter(g => g.unicode !== "B"));
    expect(fontKeys(saved.getPage(0).getContentAst())).toEqual(["First", "Second"]);
  });

  it("preserves word spacing when the removed glyph is a space", () => {
    const doc = documentWithText("BT /F1 18 Tf 2 Tc 8 Tw 75 Tz 20 80 Td (A B) Tj ET", cosDict({ F1: simpleFont() }));
    const before = doc.getPage(0).evaluateDisplayList().glyphs;
    const saved = redactGlyph(doc, before[1]!);
    expectSameGlyphs(saved.getPage(0).evaluateDisplayList().glyphs, [before[0]!, before[2]!]);
  });
});
