import { dictGet, type PdfCosNode } from "../ast.js";
import { PdfError } from "../errors.js";
import { decodeWinAnsiByte, encodeWinAnsiChar, resolveGlyphNameOptional, STANDARD_14_FONTS, normalizeStandard14FontName } from "../fonts/standard14.js";
import { getEncoding, getMetrics } from "../vendor/pdfjs-fonts.mjs";

export function encodeFormWinAnsi(character: string): number {
  const point = character.codePointAt(0)!;
  if (point >= 32 && point < 127) return point;
  const code = encodeWinAnsiChar(character);
  if (decodeWinAnsiByte(code) !== character) throw new PdfError("E_CAPABILITY", `Form font cannot encode ${JSON.stringify(character)}`);
  return code;
}

export interface FormAppearanceFont {
  encodeCharacter(character: string): number | Uint8Array;
  characterWidth(character: string): number;
  ascent: number;
  descent: number;
  bboxTop: number;
  bboxBottom: number;
}

/** Invert a simple font's encoding without changing its resources or metrics. */
export function* formAppearanceFontSteps(font: PdfCosNode): Generator<PdfCosNode | undefined, FormAppearanceFont | undefined, PdfCosNode | undefined> {
  const dict = yield font;
  if (dict?.kind !== "dict") throw new PdfError("E_CAPABILITY", "Form font resource is not a font dictionary");
  const subtype = yield dictGet(dict, "Subtype"), baseFont = yield dictGet(dict, "BaseFont");
  // Composite and embedded encodings use the same resolver as page text.
  if (subtype?.kind === "name" && ["Type0", "Type3"].includes(subtype.decoded)) return undefined;
  if (subtype?.kind !== "name" || !["Type1", "TrueType", "MMType1"].includes(subtype.decoded)) throw new PdfError("E_CAPABILITY", "Cannot encode form text with this font subtype");
  const encoding = yield dictGet(dict, "Encoding");
  const base = encoding?.kind === "dict" ? yield dictGet(encoding, "BaseEncoding") : encoding;
  if (base === undefined && (baseFont?.kind !== "name" || !Object.hasOwn(STANDARD_14_FONTS, baseFont.decoded))) {
    return undefined;
  }
  const encodingName = base?.kind === "name" ? base.decoded : baseFont?.kind === "name" && baseFont.decoded === "Symbol" ? "SymbolSetEncoding"
    : baseFont?.kind === "name" && baseFont.decoded === "ZapfDingbats" ? "ZapfDingbatsEncoding" : "StandardEncoding";
  const names = getEncoding(encodingName);
  if (!names) throw new PdfError("E_CAPABILITY", `Unsupported form font encoding: ${encodingName}`);
  const metric = baseFont?.kind === "name" ? getMetrics()[baseFont.decoded] : undefined;
  const glyphWidths = typeof metric === "function" ? metric() : undefined;
  const widths = new Map<number, number>();
  const codes = new Map<number, string>();
  for (let code = 0; code < 256; code++) {
    const name = names[code];
    if (name) { widths.set(code, typeof metric === "number" ? metric : glyphWidths?.[name] ?? 0); const character = resolveGlyphNameOptional(name); if (character) codes.set(code, character); }
  }
  const differences = yield encoding?.kind === "dict" ? dictGet(encoding, "Differences") : undefined;
  if (differences?.kind === "array") {
    let code = 0;
    for (const item of differences.items) {
      const entry = yield item;
      if (entry?.kind === "number") code = entry.value;
      else if (entry?.kind === "name") {
        if (Number.isInteger(code) && code >= 0 && code <= 255) {
          widths.set(code, typeof metric === "number" ? metric : glyphWidths?.[entry.decoded] ?? 0);
          codes.delete(code); const character = resolveGlyphNameOptional(entry.decoded); if (character) codes.set(code, character);
        }
        code++;
      }
    }
  }
  const byCharacter = new Map<string, number>();
  for (const [code, character] of codes) if (!byCharacter.has(character)) byCharacter.set(character, code);
  const explicit = yield dictGet(dict, "Widths"), first = yield dictGet(dict, "FirstChar");
  const descriptor = yield dictGet(dict, "FontDescriptor");
  const ascent = yield descriptor?.kind === "dict" ? dictGet(descriptor, "Ascent") : undefined;
  const descent = yield descriptor?.kind === "dict" ? dictGet(descriptor, "Descent") : undefined;
  const vertical = STANDARD_14_FONTS[normalizeStandard14FontName(baseFont?.kind === "name" ? baseFont.decoded : "Helvetica")];
  const bbox = yield descriptor?.kind === "dict" ? dictGet(descriptor, "FontBBox") : undefined;
  const top = yield bbox?.kind === "array" ? bbox.items[3] : undefined;
  const bottom = yield bbox?.kind === "array" ? bbox.items[1] : undefined;
  const missing = yield descriptor?.kind === "dict" ? dictGet(descriptor, "MissingWidth") : undefined;
  if (explicit?.kind === "array" && first?.kind === "number") {
    for (let code = 0; code < 256; code++) {
      const index = code - first.value;
      const width = yield explicit.items[index];
      widths.set(code, width?.kind === "number" ? width.value : missing?.kind === "number" ? missing.value : 0);
    }
  }
  const encodeCharacter = (character: string) => {
    const code = byCharacter.get(character);
    if (code === undefined) throw new PdfError("E_CAPABILITY", `Form font cannot encode ${JSON.stringify(character)}`);
    return code;
  };
  return { encodeCharacter, characterWidth: character => (widths.get(encodeCharacter(character)) ?? 0) / 1000,
    ascent: (ascent?.kind === "number" ? ascent.value : vertical.ascender) / 1000,
    descent: (descent?.kind === "number" ? descent.value : vertical.descender) / 1000,
    bboxTop: (top?.kind === "number" ? top.value : vertical.bbox[3]) / 1000,
    bboxBottom: (bottom?.kind === "number" ? bottom.value : vertical.bbox[1]) / 1000 };
}
