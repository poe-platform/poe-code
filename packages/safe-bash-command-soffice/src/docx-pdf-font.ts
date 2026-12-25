import { decodeFontBytes } from "./font-bytes.js";
import { fontTables } from "#font-tables";
import { docxListSymbolFont } from "./docx-list-symbol-font.js";
import { docxNoteSymbolFont } from "./docx-note-symbol-font.js";
import { docxCircleFont } from "./docx-circle-font.js";
import { decodeWinAnsiByte, measureStandard14TextWidth, cosArray, cosDict, cosName, cosNumber, parseTrueTypeFont, PdfDocument, PdfError, resolvePageFonts, encodeWinAnsiChar, type ParsedTrueTypeFont, type ResolvedPageFont } from "@poe-code/pdf-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { docxFontName, type DocxFontFamily } from "./docx-run-font.js";
import type { calcFontData } from "./calc-font-data.js";
import type { docxItalicUnicodeFontData } from "./docx-italic-unicode-font-data.js";

// Bundled faces bound decoding and metrics independently of document size.
const fonts = new Map<string, ParsedTrueTypeFont>();
const faces = new WeakMap<object, ParsedTrueTypeFont>();
const literalFonts = new WeakMap<ParsedTrueTypeFont, ParsedTrueTypeFont>();
const layoutFonts = new WeakMap<ParsedTrueTypeFont, ParsedTrueTypeFont>();
let japanese: ResolvedPageFont | undefined;

// Unicode spaces retain their advances when a face has no glyph. Figure space
// has no fixed em ratio: its fallback uses the selected face's digit width.
// Hair-space fallback is 1/16 em; faces with a glyph retain their own advance.
// Medium mathematical space uses Writer's measured 222/1000-em advance.
// Punctuation space takes its width from the selected face's period.
export const docxTypographicSpaces = new Map<string, number | undefined>([["\u2002", 0.5], ["\u2003", 1], ["\u2004", 1 / 3], ["\u2005", 0.25], ["\u2006", 1 / 6], ["\u2007", undefined], ["\u2008", undefined], ["\u2009", 0.2], ["\u200a", 1 / 16], ["\u202f", 0.2], ["\u205f", 0.222]]);

export function docxEmbeddedFont(style: keyof typeof calcFontData | "UnicodeBold" | keyof typeof docxItalicUnicodeFontData, family?: DocxFontFamily, bodyPaint = false): ParsedTrueTypeFont {
  if (family === "Symbol" || family === "Wingdings") return docxListSymbolFont(family);
  if (family === "OpenSymbol") return docxNoteSymbolFont();
  if (family === "Noto Sans") {
    if (style !== "Regular" && style !== "Bold" && style !== "Italic" && style !== "BoldItalic") throw new Error("Unsupported DOCX Noto Sans face: this simple-script style is not supported");
    const key = `${family}${style}`;
    let font = fonts.get(key);
    if (!font) {
      const bytes = readZipArchiveEntries(decodeFontBytes(fontTables.docxNotoSansFontData[style].zip)).get("font.ttf")!;
      font = parseTrueTypeFont(bytes);
      fonts.set(key, font);
    }
    return font;
  }
  const integerWidths = bodyPaint && (family === "Arial" || family === "Times New Roman" || family === "Carlito" || family === "DejaVu Sans" || family === "DejaVu Sans Mono")
    && (style === "Regular" || style === "Bold" || style === "Italic" || style === "BoldItalic");
  if (family === "DejaVu Sans") {
    if (style === "Regular") style = "Unicode";
    if (style === "Bold") style = "UnicodeBold";
    if (style === "Italic") style = "UnicodeItalic";
    if (style === "BoldItalic") style = "UnicodeBoldItalic";
  }
  const data = family === "DejaVu Sans Mono" ? fontTables.docxDejavuMonoFontData : family === "Arial" ? fontTables.calcFontData : (family === "Times New Roman" || family === "Times-Roman") ? fontTables.calcSerifFontData : family === "Courier" ? fontTables.calcMonoFontData : family === "NotoSerif" ? fontTables.docxNotoSerifFontData : family === "Carlito" ? fontTables.pptxCarlitoFontData : family === "Caladea" ? fontTables.docxCaladeaFontData : undefined;
  const key = (style === "UnicodeBold" || style === "UnicodeItalic" || style === "UnicodeBoldItalic" ? style : data && (style !== "Unicode" || family === "Courier") ? `${family}${style}` : style) + (integerWidths ? "Body" : "");
  let font = fonts.get(key);
  if (!font) {
    const face = style === "UnicodeItalic" || style === "UnicodeBoldItalic" ? fontTables.docxItalicUnicodeFontData[style] : style === "UnicodeBold" ? fontTables.docxBoldUnicodeFontData : style === "Unicode" && family === "Courier" ? fontTables.docxMonoUnicodeFontData : data && style !== "Unicode" ? data[style] : fontTables.calcFontData[style];
    font = faces.get(face);
    if (!font) {
      const bytes = readZipArchiveEntries(decodeFontBytes(face.zip)).get("font.ttf")!;
      font = parseTrueTypeFont(bytes);
      faces.set(face, font);
    }
    if (integerWidths || (family === "Arial" || family === "Times New Roman") && (style === "Regular" || style === "Bold" || style === "Italic" || style === "BoldItalic")) {
      // Simple-script painting can use Writer's integer division of embedded
      // hmtx advances. Layout and shaping retain their existing metrics.
      const parsed = font, widths = new Map<number, number>();
      const name = docxFontName(family, style === "Bold" || style === "BoldItalic", style === "Italic" || style === "BoldItalic");
      for (let code = 32; !integerWidths && code < 256; code++) {
        const character = decodeWinAnsiByte(code), gid = parsed.getGlyphId(character.codePointAt(0)!);
        if (gid) widths.set(gid, measureStandard14TextWidth(character, name, 1000));
      }
      font = {...parsed,
        getAdvanceWidth1000(cp) {return integerWidths ? Math.trunc(parsed.getAdvanceWidthUnits(parsed.getGlyphId(cp)) * 1000 / parsed.unitsPerEm) : widths.get(parsed.getGlyphId(cp)) ?? parsed.getAdvanceWidth1000(cp);},
        getAdvanceWidthUnits(gid) {return integerWidths ? Math.trunc(parsed.getAdvanceWidthUnits(gid) * 1000 / parsed.unitsPerEm) * parsed.unitsPerEm / 1000 : widths.has(gid) ? widths.get(gid)! * parsed.unitsPerEm / 1000 : parsed.getAdvanceWidthUnits(gid);}
      };
      layoutFonts.set(font, parsed);
    }
    fonts.set(key, font);
  }
  return font;
}

/** Isolate authored fi/ffi ToUnicode entries from optional ASCII clusters.
 * The physical face, shaping context and metrics remain shared. */
export function docxLiteralPdfFont(font: ParsedTrueTypeFont, character: string): ParsedTrueTypeFont {
  if (character !== "ﬁ" && character !== "ﬃ") return font;
  let literal = literalFonts.get(font);
  if (!literal) {literal = {...font}; literalFonts.set(font, literal);}
  return literal;
}

export function isDocxSimpleScript(cp: number): boolean {
  // Match the simple-script PDF writer's repertoire; combining and bidi controls
  // need shaping, even when a font happens to contain an isolated glyph.
  return cp >= 32 && cp <= 126 || cp >= 160 && cp <= 0x2af || cp === 0x2c6 ||
    cp >= 0x370 && cp <= 0x52f && !(cp >= 0x483 && cp <= 0x489) ||
    cp >= 0x1e00 && cp <= 0x1fff || cp === 0x2002 || cp === 0x2003 || cp === 0x2004 || cp === 0x2005 || cp === 0x2006 || cp === 0x2007 || cp === 0x2008 || cp === 0x2009 || cp === 0x200a || cp >= 0x2010 && cp <= 0x2027 || cp === 0x202f || cp >= 0x2030 && cp <= 0x2bff || cp === 0xfb01 || cp === 0xfb03;
}

/** Standard text, an embedded simple-script font, or the checked Japanese CMap. */
export function docxPdfFont(character: string, bold: boolean, italic: boolean, family?: DocxFontFamily, bodyPaint = false): ParsedTrueTypeFont | "standard" | "cjk" {
  const cp = character.codePointAt(0)!;
  if (family === "OpenSymbol" && (cp === 0xf02a || cp === 0x2022 || cp === 0x20 || cp === 0xe008 || cp === 0xe009 || cp === 0xe00b)) return docxNoteSymbolFont();
  const circle = docxCircleFont(cp);
  if (circle) return circle;
  // Retained table text keeps the same WinAnsi whitespace bytes as the buffered writer.
  if (character === "\n" || character === "\r" || character === "\t") return "standard";
  const unsupported = (): never => { throw new PdfError("E_CAPABILITY", `E_CAPABILITY: Word PDF has no supported font/shaping path for U+${cp.toString(16).toUpperCase().padStart(4, "0")}; use a converter with a font and shaping support for this character, or export to DOCX/text`); };
  if (family === "Symbol" || family === "Wingdings") {
    let font = docxListSymbolFont(family);
    if (!font.getGlyphId(cp) && family === "Wingdings") font = docxListSymbolFont("WingdingsFallback");
    return font.getGlyphId(cp) ? font : unsupported();
  }
  if (isDocxSimpleScript(cp)) {
    if (family !== "Noto Sans" && family !== "DejaVu Sans" && family !== "DejaVu Sans Mono" && family !== "Times New Roman" && family !== "Arial" && family !== "NotoSerif" && family !== "Caladea" && family !== "Carlito" && (encodeWinAnsiChar(character) !== 63 || character === "?")) return "standard";
    const style = bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular";
    let font = docxEmbeddedFont(style, family, bodyPaint);
    if (!font.getGlyphId(cp) && docxTypographicSpaces.has(character)) {
      // Use the selected face's blank outline with a distinct PDF width and
      // ToUnicode mapping. Unicode painting already isolates these characters.
      const key = `${family}${style}Space${cp}`;
      let space = fonts.get(key);
      if (!space) {
        const base = font, gid = base.getGlyphId(32), advance = character === "\u2008" ? base.getAdvanceWidth1000(46) : character === "\u2007" ? base.getAdvanceWidth1000(48) : character === "\u202f" && family === "Courier" ? base.getAdvanceWidth1000(32) / 2 : docxTypographicSpaces.get(character)! * 1000;
        space = {...base,
          getGlyphId(value) {return value === cp ? gid : base.getGlyphId(value);},
          getAdvanceWidth1000(value) {return value === cp ? advance : base.getAdvanceWidth1000(value);},
          getAdvanceWidthUnits(value) {return value === gid ? advance * base.unitsPerEm / 1000 : base.getAdvanceWidthUnits(value);},
          encodeTextToCidHex(value) {
            const encoded = base.encodeTextToCidHex(value.replaceAll(character, " "));
            if (value.includes(character)) encoded.usedGlyphs.set(gid, character);
            return encoded;
          }
        };
        fonts.set(key, space);
      }
      return space;
    }
    if (!font.getGlyphId(cp) || font.getAdvanceWidth1000(cp) <= 0) {
      // Authored ffi uses Writer's serif fallback when the selected face lacks
      // the scalar. Its Unicode identity is independent of optional GSUB.
      font = cp === 0xfb03 ? docxEmbeddedFont(style, "NotoSerif", bodyPaint) : docxEmbeddedFont("Unicode", family);
      if (!font.getGlyphId(cp) || font.getAdvanceWidth1000(cp) <= 0) unsupported();
    }
    return font;
  }
  if (cp >= 0x3000 && cp <= 0x30ff && cp !== 0x3099 && cp !== 0x309a ||
      cp >= 0x3400 && cp <= 0x9fff || cp >= 0xf900 && cp <= 0xfaff ||
      cp >= 0xff01 && cp <= 0xff9d || cp >= 0x20000 && cp <= 0x2fa1f) {
    japanese ??= resolvePageFonts(PdfDocument.create().cos, cosDict({Font: cosDict({CJK: cosDict({
      Subtype: cosName("Type0"), BaseFont: cosName("HeiseiMin-W3"), Encoding: cosName("UniJIS-UTF16-H"),
      DescendantFonts: cosArray([cosDict({Subtype: cosName("CIDFontType0"), DW: cosNumber(1000)})])
    })})})).get("CJK")!;
    const code = cp > 0xffff ? character.charCodeAt(0) * 65536 + character.charCodeAt(1) : cp;
    if (japanese.encodingCMap?.lookup(code)) return "cjk";
  }
  return unsupported();
}

/** Fit body text with the selected face's original hmtx advances, before PDF rounding. */
export function docxFitWidth(text: string, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily): number {
  let width = 0;
  for (const character of text) {
    const selected = docxPdfFont(character, bold, italic, family);
    if (selected === "standard") width += measureStandard14TextWidth(character, docxFontName(family, bold, italic), size);
    else if (selected === "cjk") width += size;
    else {
      const font = layoutFonts.get(selected) ?? selected;
      width += font.getAdvanceWidthUnits(font.getGlyphId(character.codePointAt(0)!)) * size / font.unitsPerEm;
    }
  }
  return width;
}

/** GetCharRect measures the physical face even when Courier paints as Standard 14. */
export function docxCursorWidth(text: string, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily): number {
  if (family !== "Courier") return docxFitWidth(text, size, bold, italic, family);
  const font = docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family);
  let width = 0;
  for (const character of text) {
    const glyph = font.getGlyphId(character.codePointAt(0)!);
    width += glyph ? font.getAdvanceWidthUnits(glyph) * size / font.unitsPerEm : docxFitWidth(character, size, bold, italic, family);
  }
  return width;
}
