import { dictGet, type PdfCosNode } from "../ast.js";
import { PdfError } from "../errors.js";
import { decodeWinAnsiByte, encodeWinAnsiChar, resolveGlyphNameOptional, STANDARD_14_FONTS } from "../fonts/standard14.js";
import { getEncoding } from "../vendor/pdfjs-fonts.mjs";

export function encodeFormWinAnsi(character: string): number {
  const point = character.codePointAt(0)!;
  if (point >= 32 && point < 127) return point;
  const code = encodeWinAnsiChar(character);
  if (decodeWinAnsiByte(code) !== character) throw new PdfError("E_CAPABILITY", `Form font cannot encode ${JSON.stringify(character)}`);
  return code;
}

/** Invert a simple font's encoding without changing its resources or metrics. */
export function* formAppearanceEncodingSteps(font: PdfCosNode): Generator<PdfCosNode | undefined, (character: string) => number, PdfCosNode | undefined> {
  const dict = yield font;
  if (dict?.kind !== "dict") throw new PdfError("E_CAPABILITY", "Form font resource is not a font dictionary");
  const subtype = yield dictGet(dict, "Subtype"), baseFont = yield dictGet(dict, "BaseFont");
  if (subtype?.kind !== "name" || !["Type1", "TrueType", "MMType1"].includes(subtype.decoded)) throw new PdfError("E_CAPABILITY", "Cannot encode form text with this font subtype");
  const encoding = yield dictGet(dict, "Encoding");
  const base = encoding?.kind === "dict" ? yield dictGet(encoding, "BaseEncoding") : encoding;
  if (base === undefined && (baseFont?.kind !== "name" || !Object.hasOwn(STANDARD_14_FONTS, baseFont.decoded))) {
    throw new PdfError("E_CAPABILITY", "Cannot encode form text with an implicit embedded font encoding");
  }
  const encodingName = base?.kind === "name" ? base.decoded : baseFont?.kind === "name" && baseFont.decoded === "Symbol" ? "SymbolSetEncoding"
    : baseFont?.kind === "name" && baseFont.decoded === "ZapfDingbats" ? "ZapfDingbatsEncoding" : "StandardEncoding";
  const names = getEncoding(encodingName);
  if (!names) throw new PdfError("E_CAPABILITY", `Unsupported form font encoding: ${encodingName}`);
  const codes = new Map<number, string>();
  for (let code = 0; code < 256; code++) {
    const name = names[code];
    if (name) { const character = resolveGlyphNameOptional(name); if (character) codes.set(code, character); }
  }
  const differences = yield encoding?.kind === "dict" ? dictGet(encoding, "Differences") : undefined;
  if (differences?.kind === "array") {
    let code = 0;
    for (const item of differences.items) {
      const entry = yield item;
      if (entry?.kind === "number") code = entry.value;
      else if (entry?.kind === "name") {
        if (Number.isInteger(code) && code >= 0 && code <= 255) {
          codes.delete(code); const character = resolveGlyphNameOptional(entry.decoded); if (character) codes.set(code, character);
        }
        code++;
      }
    }
  }
  const byCharacter = new Map<string, number>();
  for (const [code, character] of codes) if (!byCharacter.has(character)) byCharacter.set(character, code);
  return character => {
    const code = byCharacter.get(character);
    if (code === undefined) throw new PdfError("E_CAPABILITY", `Form font cannot encode ${JSON.stringify(character)}`);
    return code;
  };
}
