import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { cosArray, cosDict, cosName, cosNumber, cosStream } from "../ast.js";
import { resolvePageFonts } from "../fonts/resolve.js";
import { formResolvedFont } from "./form-resolved-font.js";
import { serializeFormAppearanceChunks } from "./form-appearance-chunks.js";

it("uses encoding codespaces for bytes and descendant CIDs for widths", () => {
  const doc = PdfDocument.create();
  const stream = (text: string) => doc.cos.allocateObject(cosStream(new TextEncoder().encode(text), { compress: true }));
  const font = cosDict({ Subtype: cosName("Type0"),
    Encoding: stream("2 begincodespacerange <00> <7F> <800000> <80FFFF> endcodespacerange 2 begincidchar <28> 4 <800001> 9 endcidchar"),
    ToUnicode: stream("2 beginbfchar <28> <0391> <800001> <D83DDE80> endbfchar"),
    DescendantFonts: cosArray([cosDict({ Subtype: cosName("CIDFontType2"), DW: cosNumber(1000), W: cosArray([cosNumber(4), cosArray([cosNumber(0)]), cosNumber(9), cosArray([cosNumber(750)])]),
      FontDescriptor: cosDict({ FontBBox: cosArray([-100, -300, 1000, 950].map(v => cosNumber(v))) }) })]) });
  const resolved = resolvePageFonts(doc.cos, cosDict({ Font: cosDict({ F: font }) }), "F").get("F");
  let admitted = 0;
  const metrics = formResolvedFont(resolved, bytes => { admitted += bytes; });
  expect(metrics.encodeCharacter("Α")).toEqual(Uint8Array.of(40));
  expect(metrics.encodeCharacter("🚀")).toEqual(Uint8Array.of(128, 0, 1));
  expect(metrics.characterWidth("Α")).toBe(0);
  expect(metrics.characterWidth("🚀")).toBe(0.75);
  expect(metrics.bboxTop).toBeCloseTo(0.95, 12);
  expect(metrics.bboxBottom).toBeCloseTo(-0.3, 12);
  expect(Buffer.concat([...serializeFormAppearanceChunks("Α🚀", { width: 40, height: 20, ...metrics })]).toString()).toContain(String.raw`(\(\200\000\001) Tj`);
  expect(() => metrics.encodeCharacter("漢")).toThrow('cannot encode "漢"');
  expect(admitted).toBeGreaterThan(0);
  const failure = new Error("font owner exhausted");
  expect(() => formResolvedFont(resolved, () => { throw failure; })).toThrow(failure);
});

it("encodes CJK Unicode CMaps without constructing a Unicode-sized inverse map", () => {
  const doc = PdfDocument.create();
  const resolved = resolvePageFonts(doc.cos, cosDict({ Font: cosDict({ F: cosDict({ Subtype: cosName("Type0"), Encoding: cosName("UniGB-UTF16-H"),
    DescendantFonts: cosArray([cosDict({ Subtype: cosName("CIDFontType2") })]) }) }) }), "F").get("F");
  const metrics = formResolvedFont(resolved, () => { throw new Error("unexpected inverse allocation"); });
  expect(metrics.encodeCharacter("漢")).toEqual(Uint8Array.of(0x6f, 0x22));
  expect(metrics.characterWidth("漢")).toBe(1);
  expect(() => metrics.encodeCharacter("\u{10ffff}")).toThrow("cannot encode");
});
