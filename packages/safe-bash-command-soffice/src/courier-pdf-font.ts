import { cosArray, cosDict, cosName, cosNumber, cosStream, type ParsedCosDocument, type PdfCosDict } from "@poe-code/pdf-ast";
import { docxEmbeddedFont } from "./docx-pdf-font.js";

/** Replace only Courier's outlines, retaining the writer's WinAnsi bytes and
 * 600-unit widths. The four bundled faces bound memory independently of input. */
export function courierPdfFont(cos: ParsedCosDocument, name: string): PdfCosDict | undefined {
  if (!["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"].includes(name)) return undefined;
  const bold = name.includes("Bold"), italic = name.includes("Oblique");
  const font = docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", "Courier");
  const program = cos.allocateObject(cosStream(font.bytes, {dict: cosDict({Length1: cosNumber(font.bytes.length)}), compress: true}));
  const descriptor = cos.allocateObject(cosDict({Type: cosName("FontDescriptor"), FontName: cosName(font.postScriptName),
    Flags: cosNumber(font.flags), FontBBox: cosArray(font.bbox.map(value => cosNumber(value))),
    ItalicAngle: cosNumber(font.italicAngle), Ascent: cosNumber(font.ascender), Descent: cosNumber(font.descender),
    CapHeight: cosNumber(font.capHeight), StemV: cosNumber(80), FontFile2: program}));
  return cosDict({Type: cosName("Font"), Subtype: cosName("TrueType"), BaseFont: cosName(font.postScriptName),
    Encoding: cosName("WinAnsiEncoding"), FirstChar: cosNumber(0), LastChar: cosNumber(255),
    Widths: cosArray(Array.from({length: 256}, () => cosNumber(600))), FontDescriptor: descriptor});
}
