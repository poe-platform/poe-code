import { cosArray, cosDict, cosName, cosNumber, cosStream, decodeWinAnsiByte, type ParsedCosDocument, type PdfCosDict } from "@poe-code/pdf-ast";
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
  // Glyph names collapse NBSP to space. Map the writer's single-byte repertoire
  // explicitly without changing its encoding, outlines, or advances.
  const mapping = ["/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Courier-WinAnsi-UCS def", "/CMapType 2 def",
    "1 begincodespacerange", "<00> <ff>", "endcodespacerange"];
  for (let start = 32; start < 256; start += 100) {
    const end = Math.min(start + 100, 256);
    mapping.push(`${end - start} beginbfchar`);
    for (let code = start; code < end; code++) {
      mapping.push(`<${code.toString(16)}> <${decodeWinAnsiByte(code).charCodeAt(0).toString(16).padStart(4, "0")}>`);
    }
    mapping.push("endbfchar");
  }
  mapping.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end");
  const unicode = cos.allocateObject(cosStream(new TextEncoder().encode(mapping.join("\n")), {compress: true}));
  return cosDict({Type: cosName("Font"), Subtype: cosName("TrueType"), BaseFont: cosName(font.postScriptName),
    Encoding: cosName("WinAnsiEncoding"), FirstChar: cosNumber(0), LastChar: cosNumber(255),
    Widths: cosArray(Array.from({length: 256}, () => cosNumber(600))), FontDescriptor: descriptor, ToUnicode: unicode});
}
